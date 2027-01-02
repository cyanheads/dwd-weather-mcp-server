/**
 * @fileoverview DWD's inventory: which station measured which element, in which interval, from when to when. It is what
 * tells an unknown station, an element that was never measured and a gap apart.
 * @module services/stations/inventory
 */

import {
  getDailySolarStationList,
  mergeDailySolarInventory,
  mergeDailySolarSpan,
} from '@/services/climate/daily-solar-index.js';
import {
  CLIMATE_ELEMENTS,
  CLIMATE_INTERVALS,
  type ClimateInterval,
  type ClimateSeries,
  type ElementName,
  getClimateLayer,
  getFindableClimateLayer,
  SERIES_BY_PROPERTY,
} from '@/services/climate/elements.js';
import {
  getHourlyArchiveGroup,
  getHourlyArchiveStations,
  HOURLY_ARCHIVE_ROOT,
} from '@/services/climate/hourly-archive-index.js';
import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwd } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import { allOf, equals, fetchRows, oneOf } from '@/services/dwd/wfs.js';
import { addDays, daysInMonth, isCalendarDate } from '@/services/time/calendar-date.js';
import { CLIMATE_INDEX } from './index-lifetimes.js';
import { climateStationId, stationCode } from './station-ids.js';

/**
 * First and last value of a series. In the form of its interval: `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, or an instant in UTC
 * (`2026-12-22T23:00:00Z`) for hours and 10 minutes. Two of the same interval compare as text. Gaps between the two do
 * not show.
 */
export interface RecordSpan {
  readonly first: string;
  readonly last: string;
  /**
   * Days after `last` for which this span counts as still reporting when its source updates less
   * often than the interval's default (e.g. monthly daily-solar files without 10-minute WFS).
   */
  readonly reportingDays?: number;
}

/** The series of one element and interval, by `cdc:` id. */
export type Inventory = ReadonlyMap<string, RecordSpan>;

export interface SeriesSpan extends RecordSpan {
  readonly element: ElementName;
  readonly interval: ClimateInterval;
}

const LAYER = 'CDC:WMDR_REPORT_RESULTSETS_I18N';
const COLUMNS = ['OBSERVING_FACILITY_CODE', 'RESULT_TIME_BEGIN', 'RESULT_TIME_END'] as const;
const ENGLISH = equals('LANGUAGE', 'en');

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

function toSpanTime(time: string, interval: ClimateInterval): string {
  if (!TIME.test(time) || !isCalendarDate(time.slice(0, 10))) {
    throw upstreamChanged(`the inventory has the unknown time "${time}".`);
  }
  switch (interval) {
    case 'year':
      return time.slice(0, 4);
    case 'month':
      return time.slice(0, 7);
    case 'day':
      return time.slice(0, 10);
    case 'hour':
    case '10min':
      return `${time}Z`;
  }
}

/** A {@link RecordSpan} while its rows are being added. */
type GrowingSpan = { -readonly [End in keyof RecordSpan]: RecordSpan[End] };

/** Adds one row to the spans under `key`. A station that moved has a row for each site, and the span takes in all. */
function addRow(
  spans: Map<string, GrowingSpan>,
  key: string,
  row: Record<'RESULT_TIME_BEGIN' | 'RESULT_TIME_END', string>,
  interval: ClimateInterval,
): void {
  const first = toSpanTime(row.RESULT_TIME_BEGIN, interval);
  const last = toSpanTime(row.RESULT_TIME_END, interval);
  const span = spans.get(key);
  if (!span) {
    spans.set(key, { first, last });
    return;
  }
  if (first < span.first) span.first = first;
  if (last > span.last) span.last = last;
}

