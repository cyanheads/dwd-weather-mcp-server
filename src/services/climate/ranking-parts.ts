/**
 * @fileoverview The queries a ranking across all stations is put together from. Each is loaded once for everyone who
 * needs it and kept, and says how far down its rows can be trusted to be complete.
 * @module services/climate/ranking-parts
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import {
  freshFor,
  nextClimateUpdate,
  SharedLoad,
  type SharedLoadOptions,
  type SharedValue,
} from '@/services/dwd/shared-load.js';
import {
  allOf,
  anyOf,
  atLeast,
  atMost,
  between,
  fetchRows,
  noneOf,
  oneOf,
  type WfsFilter,
} from '@/services/dwd/wfs.js';
import { firstDay, getInventory, lastDay, type RecordSpan } from '@/services/stations/inventory.js';
import { getStateLookup } from '@/services/stations/state-outlines.js';
import { climateStationId, stationCode } from '@/services/stations/station-ids.js';
import { getClimateStations } from '@/services/stations/station-index.js';
import { findUnplaced } from '@/services/stations/unplaced-stations.js';
import { daysInMonth } from '@/services/time/calendar-date.js';
import { ELEMENT_NAMES, getWfsClimateLayer } from './elements.js';
import { parseQualityCode } from './quality.js';

export const RANK_ORDERS = ['highest', 'lowest'] as const;
export type RankOrder = (typeof RANK_ORDERS)[number];

/** The precision of a date decides which of DWD's layers is ranked. */
export const RANKING_LAYERS = ['day', 'month', 'year'] as const;
export type RankingLayer = (typeof RANKING_LAYERS)[number];

/** One query. The whole description is the key it is kept under. */
const partSchema = z.strictObject({
  /** Only rows with this value or a better one, in the unit DWD stores. */
  bound: z.number().optional(),
  /** The most rows to read, best first. */
  count: z.number().optional(),
  element: z.enum(ELEMENT_NAMES),
  /** First and last day, `YYYY-MM-DD`. */
  from: z.string(),
  to: z.string(),
  layer: z.enum(RANKING_LAYERS),
  /** Only this calendar month, 1 to 12, of every year between the two days. */
  month: z.number().optional(),
  /** Which rows come first. Needed with `bound` and `count`; without it the rows come in no order. */
  order: z.enum(RANK_ORDERS).optional(),
  /** Code of the state whose stations are read. */
  state: z.string().optional(),
  /** `cdc:` ids of stations to leave out. */
  without: z.array(z.string()).optional(),
});
export type RankingPart = Readonly<z.infer<typeof partSchema>>;

/** One value of one station. */
export interface StationValue {
  /** In the form of the layer: `YYYY-MM-DD`, `YYYY-MM` or `YYYY`. */
  readonly date: string;
  readonly flag?: number;
  readonly level?: number;
  readonly stationId: string;
  readonly stationName: string;
  /** In the unit DWD stores, so that values are compared as published. */
  readonly value: number;
}

/** Where a list ends although DWD has more values. */
export interface ListEnd {
  /** Some stations with exactly `value` may be missing. Otherwise all of them are in the list. */
  readonly tiesMissing: boolean;
  /** Every published value better than this one is in the list. In the unit DWD stores. */
  readonly value: number;
}

export interface PartRows {
  /** Absent when every row that matches was read. */
  readonly end?: ListEnd;
  /** Best first when the part has an `order`. Equal values are in order of date and station. */
  readonly rows: readonly StationValue[];
}

/** A value with its place in a ranking. Equal values share a rank, and the next one counts all before it: 1, 2, 2, 4. */
export type Ranked<T> = T & { readonly rank: number };

/** Ranks values that are in order, best first. */
export function addRanks<T extends { readonly value: number }>(sorted: readonly T[]): Ranked<T>[] {
  let rank = 1;
  return sorted.map((row, index) => {
    if (row.value !== sorted[index - 1]?.value) rank = index + 1;
    return { ...row, rank };
  });
}

/** For sorting values, best first. */
export const compareValues: Record<RankOrder, (a: number, b: number) => number> = {
  highest: (a, b) => b - a,
  lowest: (a, b) => a - b,
};

