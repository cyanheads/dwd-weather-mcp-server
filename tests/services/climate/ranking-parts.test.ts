/**
 * @fileoverview One query of a ranking: which rows it gets, where it says they end, which answers of DWD it refuses, and
 * how long it is kept.
 * @module tests/services/climate/ranking-parts.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RankingPart } from '@/services/climate/ranking-parts.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { delayed, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  measurementQueries,
  valuesAnswer,
} from '../../helpers/measurement-server.js';
import { CLIMATE, listAsked, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let parts: typeof import('@/services/climate/ranking-parts.js');
beforeEach(async () => {
  vi.resetModules();
  parts = await import('@/services/climate/ranking-parts.js');
});

const HOTTEST: RankingPart = {
  element: 'temperature_max',
  from: '2019-07-24',
  layer: 'day',
  order: 'highest',
  to: '2019-07-26',
};
const read = (part: Partial<RankingPart> = {}) =>
  parts.getPeriodPart({ ...HOTTEST, ...part }, startCall().deadline);
const readRecord = (part: Partial<RankingPart> = {}) =>
  parts.getRecordPart({ ...HOTTEST, ...part }, startCall().deadline);

const day = (stamp: string, value: number, code = '1443'): MeasuredRow => ({ code, stamp, value });
const datesOf = ({ value }: Awaited<ReturnType<typeof read>>) => value.rows.map(({ date }) => date);

describe('the days of a part', () => {
  it('are whole, whatever hour DWD stamps', async () => {
    const stamps = [
      '2021-02-08T07:00:00',
      '2021-02-09T06:00:00',
      '2021-02-09T07:00:00',
      '2021-02-10T00:00:00',
      '2021-02-10T07:00:00',
      '2021-02-11T00:00:00',
    ];
    dwd.answer(CLIMATE, measurementAnswer({ P1D_SH: stamps.map((stamp) => day(stamp, 290)) }));
    const { value } = await read({ element: 'snow_depth', from: '2021-02-09', to: '2021-02-10' });
    expect(value.rows.map(({ date }) => date)).toEqual([
      '2021-02-09',
      '2021-02-09',
      '2021-02-10',
      '2021-02-10',
    ]);
  });

  it('of one calendar month are the same ones in every year, 29 February included', async () => {
    const inside = ['1896-02-01', '1896-02-29', '1897-02-28', '1904-02-29'];
    const outside = ['1896-01-31', '1896-03-01', '1897-03-01', '1904-03-01', '1905-02-01'];
    dwd.answer(
      CLIMATE,
      measurementAnswer({ P1D_T2M_X: [...outside, ...inside].map((date) => day(date, 12)) }),
    );
    const part = await read({ from: '1896-01-01', month: 2, to: '1904-12-31' });
    expect(datesOf(part)).toEqual(inside);
  });

  it('of a calendar month over many years go out as a form, because the filter is long', async () => {
    dwd.answer(CLIMATE, measurementAnswer({ P1D_T2M_X: [day('1719-01-01', 4)] }));
    const part = await read({ count: 300, from: '1719-01-01', month: 1, to: '1879-12-31' });
    expect(datesOf(part)).toEqual(['1719-01-01']);
    const [query] = await measurementQueries(dwd.sent);
    expect(query).toMatchObject({ count: '300', method: 'POST', sortBy: 'WERT D' });
    expect(query?.filter.match(/BETWEEN/g)).toHaveLength(161);
  });

  it.each([
    ['month', 'P1M_RR', '2026-06-01', '2026-06-30', '2026-06'],
    ['year', 'P1Y_RR', '2025-01-01', '2025-12-31', '2025'],
  ] as const)('of a %s hold its value, dated in the form of the layer', async (...row) => {
    const [layer, property, from, to, date] = row;
    dwd.answer(CLIMATE, measurementAnswer({ [property]: [day(from, 214.4, '205')] }));
    const { value } = await read({ element: 'precipitation', from, layer, to });
    expect(value.rows).toEqual([
      {
        date,
        flag: 3,
        level: 10,
        stationId: 'cdc:205',
        stationName: 'Station 205',
        value: 214.4,
      },
    ]);
  });
});

describe('what else a part asks', () => {
  const rows = [
    day('2019-07-24', 36, '1443'),
    day('2019-07-25', 38, '5792'),
    day('2019-07-25', 37, '1443'),
  ];

  it('is only the values down to a bound, itself included', async () => {
    dwd.answer(CLIMATE, ...times(2, measurementAnswer({ P1D_T2M_X: rows })));
    const highest = await read({ bound: 37 });
    expect(highest.value.rows.map(({ value }) => value)).toEqual([38, 37]);
    const lowest = await read({ bound: 37, order: 'lowest' });
    expect(lowest.value.rows.map(({ value }) => value)).toEqual([36, 37]);
  });

  it('is no value of a station to leave out', async () => {
    dwd.answer(CLIMATE, measurementAnswer({ P1D_T2M_X: rows }));
    const { value } = await read({ without: ['cdc:1443'] });
    expect(value.rows.map(({ stationId }) => stationId)).toEqual(['cdc:5792']);
  });

  it('is only the stations of a state whose record reaches into the days', async () => {
    // Freiburg and Buchenbach lie in Baden-Württemberg, Garmisch in Bavaria; Herdern ended in 1985.
    const rain = ['1443', '757', '1550', '1447'].map((code) => day('2019-07-25', 5, code));
    dwd.answer(CLIMATE, ...times(4, measurementAnswer({ P1D_RR: rain })));
    const { value } = await read({ element: 'precipitation', state: 'BW' });
    expect(value.rows.map(({ stationId }) => stationId)).toEqual(['cdc:1443', 'cdc:757']);
    const [query] = await measurementQueries(dwd.sent);
    const asked = [...(query?.filter.matchAll(/'(\d+)'/g) ?? [])].map(([, code]) => Number(code));
    expect(asked.sort((a, b) => a - b)).toEqual([757, 1346, 1443]);
  });

  it('is nothing when no station of the state has values then', async () => {
    dwd.answer(CLIMATE, ...times(3, measurementAnswer({ P1D_RR: rows })));
    const { value } = await read({ element: 'precipitation', state: 'HH' });
    expect(value).toEqual({ rows: [] });
    expect(dwd.sent.map(({ url }) => listAsked(url)).sort()).toEqual([
      'outlines',
      'series',
      'sites',
    ]);
  });
});

describe('the rows of a part', () => {
  const ROWS: readonly MeasuredRow[] = [
    { code: '13670', name: 'Duisburg-Baerl', stamp: '2019-07-25', value: 41.2 },
    { code: '5064', name: 'Tönisvorst', stamp: '2019-07-25', value: 41.2 },
    { code: '3426', flag: 1, name: 'Muskau, Bad', stamp: '2019-07-26', value: 36.9 },
    { code: '3426', flag: 1, name: 'Muskau, Bad', stamp: '2019-07-24', value: 36.9 },
    { code: '5792', flag: '-999', level: '', name: 'Zugspitze', stamp: '2019-07-25', value: 14.2 },
  ];
  const line = ({ date, stationId, value }: { date: string; stationId: string; value: number }) =>
    `${value} ${date} ${stationId}`;

  it.each([
    ['as listed', ROWS],
    ['the other way round', ROWS.toReversed()],
  ])('are best first, equal ones by date and station, with ties %s', async (_, rows) => {
    dwd.answer(CLIMATE, ...times(2, measurementAnswer({ P1D_T2M_X: rows })));
    const highest = await read();
    expect(highest.value.rows.map(line)).toEqual([
      '41.2 2019-07-25 cdc:13670',
      '41.2 2019-07-25 cdc:5064',
      '36.9 2019-07-24 cdc:3426',
      '36.9 2019-07-26 cdc:3426',
      '14.2 2019-07-25 cdc:5792',
    ]);
    const lowest = await read({ order: 'lowest' });
    expect(lowest.value.rows.map(line)).toEqual([
      '14.2 2019-07-25 cdc:5792',
      '36.9 2019-07-24 cdc:3426',
      '36.9 2019-07-26 cdc:3426',
      '41.2 2019-07-25 cdc:13670',
      '41.2 2019-07-25 cdc:5064',
    ]);
  });

  it('have no flag or level where DWD gave none', async () => {
    dwd.answer(CLIMATE, measurementAnswer({ P1D_T2M_X: ROWS.slice(2) }));
    const { value } = await read();
    expect(value.rows.at(-1)).toEqual({
      date: '2019-07-25',
      stationId: 'cdc:5792',
      stationName: 'Zugspitze',
      value: 14.2,
    });
    expect(value.rows[0]).toMatchObject({ flag: 1, level: 10, stationName: 'Muskau, Bad' });
  });
});

describe('where a part ends', () => {
  /** A station for each value. */
  const table = (...values: number[]) => ({
    P1D_T2M_X: values.map((value, index) => day('2019-07-25', value, String(index + 1))),
  });
  const endOf = async (values: number[], part: Partial<RankingPart>) => {
    dwd.answer(CLIMATE, measurementAnswer(table(...values)));
    return (await read(part)).value.end;
  };

  it('is not named when DWD had fewer rows than it might send', async () => {
    expect(await endOf([41, 40, 39], { count: 4 })).toBeUndefined();
    dwd.answer(CLIMATE, measurementAnswer(table()));
    expect((await read({ count: 4, order: 'lowest' })).value).toEqual({ rows: [] });
  });

  it('is the value before the last when DWD sent as many as it might', async () => {
    expect(await endOf([41, 40, 39], { count: 3 })).toEqual({ tiesMissing: false, value: 40 });
    expect(await endOf([41, 40, 39], { count: 3, order: 'lowest' })).toEqual({
      tiesMissing: false,
      value: 40,
    });
  });

  it('is the value before all those equal to the last', async () => {
    expect(await endOf([41, 40.5, 40.5, 39, 39, 39, 39, 38], { count: 6 })).toEqual({
      tiesMissing: false,
      value: 40.5,
    });
  });

  it('is the only value there is when all rows are equal, with others missing', async () => {
    expect(await endOf([0, 0, 0, 0], { count: 3, order: 'lowest' })).toEqual({
      tiesMissing: true,
      value: 0,
    });
  });

  it('is the bound when DWD had no more rows within it', async () => {
    expect(await endOf([41, 40, 39], { bound: 39.5 })).toEqual({ tiesMissing: false, value: 39.5 });
    expect(await endOf([41, 40, 39], { bound: 39.5, count: 3 })).toEqual({
      tiesMissing: false,
      value: 39.5,
    });
    expect(await endOf([41, 40, 39], { bound: 50 })).toEqual({ tiesMissing: false, value: 50 });
  });

  it('is a value above the bound when the rows ran out before it', async () => {
    expect(await endOf([41, 40, 39], { bound: 38, count: 3 })).toEqual({
      tiesMissing: false,
      value: 40,
    });
  });
});

