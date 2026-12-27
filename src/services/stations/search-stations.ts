/**
 * @fileoverview The search behind `dwd_find_stations`: which climate stations meet every filter, and, when none does,
 * which filter to leave out.
 * @module services/stations/search-stations
 */

import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { distanceKm, type GeoPoint } from '@/services/places/geo-point.js';
import { bareVowelKey, placeKey } from '@/services/places/normalize-name.js';
import type { GermanState } from '@/services/places/regions.js';
import {
  firstDay,
  type Inventory,
  isReporting,
  lastDay,
  type RecordSpan,
  type SeriesSpan,
} from './inventory.js';
import type { StateLookup } from './state-outlines.js';
import { type ClimateStation, compareNames } from './station-index.js';

/** The highest `radius_km`. */
export const MAX_RADIUS_KM = 300;

/** The filters a search can do without, in the order in which they are tried. The names are those of the inputs. */
const WHAT_IT_MEASURES = [
  'data_before',
  'data_after',
  'active_only',
  'radius_km',
  'element',
] as const;
const WHERE_IT_IS = ['state', 'place'] as const;
export type DroppableFilter = (typeof WHAT_IT_MEASURES | typeof WHERE_IT_IS)[number];

/** One element that is searched, with the stations that have it. */
export type SearchedElement = readonly [ElementName, Inventory];

export interface StationSearch {
  readonly activeOnly: boolean;
  /** The last value is on or after this day, `YYYY-MM-DD`. */
  readonly dataAfter?: string | undefined;
  /** The first value is on or before this day. */
  readonly dataBefore?: string | undefined;
  /** A station fits when one of them meets the filters on dates and reporting. */
  readonly elements: readonly SearchedElement[];
  readonly interval: ClimateInterval;
  /** Also gives each hit its distance. */
  readonly near?: { readonly point: GeoPoint; readonly radiusKm?: number | undefined } | undefined;
  /** Words of the name, in any order. */
  readonly query?: string | undefined;
  readonly state?: GermanState | undefined;
  /** A station with no series may be shown unless a date or reporting filter requires one. */
  readonly withoutElements?: boolean;
}

export interface StationHit {
  /** One of the series in `coverage` still gets new values. */
  readonly active: boolean;
  readonly coverage: readonly SeriesSpan[];
  /** Not rounded. */
  readonly distanceKm?: number;
  readonly station: ClimateStation;
}

/** The stations that meet every filter: nearest first, without a point those still reporting first, then by name. */
export function searchStations(
  stations: Iterable<ClimateStation>,
  search: StationSearch,
  stateOf: StateLookup | undefined,
): StationHit[] {
  const now = new Date();
  const { near, query, state } = search;
  const allowEmpty =
    search.withoutElements &&
    !search.activeOnly &&
    search.dataAfter === undefined &&
    search.dataBefore === undefined;
  const hits: StationHit[] = [];
  for (const station of query === undefined ? stations : havingWords(stations, query)) {
    const km = near && distanceKm(near.point, station.point);
    if (km !== undefined && km > (near?.radiusKm ?? Number.POSITIVE_INFINITY)) continue;

    const coverage = search.elements.flatMap(([element, inventory]): SeriesSpan[] => {
      const span = inventory.get(station.id);
      return span ? [{ element, interval: search.interval, ...span }] : [];
    });
    const fits = coverage.some((span) => meetsDates(span, search, now));
    if (!fits && !(allowEmpty && coverage.length === 0)) continue;
    // Last, because it is the slowest check.
    if (state && stateOf?.(station) !== state) continue;

    hits.push({
      active: coverage.some((span) => isReporting(span, search.interval, now)),
      coverage,
      station,
      ...(km !== undefined && { distanceKm: km }),
    });
  }
  return hits.sort(
    (a, b) =>
      (a.distanceKm ?? 0) - (b.distanceKm ?? 0) ||
      Number(b.active) - Number(a.active) ||
      compareNames(a.station.name, b.station.name),
  );
}

function meetsDates(
  span: RecordSpan,
  { activeOnly, dataAfter, dataBefore, interval }: StationSearch,
  now: Date,
): boolean {
  return (
    (dataBefore === undefined || firstDay(span) <= dataBefore) &&
    (dataAfter === undefined || lastDay(span) >= dataAfter) &&
    (!activeOnly || isReporting(span, interval, now))
  );
}

