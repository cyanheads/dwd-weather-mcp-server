/**
 * @fileoverview DWD's inventory: which station measured which element, in which interval, from when to when. It is what
 * tells an unknown station, an element that was never measured and a gap apart.
 * @module services/stations/inventory
 */

import {
  type ClimateInterval,
  type ElementName,
  getClimateLayer,
  SERIES_BY_PROPERTY,
} from '@/services/climate/elements.js';
import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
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
  source: 'inventory',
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
  const { value } = await inventories.get(getClimateLayer(element, interval).property, deadline);
  return value;
}

/**
 * Everything the given stations measured of the elements this server knows, by `cdc:` id, in the order of the element
 * table. Read from DWD on every call, so ask for a few stations only.
 */
export function fetchStationInventories(
  ids: readonly string[],
  deadline: Deadline,
): Promise<ReadonlyMap<string, readonly SeriesSpan[]>> {
  return fetchRows(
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
      return new Map(
        [...spans].map(([id, ofStation]) => [
          id,
          [...SERIES_BY_PROPERTY].flatMap(([property, series]): SeriesSpan[] => {
            const span = ofStation.get(property);
            return span ? [{ ...series, ...span }] : [];
          }),
        ]),
      );
    },
    deadline,
  );
}

/** The first day of a span, `YYYY-MM-DD`, whatever its interval. */
export function firstDay({ first }: RecordSpan): string {
  // A month lacks the day, a year the month too; an instant has more than a date.
  return `${first.slice(0, 10)}${'YYYY-01-01'.slice(first.length)}`;
}

/** The last day of a span, `YYYY-MM-DD`, whatever its interval. */
export function lastDay({ last }: RecordSpan): string {
  if (last.length === 4) return `${last}-12-31`;
  if (last.length > 7) return last.slice(0, 10);
  return `${last}-${daysInMonth(Number(last.slice(0, 4)), Number(last.slice(5)))}`;
}

/** Days after the end of its last value for which a series counts as still reporting: 2 months, 2 years. */
const REPORTING_DAYS: Record<ClimateInterval, number> = {
  '10min': 10,
  hour: 10,
  day: 10,
  month: 62,
  year: 731,
};

export function isReporting(span: RecordSpan, interval: ClimateInterval, now: Date): boolean {
  const today = now.toISOString().slice(0, 10);
  return addDays(lastDay(span), REPORTING_DAYS[interval]) >= today;
}

/** Whether a span is at least that many calendar years long. */
export function hasYears(span: RecordSpan, years: number): boolean {
  const first = firstDay(span);
  const full = `${Number(first.slice(0, 4)) + years}${first.slice(4)}`;
  return addDays(lastDay(span), 1) >= full;
}
