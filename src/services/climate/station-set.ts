/**
 * @fileoverview One element at many stations over the same period, read together: which stations should have values in it,
 * and the values they have. What a station lacks is worked out in `station-gaps.ts`.
 * @module services/climate/station-set
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { freshFor, nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { allOf, between, fetchRows, oneOf, type WfsFilter } from '@/services/dwd/wfs.js';
import { distanceKm, type GeoPoint } from '@/services/places/geo-point.js';
import type { GermanState } from '@/services/places/regions.js';
import { type Closure, findClosure } from '@/services/stations/closures.js';
import { type Inventory, lastDay, type RecordSpan } from '@/services/stations/inventory.js';
import type { StateLookup } from '@/services/stations/state-outlines.js';
import { climateStationId, stationCode } from '@/services/stations/station-ids.js';
import {
  type ClimateStation,
  compareNames,
  type StationSite,
} from '@/services/stations/station-index.js';
import { findUnplaced } from '@/services/stations/unplaced-stations.js';
import { addDays } from '@/services/time/calendar-date.js';
import { type ClimateSeries, getWfsClimateLayer, SERIES_BY_PROPERTY } from './elements.js';
import { emptyRecord, RecordBuilder, type SeriesRecord } from './series-record.js';
import { toRecordValue, VALUE_COLUMNS } from './station-record.js';
import {
  countSteps,
  datesOfSteps,
  type StepRange,
  stepInstant,
  stepText,
  toStep,
} from './time-steps.js';

/** The intervals in which stations can be compared. */
export const SET_INTERVALS = ['10min', 'hour', 'day', 'month', 'year'] as const;
export type SetInterval = (typeof SET_INTERVALS)[number];

/** The element and interval that all stations of a set are read for. */
export interface SetSeries extends ClimateSeries {
  interval: SetInterval;
}

/** Days a record may have ended before a period and still belong in it. */
const SILENT_DAYS = 10;

/**
 * Whether a station should have values in a period. The inventory's last date is that of the last value, so a gauge that
 * failed just before the period looks like one that was closed: both are taken in, and shown without values.
 */
function belongsInPeriod(span: RecordSpan, period: StepRange, interval: SetInterval): boolean {
  const { first } = datesOfSteps(period, interval);
  return toStep(span.first, interval) <= period.to && addDays(lastDay(span), SILENT_DAYS) >= first;
}

/** Which stations a caller wants side by side. */
export type StationSelection =
  | { readonly by: 'circle'; readonly point: GeoPoint; readonly radiusKm: number }
  | { readonly by: 'list'; readonly stations: readonly ClimateStation[] }
  | { readonly by: 'state'; readonly state: GermanState; readonly stateOf: StateLookup };

/** A station of a selection, where it stood in the period. */
export interface SelectedStation {
  /** Present when the station was closed for all of the period, between two sites. */
  readonly closure?: Closure;
  /** From the centre of a circle, not rounded. */
  readonly distanceKm?: number;
  /** Disjoint date ranges, with every location DWD lists for the same dates. */
  readonly locations: readonly SitePeriod[];
  /** Dates in the period at sites outside the requested area. */
  readonly outside?: readonly { from: string; to: string }[];
  /** The last site within the selection in the period. */
  readonly site: Pick<StationSite, 'elevationM' | 'point'>;
  /** Absent for a listed station that never measured the element. */
  readonly span?: RecordSpan;
  readonly station: ClimateStation;
}

interface SitePeriod {
  from: string;
  sites: readonly StationSite[];
  to: string;
}

/** Temporary sites can lie wholly inside a longer record. Split only at boundaries, even over 150 years. */
function sitePeriods(
  { sites }: ClimateStation,
  { first, last }: { first: string; last: string },
): SitePeriod[] {
  const active = sites.filter(({ from, to }) => from <= last && to >= first);
  if (!active.length) return [];
  const only = active[0];
  if (only && active.length === 1) {
    return [
      {
        from: only.from.localeCompare(first) < 0 ? first : only.from,
        to: only.to.localeCompare(last) > 0 ? last : only.to,
        sites: active,
      },
    ];
  }
  const starts = new Set([first]);
  for (const { from, to } of active) {
    if (from > first) starts.add(from);
    if (to < last) starts.add(addDays(to, 1));
  }
  const dates = [...starts].sort();
  const periods: SitePeriod[] = [];
  for (const [index, from] of dates.entries()) {
    const here = active.filter((site) => site.from <= from && from <= site.to);
    if (!here.length) continue;
    const next = dates[index + 1];
    periods.push({ from, to: next ? addDays(next, -1) : last, sites: here });
  }
  return periods;
}

