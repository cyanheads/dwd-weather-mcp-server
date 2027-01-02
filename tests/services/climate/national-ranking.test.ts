/**
 * @fileoverview Rankings across all stations: ranks and pages, values DWD objected to, how a range is asked until its
 * page is full, which queries the whole record is put together from, and what is left when DWD fails or time runs out.
 * @module tests/services/climate/national-ranking.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ELEMENT_NAMES } from '@/services/climate/elements.js';
import type {
  NationalRanking,
  RankingPeriod,
  RankingRequest,
} from '@/services/climate/national-ranking.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  measurementQueries,
  parametersOf,
} from '../../helpers/measurement-server.js';
import { CLIMATE, listAsked, SERIES, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let national: typeof import('@/services/climate/national-ranking.js');
let regions: typeof import('@/services/places/regions.js');
beforeEach(async () => {
  vi.resetModules();
  national = await import('@/services/climate/national-ranking.js');
  regions = await import('@/services/places/regions.js');
});

/** The time `dwd_rank_stations` has. */
const LIMITS = { requestMs: 50_000, totalMs: 52_000 };
const A_DAY: RankingPeriod = {
  from: '2019-07-25',
  kind: 'date',
  layer: 'day',
  to: '2019-07-25',
};
const ALL_TIME: RankingPeriod = { kind: 'all_time' };

const rank = (request: Partial<RankingRequest>, call = startCall(LIMITS)) =>
  national.rankNationally(
    {
      element: 'temperature_max',
      limit: 10,
      offset: 0,
      order: 'highest',
      period: A_DAY,
      repeatStations: false,
      ...request,
    },
    call.deadline,
  );

/** Answers for as many requests as a test may send. */
const serve = (measurements: Measurements, count = 40): void =>
  dwd.answer(CLIMATE, ...times(count, measurementAnswer(measurements)));

/** An answer that takes its time. */
const slowly =
  (ms: number, answer: Answer) =>
  async (request: Request): Promise<Response> => {
    const response = typeof answer === 'function' ? await answer(request) : answer;
    const wait = delayed(ms, response);
    return typeof wait === 'function' ? wait(request) : wait;
  };

const row = (
  code: number | string,
  value: number,
  stamp = '2019-07-25',
  flag = 3,
): MeasuredRow => ({ code: String(code), flag, stamp, value });

const addDays = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);

const ranksOf = ({ page }: NationalRanking) => page.map(({ rank }) => rank);
const stationsOf = ({ page }: NationalRanking) => page.map(({ stationId }) => stationId.slice(4));
const linesOf = ({ page }: NationalRanking) =>
  page.map(({ rank, stationId, value }) => `${rank}. ${stationId.slice(4)} ${value}`);
const doubtfulOf = ({ doubtful }: NationalRanking) =>
  doubtful.map(({ stationId, value }) => `${stationId.slice(4)} ${value}`);

/** Follows the pages to the end of the list. */
async function readAll(request: Partial<RankingRequest>, limit: number) {
  const pages: NationalRanking[] = [];
  for (let offset = 0; ; offset += limit) {
    const page = await rank({ ...request, limit, offset });
    pages.push(page);
    if (!page.hasMore) return pages;
  }
}

/** Values of 25 July 2019 as served on 24 December 2026, two pairs of equal ones among them. */
const HOT_DAY = [
  row(13670, 41.2),
  row(5064, 41.2),
  row(2968, 41.1),
  row(2629, 40.9),
  row(603, 40.9),
  row(1078, 40.7),
  row(1327, 40.6),
];

describe('ranks', () => {
  it.each([
    ['as listed', HOT_DAY],
    ['the other way round', HOT_DAY.toReversed()],
  ])('are shared by equal values and count all before them, with rows %s', async (_, rows) => {
    serve({ P1D_T2M_X: rows });
    const sorted = [41.2, 41.2, 41.1, 40.9, 40.9, 40.7, 40.6];
    const highest = await rank({});
    expect(highest.page.map(({ value }) => value)).toEqual(sorted);
    expect(ranksOf(highest)).toEqual([1, 1, 3, 4, 4, 6, 7]);
    const lowest = await rank({ order: 'lowest' });
    expect(lowest.page.map(({ value }) => value)).toEqual(sorted.toReversed());
    expect(ranksOf(lowest)).toEqual([1, 2, 3, 3, 5, 6, 6]);
  });

  it('go on from page to page, also where equal values are parted', async () => {
    serve({ P1D_T2M_X: HOT_DAY });
    const whole = await rank({});
    const pages = await readAll({}, 1);
    expect(pages).toHaveLength(7);
    expect(pages.flatMap(({ page }) => page)).toEqual(whole.page);
    expect(await measurementQueries(dwd.sent)).toHaveLength(1);
  });

  it('are none past the end, and the number of rows is still known', async () => {
    serve({ P1D_T2M_X: HOT_DAY });
    const past = await rank({ offset: 7 });
    expect(past).toMatchObject({ hasMore: false, page: [], total: 7 });
    expect(await rank({ limit: 7 })).toMatchObject({ hasMore: false, total: 7 });
    expect(await rank({ limit: 6 })).toMatchObject({ hasMore: true, total: 7 });
  });
});