const inventories = new SharedLoad<Inventory>({
  ...CLIMATE_INDEX,
  load: (property, deadline) => {
    const series = SERIES_BY_PROPERTY.get(property);
    if (!series) throw new Error(`${property} is not a series of the element table.`);
    return fetchRows(
      {
        columns: COLUMNS,
        filter: allOf(ENGLISH, equals('OBSERVED_PROPERTY_CODE', property)),
        layer: LAYER,
        source: 'inventory',
      },
      (rows) => {
        const spans = new Map<string, GrowingSpan>();
        for (const row of rows) {
          addRow(spans, climateStationId(row.OBSERVING_FACILITY_CODE), row, series.interval);
        }
        if (spans.size === 0) {
          throw upstreamChanged(`the inventory has no station for ${property}.`);
        }
        return spans;
      },
      deadline,
    );
  },
  maxEntries: SERIES_BY_PROPERTY.size,
  reportRefreshFailure: true,
  source: 'inventory',
});

const NON_WFS_SERIES: readonly ClimateSeries[] = CLIMATE_ELEMENTS.flatMap(
  ({ layers, name, observationsOnly }) =>
    observationsOnly
      ? []
      : CLIMATE_INTERVALS.flatMap((interval): ClimateSeries[] => {
          const layer = layers[interval];
          return layer && layer.property === undefined ? [{ element: name, interval }] : [];
        }),
);

const HOURLY_ARCHIVE_SERIES: readonly ClimateSeries[] = NON_WFS_SERIES.filter(
  ({ interval }) => interval === 'hour',
);

/** Fixed-width row of `{FX,TF}_Stundenwerte_Beschreibung_Stationen.txt`. Linear-time regex. */
const ARCHIVE_STATION_ROW =
  /^(\d{5})\s+(\d{8})\s+(\d{8})\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+(.+)$/;
const RULE_LINE = /^-[-\s]+$/;

function parseArchiveDate(raw: string): string {
  const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
  if (!isCalendarDate(date)) {
    throw upstreamChanged(`the archive station list has the unknown date "${raw}".`);
  }
  return date;
}

/**
 * Parses `recent/{FX,TF}_Stundenwerte_Beschreibung_Stationen.txt` (decoded as Latin-1). Keeps only
 * `Abgabe = Frei` rows that have a zip in `historical/` or `recent/`, expanding `YYYYMMDD` bounds
 * to full UTC days (`T00:00:00Z`..`T23:00:00Z`) so hours `01:00`–`23:00` of `bis_datum` are kept.
 */
function parseArchiveStationList(
  text: string,
  zipStations: ReadonlySet<string>,
  path: string,
): Inventory {
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const [header = '', rule = '', ...body] = lines;
  if (
    !header.includes('Stations_id') ||
    !header.includes('von_datum') ||
    !header.includes('bis_datum') ||
    !header.includes('Abgabe') ||
    !RULE_LINE.test(rule.trimEnd())
  ) {
    throw upstreamChanged(`${path} has an unexpected header.`);
  }
  const spans = new Map<string, RecordSpan>();
  for (const line of body) {
    const trimmed = line.trimEnd();
    if (trimmed === '') continue;
    const match = ARCHIVE_STATION_ROW.exec(trimmed);
    if (!match) {
      throw upstreamChanged(`${path} has a station row in an unknown form.`);
    }
    const [, station = '', fromRaw = '', toRaw = '', tail = ''] = match;
    const fromDate = parseArchiveDate(fromRaw);
    const toDate = parseArchiveDate(toRaw);
    if (fromDate > toDate) {
      throw upstreamChanged(`${path} has a station row whose start ${fromRaw} is after ${toRaw}.`);
    }
    const parts = tail.trim().split(/\s{2,}/);
    const isFree = parts.length >= 2 && parts.at(-1) === 'Frei';
    if (!isFree || !zipStations.has(station)) continue;
    spans.set(climateStationId(station), {
      first: `${fromDate}T00:00:00Z`,
      last: `${toDate}T23:00:00Z`,
    });
  }
  if (spans.size === 0) throw upstreamChanged(`${path} has no usable station.`);
  return spans;
}