/** One that belongs in the period. */
export type ListedStation = SelectedStation & { readonly span: RecordSpan };

export interface StationsOfPeriod {
  /** Nearest first in a circle, as sent for a list, by name in a state. */
  readonly listed: readonly ListedStation[];
  /** For a circle without a station of the period: the nearest one outside it. */
  readonly nearest?: ListedStation;
  /** Those of the selection whose record does not reach the period. */
  readonly outsideRecord: readonly SelectedStation[];
  /** For a state: ids of stations of the period that may be in it, because DWD does not say where they are. */
  readonly unplaced?: readonly string[];
}

/** Finds the stations of a selection. The inventory decides which of them are listed, never their values. */
export function selectStations(
  selection: StationSelection,
  { inventory, stations }: { inventory: Inventory; stations: ReadonlyMap<string, ClimateStation> },
  period: StepRange,
  interval: SetInterval,
): StationsOfPeriod {
  const dates = datesOfSteps(period, interval);
  type Placement = SelectedStation & { inArea: boolean };
  const matches = (site: SelectedStation['site']) => {
    if (selection.by === 'list') return true;
    if (selection.by === 'state') return selection.stateOf(site) === selection.state;
    return distanceKm(selection.point, site.point) <= selection.radiusKm;
  };
  const place = (station: ClimateStation): Placement => {
    const locations = sitePeriods(station, dates);
    const outside: { from: string; to: string }[] = [];
    let inside: StationSite | undefined;
    for (const { from, to, sites } of locations) {
      const match = sites.findLast(matches);
      if (match) inside = match;
      else if (locations.length > 1) outside.push({ from, to });
    }
    const at = inside ?? locations.at(-1)?.sites.at(-1) ?? station;
    const span = inventory.get(station.id);
    const closure = findClosure(station, dates.first);
    const wasClosed =
      closure && closure.to >= dates.last && addDays(closure.from, SILENT_DAYS) <= dates.first;
    return {
      // Some records predate DWD's first site. Use the latest site for selection only.
      inArea: locations.length === 0 ? matches(station) : inside !== undefined,
      locations,
      ...(outside.length > 0 && { outside }),
      site: at,
      station,
      ...(span && { span }),
      ...(wasClosed && { closure }),
      ...(selection.by === 'circle' && { distanceKm: distanceKm(selection.point, at.point) }),
    };
  };
  const isListed = (one: Placement): one is Placement & ListedStation =>
    one.span !== undefined &&
    one.closure === undefined &&
    belongsInPeriod(one.span, period, interval);

  if (selection.by === 'list') {
    const asked = [...new Set(selection.stations)].map(place);
    return {
      listed: asked.filter(isListed),
      outsideRecord: asked.filter((one) => !isListed(one)),
    };
  }
  const all = Array.from(inventory.keys(), (id) => stations.get(id))
    .filter((station) => station !== undefined)
    .map(place);
  const inArea = all.filter((one) => one.inArea);
  const byDistance = (a: SelectedStation, b: SelectedStation) =>
    (a.distanceKm ?? 0) - (b.distanceKm ?? 0) || compareNames(a.station.name, b.station.name);
  const listed = inArea.filter(isListed).sort(byDistance);
  const nearest =
    selection.by === 'circle' && listed.length === 0
      ? all.filter(isListed).sort(byDistance)[0]
      : undefined;
  return {
    listed,
    outsideRecord: inArea.filter((one) => !isListed(one)),
    ...(nearest && { nearest }),
    ...(selection.by === 'state' && {
      unplaced: findUnplaced(inventory, stations, (span) =>
        belongsInPeriod(span, period, interval),
      ),
    }),
  };
}

/**
 * Rows whose time lies in a range. Hours are listed one by one: DWD answers that about four times as fast as a range of
 * them. 10-minute periods use exact UTC instants so midnight is kept and whole days are not over-fetched. A day may carry
 * any clock time, so the longer intervals need a whole-day range.
 */
export function timesIn(steps: StepRange, interval: ClimateSeries['interval']): WfsFilter {
  if (interval === 'hour') {
    return atHours(Array.from({ length: countSteps(steps) }, (_, at) => steps.from + at));
  }
  if (interval === '10min') {
    return between('ZEITSTEMPEL', stepInstant(steps.from, '10min'), stepInstant(steps.to, '10min'));
  }
  const { first, last } = datesOfSteps(steps, interval);
  return between('ZEITSTEMPEL', new Date(`${first}T00:00:00Z`), new Date(`${last}T23:59:59Z`));
}

