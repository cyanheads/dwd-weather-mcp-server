/**
 * @fileoverview Ranks the values of all German stations, or of one state: on a date, over a range of days, or in the
 * whole record. DWD can only sort one query at a time and ends it after about 50 seconds, so the whole record is asked
 * for down to a bound or decade by decade, and every list knows how far down it is complete.
 * @module services/climate/national-ranking
 */

import { type Deadline, noteFallback } from '@/services/dwd/deadline.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import type { SharedValue } from '@/services/dwd/shared-load.js';
import type { GermanState } from '@/services/places/regions.js';
import {
  getInventory,
  type Inventory,
  isReporting,
  type RecordSpan,
} from '@/services/stations/inventory.js';
import { getStateLookup } from '@/services/stations/state-outlines.js';
import { getClimateStations } from '@/services/stations/station-index.js';
import type { ElementName } from './elements.js';
import { isProvisionalDayOver, type ProvisionalElement, STEPS_PER_DAY } from './provisional.js';
import { getProvisionalDay } from './provisional-ranking.js';
import { isObjectedTo } from './quality.js';
import {
  addRanks,
  compareValues,
  findUnplacedStations,
  getPeriodPart,
  getRecordPart,
  type ListEnd,
  type PartRows,
  type Ranked,
  type RankingLayer,
  type RankingPart,
  type RankOrder,
  ranksAbove,
  type StationValue,
} from './ranking-parts.js';
import { stepText } from './time-steps.js';

/** What is ranked. Days are `YYYY-MM-DD`, both included. */
export type RankingPeriod =
  /** One day, month or year, given by its first and last day. */
  | {
      readonly from: string;
      readonly kind: 'date';
      readonly layer: RankingLayer;
      readonly to: string;
    }
  /** Daily values of up to 366 days. */
  | { readonly from: string; readonly kind: 'range'; readonly to: string }
  /** Daily values of the whole record, or of one calendar month, 1 to 12, of every year. */
  | { readonly kind: 'all_time'; readonly month?: number };

export interface RankingRequest {
  readonly element: ElementName;
  readonly limit: number;
  readonly offset: number;
  readonly order: RankOrder;
  readonly period: RankingPeriod;
  /** A row for each station and date. Otherwise each station has one row, with its best value. */
  readonly repeatStations: boolean;
  readonly state?: GermanState | undefined;
}

export type RankedValue = Ranked<StationValue> & {
  /** Missing 10-minute values relative to `provisional.asOf` (or 144 once the day is over). Positive only. */
  readonly missing?: number;
};

/** Metadata attached when an unpublished day is ranked from unchecked 10-minute values. */
export interface ProvisionalMeta {
  /** End of the newest 10-minute value included across active reporting stations, ISO 8601 in UTC. */
  readonly asOf: string;
  /** True once the last 10-minute step of the climate day has ended at request time. */
  readonly isDayOver: boolean;
}

/** A value that is not ranked, because of its flag. */
export type DoubtfulValue = StationValue & { readonly flag: number };

export interface NationalRanking {
  /** When the oldest part of the list was read from DWD. */
  readonly computedAt: Date;
  /** Values DWD objected to that would rank on this page, best first. */
  readonly doubtful: readonly DoubtfulValue[];
  /** Where the list ends although DWD has more values. Absent when all were read. */
  readonly end?: ListEnd;
  readonly hasMore: boolean;
  /** DWD failed before the page was full. The same request goes further when it is repeated. */
  readonly isCutShort?: boolean;
  readonly page: readonly RankedValue[];
  /** Present when an unpublished day was ranked from unchecked 10-minute values. */
  readonly provisional?: ProvisionalMeta;
  /** Stations with a value. For a date only. */
  readonly stationsReporting?: number;
  /** Rows on all pages. Absent when a later page would read further, or when ties at the end are missing. */
  readonly total?: number;
  /** Ids of stations left out of the list of a state, because DWD does not say where they are. */
  readonly unplaced?: readonly string[];
}

export interface ProvisionalRankingRequest {
  readonly date: string;
  readonly element: ProvisionalElement;
  /** Daily inventory used to restrict the ranking to currently reporting daily stations. */
  readonly inventory: Inventory;
  readonly limit: number;
  readonly now: Date;
  readonly offset: number;
  readonly order: RankOrder;
  readonly repeatStations: boolean;
  readonly state?: GermanState | undefined;
}