const archiveInventories = new SharedLoad<Inventory>({
  ...CLIMATE_INDEX,
  load: async (element, deadline) => {
    const group = getHourlyArchiveGroup(element as ElementName);
    if (!group) throw new Error(`${element} has no hourly archive group.`);
    const path = `${HOURLY_ARCHIVE_ROOT}/${group.folder}/recent/${group.code}_Stundenwerte_Beschreibung_Stationen.txt`;
    const [text, zipStations] = await Promise.all([
      fetchDwd(
        { limit: 'text_file', parse: (body) => body.latin1(), path, source: 'hourly_archive' },
        deadline,
      ),
      getHourlyArchiveStations(group.folder, deadline),
    ]);
    return parseArchiveStationList(text, zipStations, path);
  },
  maxEntries: Math.max(1, HOURLY_ARCHIVE_SERIES.length),
  reportRefreshFailure: true,
  source: 'hourly_archive',
});

/**
 * Which stations have an element in an interval, and since when.
 * @throws McpError `element_not_in_interval` when DWD has no such series
 */
export async function getInventory(
  element: ElementName,
  interval: ClimateInterval,
  deadline: Deadline,
): Promise<Inventory> {
  const { property } = getFindableClimateLayer(element, interval);
  if (property === undefined) {
    if (element === 'global_radiation' && interval === 'day') {
      const [fileSpans, wfsSpans] = await Promise.all([
        getDailySolarStationList(deadline),
        getInventory('global_radiation', '10min', deadline),
      ]);
      return mergeDailySolarInventory(fileSpans, wfsSpans);
    }
    const { value } = await archiveInventories.get(element, deadline);
    return value;
  }
  const { value } = await inventories.get(property, deadline);
  return value;
}

/**
 * Everything the given stations measured of the elements this server knows, by `cdc:` id, in the order of the element
 * table. Read from DWD on every call, so ask for a few stations only. File-backed non-WFS series (hourly archives and
 * daily solar files) are merged via `ifReadable` when `includeArchive` is true (default), narrowed to `archiveIntervals`
 * when given, so an `opendata.dwd.de` failure never blocks WFS-only callers.
 */
export async function fetchStationInventories(
  ids: readonly string[],
  deadline: Deadline,
  {
    archiveIntervals,
    includeArchive = true,
  }: {
    readonly archiveIntervals?: readonly ClimateInterval[] | undefined;
    readonly includeArchive?: boolean;
  } = {},
): Promise<{
  stations: ReadonlyMap<string, readonly SeriesSpan[]>;
  unavailable: readonly ElementName[];
}> {
  const wantedNonWfs = !includeArchive
    ? []
    : archiveIntervals === undefined
      ? NON_WFS_SERIES
      : NON_WFS_SERIES.filter((series) => archiveIntervals.includes(series.interval));

  const [wfsSpans, nonWfsMaps] = await Promise.all([
    fetchRows(
      {
        columns: [...COLUMNS, 'OBSERVED_PROPERTY_CODE'],
        filter: allOf(ENGLISH, oneOf('OBSERVING_FACILITY_CODE', ids.map(stationCode))),
        layer: LAYER,
        source: 'inventory',
      },
      (rows) => {
        const spans = new Map<string, Map<string, GrowingSpan>>(ids.map((id) => [id, new Map()]));
        for (const row of rows) {
          const property = row.OBSERVED_PROPERTY_CODE;
          const interval = SERIES_BY_PROPERTY.get(property)?.interval;
          const ofStation = spans.get(climateStationId(row.OBSERVING_FACILITY_CODE));
          if (interval && ofStation) addRow(ofStation, property, row, interval);
        }
        return spans;
      },
      deadline,
    ),
    Promise.all(
      wantedNonWfs.map(
        async (series): Promise<readonly [ClimateSeries, Inventory | undefined]> => [
          series,
          await ifReadable(
            series.element === 'global_radiation' && series.interval === 'day'
              ? getDailySolarStationList(deadline)
              : getInventory(series.element, series.interval, deadline),
          ),
        ],
      ),
    ),
  ]);

  const nonWfsBySeries = new Map(
    nonWfsMaps.map(([series, map]) => [`${series.element}:${series.interval}`, map]),
  );
  const radGProperty = getClimateLayer('global_radiation', '10min').property;
  const stations = new Map(
    [...wfsSpans].map(([id, ofStation]) => [
      id,
      CLIMATE_ELEMENTS.flatMap(({ layers, name }) =>
        CLIMATE_INTERVALS.flatMap((interval): SeriesSpan[] => {
          const layer = layers[interval];
          if (!layer) return [];
          let span: RecordSpan | undefined;
          if (layer.property) {
            span = ofStation.get(layer.property);
          } else if (name === 'global_radiation' && interval === 'day') {
            const fileMap = nonWfsBySeries.get(`${name}:${interval}`);
            if (fileMap) {
              span = mergeDailySolarSpan(
                fileMap.get(id),
                radGProperty ? ofStation.get(radGProperty) : undefined,
              );
            }
          } else {
            span = nonWfsBySeries.get(`${name}:${interval}`)?.get(id);
          }
          return span ? [{ element: name, interval, ...span }] : [];
        }),
      ),
    ]),
  );
  const unavailable = [
    ...new Set(nonWfsMaps.flatMap(([series, map]) => (map ? [] : [series.element]))),
  ];
  return { stations, unavailable };
}

