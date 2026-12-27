/**
 * @fileoverview Rankings of generated tables, followed page by page and held against a plain sort of every row. The fake
 * server sends equal values in another order each time, so that a query ends somewhere else among them.
 * @module tests/integration/national-ranking.int.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NationalRanking, RankingRequest } from '@/services/climate/national-ranking.js';
import { type Answer, useFakeDwd } from '../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  measurementQueries,
  seededRandom,
} from '../helpers/measurement-server.js';
import { CLIMATE, type SeriesRow, type SiteRow, times } from '../helpers/station-server.js';
import { startCall } from '../helpers/test-deadline.js';
import { useFakeClock } from '../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each table is read by a server that has kept nothing. */
let national: typeof import('@/services/climate/national-ranking.js');
let regions: typeof import('@/services/places/regions.js');
const restart = async () => {
  vi.resetModules();
  national = await import('@/services/climate/national-ranking.js');
  regions = await import('@/services/places/regions.js');
};
beforeEach(restart);

const DAY_MS = 86_400_000;
const dayAfter = (first: string, days: number): string =>
  new Date(Date.parse(first) + days * DAY_MS).toISOString().slice(0, 10);

/** Sixty stations, by turns in Baden-Württemberg, in Bavaria, in Saxony and at sea. */
const STATIONS = Array.from({ length: 60 }, (_, index) => ({
  code: String(index + 1),
  state: (['BW', 'BY', 'SN', undefined] as const)[index % 4],
}));
const SPOTS = { BW: ['8.5', '48.5'], BY: ['11.5', '48.5'], SN: ['13.5', '51.0'] } as const;
const SITES: readonly SiteRow[] = STATIONS.map(({ code, state }) => {
  const [longitude, latitude] = state ? SPOTS[state] : ['5.0', '55.5'];
  return [code, `Station ${code}`, '1980-01-01', '2026-12-31', longitude, latitude, '100'];
});
const SERIES: readonly SeriesRow[] = STATIONS.flatMap(({ code }) =>
  ['P1D_RR', 'P1D_T2M_X'].map(
    (property): SeriesRow => [code, property, '1985-01-01T00:00:00', '2026-12-23T00:00:00'],
  ),
);

interface Case {
  readonly limit: number;
  readonly request: Omit<RankingRequest, 'limit' | 'offset' | 'state'>;
  readonly rows: readonly MeasuredRow[];
  readonly stateCode?: 'BW' | 'BY' | 'SN';
}

/** Follows the pages to the last one. */
async function readPages({ limit, request, stateCode }: Case): Promise<NationalRanking[]> {
  const state = stateCode && regions.findState(stateCode);
  const pages: NationalRanking[] = [];
  for (let offset = 0; ; offset += limit) {
    const { deadline } = startCall({ requestMs: 50_000, totalMs: 52_000 });
    const page = await national.rankNationally({ ...request, limit, offset, state }, deadline);
    pages.push(page);
    if (!page.hasMore) return pages;
  }
}

const isFlagged = ({ flag }: { flag?: unknown }): boolean => flag === 5 || flag === 7;