interface RecordPlan {
  /** One query for all months and states. Without it the record is always read by decade. */
  readonly bounded?: {
    readonly bound: number;
    /** A second query that goes further down by leaving out the stations that fill the first one. */
    readonly further?: { readonly bound: number; readonly without: readonly string[] };
  };
  readonly byDecade: { readonly bound?: number; readonly count: number };
}

const BY_DECADE: RecordPlan = { byDecade: { count: 300 } };

/**
 * The rankings of the whole record that DWD can answer in time. Bounds are in the unit DWD stores: °C, mm, m/s, cm.
 * A higher `count` or a looser bound makes a query slower. `docs/design.md` has the times.
 */
const RECORD_PLANS: Partial<Record<ElementName, Partial<Record<RankOrder, RecordPlan>>>> = {
  precipitation: { highest: { bounded: { bound: 180 }, byDecade: { bound: 80, count: 300 } } },
  snow_depth: {
    highest: {
      bounded: {
        bound: 350,
        // Zugspitze and Wendelstein: the first query has their best values, and the Zugspitze would fill this one.
        further: { bound: 250, without: ['cdc:5792', 'cdc:5467'] },
      },
      byDecade: { bound: 100, count: 1000 },
    },
  },
  temperature: { highest: BY_DECADE, lowest: BY_DECADE },
  temperature_max: { highest: { ...BY_DECADE, bounded: { bound: 39.5 } }, lowest: BY_DECADE },
  temperature_min: { highest: BY_DECADE, lowest: { ...BY_DECADE, bounded: { bound: -31 } } },
  wind_gust_max: { highest: { bounded: { bound: 45 }, byDecade: { count: 1000 } } },
};

/** Whether the whole record can be ranked for an element in this order. */
export function hasRecordRanking(element: ElementName, order: RankOrder): boolean {
  return RECORD_PLANS[element]?.[order] !== undefined;
}

/** DWD's oldest series begins in this year. */
const FIRST_YEAR = 1719;
/** Few stations are older, so everything before is one query. */
const FIRST_DECADE = 1880;

/** The first and last date any station has a value for. */
export function spanOfAll(spans: Iterable<RecordSpan>): RecordSpan | undefined {
  let all: RecordSpan | undefined;
  for (const { first, last } of spans) {
    all = {
      first: all && all.first < first ? all.first : first,
      last: all && all.last > last ? all.last : last,
    };
  }
  return all;
}

const RANGE_COUNT = 400;
const MAX_RANGE_COUNT = 5000;
/** The most times a range is asked again without the stations already found. */
const MOST_FURTHER_QUERIES = 8;

/**
 * Ranks active daily stations on an unpublished day from unchecked 10-minute WFS values. Keeps only stations still
 * reporting in the daily inventory, computes nationwide `as_of`, and recomputes `is_day_over` and `missing` from `now`.
 */
export async function rankProvisional(
  request: ProvisionalRankingRequest,
  deadline: Deadline,
): Promise<NationalRanking> {
  const { date, element, inventory, now, state } = request;
  // Required provisional fetch goes first so optional or secondary metadata cannot claim both host slots.
  const [loaded, stations, stateOf] = await Promise.all([
    getProvisionalDay(element, date, deadline),
    state && getClimateStations(deadline),
    state && getStateLookup(deadline),
  ]);
  const { period, stations: aggregated } = loaded.value;
  const active = aggregated.filter(({ stationId }) => {
    const span = inventory.get(stationId);
    return span !== undefined && isReporting(span, 'day', now);
  });
  if (active.length === 0) {
    return {
      computedAt: loaded.loadedAt,
      doubtful: [],
      hasMore: false,
      page: [],
      stationsReporting: 0,
      total: 0,
    };
  }
  let asOfStep = -1;
  for (const station of active) {
    if (station.lastStep > asOfStep) asOfStep = station.lastStep;
  }
  const isDayOver = isProvisionalDayOver(period, now);
  const expected = isDayOver ? STEPS_PER_DAY : asOfStep - period.from + 1;
  const inScope = active.filter(({ stationId }) => {
    const station = stations?.get(stationId);
    return !state || (station && stateOf?.(station) === state);
  });
  const rows: (StationValue & { readonly missing?: number })[] = inScope.map(
    ({ stationId, stationName, usableCount, value }) => {
      const missing = expected - usableCount;
      return {
        date,
        ...(missing > 0 && { missing }),
        stationId,
        stationName,
        value,
      };
    },
  );
  return {
    ...(stations && {
      unplaced: active
        .filter(({ stationId }) => !stations.has(stationId))
        .map(({ stationId }) => stationId),
    }),
    ...toPage(toList(rows, request), request),
    computedAt: loaded.loadedAt,
    provisional: { asOf: stepText(asOfStep, '10min'), isDayOver },
    stationsReporting: rows.length,
  };
}