/** Rows of single hours or 10-minute steps. `steps` must not be empty. */
export function atClockSteps(steps: readonly number[], interval: '10min' | 'hour'): WfsFilter {
  // In the form of the column itself, so that every row is checked against the list.
  return oneOf(
    'ZEITSTEMPEL',
    steps.map((step) => stepText(step, interval).replaceAll('Z', '')),
  );
}

/** Rows of single hours. `hours` must not be empty. */
export function atHours(hours: readonly number[]): WfsFilter {
  return atClockSteps(hours, 'hour');
}

/** The rows of these stations. */
export const atStations = (stationIds: readonly string[]): WfsFilter =>
  oneOf('SDO_CODE', stationIds.map(stationCode));

/** Reads the values that meet a filter, by `cdc:` id. A station without any is not in the result. */
export function fetchStationValues(
  { element, interval }: ClimateSeries,
  filter: WfsFilter,
  deadline: Deadline,
): Promise<ReadonlyMap<string, SeriesRecord>> {
  const layer = getWfsClimateLayer(element, interval);
  return fetchRows(
    {
      columns: ['SDO_CODE', ...VALUE_COLUMNS],
      filter,
      layer: `CDC:${layer.property}`,
      source: 'measurements',
      unit: layer.sourceUnit,
    },
    (rows) => {
      const builders = new Map<string, RecordBuilder>();
      for (const row of rows) {
        const value = toRecordValue(row, layer, interval);
        if (!value) continue;
        const id = climateStationId(row.SDO_CODE);
        const builder = builders.get(id) ?? new RecordBuilder(interval);
        builders.set(id, builder);
        builder.add(value);
      }
      return new Map(Array.from(builders, ([id, builder]) => [id, builder.build()]));
    },
    deadline,
  );
}

/** A state for 92 days holds up to 100,000 values, about 1.5 MB. */
const MOST_SETS = 10;

/**
 * Recent 10-minute windows (ending within 48 hours of load time) stay fresh for 10 minutes so lagged WFS updates are
 * not frozen until the next daily climate update; older historical windows share the daily update schedule.
 */
const RECENT_TEN_MINUTE_WINDOW_MS = 48 * 60 * 60 * 1000;
const recentTenMinuteFresh = freshFor(10 * 60 * 1000);

function setFreshUntil(loadedAt: Date, key: string): Date {
  const [property = '', , to = ''] = key.split(' ');
  if (SERIES_BY_PROPERTY.get(property)?.interval === '10min') {
    const endMs = Date.parse(to);
    if (!Number.isNaN(endMs) && loadedAt.getTime() - endMs <= RECENT_TEN_MINUTE_WINDOW_MS) {
      return recentTenMinuteFresh(loadedAt);
    }
  }
  return nextClimateUpdate(loadedAt);
}

/**
 * Kept so that the next page, or a call repeated after its time ran out, finds the values. A key is the series name, the
 * two ends of the period and the numbers of the stations, with spaces between them.
 */
const sets = new SharedLoad<ReadonlyMap<string, SeriesRecord>>({
  freshUntil: setFreshUntil,
  keepOldForMs: 0,
  load: (key, deadline) => {
    const [property = '', from = '', to = '', codes = ''] = key.split(' ');
    const series = SERIES_BY_PROPERTY.get(property);
    if (!series) throw new Error(`${property} is not a series of the element table.`);
    const { interval } = series;
    const period = { from: toStep(from, interval), to: toStep(to, interval) };
    const filter = allOf(oneOf('SDO_CODE', codes.split(',')), timesIn(period, interval));
    return fetchStationValues(series, filter, deadline);
  },
  maxEntries: MOST_SETS,
  refresh: 'wait',
  source: 'measurements',
});

/**
 * The values of every station in a period, by `cdc:` id. A station that sent none has an empty record.
 * @throws McpError `element_not_in_interval`, and the upstream reasons
 */
export async function readStationSet(
  { element, interval }: SetSeries,
  stationIds: readonly string[],
  period: StepRange,
  deadline: Deadline,
): Promise<ReadonlyMap<string, SeriesRecord>> {
  const { property } = getWfsClimateLayer(element, interval, {
    intervals: SET_INTERVALS,
    field: 'interval',
  });
  if (stationIds.length === 0) return new Map();
  const ends = `${stepText(period.from, interval)} ${stepText(period.to, interval)}`;
  // Sorted, so that the order in which a caller lists the stations makes no difference.
  const key = `${property} ${ends} ${stationIds.map(stationCode).sort().join(',')}`;
  const { value } = await sets.get(key, deadline);
  return new Map(stationIds.map((id) => [id, value.get(id) ?? emptyRecord(interval)]));
}