/** Says everything that is wrong with the pages of a list. */
function findFaults({ limit, request, rows, stateCode }: Case, pages: NationalRanking[]): string[] {
  const { order, period, repeatStations } = request;
  const month = period.kind === 'all_time' ? period.month : undefined;
  const isAbove = (a: number, b: number) => (order === 'highest' ? a > b : a < b);
  const states = new Map(STATIONS.map(({ code, state }) => [code, state]));
  const all = rows
    .filter(({ code }) => !stateCode || states.get(code) === stateCode)
    .filter(({ stamp }) => month === undefined || Number(stamp.slice(5, 7)) === month)
    .map(({ code, flag, stamp, value }) => ({ code, flag, stamp, value: Number(value) }));
  /** One entry for each station unless they repeat: the best value it has. */
  const entries = (of: typeof all) => {
    if (repeatStations) return of;
    const best = new Map<string, (typeof all)[number]>();
    for (const row of of) {
      const known = best.get(row.code);
      if (!known || isAbove(row.value, known.value)) best.set(row.code, row);
    }
    return [...best.values()];
  };
  const sound = entries(all.filter((row) => !isFlagged(row)));
  const places = new Map<number, number>();
  const placeOf = (value: number) => {
    const known = places.get(value);
    if (known !== undefined) return known;
    const place = sound.filter((other) => isAbove(other.value, value)).length;
    places.set(value, place);
    return place;
  };
  const faults: string[] = [];

  const listed = pages.flatMap(({ page }) => page);
  const end = pages.at(-1)?.end;
  const keyOf = (code: string, date: string) => (repeatStations ? `${code} ${date}` : code);
  const keys = new Set(listed.map(({ date, stationId }) => keyOf(stationId.slice(4), date)));
  if (keys.size < listed.length) faults.push('an entry is on two pages');
  for (const { code, stamp, value } of sound) {
    const mustBeThere =
      !end || isAbove(value, end.value) || (value === end.value && !end.tiesMissing);
    if (mustBeThere && !keys.has(keyOf(code, stamp))) faults.push(`lacks ${code} with ${value}`);
  }
  const published = new Set(
    all.filter((row) => !isFlagged(row)).map((row) => `${row.code} ${row.stamp} ${row.value}`),
  );
  const bestOf = new Map(sound.map(({ code, value }) => [code, value]));
  for (const { date, rank, stationId, value } of listed) {
    const code = stationId.slice(4);
    if (!published.has(`${code} ${date} ${value}`)) faults.push(`made up ${code} ${date} ${value}`);
    if (!repeatStations && bestOf.get(code) !== value) faults.push(`${code} has a better value`);
    if (rank !== placeOf(value) + 1) faults.push(`rank ${rank} for place ${placeOf(value) + 1}`);
    if (end && isAbove(end.value, value)) faults.push(`${value} lies beyond the end ${end.value}`);
  }

  const doubtful = entries(all.filter(isFlagged)).filter(({ code, value }) => {
    const best = bestOf.get(code);
    return repeatStations || best === undefined || isAbove(value, best);
  });
  pages.forEach((page, index) => {
    const offset = index * limit;
    if (page.hasMore && page.page.length !== limit) faults.push(`page ${index} is not full`);
    if (page.total !== undefined && page.total !== listed.length) {
      faults.push(`total ${page.total} of ${listed.length}`);
    }
    const expected = doubtful
      .filter(({ value }) => !page.end || !isAbove(page.end.value, value))
      .filter(({ value }) => placeOf(value) >= offset && placeOf(value) < offset + limit)
      .map(({ code, value }) => `${code} ${value}`);
    const found = page.doubtful.map(({ stationId, value }) => `${stationId.slice(4)} ${value}`);
    if (expected.toSorted().join() !== found.toSorted().join()) {
      faults.push(`doubtful on page ${index}: ${found.join()} for ${expected.join()}`);
    }
  });
  return faults;
}

/**
 * Values of random stations and days. A few stations have better values than the others, as summits do.
 * @param step difference between two neighbouring values: a large one makes many equal values
 * @param flagged share of the values that DWD objected to
 */
function makeRows(
  random: () => number,
  {
    base,
    days,
    first,
    flagged,
    highest,
    perStation,
    step,
  }: {
    base: number;
    days: number;
    first: string;
    flagged: number;
    highest: boolean;
    perStation: number;
    step: number;
  },
): MeasuredRow[] {
  const direction = highest ? 1 : -1;
  return STATIONS.slice(0, 10 + Math.floor(random() * 51)).flatMap(({ code }, index) => {
    const height = [60, 30][index] ?? 0;
    const chosen = new Set(Array.from({ length: perStation }, () => Math.floor(random() * days)));
    return [...chosen].map((day): MeasuredRow => {
      const spread = Math.round((random() * 40) / step) * step;
      return {
        code,
        flag: random() < flagged ? (random() < 0.5 ? 5 : 7) : 1,
        stamp: dayAfter(first, day),
        value: Math.round((base + direction * (height + spread)) * 10) / 10,
      };
    });
  });
}

/** How a table is made: few equal values and some flags, or many equal values. */
const SHAPES = [
  { flagged: 0.05, step: 0.1 },
  { flagged: 0, step: 1 },
  { flagged: 0, step: 20 },
] as const;
const pick = <T>(random: () => number, list: readonly T[]): T =>
  list[Math.floor(random() * list.length)] as T;

/** The table being read. */
let serving: Answer;
const currentAnswer: Answer = (request) =>
  typeof serving === 'function' ? serving(request) : serving;

/** Reads the list of a table and checks it. Gives what the list was like. */
async function run(testCase: Case, random: () => number, seed: number) {
  await restart();
  const layer = testCase.request.element === 'precipitation' ? 'P1D_RR' : 'P1D_T2M_X';
  serving = measurementAnswer({ [layer]: testCase.rows }, { random, series: SERIES, sites: SITES });
  const before = dwd.sent.length;
  // Answers that one table leaves over serve the next one.
  dwd.answer(CLIMATE, ...times(24, currentAnswer));
  const pages = await readPages(testCase);
  const { limit, request, stateCode } = testCase;
  expect(
    findFaults(testCase, pages),
    `seed ${seed}: ${JSON.stringify({ ...request, limit, stateCode })}`,
  ).toEqual([]);
  const queries = await measurementQueries(dwd.sent.slice(before));
  return {
    cut: pages.some(({ end }) => end !== undefined),
    end: pages.at(-1)?.end,
    pages: pages.length,
    queries: queries.length,
  };
}