describe('an answer that does not fit the question', () => {
  const answered = (
    layer: string,
    rows: MeasuredRow[],
    part: Partial<RankingPart>,
    unit?: string,
  ) => {
    dwd.answer(CLIMATE, valuesAnswer(layer, rows, unit));
    return read(part);
  };
  const refusal = (message: string) => ({
    data: { reason: 'upstream_changed' },
    message: expect.stringContaining(message),
  });
  const MISFITS: readonly {
    readonly holds: string;
    readonly message: string;
    readonly part?: Partial<RankingPart>;
    readonly rows: MeasuredRow[];
  }[] = [
    { holds: 'the day before', message: 'dated 2019-07-23', rows: [day('2019-07-23', 30)] },
    { holds: 'the day after', message: 'dated 2019-07-27', rows: [day('2019-07-27', 30)] },
    {
      holds: 'another month of the year',
      message: 'dated 2019-08-01',
      part: { from: '2010-01-01', month: 7, to: '2019-12-31' },
      rows: [day('2019-08-01', 30)],
    },
    {
      holds: 'a higher value after a lower one',
      message: 'not sorted',
      rows: [day('2019-07-24', 30), day('2019-07-25', 31)],
    },
    {
      holds: 'a lower value after a higher one',
      message: 'not sorted',
      part: { order: 'lowest' },
      rows: [day('2019-07-24', 31), day('2019-07-25', 30)],
    },
    {
      holds: 'less than the bound',
      message: '39.4 is beyond',
      part: { bound: 39.5 },
      rows: [day('2019-07-24', 39.4)],
    },
    {
      holds: 'more than the bound',
      message: '-30.9 is beyond',
      part: { bound: -31, order: 'lowest' },
      rows: [day('2019-07-24', -30.9)],
    },
    {
      holds: 'no value',
      message: 'station 1443 cannot be read',
      rows: [{ ...day('2019-07-24', 0), value: '' }],
    },
    {
      holds: 'a word for a value',
      message: 'cannot be read',
      rows: [{ ...day('2019-07-24', 0), value: 'n/a' }],
    },
    {
      holds: 'a word for a flag',
      message: 'cannot be read',
      rows: [{ ...day('2019-07-24', 30), flag: 'x' }],
    },
    {
      holds: 'a word for a level',
      message: 'cannot be read',
      rows: [{ ...day('2019-07-24', 30), level: 'x' }],
    },
    {
      holds: 'a date in German',
      message: 'cannot be read',
      rows: [day('24.07.2019 00:00', 30)],
    },
  ];
  it.each(MISFITS)('is refused when it holds $holds', async ({ message, part = {}, rows }) => {
    await expect(answered('P1D_T2M_X', rows, part)).rejects.toMatchObject(refusal(message));
  });

  it.each([
    ['month', 'P1M_RR', '2026-07-01', '2026-06-01', '2026-06-30', 'dated 2026-07'],
    ['year', 'P1Y_RR', '2024-01-01', '2025-01-01', '2025-12-31', 'dated 2024'],
  ] as const)('is refused: another %s', async (layer, property, stamp, from, to, message) => {
    const answer = answered(property, [day(stamp, 100)], {
      element: 'precipitation',
      from,
      layer,
      to,
    });
    await expect(answer).rejects.toMatchObject(refusal(message));
  });

  it('is refused: another unit', async () => {
    await expect(answered('P1D_T2M_X', [day('2019-07-24', 86)], {}, '°F')).rejects.toMatchObject(
      refusal('"°F" in EINHEIT'),
    );
  });

  it('is refused: a station of another state', async () => {
    const lists = measurementAnswer({});
    dwd.answer(CLIMATE, ...times(3, lists), valuesAnswer('P1D_RR', [day('2019-07-25', 5, '1550')]));
    await expect(read({ element: 'precipitation', state: 'BW' })).rejects.toMatchObject(
      refusal('"1550" in SDO_CODE'),
    );
  });

  it('is not kept', async () => {
    await expect(answered('P1D_T2M_X', [day('2019-07-23', 30)], {})).rejects.toThrow();
    const { value } = await answered('P1D_T2M_X', [day('2019-07-24', 30)], {});
    expect(value.rows).toHaveLength(1);
  });

  it('may have any order when none was asked for', async () => {
    const { order: _, ...unsorted } = HOTTEST;
    const rows = [day('2019-07-26', 30), day('2019-07-24', 31), day('2019-07-25', 29)];
    dwd.answer(CLIMATE, valuesAnswer('P1D_T2M_X', rows));
    const { value } = await parts.getPeriodPart(unsorted, startCall().deadline);
    expect(value.rows.map(({ date }) => date)).toEqual(['2019-07-24', '2019-07-25', '2019-07-26']);
  });
});