/**
 * Ranks the stations and gives one page of the list.
 * @throws McpError as the client does. When the time runs out, the parts already read are kept for the next call.
 */
export function rankNationally(
  request: RankingRequest,
  deadline: Deadline,
): Promise<NationalRanking> {
  switch (request.period.kind) {
    case 'date':
      return rankDate(request, request.period, deadline);
    case 'range':
      return rankRange(request, request.period, deadline);
    case 'all_time':
      return rankRecord(request, request.period.month, deadline);
  }
}

async function rankDate(
  request: RankingRequest,
  { from, layer, to }: Extract<RankingPeriod, { kind: 'date' }>,
  deadline: Deadline,
): Promise<NationalRanking> {
  const { element, state } = request;
  const [part, stations, stateOf] = await Promise.all([
    getPeriodPart({ element, from, layer, to }, deadline),
    state && getClimateStations(deadline),
    state && getStateLookup(deadline),
  ]);
  const { rows } = part.value;
  const values = rows.filter(({ stationId }) => {
    const station = stations?.get(stationId);
    return !state || (station && stateOf?.(station) === state);
  });
  const reporting = new Set(rows.map(({ stationId }) => stationId));
  return {
    ...(stations && { unplaced: [...reporting].filter((id) => !stations.has(id)) }),
    ...toPage(toList(values, request), request),
    computedAt: part.loadedAt,
    stationsReporting: new Set(values.map(({ stationId }) => stationId)).size,
  };
}

/**
 * One station can fill a sorted query with its days, so the query is repeated without the stations already found until
 * the page is full. Each station found has its best value, and all others lie beyond the last row read.
 */
async function rankRange(
  request: RankingRequest,
  { from, to }: Extract<RankingPeriod, { kind: 'range' }>,
  deadline: Deadline,
): Promise<NationalRanking> {
  const { element, limit, offset, order, repeatStations, state } = request;
  const count = repeatStations
    ? Math.min(MAX_RANGE_COUNT, (Math.floor((offset + limit) / RANGE_COUNT) + 1) * RANGE_COUNT)
    : RANGE_COUNT;
  const query: RankingPart = {
    count,
    element,
    from,
    layer: 'day',
    order,
    to,
    ...(state && { state: state.code }),
  };
  if (repeatStations) {
    // A wider query replaces the first answer entirely, including its cache history.
    const first: Deadline = { ...deadline, fallbacks: new Map() };
    let part = await getPeriodPart(query, first);
    let list = toList(part.value.rows, request, part.value.end);
    let canExtend = count < MAX_RANGE_COUNT && list.end !== undefined;
    // A partial tie can change order when read again. Resolve it before serving even the first page.
    if (canExtend && (list.end?.tiesMissing || list.ranked.length < offset + limit)) {
      part = await getPeriodPart({ ...query, count: MAX_RANGE_COUNT }, deadline);
      list = toList(part.value.rows, request, part.value.end);
      canExtend = false;
    } else {
      for (const [source, readAt] of first.fallbacks) noteFallback(deadline, source, readAt);
    }
    const unplaced = state && (await ifReadable(findUnplacedStations(query, deadline)));
    return {
      ...toPage(list, request, canExtend),
      ...(unplaced && { unplaced }),
      computedAt: part.loadedAt,
    };
  }
  let part = await getPeriodPart(query, deadline);
  let computedAt = part.loadedAt;
  const rows = [...part.value.rows];
  let { end } = part.value;
  let list = toList(rows, request, end);
  let queriesLeft = MOST_FURTHER_QUERIES;
  let hasFailed = false;

  while (list.end && queriesLeft > 0 && list.ranked.length <= offset + limit) {
    if (stationsRanked(part.value.rows).length === 0) {
      // Nothing new to leave out: the same query would come again.
      queriesLeft = 0;
      break;
    }
    const without = stationsRanked(rows);
    const next = await ifReadable(getPeriodPart({ ...query, without }, deadline));
    if (!next) {
      hasFailed = true;
      break;
    }
    queriesLeft--;
    part = next;
    computedAt = earlier(computedAt, part.loadedAt);
    rows.push(...part.value.rows);
    end = lowerEnd(end, part.value.end, order);
    list = toList(rows, request, end);
  }
  const { total, ...page } = toPage(list, request);
  const goesFurtherLater = list.end !== undefined && queriesLeft > 0;
  const isFull = list.ranked.length >= offset + limit;
  const unplaced = state && (await ifReadable(findUnplacedStations(query, deadline)));
  return {
    ...page,
    // The failed query was to tell what comes after a page that is full.
    ...(hasFailed && isFull && { hasMore: true }),
    ...(unplaced && { unplaced }),
    computedAt,
    isCutShort: hasFailed && !isFull,
    ...(!goesFurtherLater && total !== undefined && { total }),
  };
}