describe('a ranking of a range', () => {
  it.each([0, 1, 2, 3])('is the one a plain sort gives, tables %i', async (group) => {
    const seen: Awaited<ReturnType<typeof run>>[] = [];
    for (let seed = group * 12 + 1; seed <= group * 12 + 12; seed++) {
      const random = seededRandom(seed);
      const highest = random() < 0.5;
      const days = 20 + Math.floor(random() * 60);
      const first = '2018-03-01';
      const stateCode = pick(random, [undefined, undefined, 'BW', 'BY', 'SN'] as const);
      seen.push(
        await run(
          {
            limit: pick(random, [1, 3, 10, 25, 100]),
            request: {
              element: 'precipitation',
              order: highest ? 'highest' : 'lowest',
              period: { from: first, kind: 'range', to: dayAfter(first, days - 1) },
              repeatStations: random() < 0.3,
            },
            rows: makeRows(random, {
              ...pick(random, SHAPES),
              base: 100,
              days,
              first,
              highest,
              perStation: days,
            }),
            ...(stateCode && { stateCode }),
          },
          random,
          seed,
        ),
      );
    }
    // Each table has fewer than 5,000 rows, so a repeated-station list can be cut only on an earlier page.
    expect(seen.some(({ cut }) => cut)).toBe(true);
    expect(seen.some(({ queries }) => queries > 1)).toBe(true);
    expect(seen.some(({ pages }) => pages > 1)).toBe(true);
  });

  it('is that also when every query holds equal values alone', async () => {
    const random = seededRandom(7);
    // Sixty stations with 80 dry days each: no answer of 400 rows can show the end of the zeros.
    const dates = Array.from({ length: 80 }, (_, day) => dayAfter('2018-03-01', day));
    const rows = STATIONS.flatMap(({ code }) => dates.map((stamp) => ({ code, stamp, value: 0 })));
    const request = {
      element: 'precipitation',
      order: 'lowest',
      period: { from: '2018-03-01', kind: 'range', to: '2018-05-19' },
    } as const;
    const once = { limit: 25, request: { ...request, repeatStations: false }, rows };
    // Left out one after the other, all sixty are found.
    expect((await run(once, random, 7)).end).toBeUndefined();
    const repeated = { limit: 100, request: { ...request, repeatStations: true }, rows };
    expect(await run(repeated, random, 7)).toMatchObject({
      end: undefined,
      pages: 48,
      queries: 13,
    });
  });
});

describe('a ranking of the whole record', () => {
  const requests = [
    { element: 'precipitation', order: 'highest' },
    { element: 'precipitation', month: 7, order: 'highest' },
    { element: 'precipitation', order: 'highest', stateCode: 'BY' },
    { element: 'temperature_max', order: 'highest' },
    { element: 'temperature_max', month: 1, order: 'highest' },
    { element: 'temperature_max', order: 'lowest' },
    { element: 'temperature_max', month: 2, order: 'lowest', stateCode: 'SN' },
    { element: 'temperature_max', order: 'highest', stateCode: 'BW' },
  ] as const;

  it.each(requests)('is the one a plain sort gives: %j', async (wanted) => {
    const { element, order } = wanted;
    const month = 'month' in wanted ? wanted.month : undefined;
    const stateCode = 'stateCode' in wanted ? wanted.stateCode : undefined;
    const isBounded = month === undefined && stateCode === undefined;
    const isRain = element === 'precipitation';
    // Values on both sides of the bound a query has.
    const base = isRain ? (isBounded ? 145 : 65) : isBounded ? 5 : 0;
    const seen: Awaited<ReturnType<typeof run>>[] = [];
    for (const [index, shape] of SHAPES.entries()) {
      const seed = 1000 + index * 10 + requests.indexOf(wanted);
      const random = seededRandom(seed);
      seen.push(
        await run(
          {
            limit: pick(random, [10, 25, 100]),
            request: {
              element,
              order,
              period: { kind: 'all_time', ...(month !== undefined && { month }) },
              repeatStations: index === 1,
            },
            rows: makeRows(random, {
              ...shape,
              base,
              days: 13_000,
              first: '1990-01-01',
              highest: order === 'highest',
              perStation: 300,
            }),
            ...(stateCode && { stateCode }),
          },
          random,
          seed,
        ),
      );
    }
    expect(seen.every(({ end }) => end !== undefined || !isRain)).toBe(true);
    // One query down to a bound, or one for each decade from 1985 on.
    const queries = isBounded && order === 'highest' ? 1 : 5;
    expect(seen.map((list) => list.queries)).toEqual([queries, queries, queries]);
  });
});