/** Whether value `a` ranks above value `b`. */
export const ranksAbove: Record<RankOrder, (a: number, b: number) => boolean> = {
  highest: (a, b) => a > b,
  lowest: (a, b) => a < b,
};

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

const LIFETIME = {
  freshUntil: (loadedAt, key) => {
    const decade = `${Math.floor(loadedAt.getUTCFullYear() / 10)}0-01-01`;
    return readKey(key).to < decade ? freshFor(WEEK_MS)(loadedAt) : nextClimateUpdate(loadedAt);
  },
  keepOldForMs: WEEK_MS,
  load: (key, deadline) => loadPart(readKey(key), deadline),
  reportRefreshFailure: true,
  source: 'measurements',
} as const satisfies Partial<SharedLoadOptions<PartRows>>;

const MB = 1_000_000;
/** What a row takes in memory at most, its share of DWD's answer included. */
const BYTES_PER_ROW = 500;
const sizeOf = ({ rows }: PartRows): number => rows.length * BYTES_PER_ROW;

/** About a second each, so a caller waits for the newest values. */
const periodParts = new SharedLoad<PartRows>({
  ...LIFETIME,
  maxEntries: 200,
  maxSize: { bytes: 40 * MB, sizeOf },
  refresh: 'wait',
});

/** Up to half a minute each, so a caller gets the old list while the new one loads. */
const recordParts = new SharedLoad<PartRows>({
  ...LIFETIME,
  maxEntries: 500,
  maxSize: { bytes: 60 * MB, sizeOf },
  refresh: 'background',
});

/** Rows of one date or of a range of up to 366 days. */
export const getPeriodPart = (
  part: RankingPart,
  deadline: Deadline,
): Promise<SharedValue<PartRows>> => periodParts.get(JSON.stringify(part), deadline);

/** Rows of the whole record, or of one decade of it. */
export const getRecordPart = (
  part: RankingPart,
  deadline: Deadline,
): Promise<SharedValue<PartRows>> => recordParts.get(JSON.stringify(part), deadline);

function readKey(key: string): RankingPart {
  return partSchema.parse(JSON.parse(key));
}

async function loadPart(part: RankingPart, deadline: Deadline): Promise<PartRows> {
  const { bound, count, element, layer, order, state, without } = part;
  const filters = [inPeriod(part)];
  if (state !== undefined) {
    const stations = await findStationsWithValues(part, state, deadline);
    if (stations.length === 0) return { rows: [] };
    filters.push(oneOf('SDO_CODE', stations.map(stationCode)));
  }
  if (without) filters.push(noneOf('SDO_CODE', without.map(stationCode)));
  if (bound !== undefined) filters.push((order === 'lowest' ? atMost : atLeast)('WERT', bound));

  const { property, sourceUnit } = getWfsClimateLayer(element, layer);
  return fetchRows(
    {
      columns: [
        'SDO_CODE',
        'SDO_NAME',
        'ZEITSTEMPEL',
        'WERT',
        'QUALITAET_BYTE',
        'QUALITAET_NIVEAU',
      ],
      filter: allOf(...filters),
      layer: `CDC:${property}`,
      source: 'measurements',
      unit: sourceUnit,
      ...(count !== undefined && { count }),
      ...(order && { sortBy: [{ column: 'WERT', descending: order === 'highest' }] }),
    },
    (rows) => {
      const values = Array.from(rows, (row) => toStationValue(row, layer));
      checkAnswer(values, part);
      const end = findEnd(values, part);
      values.sort(
        (a, b) =>
          (order ? compareValues[order](a.value, b.value) : 0) ||
          a.date.localeCompare(b.date) ||
          a.stationId.localeCompare(b.stationId),
      );
      return { rows: values, ...(end && { end }) };
    },
    deadline,
  );
}

/** Whether a record reaches into the days of a part. */
const reaches = (span: RecordSpan, { from, to }: Pick<RankingPart, 'from' | 'to'>): boolean =>
  firstDay(span) <= to && lastDay(span) >= from;

/** The stations of a state whose record of the element reaches into the days of a part. */
async function findStationsWithValues(
  part: RankingPart,
  state: string,
  deadline: Deadline,
): Promise<string[]> {
  const [inventory, stations, stateOf] = await Promise.all([
    getInventory(part.element, part.layer, deadline),
    getClimateStations(deadline),
    getStateLookup(deadline),
  ]);
  return [...inventory].flatMap(([id, span]) => {
    const station = stations.get(id);
    const isWanted = station && reaches(span, part) && stateOf(station)?.code === state;
    return isWanted ? [id] : [];
  });
}