/**
 * The end after a further query. What the ones before it reached stays, even when values that DWD objected to, which
 * come back with every query, leave this one with an end farther up.
 */
function lowerEnd(
  reached: ListEnd | undefined,
  next: ListEnd | undefined,
  order: RankOrder,
): ListEnd | undefined {
  if (!reached || !next) return;
  if (reached.value === next.value) return reached.tiesMissing ? next : reached;
  return ranksAbove[order](reached.value, next.value) ? next : reached;
}

const stationsRanked = (rows: readonly StationValue[]): string[] => [
  ...new Set(rows.filter((row) => !isObjectedTo(row)).map(({ stationId }) => stationId)),
];

async function rankRecord(
  request: RankingRequest,
  month: number | undefined,
  deadline: Deadline,
): Promise<NationalRanking> {
  const { element, order, repeatStations, state } = request;
  const plan = RECORD_PLANS[element]?.[order];
  if (!plan) throw new Error(`The whole record cannot be ranked for ${order} ${element}.`);

  const bounded = month === undefined && !state ? plan.bounded : undefined;
  const further = repeatStations ? undefined : bounded?.further;
  const parts = await loadInPairs(
    bounded
      ? planBounded(request, bounded.bound, further)
      : planDecades(request, plan.byDecade, month, await findFirstYear(element, deadline)),
    deadline,
  );
  const rows = parts.flatMap(({ value }) => value.rows);
  const end = further
    ? { tiesMissing: false, value: further.bound }
    : strictestEnd(
        parts.map(({ value }) => value.end),
        order,
      );
  const whole = { element, from: `${FIRST_YEAR}-01-01`, layer: 'day', to: today() } as const;
  const unplaced = state && (await ifReadable(findUnplacedStations(whole, deadline)));
  return {
    ...toPage(toList(rows, request, end), request),
    ...(unplaced && { unplaced }),
    computedAt: parts.map(({ loadedAt }) => loadedAt).reduce(earlier),
  };
}

/** A calendar month has a date range for each year, and DWD takes long over ranges before the first value. */
async function findFirstYear(element: ElementName, deadline: Deadline): Promise<number> {
  const inventory = await ifReadable(getInventory(element, 'day', deadline));
  const span = inventory && spanOfAll(inventory.values());
  return span ? Number(span.first.slice(0, 4)) : FIRST_YEAR;
}

const thisYear = (): number => new Date().getUTCFullYear();
const today = (): string => new Date().toISOString().slice(0, 10);

function planBounded(
  { element, order }: RankingRequest,
  bound: number,
  further: { readonly bound: number; readonly without: readonly string[] } | undefined,
): RankingPart[] {
  const from = `${FIRST_YEAR}-01-01`;
  const part = { element, from, layer: 'day', order, to: `${thisYear()}-12-31` } as const;
  return [
    { ...part, bound },
    ...(further ? [{ ...part, bound: further.bound, without: [...further.without] }] : []),
  ];
}

function planDecades(
  { element, order, state }: RankingRequest,
  limits: RecordPlan['byDecade'],
  month: number | undefined,
  firstYear: number,
): RankingPart[] {
  const starts = [firstYear];
  for (let year = FIRST_DECADE; year <= thisYear(); year += 10) {
    if (year > firstYear) starts.push(year);
  }
  return starts.map((start, index) => ({
    ...limits,
    element,
    from: `${start}-01-01`,
    layer: 'day',
    order,
    to: `${(starts[index + 1] ?? start + 10) - 1}-12-31`,
    ...(month !== undefined && { month }),
    ...(state && { state: state.code }),
  }));
}