/** The first day of a span, `YYYY-MM-DD`, whatever its interval. */
export function firstDay({ first }: RecordSpan): string {
  // A month lacks the day, a year the month too; an instant has more than a date.
  return `${first.slice(0, 10)}${'YYYY-01-01'.slice(first.length)}`;
}

/** The last day of a span, `YYYY-MM-DD`, whatever its interval. */
export function lastDay({ last }: Pick<RecordSpan, 'last'>): string {
  if (last.length === 4) return `${last}-12-31`;
  if (last.length > 7) return last.slice(0, 10);
  return `${last}-${daysInMonth(Number(last.slice(0, 4)), Number(last.slice(5)))}`;
}

/** The span that ends last, up to which DWD has published values of a series. `undefined` for an empty inventory. */
export function newestSpan(inventory: Inventory): RecordSpan | undefined {
  let newest: RecordSpan | undefined;
  for (const span of inventory.values()) {
    if (!newest || span.last > newest.last) newest = span;
  }
  return newest;
}

/** Days that a value may come later than at other stations. About one rain gauge in six is at least a day behind. */
export const LATE_DAYS = 10;

/** Days after the end of its last value for which a series counts as still reporting: 2 months, 2 years. */
const REPORTING_DAYS: Record<ClimateInterval, number> = {
  '10min': LATE_DAYS,
  hour: LATE_DAYS,
  day: LATE_DAYS,
  month: 62,
  year: 731,
};

export function isReporting(
  span: Pick<RecordSpan, 'last' | 'reportingDays'>,
  interval: ClimateInterval,
  now: Date,
): boolean {
  const today = now.toISOString().slice(0, 10);
  return addDays(lastDay(span), span.reportingDays ?? REPORTING_DAYS[interval]) >= today;
}

/**
 * Whether a series lacks nothing but values that are at most {@link LATE_DAYS} late. A month or year still missing that
 * long after its end counts as a gap, which {@link isReporting} does not tell apart.
 */
export function isUpToDate(span: RecordSpan, interval: ClimateInterval, now: Date): boolean {
  if (interval !== 'month' && interval !== 'year') return isReporting(span, interval, now);
  const next = addDays(lastDay(span), 1).slice(0, span.last.length);
  return isReporting({ last: next }, 'day', now);
}

/** Whether a span is at least that many calendar years long. */
export function hasYears(span: RecordSpan, years: number): boolean {
  const first = firstDay(span);
  const full = `${Number(first.slice(0, 4)) + years}${first.slice(4)}`;
  return addDays(lastDay(span), 1) >= full;
}