/** Ids of the stations with values in the days of a part that DWD gives no location for. */
export async function findUnplacedStations(
  part: RankingPart,
  deadline: Deadline,
): Promise<string[]> {
  const [inventory, stations] = await Promise.all([
    getInventory(part.element, part.layer, deadline),
    getClimateStations(deadline),
  ]);
  return findUnplaced(inventory, stations, (span) => reaches(span, part));
}

/** Whole days, because snow is stamped 06:00 or 07:00 and everything else 00:00. */
const inDays = (from: string, to: string): WfsFilter =>
  between('ZEITSTEMPEL', new Date(`${from}T00:00:00Z`), new Date(`${to}T23:59:59Z`));

function inPeriod({ from, month, to }: RankingPart): WfsFilter {
  if (month === undefined) return inDays(from, to);
  const firstYear = Number(from.slice(0, 4));
  const years = Array.from(
    { length: Number(to.slice(0, 4)) - firstYear + 1 },
    (_, index) => firstYear + index,
  );
  const monthText = String(month).padStart(2, '0');
  return anyOf(
    ...years.map((year) =>
      inDays(`${year}-${monthText}-01`, `${year}-${monthText}-${daysInMonth(year, month)}`),
    ),
  );
}

const STAMP = /^\d{4}-\d{2}-\d{2}T/;
const DATE_LENGTHS: Record<RankingLayer, number> = { day: 10, month: 7, year: 4 };

function toStationValue(
  row: Record<
    'QUALITAET_BYTE' | 'QUALITAET_NIVEAU' | 'SDO_CODE' | 'SDO_NAME' | 'WERT' | 'ZEITSTEMPEL',
    string
  >,
  layer: RankingLayer,
): StationValue {
  const value = row.WERT === '' ? Number.NaN : Number(row.WERT);
  const flag = parseQualityCode(row.QUALITAET_BYTE);
  const level = parseQualityCode(row.QUALITAET_NIVEAU);
  if (!STAMP.test(row.ZEITSTEMPEL) || [value, flag, level].some((number) => Number.isNaN(number))) {
    throw upstreamChanged(`a value of station ${row.SDO_CODE} cannot be read.`);
  }
  return {
    date: row.ZEITSTEMPEL.slice(0, DATE_LENGTHS[layer]),
    ...(flag !== undefined && { flag }),
    ...(level !== undefined && { level }),
    stationId: climateStationId(row.SDO_CODE),
    stationName: row.SDO_NAME,
    value,
  };
}

/** What the list says about completeness holds only if DWD applied the dates, the bound and the order. */
function checkAnswer(
  values: readonly StationValue[],
  { bound, from, month, order, to }: RankingPart,
): void {
  let previous: number | undefined;
  for (const { date, value } of values) {
    const isInPeriod =
      date >= from.slice(0, date.length) &&
      date <= to.slice(0, date.length) &&
      (month === undefined || Number(date.slice(5, 7)) === month);
    if (!isInPeriod) throw upstreamChanged(`a value is dated ${date}, which was not asked for.`);
    if (!order) continue;
    if (previous !== undefined && ranksAbove[order](value, previous)) {
      throw upstreamChanged('the values are not sorted.');
    }
    if (bound !== undefined && ranksAbove[order](bound, value)) {
      throw upstreamChanged(`the value ${value} is beyond the bound ${bound}.`);
    }
    previous = value;
  }
}

/**
 * Where the rows end. A query that returned as many rows as it may was cut somewhere among the rows equal to its last
 * one, so the list is complete down to the value before that. If all rows are equal there is no such value.
 */
function findEnd(
  values: readonly StationValue[],
  { bound, count }: RankingPart,
): ListEnd | undefined {
  const last = values.at(-1)?.value;
  if (count === undefined || last === undefined || values.length < count) {
    return bound === undefined ? undefined : { tiesMissing: false, value: bound };
  }
  const beforeLast = values.findLast(({ value }) => value !== last);
  return beforeLast
    ? { tiesMissing: false, value: beforeLast.value }
    : { tiesMissing: true, value: last };
}