/** DWD takes two requests at a time. The time of a load starts with it, so the others are not begun before their turn. */
async function loadInPairs(
  parts: readonly RankingPart[],
  deadline: Deadline,
): Promise<SharedValue<PartRows>[]> {
  const loaded: SharedValue<PartRows>[] = [];
  const queue = parts.entries();
  let hasFailed = false;
  const work = async () => {
    for (const [index, part] of queue) {
      try {
        loaded[index] = await getRecordPart(part, deadline);
      } catch (error) {
        hasFailed = true;
        throw error;
      }
      if (hasFailed) return;
    }
  };
  await Promise.all([work(), work()]);
  return loaded;
}

const earlier = (a: Date, b: Date): Date => (a < b ? a : b);

/** Everything down to the strictest end is in every part, so it is in the whole list. */
function strictestEnd(
  ends: readonly (ListEnd | undefined)[],
  order: RankOrder,
): ListEnd | undefined {
  return ends.reduce((strictest, end) => {
    if (!strictest || !end) return strictest ?? end;
    if (end.value === strictest.value) return end.tiesMissing ? end : strictest;
    return ranksAbove[order](end.value, strictest.value) ? end : strictest;
  }, undefined);
}

interface RankedList<Row extends StationValue = StationValue> {
  readonly doubtful: readonly DoubtfulValue[];
  readonly end?: ListEnd;
  readonly ranked: readonly Ranked<Row>[];
}

/**
 * Puts rows in order, cuts them off at the end of the list, and sets the doubtful ones apart. Equal values stay in the
 * order they came in, so rows read for a later page never move the ones on an earlier page.
 */
function toList<Row extends StationValue>(
  rows: readonly Row[],
  { order, repeatStations }: Pick<RankingRequest, 'order' | 'repeatStations'>,
  end?: ListEnd,
): RankedList<Row> {
  const isAbove = ranksAbove[order];
  const sorted = rows
    .filter(({ value }) => !end || !isAbove(end.value, value))
    .sort((a, b) => compareValues[order](a.value, b.value));
  const sound = sorted.filter((row) => !isObjectedTo(row));
  const doubtful = sorted.filter(isObjectedTo);
  if (repeatStations) return { doubtful, ranked: addRanks(sound), ...(end && { end }) };

  const best = bestOfEach(sound);
  return {
    // A doubtful value takes a station's place in the list only when it is better than the one ranked.
    doubtful: [...bestOfEach(doubtful).values()].filter(({ stationId, value }) => {
      const ranked = best.get(stationId);
      return !ranked || isAbove(value, ranked.value);
    }),
    ranked: addRanks([...best.values()]),
    ...(end && { end }),
  };
}

/** The first row of each station. */
function bestOfEach<Row extends StationValue>(sorted: readonly Row[]): Map<string, Row> {
  const best = new Map<string, Row>();
  for (const row of sorted) if (!best.has(row.stationId)) best.set(row.stationId, row);
  return best;
}

function toPage<Row extends StationValue>(
  { doubtful, end, ranked }: RankedList<Row>,
  { limit, offset, order }: Pick<RankingRequest, 'limit' | 'offset' | 'order'>,
  canExtend = false,
): Pick<NationalRanking, 'doubtful' | 'end' | 'hasMore' | 'total'> & {
  readonly page: readonly Ranked<Row>[];
} {
  const isAbove = ranksAbove[order];
  const hasMore = canExtend || offset + limit < ranked.length;
  // A doubtful value belongs here when every preceding row beats it and it at least ties the last row.
  const before = ranked[offset - 1];
  const last = ranked[offset + limit - 1];
  return {
    doubtful: doubtful.filter(
      ({ value }) =>
        (offset === 0 || (before && isAbove(before.value, value))) &&
        (!hasMore || (last && !isAbove(last.value, value))),
    ),
    ...(end && { end }),
    hasMore,
    page: ranked.slice(offset, offset + limit),
    ...(!canExtend && !end?.tiesMissing && { total: ranked.length }),
  };
}