describe('a date', () => {
  it('counts the stations with a value and has no end, because all values were read', async () => {
    serve({ P1D_T2M_X: [...HOT_DAY, row(1443, 60, '2019-07-25', 5)] });
    const result = await rank({});
    expect(result.stationsReporting).toBe(8);
    expect(result.end).toBeUndefined();
    expect(result.computedAt).toEqual(new Date('2026-12-24T09:00:00Z'));
  });

  it('has only the stations of a state when one is named', async () => {
    const codes = ['1443', '1346', '1550', '2115', '10803', '6288'];
    serve({ P1D_T2M_X: codes.map((code, index) => row(code, 30 - index)) });
    const result = await rank({ state: regions.findState('BW') });
    expect(linesOf(result)).toEqual(['1. 1443 30', '2. 1346 29', '3. 10803 26']);
    expect(result).toMatchObject({ stationsReporting: 3, total: 3 });
  });

  it('is empty when DWD has nothing for it', async () => {
    serve({ P1D_T2M_X: [] });
    expect(await rank({})).toEqual({
      computedAt: new Date('2026-12-24T09:00:00Z'),
      doubtful: [],
      hasMore: false,
      page: [],
      stationsReporting: 0,
      total: 0,
    });
  });
});

describe('a value DWD objected to', () => {
  it('has flag 5 or 7, and one with any other flag is ranked', async () => {
    const flags = [0, 1, 2, 3, 4, 5, 6, 7, 9];
    serve({ P1D_T2M_X: flags.map((flag) => row(100 + flag, 40 - flag, '2019-07-25', flag)) });
    const result = await rank({});
    expect(stationsOf(result)).toEqual(['100', '101', '102', '103', '104', '106', '109']);
    expect(ranksOf(result)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(doubtfulOf(result)).toEqual(['105 35', '107 33']);
  });

  it('is on the page where it would rank, and on no other', async () => {
    serve({
      P1D_T2M_X: [
        row(1, 41, '2019-07-25', 7),
        row(2, 40),
        row(3, 39.5, '2019-07-25', 5),
        row(4, 39),
        row(5, 38.5, '2019-07-25', 5),
        row(6, 38),
        // Equal to the last value of the second page, so it would share that rank.
        row(7, 37, '2019-07-25', 7),
        row(8, 37),
        row(9, 36.5, '2019-07-25', 5),
        row(10, 36),
      ],
    });
    const pages = await readAll({}, 2);
    expect(pages.map(stationsOf)).toEqual([['2', '4'], ['6', '8'], ['10']]);
    expect(pages.map(doubtfulOf)).toEqual([['1 41', '3 39.5'], ['5 38.5', '7 37'], ['9 36.5']]);
  });

  it('is on the last page when it is worse than all that are ranked', async () => {
    serve({ P1D_T2M_X: [row(1, 40), row(2, 39), row(3, 38), row(4, 20, '2019-07-25', 5)] });
    const pages = await readAll({}, 2);
    expect(pages.map(doubtfulOf)).toEqual([[], ['4 20']]);
  });

  it('is on the last page also when that page is full', async () => {
    // It would have rank 5, the last page ends with rank 4, and no page follows: the value is on none.
    serve({
      P1D_T2M_X: [row(1, 40), row(2, 39), row(3, 38), row(4, 37), row(5, 20, '2019-07-25', 5)],
    });
    const pages = await readAll({}, 2);
    expect(pages.flatMap(doubtfulOf)).toEqual(['5 20']);
  });

  it('is all there is when every value has such a flag', async () => {
    serve({ P1D_T2M_X: [row(1, 40, '2019-07-25', 5), row(2, 39, '2019-07-25', 7)] });
    const result = await rank({});
    expect(result).toMatchObject({ page: [], stationsReporting: 2, total: 0 });
    expect(doubtfulOf(result)).toEqual(['1 40', '2 39']);
  });

  const TWO_DAYS: RankingPeriod = { from: '2019-07-24', kind: 'range', to: '2019-07-26' };
  const FREIBURG = [
    row(1443, 42, '2019-07-24', 5),
    row(1443, 41, '2019-07-25', 7),
    row(1443, 38, '2019-07-26'),
    row(1443, 37, '2019-07-25'),
    row(1443, 36, '2019-07-24', 5),
  ];

  it('leaves its station ranked with the next one, and is listed once beside it', async () => {
    serve({ P1D_T2M_X: [...FREIBURG, row(1346, 30, '2019-07-25')] });
    const result = await rank({ period: TWO_DAYS });
    expect(linesOf(result)).toEqual(['1. 1443 38', '2. 1346 30']);
    // The one of 36 °C would not have changed the place of the station.
    expect(doubtfulOf(result)).toEqual(['1443 42']);
  });

  it('is not listed when its station ranks higher without it, or as high', async () => {
    serve({
      P1D_T2M_X: [
        row(1443, 38, '2019-07-25'),
        row(1443, 37, '2019-07-24', 5),
        row(1346, 30, '2019-07-25'),
        row(1346, 30, '2019-07-26', 7),
      ],
    });
    const result = await rank({ period: TWO_DAYS });
    expect(linesOf(result)).toEqual(['1. 1443 38', '2. 1346 30']);
    expect(doubtfulOf(result)).toEqual([]);
  });

  it('is listed each time when stations may repeat', async () => {
    serve({ P1D_T2M_X: [...FREIBURG, row(1346, 30, '2019-07-25')] });
    const result = await rank({ period: TWO_DAYS, repeatStations: true });
    expect(linesOf(result)).toEqual(['1. 1443 38', '2. 1443 37', '3. 1346 30']);
    expect(doubtfulOf(result)).toEqual(['1443 42', '1443 41', '1443 36']);
  });
});

describe('a range', () => {
  const YEAR: RankingPeriod = { from: '2020-01-01', kind: 'range', to: '2020-12-31' };
  /** Every day of 2020 at each station, and every value of a station better than all of the next one. */
  const steps = (stations: number): MeasuredRow[] =>
    Array.from({ length: stations }, (_, station) =>
      Array.from({ length: 366 }, (_, index) =>
        row(station + 1, 100 * (stations - station) - index / 10, addDays('2020-01-01', index)),
      ),
    ).flat();

  it('is asked again without the stations that fill the first answer', async () => {
    serve({ P1D_RR: steps(6) });
    const result = await rank({ element: 'precipitation', period: YEAR });
    expect(linesOf(result)).toEqual([
      '1. 1 600',
      '2. 2 500',
      '3. 3 400',
      '4. 4 300',
      '5. 5 200',
      '6. 6 100',
    ]);
    expect(result.page.every(({ date }) => date === '2020-01-01')).toBe(true);
    expect(result).toMatchObject({ hasMore: false, isCutShort: false, total: 6 });
    expect(result.end).toBeUndefined();

    const queries = await measurementQueries(dwd.sent);
    expect(queries.map(({ count, sortBy }) => [count, sortBy])).toEqual(
      Array(4).fill(['400', 'WERT D']),
    );
    const leftOut = queries.map(({ filter }) => /NOT \(SDO_CODE IN \((.*?)\)\)/.exec(filter)?.[1]);
    expect(leftOut).toEqual([undefined, "'1','2'", "'1','2','3','4'", "'1','2','3','4','5','6'"]);
  });

  it('is asked at most eight times more, and then says where the list ends', async () => {
    serve({ P1D_RR: steps(20) });
    const result = await rank({ element: 'precipitation', limit: 100, period: YEAR });
    // Each answer of 400 rows holds one whole station and 34 days of the next.
    expect(await measurementQueries(dwd.sent)).toHaveLength(9);
    expect(stationsOf(result)).toEqual(Array.from({ length: 18 }, (_, index) => String(index + 1)));
    // The best value of the 18th is 300, and its 33rd is the last before the end.
    expect(result.end).toEqual({ tiesMissing: false, value: 296.8 });
    expect(result).toMatchObject({ hasMore: false, isCutShort: false, total: 18 });
  });

  it('is asked once when the page is full, and does not say how many rows there are', async () => {
    serve({ P1D_RR: steps(6) });
    const first = await rank({ element: 'precipitation', limit: 1, period: YEAR });
    expect(stationsOf(first)).toEqual(['1']);
    expect(first).toMatchObject({ end: { tiesMissing: false, value: 496.8 }, hasMore: true });
    expect(first).not.toHaveProperty('total');
    expect(await measurementQueries(dwd.sent)).toHaveLength(1);
  });

  it('gives each station on exactly one page', async () => {
    serve({ P1D_RR: steps(6) });
    const pages = await readAll({ element: 'precipitation', period: YEAR }, 1);
    expect(pages.map(linesOf)).toEqual([
      ['1. 1 600'],
      ['2. 2 500'],
      ['3. 3 400'],
      ['4. 4 300'],
      ['5. 5 200'],
      ['6. 6 100'],
    ]);
    expect(await measurementQueries(dwd.sent)).toHaveLength(4);
  });

  const repeated = { element: 'precipitation', period: YEAR, repeatStations: true } as const;

  it('reads just the first block for a small page with repeated stations', async () => {
    serve({ P1D_RR: steps(6) });
    const result = await rank(repeated);
    expect(result.page).toHaveLength(10);
    expect(result.hasMore).toBe(true);
    expect(await measurementQueries(dwd.sent)).toMatchObject([{ count: '400' }]);
  });

  it('is asked once when stations may repeat, and one summit fills the list', async () => {
    serve({ P1D_RR: steps(6) });
    const result = await rank({
      element: 'precipitation',
      limit: 100,
      offset: 300,
      period: YEAR,
      repeatStations: true,
    });
    expect(result.page.slice(0, 66).every(({ stationId }) => stationId === 'cdc:1')).toBe(true);
    expect(linesOf(result).slice(65, 68)).toEqual(['366. 1 563.5', '367. 2 500', '368. 2 499.9']);
    expect(result).toMatchObject({
      end: { tiesMissing: false, value: 393.4 },
      hasMore: true,
    });
    expect(result.page).toHaveLength(100);
    expect(result).not.toHaveProperty('total');
    expect(await measurementQueries(dwd.sent)).toMatchObject([{ count: '800' }]);
  });

  it('keeps the state and sort order when doubtful values force a wider read', async () => {
    const codes = ['1443', '1346', '1550'];
    const rows = steps(3).map((value, i) => ({
      ...value,
      code: String(codes[Math.floor(i / 366)]),
      flag: i >= 366 && i < 666 ? 5 : 3,
    }));
    serve({ P1D_RR: rows });
    const result = await rank({
      ...repeated,
      order: 'lowest',
      state: regions.findState('BW'),
      limit: 100,
    });
    expect(result).toMatchObject({ total: 432, hasMore: true });
    expect(result.page).toHaveLength(100);
    expect(result.doubtful).toHaveLength(300);
    expect(linesOf(result).slice(65, 67)).toEqual(['66. 1346 170', '67. 1443 263.5']);
    const queries = await measurementQueries(dwd.sent);
    expect(queries.map(({ count }) => count)).toEqual(['400', '5000']);
    expect(queries[1]?.filter).toBe(queries[0]?.filter);
  });

  it('uses the same deadline when a tie fills the first read', async () => {
    const values = measurementAnswer({ P1D_RR: steps(2).map((item) => ({ ...item, value: 0 })) });
    dwd.answer(CLIMATE, slowly(30_000, values), slowly(30_000, values));
    const call = track(rank(repeated));
    await pass(52_000);
    expect(call).toMatchObject({
      error: { code: JsonRpcErrorCode.Timeout, data: { reason: 'upstream_timeout' } },
      settledAtMs: 52_000,
    });
    await pass(8_000);
    expect((await rank(repeated)).total).toBe(732);
    expect(await measurementQueries(dwd.sent)).toMatchObject([{ count: '400' }, { count: '5000' }]);
  });

  it('propagates failure of the wider read', async () => {
    const values = measurementAnswer({ P1D_RR: steps(2).map((item) => ({ ...item, value: 0 })) });
    dwd.answer(CLIMATE, values, htmlPage(504));
    await expect(rank(repeated)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('says that equal values may be missing when nothing but them was sent', async () => {
    // The lowest rain of three dry days at 1,700 stations, too many for nine answers of 133 stations.
    const dry = Array.from({ length: 1700 }, (_, station) =>
      [0, 1, 2].map((index) => row(station + 1, 0, addDays('2020-04-01', index))),
    ).flat();
    serve({ P1D_RR: dry });
    const result = await rank({
      element: 'precipitation',
      limit: 100,
      offset: 1100,
      order: 'lowest',
      period: { from: '2020-04-01', kind: 'range', to: '2020-04-03' },
    });
    expect(result.end).toEqual({ tiesMissing: true, value: 0 });
    expect(result).not.toHaveProperty('total');
    expect(new Set(ranksOf(result))).toEqual(new Set([1]));
  });

  it('keeps what one page announced when a doubtful value comes back with every answer', async () => {
    // Station 900 has no sound value, so it is never left out. Below it every further answer holds zeros alone, and
    // the value before the last distinct one is then that of station 900, not of the last rain found.
    const dry = Array.from({ length: 400 }, (_, station) =>
      Array.from({ length: 10 }, (_, index) => row(station + 1, 0, addDays('2022-03-01', index))),
    ).flat();
    serve({
      P1D_RR: [
        row(900, 50, '2022-03-04', 5),
        row(901, 12, '2022-03-05'),
        row(902, 8, '2022-03-05'),
        ...dry,
      ],
    });
    const period: RankingPeriod = { from: '2022-03-01', kind: 'range', to: '2022-03-10' };
    const first = await rank({ element: 'precipitation', limit: 1, period });
    expect(linesOf(first)).toEqual(['1. 901 12']);
    expect(first.hasMore).toBe(true);
    const second = await rank({ element: 'precipitation', limit: 1, offset: 1, period });
    expect(linesOf(second)).toEqual(['2. 902 8']);
  });

  it('of a state is asked for its stations, and again without those found', async () => {
    const codes = [1346, 1443, 757];
    const rows = steps(3).map((value) => ({
      ...value,
      code: String(codes[Number(value.code) - 1]),
    }));
    // More than any of the three, but in Bavaria.
    serve({ P1D_RR: [row(1550, 999, '2020-05-05'), ...rows] });
    const result = await rank({
      element: 'precipitation',
      period: YEAR,
      state: regions.findState('BW'),
    });
    expect(linesOf(result)).toEqual(['1. 1346 300', '2. 1443 200', '3. 757 100']);
    const [, second] = await measurementQueries(dwd.sent);
    expect(second?.filter).toMatch(
      /\(SDO_CODE IN \([^)]*\)\) AND \(NOT \(SDO_CODE IN \('1346','1443'\)\)\)$/,
    );
  });

  describe('when DWD stops answering', () => {
    const values = measurementAnswer({ P1D_RR: steps(6) });
    const request = { element: 'precipitation', period: YEAR } as const;

    it('keeps the rows it has, and goes on from there the next time', async () => {
      dwd.answer(CLIMATE, values, values, htmlPage(504), values, values);
      const short = await rank(request);
      expect(stationsOf(short)).toEqual(['1', '2', '3', '4']);
      expect(short).toMatchObject({ end: { value: 296.8 }, hasMore: false, isCutShort: true });
      expect(short).not.toHaveProperty('total');

      const whole = await rank(request);
      expect(stationsOf(whole)).toEqual(['1', '2', '3', '4', '5', '6']);
      expect(whole).toMatchObject({ isCutShort: false, total: 6 });
      expect(dwd.sent).toHaveLength(5);
    });

    it('fails when there is no first answer', async () => {
      dwd.answer(CLIMATE, htmlPage(504));
      await expect(rank(request)).rejects.toMatchObject({
        data: { reason: 'upstream_unavailable' },
      });
    });

    it('gives what it has at the end of its time', async () => {
      dwd.answer(CLIMATE, ...times(2, slowly(30_000, values)), values, values);
      const call = track(rank(request));
      await pass(52_000);
      expect(call).toMatchObject({ settledAtMs: 52_000, status: 'resolved' });
      expect(call.value && stationsOf(call.value)).toEqual(['1', '2']);
      expect(call.value?.isCutShort).toBe(true);

      // The second answer still arrives, and the next call finds it.
      await pass(8000);
      expect(stationsOf(await rank(request))).toEqual(['1', '2', '3', '4', '5', '6']);
      expect(dwd.sent).toHaveLength(4);
    });

    it('ends without an answer when the caller gives up', async () => {
      const caller = startCall(LIMITS);
      dwd.answer(CLIMATE, values, never);
      const call = track(rank(request, caller));
      await pass(1000);
      expect(dwd.sent).toHaveLength(2);
      caller.cancel();
      await pass(0);
      expect(call.status).toBe('rejected');
      expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
      expect(dwd.sent[1]?.request.signal.aborted).toBe(true);
    });
  });
});

/** First and last day, bounds, order and size of each query for the whole record. */
async function plansSent() {
  const queries = await measurementQueries(dwd.sent);
  return queries.map(({ count, filter, layer, sortBy }) => {
    const days = [...filter.matchAll(/(\d{4}-\d{2}-\d{2})T/g)].map(([, day = '']) => day);
    return {
      bound: /WERT(?:>=|<=)-?[\d.]+/.exec(filter)?.[0],
      count,
      from: days[0],
      layer,
      sortBy,
      to: days.at(-1),
      without: /NOT \(SDO_CODE IN \((.*?)\)\)/.exec(filter)?.[1],
    };
  });
}

const DECADES = Array.from({ length: 15 }, (_, index) => 1880 + index * 10);

describe('the whole record', () => {
  it.each([
    ['temperature_max', 'highest', 'P1D_T2M_X', 'WERT>=39.5', 'WERT D'],
    ['temperature_min', 'lowest', 'P1D_T2M_N', 'WERT<=-31', 'WERT A'],
    ['precipitation', 'highest', 'P1D_RR', 'WERT>=180', 'WERT D'],
    ['wind_gust_max', 'highest', 'P1D_F_X', 'WERT>=45', 'WERT D'],
  ] as const)('of the %s %s is one query down to a bound', async (...plan) => {
    const [element, order, layer, bound, sortBy] = plan;
    serve({ [layer]: [] });
    const result = await rank({ element, order, period: ALL_TIME });
    const value = Number(/-?[\d.]+$/.exec(bound)?.[0]);
    expect(result).toMatchObject({ end: { tiesMissing: false, value }, page: [], total: 0 });
    expect(result).not.toHaveProperty('stationsReporting');
    expect(await plansSent()).toEqual([
      {
        bound,
        count: null,
        from: '1719-01-01',
        layer,
        sortBy,
        to: '2026-12-31',
        without: undefined,
      },
    ]);
  });

  /** The Zugspitze holds most of the days with much snow. */
  const SNOW = [
    row(5792, 780, '1980-04-26T07:00:00'),
    row(5792, 770, '1980-04-27T07:00:00'),
    row(5792, 300, '1990-04-27T07:00:00'),
    row(5467, 420, '1981-03-20T07:00:00'),
    row(5467, 340, '1981-03-28T07:00:00'),
    row(722, 380, '1970-04-14T07:00:00'),
    row(1832, 349, '1988-04-03T07:00:00'),
    row(1346, 250, '1970-03-09T07:00:00'),
    row(4617, 249, '1999-03-03T07:00:00'),
  ];

  it('of the deepest snow takes a second query that leaves out the two highest summits', async () => {
    serve({ P1D_SH: SNOW });
    const result = await rank({ element: 'snow_depth', period: ALL_TIME });
    expect(linesOf(result)).toEqual([
      '1. 5792 780',
      '2. 5467 420',
      '3. 722 380',
      '4. 1832 349',
      '5. 1346 250',
    ]);
    expect(result).toMatchObject({ end: { tiesMissing: false, value: 250 }, total: 5 });
    expect((await plansSent()).map(({ bound, without }) => [bound, without])).toEqual([
      ['WERT>=350', undefined],
      ['WERT>=250', "'5792','5467'"],
    ]);
  });

  it('of the deepest snow ends higher up when stations may repeat', async () => {
    serve({ P1D_SH: SNOW });
    const result = await rank({ element: 'snow_depth', period: ALL_TIME, repeatStations: true });
    expect(linesOf(result)).toEqual(['1. 5792 780', '2. 5792 770', '3. 5467 420', '4. 722 380']);
    expect(result).toMatchObject({ end: { tiesMissing: false, value: 350 }, total: 4 });
    expect(await plansSent()).toHaveLength(1);
  });

  it.each([
    ['temperature', 'highest', {}, [undefined, '300', 'P1D_T2M', 'WERT D']],
    ['temperature', 'lowest', {}, [undefined, '300', 'P1D_T2M', 'WERT A']],
    ['temperature_max', 'lowest', {}, [undefined, '300', 'P1D_T2M_X', 'WERT A']],
    ['temperature_min', 'highest', {}, [undefined, '300', 'P1D_T2M_N', 'WERT D']],
    ['temperature_max', 'highest', { month: 1 }, [undefined, '300', 'P1D_T2M_X', 'WERT D']],
    ['temperature_min', 'lowest', { month: 1 }, [undefined, '300', 'P1D_T2M_N', 'WERT A']],
    ['precipitation', 'highest', { month: 1 }, ['WERT>=80', '300', 'P1D_RR', 'WERT D']],
    ['wind_gust_max', 'highest', { month: 1 }, [undefined, '1000', 'P1D_F_X', 'WERT D']],
    ['snow_depth', 'highest', { month: 1 }, ['WERT>=100', '1000', 'P1D_SH', 'WERT D']],
  ] as const)('of the %s %s %o is read by decade', async (element, order, only, plan) => {
    const [bound, count, layer, sortBy] = plan;
    const series = [['1443', layer, '1874-01-01T00:00:00', '2026-12-23T00:00:00'] as const];
    dwd.answer(CLIMATE, ...times(17, measurementAnswer({ [layer]: [] }, { series })));
    await rank({ element, order, period: { kind: 'all_time', ...only } });
    const lastDay = 'month' in only ? '01-31' : '12-31';
    expect(await plansSent()).toEqual(
      [1874, ...DECADES].map((year) => ({
        bound,
        count,
        from: `${year}-01-01`,
        layer,
        sortBy,
        to: `${year === 1874 ? 1879 : year + 9}-${lastDay}`,
        without: undefined,
      })),
    );
  });

  it('begins with the first year of the element', async () => {
    const series = [['1443', 'P1D_T2M', '2004-05-01T00:00:00', '2026-12-23T00:00:00'] as const];
    dwd.answer(CLIMATE, ...times(4, measurementAnswer({ P1D_T2M: [] }, { series })));
    await rank({ element: 'temperature', period: ALL_TIME });
    expect((await plansSent()).map(({ from, to }) => [from, to])).toEqual([
      ['2004-01-01', '2009-12-31'],
      ['2010-01-01', '2019-12-31'],
      ['2020-01-01', '2029-12-31'],
    ]);
  });

  it('begins with the oldest series of DWD when the inventory cannot be read', async () => {
    dwd.answer(CLIMATE, ...times(17, measurementAnswer({ P1D_T2M: [] }, { down: ['series'] })));
    await rank({ element: 'temperature', period: ALL_TIME });
    const plans = await plansSent();
    expect(plans).toHaveLength(16);
    expect(plans[0]).toMatchObject({ from: '1719-01-01', to: '1879-12-31' });
  });

  it('of a state is read by decade, for the stations that had values in it', async () => {
    serve({
      P1D_RR: [
        row(1443, 81, '1931-07-01'),
        row(1447, 95, '1931-07-02'),
        row(1550, 200, '1954-07-08'),
        row(1346, 142, '1954-07-08'),
        row(1346, 79.9, '1964-07-08'),
      ],
    });
    const result = await rank({
      element: 'precipitation',
      period: ALL_TIME,
      state: regions.findState('BW'),
    });
    expect(linesOf(result)).toEqual(['1. 1346 142', '2. 1447 95', '3. 1443 81']);
    expect(result.end).toEqual({ tiesMissing: false, value: 80 });
    const asked = (await measurementQueries(dwd.sent)).map(({ filter }) =>
      [...filter.matchAll(/'(\d+)'/g)].map(([, code]) => code),
    );
    // Freiburg from 1874, Herdern from 1931 to 1985, Feldberg from 1941, Buchenbach from 1990.
    expect(asked[0]).toEqual(['1443']);
    // The thirties, and the forties.
    expect(asked[6]?.toSorted()).toEqual(['1443', '1447']);
    expect(asked[7]?.toSorted()).toEqual(['1346', '1443', '1447']);
    expect(asked.at(-1)?.toSorted()).toEqual(['1346', '1443', '757']);
  });

  it('exists for these elements and orders alone', () => {
    const orders = ['highest', 'lowest'] as const;
    const available = ELEMENT_NAMES.flatMap((element) =>
      orders
        .filter((order) => national.hasRecordRanking(element, order))
        .map((order) => `${order} ${element}`),
    );
    expect(available.toSorted()).toEqual([
      'highest precipitation',
      'highest snow_depth',
      'highest temperature',
      'highest temperature_max',
      'highest temperature_min',
      'highest wind_gust_max',
      'lowest temperature',
      'lowest temperature_max',
      'lowest temperature_min',
    ]);
  });
});

describe('the end of a list of several parts', () => {
  /** These values in one January, each at another station and day. */
  const january = (year: number, values: readonly number[]): MeasuredRow[] =>
    values.map((value, index) =>
      row(
        year * 10 + Math.floor(index / 31),
        value,
        `${year}-01-${String((index % 31) + 1).padStart(2, '0')}`,
      ),
    );
  /** 298 good values, then two different ones, and one more that DWD does not send. */
  const full = (secondLast: number): number[] => [
    ...Array<number>(298).fill(18),
    secondLast,
    secondLast - 0.1,
    secondLast - 0.2,
  ];
  const equal = (value: number): number[] => Array<number>(301).fill(value);
  const endOf = async (...decades: MeasuredRow[][]) => {
    serve({ P1D_T2M_X: decades.flat() });
    const result = await rank({
      limit: 100,
      period: { kind: 'all_time', month: 1 },
      repeatStations: true,
    });
    const last = await rank({
      limit: 100,
      offset: Math.max(0, (result.total ?? 100) - 1),
      period: { kind: 'all_time', month: 1 },
      repeatStations: true,
    });
    return { end: result.end, lastValue: last.page.at(-1)?.value, total: result.total };
  };

  it('is where the part that ends first ends, and nothing below it is listed', async () => {
    expect(
      await endOf(january(1951, full(15)), january(1962, full(16)), january(1973, [15.5, 17])),
    ).toEqual({
      end: { tiesMissing: false, value: 16 },
      lastValue: 16,
      // 298 values of 18 in two decades, one of 17 and one of 16.
      total: 598,
    });
  });

  it('is there although only one part has one', async () => {
    expect((await endOf(january(1951, [10, 9]), january(1962, full(16)))).end).toEqual({
      tiesMissing: false,
      value: 16,
    });
  });

  it('is absent when every part was read whole', async () => {
    expect(await endOf(january(1951, [10, 9]), january(1962, [8]))).toEqual({
      end: undefined,
      lastValue: 8,
      total: 3,
    });
  });

  it('may lack equal values when a part of nothing else ends first', async () => {
    const { end, total } = await endOf(january(1951, equal(17)), january(1962, full(16)));
    expect(end).toEqual({ tiesMissing: true, value: 17 });
    expect(total).toBeUndefined();
  });

  it.each([
    ['first', [january(1951, equal(16)), january(1962, full(16))]],
    ['last', [january(1951, full(16)), january(1962, equal(16))]],
  ])('may lack equal values when such a part ends level and comes %s', async (_, decades) => {
    expect((await endOf(...decades)).end).toEqual({ tiesMissing: true, value: 16 });
  });

  it('lacks none when another part ends before the equal ones', async () => {
    expect((await endOf(january(1951, equal(16)), january(1962, full(17)))).end).toEqual({
      tiesMissing: false,
      value: 17,
    });
  });
});

describe('the time of a whole record', () => {
  const request = { element: 'temperature', period: ALL_TIME } as const;
  const series = SERIES.filter(([, property]) => property === 'P1D_T2M');
  const values = measurementAnswer(
    { P1D_T2M: [row(1443, 30, '1925-07-20'), row(1346, 24, '2015-07-05')] },
    { series },
  );

  it('is used for two parts at once', async () => {
    let running = 0;
    let most = 0;
    const counted: Answer = async (request) => {
      if (listAsked(new URL(request.url)) === 'series') return values(request);
      running++;
      most = Math.max(most, running);
      const response = await slowly(1000, values)(request);
      running--;
      return response;
    };
    dwd.answer(CLIMATE, ...times(17, counted));
    const call = track(rank(request));
    await pass(7999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.status).toBe('resolved');
    expect(most).toBe(2);
    expect(call.value && linesOf(call.value)).toEqual(['1. 1443 30', '2. 1346 24']);
  });

  it('may run out, and then the next call asks only for the parts not yet read', async () => {
    dwd.answer(CLIMATE, values, ...times(16, slowly(10_000, values)));
    const call = track(rank(request));
    await pass(52_000);
    // Five pairs took 50 s, and the sixth was under way.
    expect(call).toMatchObject({
      error: { code: JsonRpcErrorCode.Timeout, data: { reason: 'upstream_timeout' } },
      settledAtMs: 52_000,
      status: 'rejected',
    });
    expect(dwd.sent).toHaveLength(13);
    await pass(60_000);
    expect(dwd.sent).toHaveLength(13);

    const again = track(rank(request));
    await pass(20_000);
    expect(again.status).toBe('resolved');
    expect(again.value && linesOf(again.value)).toEqual(['1. 1443 30', '2. 1346 24']);
    expect(dwd.sent).toHaveLength(17);
    const froms = (await plansSent()).map(({ from }) => from);
    expect(new Set(froms).size).toBe(16);
    // The first pair is the oldest.
    expect(again.value?.computedAt).toEqual(new Date('2026-12-24T09:00:00Z'));
  });

  it('is not spent on more parts once one has failed', async () => {
    let failures = 0;
    const answer: Answer = async (request) => {
      const filter = (await parametersOf(request)).get('CQL_FILTER') ?? '';
      const fails = filter.includes('1890-01-01') && failures++ === 0;
      return slowly(1000, fails ? htmlPage(504) : values)(request);
    };
    dwd.answer(CLIMATE, values, ...times(20, answer));
    const call = track(rank(request));
    await pass(30_000);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_unavailable' } },
      status: 'rejected',
    });
    // The inventory, 1874, 1880, 1890, and 1900 beside it.
    expect(dwd.sent).toHaveLength(5);

    const again = track(rank(request));
    await pass(30_000);
    expect(again.status).toBe('resolved');
    expect(dwd.sent).toHaveLength(5 + 13);
  });

  it('ends for both parts under way when the caller gives up', async () => {
    const caller = startCall(LIMITS);
    dwd.answer(CLIMATE, values, never, never);
    const call = track(rank(request, caller));
    await pass(1000);
    expect(dwd.sent).toHaveLength(3);
    caller.cancel();
    await pass(1000);
    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(dwd.sent.slice(1).map(({ request }) => request.signal.aborted)).toEqual([true, true]);
    expect(dwd.sent).toHaveLength(3);
  });
});

describe('provisional rankings', () => {
  const inventoryOf = (entries: readonly (readonly [string, string])[]) =>
    new Map(entries.map(([id, last]) => [id, { first: '2000-01-01', last }]));

  it('excludes ended daily stations, keeps gauges lagging up to 10 days, and computes missing against nationwide as_of', async () => {
    const now = new Date('2026-12-24T09:00:00Z');
    // Clock is 2026-12-24: last >= 2026-12-14 is active (LATE_DAYS = 10), 2026-12-13 is ended.
    const inventory = inventoryOf([
      ['cdc:5792', '2026-12-23'], // Zugspitze (active, full up to as_of)
      ['cdc:1346', '2026-12-14'], // Feldberg (lagging 10 days -> kept)
      ['cdc:1443', '2026-12-23'], // Freiburg (active, stopped reporting 2 steps early)
      ['cdc:7325', '2015-12-29'], // Schneefernerhaus (ended daily -> excluded)
      ['cdc:14138', '2026-12-13'], // Lagging 11 days -> excluded
    ]);
    const stamps = ['2026-12-24T00:00:00', '2026-12-24T00:10:00', '2026-12-24T00:20:00'];
    const pt10m: MeasuredRow[] = [
      // Zugspitze: all 3 steps -> missing 0 (omitted)
      ...stamps.map((stamp, i) => ({ code: '5792', flag: 1, level: 1, stamp, value: -15.6 + i })),
      // Feldberg: 2 of 3 steps -> missing 1
      { code: '1346', flag: 1, level: 1, stamp: stamps[0]!, value: -5.2 },
      { code: '1346', flag: 1, level: 1, stamp: stamps[2]!, value: -4.9 },
      // Freiburg: only first step (lagging 2 steps behind nationwide as_of) -> missing 2
      { code: '1443', flag: 1, level: 1, stamp: stamps[0]!, value: -1.1 },
      // Schneefernerhaus (ended daily) & 14138 (11d stale) & 99999 (absent from daily inventory)
      ...stamps.map((stamp) => ({ code: '7325', flag: 1, level: 1, stamp, value: -12.4 })),
      ...stamps.map((stamp) => ({ code: '14138', flag: 1, level: 1, stamp, value: -10.0 })),
      // Even if an excluded station has a later stamp, it must not shift nationwide as_of.
      { code: '99999', flag: 1, level: 1, stamp: '2026-12-24T08:00:00', value: -20.0 },
    ];
    serve({ PT10M_T2M_N: pt10m });

    const result = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_min',
        inventory,
        limit: 10,
        now,
        offset: 0,
        order: 'lowest',
        repeatStations: false,
      },
      startCall(LIMITS).deadline,
    );
    expect(result.provisional).toEqual({ asOf: '2026-12-24T00:20:00Z', isDayOver: false });
    expect(result.stationsReporting).toBe(3);
    expect(result.total).toBe(3);
    expect(result.doubtful).toEqual([]);
    expect(result.page).toEqual([
      {
        date: '2026-12-24',
        rank: 1,
        stationId: 'cdc:5792',
        stationName: 'Station 5792',
        value: -15.6,
      },
      {
        date: '2026-12-24',
        missing: 1,
        rank: 2,
        stationId: 'cdc:1346',
        stationName: 'Station 1346',
        value: -5.2,
      },
      {
        date: '2026-12-24',
        missing: 2,
        rank: 3,
        stationId: 'cdc:1443',
        stationName: 'Station 1443',
        value: -1.1,
      },
    ]);

    // Subsequent queries (different order, state, pagination) reuse the cached aggregate with 0 extra PT10M requests.
    const bw = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_min',
        inventory,
        limit: 1,
        now,
        offset: 0,
        order: 'highest',
        repeatStations: false,
        state: regions.findState('BW'),
      },
      startCall(LIMITS).deadline,
    );
    expect(bw.provisional).toEqual({ asOf: '2026-12-24T00:20:00Z', isDayOver: false });
    expect(bw.stationsReporting).toBe(2);
    expect(bw.hasMore).toBe(true);
    expect(bw.page).toMatchObject([{ missing: 2, rank: 1, stationId: 'cdc:1443', value: -1.1 }]);
    expect(await measurementQueries(dwd.sent)).toHaveLength(1);
  });

  it('recomputes is_day_over and missing from request-time now without refetching cache', async () => {
    vi.setSystemTime('2026-12-24T23:45:00Z');
    const inventory = inventoryOf([['cdc:1443', '2026-12-23']]);
    // 143 steps from 00:00 to 23:40 (missing 23:50).
    const rows: MeasuredRow[] = Array.from({ length: 143 }, (_, slot) => {
      const stamp = new Date(Date.parse('2026-12-24T00:00:00Z') + slot * 600_000)
        .toISOString()
        .slice(0, 19);
      return { code: '1443', flag: 1, level: 1, stamp, value: 5 + slot / 100 };
    });
    serve({ PT10M_T2M_X: rows });

    const beforeEnd = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_max',
        inventory,
        limit: 10,
        now: new Date('2026-12-24T23:45:00Z'),
        offset: 0,
        order: 'highest',
        repeatStations: false,
      },
      startCall(LIMITS).deadline,
    );
    expect(beforeEnd.provisional).toEqual({ asOf: '2026-12-24T23:40:00Z', isDayOver: false });
    expect(beforeEnd.page[0]).not.toHaveProperty('missing');

    // Six minutes later (still within 10-min TTL): day is now over, expected becomes 144, missing becomes 1.
    vi.setSystemTime('2026-12-24T23:51:00Z');
    const afterEnd = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_max',
        inventory,
        limit: 10,
        now: new Date('2026-12-24T23:51:00Z'),
        offset: 0,
        order: 'highest',
        repeatStations: false,
      },
      startCall(LIMITS).deadline,
    );
    expect(afterEnd.provisional).toEqual({ asOf: '2026-12-24T23:40:00Z', isDayOver: true });
    expect(afterEnd.page[0]?.missing).toBe(1);
    expect(await measurementQueries(dwd.sent)).toHaveLength(1);
  });

  it('omits provisional when WFS is empty or only ended stations reported', async () => {
    const now = new Date('2026-12-24T09:00:00Z');
    const inventory = inventoryOf([
      ['cdc:1443', '2026-12-23'],
      ['cdc:7325', '2015-12-29'],
    ]);
    serve({
      PT10M_T2M_X: [],
      PT10M_T2M_N: [{ code: '7325', flag: 1, level: 1, stamp: '2026-12-24T08:00:00', value: -12 }],
    });

    const empty = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_max',
        inventory,
        limit: 10,
        now,
        offset: 0,
        order: 'highest',
        repeatStations: false,
      },
      startCall(LIMITS).deadline,
    );
    expect(empty).toEqual({
      computedAt: now,
      doubtful: [],
      hasMore: false,
      page: [],
      stationsReporting: 0,
      total: 0,
    });

    const endedOnly = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_min',
        inventory,
        limit: 10,
        now,
        offset: 0,
        order: 'lowest',
        repeatStations: false,
      },
      startCall(LIMITS).deadline,
    );
    expect(endedOnly.provisional).toBeUndefined();
    expect(endedOnly.page).toEqual([]);
    expect(endedOnly.stationsReporting).toBe(0);
  });

  it('starts the required PT10M fetch before station and state metadata in host queue', async () => {
    const orderSent: string[] = [];
    const base = measurementAnswer({
      PT10M_T2M_X: [{ code: '1443', flag: 1, level: 1, stamp: '2026-12-24T08:00:00', value: 8.5 }],
    });
    dwd.answer(
      CLIMATE,
      ...times(10, (request) => {
        const typeNames = new URL(request.url).searchParams.get('typeNames') ?? '';
        orderSent.push(typeNames);
        return base(request);
      }),
    );

    const result = await national.rankProvisional(
      {
        date: '2026-12-24',
        element: 'temperature_max',
        inventory: inventoryOf([['cdc:1443', '2026-12-23']]),
        limit: 10,
        now: new Date('2026-12-24T09:00:00Z'),
        offset: 0,
        order: 'highest',
        repeatStations: false,
        state: regions.findState('BW'),
      },
      startCall(LIMITS).deadline,
    );
    expect(result.page).toHaveLength(1);
    expect(orderSent[0]).toBe('CDC:OBS_DEU_PT10M_T2M_X');
  });
});