/** Umlauts typed as bare vowels count only where no name has the words as they were sent. */
function havingWords(stations: Iterable<ClimateStation>, query: string): ClimateStation[] {
  // The words can begin in the middle of a name, as in `im Breisgau` or `Westf. Freudenberg`.
  const readings = (['whole', 'part'] as const)
    .map((extent) => placeKey(query, extent).split(' ').filter(Boolean))
    .filter((words) => words.length > 0);
  if (readings.length === 0) return [];
  const all = [...stations];
  for (const key of [placeKey, bareVowelKey]) {
    const found = all.filter(({ name }) => {
      const inName = new Set(key(name).split(' '));
      return readings.some((words) => words.every((word) => inName.has(word)));
    });
    if (found.length > 0) return found;
  }
  return [];
}

export interface NearMiss {
  /** What to leave out to find `hit`. Empty when the station has none of the elements. */
  readonly filters: readonly DroppableFilter[];
  readonly hit: StationHit;
}

/**
 * For a search without a match: the first filter that finds a station when left out, or else the shortest run of
 * filters from the first one that does. The state and the place come last, after a station that fits them and has
 * none of the elements.
 * @param defaultElements what is searched without an `element`; `undefined` when none was sent
 */
export async function findNearMiss(
  stations: Iterable<ClimateStation>,
  search: StationSearch,
  stateOf: StateLookup | undefined,
  defaultElements: (() => Promise<readonly SearchedElement[]>) | undefined,
): Promise<NearMiss | undefined> {
  const all = [...stations];
  const without: Record<DroppableFilter, (from: StationSearch) => Promise<StationSearch>> = {
    data_before: async (from) => ({ ...from, dataBefore: undefined }),
    data_after: async (from) => ({ ...from, dataAfter: undefined }),
    active_only: async (from) => ({ ...from, activeOnly: false }),
    radius_km: async (from) => ({ ...from, near: withinReach(from.near) }),
    element: async (from) => ({ ...from, elements: (await defaultElements?.()) ?? from.elements }),
    state: async (from) => ({ ...from, state: undefined }),
    place: async (from) => ({ ...from, near: from.near && { point: from.near.point } }),
  };
  const isSet: Record<DroppableFilter, boolean> = {
    data_before: search.dataBefore !== undefined,
    data_after: search.dataAfter !== undefined,
    active_only: search.activeOnly,
    radius_km: (search.near?.radiusKm ?? MAX_RADIUS_KM) < MAX_RADIUS_KM,
    element: defaultElements !== undefined,
    state: search.state !== undefined,
    place: search.near?.radiusKm !== undefined,
  };
  const firstHit = async (choices: readonly DroppableFilter[][]): Promise<NearMiss | undefined> => {
    for (const filters of choices) {
      let wider = search;
      for (const filter of filters) wider = await without[filter](wider);
      const [hit] = searchStations(all, wider, stateOf);
      if (hit) return { filters, hit };
    }
    return;
  };

  const what = WHAT_IT_MEASURES.filter((filter) => isSet[filter]);
  const missed = await firstHit(aloneAndInRuns(what));
  if (missed) return missed;

  const [unmeasured] = searchStations(
    all,
    {
      activeOnly: false,
      elements: [],
      interval: search.interval,
      near: withinReach(search.near),
      query: search.query,
      state: search.state,
      withoutElements: true,
    },
    stateOf,
  );
  if (unmeasured) return { filters: [], hit: unmeasured };

  const where = aloneAndInRuns(WHERE_IT_IS.filter((filter) => isSet[filter]));
  return firstHit([...where, ...where.map((filters) => [...what, ...filters])]);
}

/** Each filter alone, then the first two, the first three and so on. */
function aloneAndInRuns(filters: readonly DroppableFilter[]): DroppableFilter[][] {
  return [
    ...filters.map((filter) => [filter]),
    ...filters.slice(1).map((_, index) => filters.slice(0, index + 2)),
  ];
}

/** The widest circle a call can ask for. A search without a circle stays without. */
function withinReach(near: StationSearch['near']): StationSearch['near'] {
  return near?.radiusKm === undefined ? near : { ...near, radiusKm: MAX_RADIUS_KM };
}

/** Whether a station has all the words in its name. */
export const isNamed = (stations: Iterable<ClimateStation>, query: string): boolean =>
  havingWords(stations, query).length > 0;