describe('how long a part is kept', () => {
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const THIS_DECADE = { from: '2026-12-20', to: '2026-12-22' };
  /** An answer whose one value tells which it was. */
  const answerOf = (value: number, date = '2026-12-21') =>
    valuesAnswer('P1D_T2M_X', [day(date, value)]);
  const firstValue = ({ value }: Awaited<ReturnType<typeof read>>) => value.rows[0]?.value;

  it('is until the next update of DWD for the current decade', async () => {
    dwd.answer(CLIMATE, answerOf(1), answerOf(2));
    expect(firstValue(await read(THIS_DECADE))).toBe(1);
    // It is 09:00 UTC, and new data is through at 10:15.
    await pass(1.25 * HOUR - 1);
    expect(firstValue(await read(THIS_DECADE))).toBe(1);
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(firstValue(await read(THIS_DECADE))).toBe(2);
  });

  it('is seven days for an earlier decade', async () => {
    dwd.answer(CLIMATE, answerOf(1, '2019-12-31'), answerOf(2, '2019-12-31'));
    const lastOfDecade = { from: '2019-12-31', to: '2019-12-31' };
    expect(firstValue(await read(lastOfDecade))).toBe(1);
    await pass(7 * DAY - 1);
    expect(firstValue(await read(lastOfDecade))).toBe(1);
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(firstValue(await read(lastOfDecade))).toBe(2);
  });

  it('ends sooner when the parts together take more than 40 MB, which is 80,000 rows', async () => {
    const dates = ['2019-07-01', '2019-07-02', '2019-07-03'];
    const rowsOf = (date: string) => Array.from({ length: 30_000 }, () => day(date, 1));
    const [first = '', second = '', third = ''] = dates;
    dwd.answer(
      CLIMATE,
      ...[first, second, third, first].map((date) => valuesAnswer('P1D_T2M_X', rowsOf(date))),
    );
    const ask = (date: string) => read({ from: date, to: date });
    await ask(first);
    await ask(second);
    await ask(first);
    expect(dwd.sent).toHaveLength(2);
    await ask(second);
    await ask(third);
    await ask(first);
    expect(dwd.sent).toHaveLength(4);
  });

  it('is until the next update when the period reaches into the current decade', async () => {
    dwd.answer(CLIMATE, answerOf(1, '2020-01-01'), answerOf(2, '2020-01-01'));
    const acrossDecades = { from: '2019-12-31', to: '2020-01-01' };
    expect(firstValue(await read(acrossDecades))).toBe(1);
    await pass(1.25 * HOUR);
    expect(firstValue(await read(acrossDecades))).toBe(2);
  });

  it('makes a caller of a period wait for the newest values', async () => {
    dwd.answer(CLIMATE, answerOf(1), delayed(1000, answerOf(2)));
    await read(THIS_DECADE);
    await pass(2 * HOUR);
    const call = track(read(THIS_DECADE));
    await pass(999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value).toMatchObject({ stale: false, value: { rows: [{ value: 2 }] } });
  });

  it('gives a caller of the record the old values while the new ones load', async () => {
    dwd.answer(CLIMATE, answerOf(1), delayed(20_000, answerOf(2)));
    await readRecord(THIS_DECADE);
    await pass(2 * HOUR);
    const old = await readRecord(THIS_DECADE);
    expect(firstValue(old)).toBe(1);
    expect(old.stale).toBe(true);
    expect(old.loadedAt).toEqual(new Date('2026-12-24T09:00:00Z'));
    await pass(20_000);
    const fresh = await readRecord(THIS_DECADE);
    expect(firstValue(fresh)).toBe(2);
    expect(fresh.loadedAt).toEqual(new Date('2026-12-24T11:00:00Z'));
    expect(dwd.sent).toHaveLength(2);
  });

  it('never gives the record in a state older than seven days', async () => {
    dwd.answer(CLIMATE, answerOf(1), answerOf(2));
    await readRecord(THIS_DECADE);
    await pass(7 * DAY);
    expect(firstValue(await readRecord(THIS_DECADE))).toBe(2);
  });

  it('is up to seven days when DWD cannot be read any more', async () => {
    dwd.answer(CLIMATE, answerOf(1), htmlPage(504), htmlPage(504));
    await read(THIS_DECADE);
    await pass(7 * DAY - 1);
    const old = await read(THIS_DECADE);
    expect(firstValue(old)).toBe(1);
    expect(old.stale).toBe(true);
    await pass(1);
    await expect(read(THIS_DECADE)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('serves callers who come at the same time with one request', async () => {
    dwd.answer(CLIMATE, answerOf(1));
    const both = await Promise.all([read(THIS_DECADE), read(THIS_DECADE)]);
    expect(both.map(firstValue)).toEqual([1, 1]);
    expect(dwd.sent).toHaveLength(1);
  });
});
