/**
 * @fileoverview Where the values of a period come from: which request is sent to DWD's map server, when its archive files
 * take over, and how checked and unchecked 10-minute values are joined. The server behind the requests filters its rows as
 * asked, so a wrong period shows in the result.
 * @module tests/services/climate/read-series.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { readValues } from '@/services/climate/series-record.js';
import { stepText, toStep } from '@/services/climate/time-steps.js';
import {
  dailySolarArchive,
  dailySolarFile,
  dailySolarStationListAnswer,
  dailySolarStationListFile,
  hourlyArchive,
  notFound,
  nowArchive,
  nowFile,
  pastFileName,
  pastFolder,
  pastListing,
  recentFile,
  soilDailyGzip,
  soilGzipAnswer,
  soilHistoricalFile,
  soilRecentFile,
  zipAnswer,
} from '../../helpers/climate-files.js';
import { csvAnswer, htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, delayed, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  measurementQueries,
  seededRandom,
  valuesAnswer,
} from '../../helpers/measurement-server.js';
import { CLIMATE, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

const NOW = '2026-12-24T09:00:00Z';
useFakeClock(NOW);
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let series: typeof import('@/services/climate/read-series.js');
beforeEach(async () => {
  vi.resetModules();
  series = await import('@/services/climate/read-series.js');
});

const LIMITS = { requestMs: 50_000, totalMs: 52_000 };

interface Reading {
  readonly element?: ElementName;
  readonly interval: ClimateInterval;
  readonly period: readonly [from: string, to: string];
  readonly span?: readonly [first: string, last: string];
}

async function read({ element = 'temperature', interval, period, span }: Reading) {
  const { record, ...reading } = await series.readSeries(
    {
      element,
      interval,
      now: new Date(),
      period: { from: toStep(period[0], interval), to: toStep(period[1], interval) },
      span: span && { first: span[0], last: span[1] },
      stationId: 'cdc:1443',
    },
    startCall(LIMITS).deadline,
  );
  const values = Array.from(readValues(record), ({ step, ...value }) => ({
    time: stepText(step, interval),
    ...value,
  }));
  return { ...reading, values };
}

const timesOf = ({ values }: Awaited<ReturnType<typeof read>>) => values.map(({ time }) => time);
const serve = (measurements: Measurements, count = 6): void =>
  dwd.answer(CLIMATE, ...times(count, measurementAnswer(measurements)));

/** Rows of a station from one stamp to another, every so many minutes. */
function rowsBetween(
  from: string,
  to: string,
  minutes: number,
  row: Partial<MeasuredRow> = {},
): MeasuredRow[] {
  const rows: MeasuredRow[] = [];
  for (let ms = Date.parse(`${from}Z`); ms <= Date.parse(`${to}Z`); ms += minutes * 60_000) {
    rows.push({ code: '1443', stamp: new Date(ms).toISOString().slice(0, 19), value: 1, ...row });
  }
  return rows;
}

describe('days, months and years', () => {
  const DAYS: Measurements = {
    P1D_T2M: [
      { code: '1443', stamp: '2026-12-23', value: 4.2 },
      { code: '1443', flag: 5, level: 3, stamp: '1874-01-01', value: -3 },
      { code: '1346', stamp: '2026-12-22', value: -5 },
      { code: '1443', flag: '', level: -999, stamp: '1969-12-31', value: 0 },
      { code: '1443', stamp: '1970-01-01', value: '' },
    ],
  };

  it('are read as a whole record, without a date in the request, whatever the period', async () => {
    serve(DAYS);
    const { source, values } = await read({
      interval: 'day',
      period: ['2026-12-01', '2026-12-23'],
      span: ['1874-01-01', '2026-12-23'],
    });
    expect(source).toBe('wfs');
    // The row without a value is no value, and codes of `-999` or nothing are absent.
    expect(values).toEqual([
      { flag: 5, level: 3, time: '1874-01-01', value: -3 },
      { time: '1969-12-31', value: 0 },
      { flag: 3, level: 10, time: '2026-12-23', value: 4.2 },
    ]);
    const queries = await measurementQueries(dwd.sent);
    expect(queries).toEqual([
      { count: null, filter: "SDO_CODE='1443'", layer: 'P1D_T2M', method: 'GET', sortBy: null },
    ]);
  });

  it('serve the next period and a second caller without another request', async () => {
    serve(DAYS);
    const span = ['1874-01-01', '2026-12-23'] as const;
    await Promise.all([
      read({ interval: 'day', period: ['2026-12-01', '2026-12-23'], span }),
      read({ interval: 'day', period: ['1874-01-01', '1874-12-31'], span }),
    ]);
    await read({ interval: 'day', period: ['1900-01-01', '1950-12-31'], span });
    expect(dwd.sent).toHaveLength(1);
  });

  it('stamped 06:00 and 07:00 are the days they are stamped on', async () => {
    serve({
      P1D_SH: [
        { code: '1443', stamp: '1990-12-31T07:00:00', value: 12 },
        { code: '1443', stamp: '2021-02-10T06:00:00', value: 290 },
      ],
    });
    const { values } = await read({
      element: 'snow_depth',
      interval: 'day',
      period: ['2021-02-10', '2021-02-10'],
      span: ['1949-05-01', '2026-12-23'],
    });
    expect(values.map(({ time, value }) => [time, value])).toEqual([
      ['1990-12-31', 12],
      ['2021-02-10', 290],
    ]);
  });

  it.each([
    ['month', 'P1M_T2M', '2026-11-01', '2026-11', ['1990-10', '2026-11']],
    ['year', 'P1Y_T2M', '2025-01-01', '2025', ['1991', '2025']],
  ] as const)('of interval %s come from the layer %s', async (...given) => {
    const [interval, layer, stamp, time, span] = given;
    serve({ [layer]: [{ code: '1443', stamp, value: 9.9 }] });
    expect(await read({ interval, period: span, span })).toMatchObject({
      source: 'wfs',
      values: [{ time, value: 9.9 }],
    });
  });

  it('are not asked for when the period and the record don’t meet', async () => {
    for (const period of [
      ['1873-01-01', '1873-12-31'],
      ['2026-12-24', '2026-12-31'],
    ] as const) {
      const span = ['1874-01-01', '2026-12-23'] as const;
      expect(await read({ interval: 'day', period, span })).toEqual({ source: 'wfs', values: [] });
    }
    expect(dwd.sent).toEqual([]);
  });

  it('in another unit, or with text for a number, are no values', async () => {
    const CHANGED = expect.objectContaining({
      data: expect.objectContaining({ reason: 'upstream_changed' }),
    });
    const row = { code: '1443', stamp: '2026-12-23', value: 4.2 };
    const reading = {
      interval: 'day',
      period: ['2026-12-23', '2026-12-23'],
      span: ['1874-01-01', '2026-12-23'],
    } as const;
    dwd.answer(
      CLIMATE,
      valuesAnswer('P1D_T2M', [row], 'K'),
      valuesAnswer('P1D_T2M', [{ ...row, value: 'k.A.' }]),
      valuesAnswer('P1D_T2M', [{ ...row, flag: 'x' }]),
      valuesAnswer('P1D_T2M', [{ ...row, code: '1346' }]),
      csvAnswer('FID,SDO_CODE,ZEITSTEMPEL,EINHEIT,QUALITAET_BYTE,QUALITAET_NIVEAU'),
    );
    for (let round = 0; round < 5; round++) await expect(read(reading)).rejects.toEqual(CHANGED);
    expect(dwd.sent).toHaveLength(5);
  });
});

describe('hours', () => {
  const SPAN = ['1951-01-01T00:00:00Z', '2026-12-23T23:00:00Z'] as const;

  it('are asked for with their first and last stamp', async () => {
    serve({ PT1H_T2M: rowsBetween('2019-07-24T20:00:00', '2019-07-26T03:00:00', 60) });
    const reading = await read({
      interval: 'hour',
      period: ['2019-07-24T23:00:00Z', '2019-07-25T22:00:00Z'],
      span: SPAN,
    });
    const found = timesOf(reading);
    expect([found.length, found[0], found.at(-1)]).toEqual([
      24,
      '2019-07-24T23:00:00Z',
      '2019-07-25T22:00:00Z',
    ]);
    const [query] = await measurementQueries(dwd.sent);
    expect(query).toMatchObject({ layer: 'PT1H_T2M', method: 'GET' });
    expect(query?.filter).toContain("SDO_CODE='1443'");
    expect(query?.filter).toMatch(/ZEITSTEMPEL.*2019-07-24T23:00:00Z.*2019-07-25T22:00:00Z/);
  });

  it('are asked for inside the record alone', async () => {
    serve({ PT1H_T2M: rowsBetween('1951-01-01T00:00:00', '1951-01-01T05:00:00', 60) });
    await read({
      interval: 'hour',
      period: ['1950-12-01T00:00:00Z', '1951-01-01T02:00:00Z'],
      span: SPAN,
    });
    const [query] = await measurementQueries(dwd.sent);
    expect(query?.filter).toMatch(/1951-01-01T00:00:00Z.*1951-01-01T02:00:00Z/);
  });

  it('are shared by two callers who ask for the same period, and not for another one', async () => {
    serve({ PT1H_T2M: rowsBetween('2019-07-24T20:00:00', '2019-07-26T03:00:00', 60) });
    const period = ['2019-07-24T23:00:00Z', '2019-07-25T22:00:00Z'] as const;
    const both = await Promise.all([
      read({ interval: 'hour', period, span: SPAN }),
      read({ interval: 'hour', period, span: SPAN }),
    ]);
    expect(both[0]).toEqual(both[1]);
    expect(dwd.sent).toHaveLength(1);
    await read({ interval: 'hour', period: ['2019-07-25T00:00:00Z', period[1]], span: SPAN });
    expect(dwd.sent).toHaveLength(2);
  });

  const archives = (): void => {
    dwd.answer(pastFolder('TU'), pastListing('TU', [pastFileName('TU', '1443')]));
    dwd.answer(
      `${pastFolder('TU')}${pastFileName('TU', '1443')}`,
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'TT_TU', from: '19510101' }],
          group: 'TU',
          rows: [['2024070112', 3, 20.5, 60]],
          station: '1443',
        }),
      ),
    );
    dwd.answer(recentFile('TU', '1443'), notFound());
  };

  it('of 366 days come from the map server, and of 367 from the archive files', async () => {
    // 366 days in German winter time, from the first hour that ends after midnight to midnight.
    const first = '2023-12-31T00:00:00Z';
    serve({ PT1H_T2M: [{ code: '1443', stamp: '2024-07-01T12:00:00', value: 20.5 }] });
    const year = { interval: 'hour', period: [first, '2024-12-30T23:00:00Z'], span: SPAN } as const;
    expect(await read(year)).toMatchObject({ source: 'wfs', values: [{ value: 20.5 }] });
    expect(dwd.sent).toHaveLength(1);

    archives();
    const longer = await read({ ...year, period: [first, '2024-12-31T23:00:00Z'] });
    expect(longer).toEqual({
      source: 'files',
      values: [{ level: 3, time: '2024-07-01T12:00:00Z', value: 20.5 }],
    });
    // Nothing more went to the map server.
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toHaveLength(1);
  });

  describe('of a long period at a station without archive files', () => {
    const LONG = {
      interval: 'hour',
      period: ['2023-01-01T00:00:00Z', '2025-12-31T23:00:00Z'],
      span: SPAN,
    } as const;
    const noArchives = (): void => {
      dwd.answer(pastFolder('TU'), pastListing('TU', [pastFileName('TU', '3987')]));
      dwd.answer(recentFile('TU', '1443'), notFound());
    };
    const ROWS = [
      { code: '1443', flag: 5, stamp: '2025-12-31T23:00:00', value: 3 },
      // The last hour of the first part and the first of the second.
      { code: '1443', stamp: '2024-01-02T00:00:00', value: 1 },
      { code: '1443', stamp: '2024-01-02T01:00:00', value: 2 },
      { code: '1443', stamp: '2023-01-01T00:00:00', value: 0 },
    ];

    it('come from the map server in parts of 366 days, with their flags', async () => {
      noArchives();
      serve({ PT1H_T2M: ROWS });
      expect(await read(LONG)).toEqual({
        source: 'wfs',
        values: [
          { flag: 3, level: 10, time: '2023-01-01T00:00:00Z', value: 0 },
          { flag: 3, level: 10, time: '2024-01-02T00:00:00Z', value: 1 },
          { flag: 3, level: 10, time: '2024-01-02T01:00:00Z', value: 2 },
          { flag: 5, level: 10, time: '2025-12-31T23:00:00Z', value: 3 },
        ],
      });
      const periods = (await measurementQueries(dwd.sent))
        .filter(({ layer }) => layer === 'PT1H_T2M')
        .map(({ filter }) => filter.match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/g)?.join(' '));
      expect(periods.toSorted()).toEqual([
        '2023-01-01T00:00:00Z 2024-01-02T00:00:00Z',
        '2024-01-02T01:00:00Z 2025-01-02T01:00:00Z',
        '2025-01-02T02:00:00Z 2025-12-31T23:00:00Z',
      ]);
    });

    it('are read two parts at a time, and a repeated call goes on where the first ended', async () => {
      noArchives();
      const answer = measurementAnswer({ PT1H_T2M: ROWS });
      const slowly: Answer = async (request) => {
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        return answer(request);
      };
      dwd.answer(CLIMATE, ...times(8, slowly));
      const sixYears = {
        ...LONG,
        period: ['2020-01-01T00:00:00Z', '2025-12-31T23:00:00Z'],
      } as const;
      const asked = () => dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de').length;

      const first = track(read(sixYears));
      await pass(0);
      expect(asked()).toBe(2);
      await pass(52_000);
      expect(first.error).toMatchObject({ data: { reason: 'upstream_timeout' } });
      expect(asked()).toBe(6);

      const second = track(read(sixYears));
      await pass(8000);
      await vi.waitFor(() => expect(second.status).toBe('resolved'));
      expect(second.value?.values.map(({ value }) => value)).toEqual([0, 1, 2, 3]);
      expect(asked()).toBe(6);
    });
  });

  it('of a long period of which the record has 366 days or less come from the map server', async () => {
    serve({ PT1H_T2M: [{ code: '1443', stamp: '1951-07-01T12:00:00', value: 20.5 }] });
    const reading = await read({
      interval: 'hour',
      period: ['1900-01-01T00:00:00Z', '1951-12-31T23:00:00Z'],
      span: SPAN,
    });
    expect(reading).toMatchObject({ source: 'wfs', values: [{ value: 20.5 }] });
  });

  it('that the inventory does not list are counted, and the count is absent when there are none', async () => {
    archives();
    const period = ['2023-01-01T00:00:00Z', '2025-12-31T23:00:00Z'] as const;
    expect(await read({ interval: 'hour', period, span: SPAN })).not.toHaveProperty(
      'outsideRecord',
    );
    const ended = await read({
      interval: 'hour',
      period,
      span: ['1951-01-01T00:00:00Z', '2024-06-30T23:00:00Z'],
    });
    expect(ended).toEqual({ outsideRecord: 1, source: 'files', values: [] });
  });

  describe('archive-only hourly series (wind_gust_max and vapor_pressure)', () => {
    const FX_SPAN = ['1990-06-02T00:00:00Z', '2026-12-23T23:00:00Z'] as const;

    it('route short windows directly to archive files without any WFS request', async () => {
      dwd.answer(
        recentFile('FX', '1443'),
        zipAnswer(
          hourlyArchive({
            clock: [{ column: 'FX_911', from: '19900602', info: 'in UTC' }],
            group: 'FX',
            rows: [
              ['2025062200', 3, 4.0],
              ['2026122322', 1, 10.0],
              ['2026122323', 1, 11.7],
            ],
            station: '1443',
          }),
        ),
      );
      const reading = await read({
        element: 'wind_gust_max',
        interval: 'hour',
        period: ['2026-12-23T22:00:00Z', '2026-12-23T23:00:00Z'],
        span: FX_SPAN,
      });
      expect(reading).toEqual({
        source: 'files',
        values: [
          { level: 1, time: '2026-12-23T22:00:00Z', value: 36 },
          { level: 1, time: '2026-12-23T23:00:00Z', value: 42.1 },
        ],
      });
      expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);
    });

    it('return source files with no requests when the period is outside the span', async () => {
      expect(
        await read({
          element: 'vapor_pressure',
          interval: 'hour',
          period: ['1950-01-01T00:00:00Z', '1950-01-02T23:00:00Z'],
          span: FX_SPAN,
        }),
      ).toEqual({ source: 'files', values: [] });
      expect(dwd.sent).toEqual([]);
    });

    it('never fall back to WFS when archive files are absent', async () => {
      dwd.answer(pastFolder('FX'), pastListing('FX', [pastFileName('FX', '3987', '19900602')]));
      dwd.answer(recentFile('FX', '1443'), notFound());
      const reading = await read({
        element: 'wind_gust_max',
        interval: 'hour',
        period: ['2026-12-23T22:00:00Z', '2026-12-23T23:00:00Z'],
        span: FX_SPAN,
      });
      expect(reading).toEqual({ source: 'files', values: [] });
      expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);
    });

    it('fail with upstream_unavailable when the inventory span is absent', async () => {
      await expect(
        read({
          element: 'wind_gust_max',
          interval: 'hour',
          period: ['2026-12-23T22:00:00Z', '2026-12-23T23:00:00Z'],
        }),
      ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
      expect(dwd.sent).toEqual([]);
    });
  });
});

const TEN = 10;
/** The inventory is about a day behind the map server. */
const TEN_MINUTE_SPAN = ['2001-11-01T00:00:00Z', '2026-12-23T09:00:00Z'] as const;

describe('10-minute values', () => {
  const file = (rows: readonly (readonly [string, number])[]) =>
    zipAnswer(
      nowArchive({
        group: 'TU',
        rows: rows.map(([stamp, value]) => [stamp, 1001.4, value, 4.5, 92, 4.1]),
        station: '1443',
      }),
    );
  /** The file of today, from midnight to 08:10 UTC, with values that differ from the checked ones. */
  const today = () =>
    file(
      Array.from({ length: 50 }, (_, at) => {
        const time = new Date(Date.UTC(2026, 11, 24) + at * TEN * 60_000).toISOString();
        return [time.slice(0, 16).replaceAll(/[-T:]/g, ''), 7] as const;
      }),
    );
  const checkedUntil = (last: string) => ({
    PT10M_T2M: rowsBetween('2026-12-22T00:00:00', last, TEN, { flag: 11, level: 2, value: 5 }),
  });

  it('go on where the map server ends, without a hole or a step twice', async () => {
    serve(checkedUntil('2026-12-24T05:50:00'));
    dwd.answer(nowFile('TU', '1443'), today());
    const reading = await read({
      interval: '10min',
      period: ['2026-12-23T00:00:00Z', NOW],
      span: TEN_MINUTE_SPAN,
    });
    expect(reading.source).toBe('wfs_and_files');
    expect(stepText(reading.preliminaryFrom ?? 0, '10min')).toBe('2026-12-24T06:00:00Z');
    const expected = rowsBetween('2026-12-23T00:00:00', '2026-12-24T08:10:00', TEN).map(
      ({ stamp }) => `${stamp}Z`,
    );
    expect(expected).toHaveLength(144 + 50);
    expect(timesOf(reading)).toEqual(expected);
    // Where both have a value the checked one stands, and only that one has codes.
    const at = (time: string) => reading.values.find((value) => value.time === time);
    expect(at('2026-12-24T05:50:00Z')).toEqual({
      flag: 11,
      level: 2,
      time: '2026-12-24T05:50:00Z',
      value: 5,
    });
    expect(at('2026-12-24T06:00:00Z')).toEqual({ time: '2026-12-24T06:00:00Z', value: 7 });
  });

  it('are read beyond the inventory, which is a day behind', async () => {
    serve(checkedUntil('2026-12-23T23:50:00'));
    dwd.answer(nowFile('TU', '1443'), notFound());
    const reading = await read({
      interval: '10min',
      period: ['2026-12-23T08:00:00Z', NOW],
      span: TEN_MINUTE_SPAN,
    });
    expect(timesOf(reading).at(-1)).toBe('2026-12-23T23:50:00Z');
    expect(reading).toMatchObject({ source: 'wfs' });
    // A station without the file has nothing newer, which is no failure.
    expect(reading).not.toHaveProperty('newestUnreadable');
    expect(reading).not.toHaveProperty('preliminaryFrom');
  });

  it('come from the file alone when the map server has none of the period yet', async () => {
    serve(checkedUntil('2026-12-23T23:50:00'));
    dwd.answer(nowFile('TU', '1443'), today());
    const reading = await read({
      interval: '10min',
      period: ['2026-12-24T07:00:00Z', '2026-12-24T07:30:00Z'],
      span: TEN_MINUTE_SPAN,
    });
    expect(reading.source).toBe('files');
    expect(timesOf(reading)).toEqual([
      '2026-12-24T07:00:00Z',
      '2026-12-24T07:10:00Z',
      '2026-12-24T07:20:00Z',
      '2026-12-24T07:30:00Z',
    ]);
  });

  it('say so when the file cannot be read, and keep what the map server has', async () => {
    serve(checkedUntil('2026-12-24T05:50:00'));
    dwd.answer(nowFile('TU', '1443'), htmlPage(504));
    const reading = await read({
      interval: '10min',
      period: ['2026-12-24T05:30:00Z', NOW],
      span: TEN_MINUTE_SPAN,
    });
    expect(reading).toMatchObject({ newestUnreadable: true, source: 'wfs' });
    expect(timesOf(reading)).toEqual([
      '2026-12-24T05:30:00Z',
      '2026-12-24T05:40:00Z',
      '2026-12-24T05:50:00Z',
    ]);
  });

  it('are lost without the map server, since the file has not all of them', async () => {
    dwd.answer(CLIMATE, htmlPage(504));
    dwd.answer(nowFile('TU', '1443'), today());
    await expect(
      read({ interval: '10min', period: ['2026-12-23T00:00:00Z', NOW], span: TEN_MINUTE_SPAN }),
    ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('of days long past are not looked for in the file', async () => {
    serve({ PT10M_T2M: rowsBetween('2019-07-25T00:00:00', '2019-07-25T01:00:00', TEN) });
    const reading = await read({
      interval: '10min',
      period: ['2019-07-25T00:00:00Z', '2019-07-25T00:30:00Z'],
      span: TEN_MINUTE_SPAN,
    });
    expect(timesOf(reading)).toHaveLength(4);
    expect(dwd.sent).toHaveLength(1);
  });

  it('of a station that ended are never looked for in the file, nor after its last value', async () => {
    serve({ PT10M_T2M_X: [] });
    const ended = ['2010-01-01T00:00:00Z', '2016-12-31T23:50:00Z'] as const;
    expect(
      await read({
        element: 'temperature_max',
        interval: '10min',
        period: ['2026-12-24T00:00:00Z', NOW],
        span: ended,
      }),
    ).toEqual({ source: 'wfs', values: [] });
    expect(dwd.sent).toEqual([]);
  });

  it('are the same whichever of the two answers comes first, in any order of rows', async () => {
    const random = seededRandom(3);
    const shuffled = measurementAnswer(checkedUntil('2026-12-24T05:50:00'), { random });
    const reading = {
      interval: '10min',
      period: ['2026-12-23T12:00:00Z', NOW],
      span: TEN_MINUTE_SPAN,
    } as const;
    dwd.answer(CLIMATE, shuffled);
    dwd.answer(nowFile('TU', '1443'), delayed(3000, today()));
    const call = track(read(reading));
    await pass(3000);
    await vi.waitFor(() => expect(call.status).toBe('resolved'));
    const found = call.value?.values.map(({ time }) => time) ?? [];
    expect(found.toSorted()).toEqual(found);
    expect(new Set(found).size).toBe(found.length);
    expect(found).toHaveLength(72 + 50);
  });
});

describe('the newest value', () => {
  const newest = async (interval: ClimateInterval, span: readonly [string, string]) => {
    const step = await series.findNewestStep(
      {
        element: 'temperature',
        interval,
        now: new Date(),
        span: { first: span[0], last: span[1] },
        stationId: 'cdc:1443',
      },
      startCall(LIMITS).deadline,
    );
    return stepText(step, interval);
  };
  const file = (stamp: string) =>
    zipAnswer(
      nowArchive({ group: 'TU', rows: [[stamp, 1001.4, 7, 4.5, 92, 4.1]], station: '1443' }),
    );

  it('of 10 minutes is that of the file when it is later than the inventory', async () => {
    dwd.answer(nowFile('TU', '1443'), file('202612240810'));
    expect(await newest('10min', TEN_MINUTE_SPAN)).toBe('2026-12-24T08:10:00Z');
  });

  it.each<[string, Answer]>([
    ['is older', file('202612230000')],
    ['does not exist', notFound()],
    ['cannot be read', htmlPage(504)],
  ])('is that of the inventory when the file %s', async (_, answer) => {
    dwd.answer(nowFile('TU', '1443'), answer);
    expect(await newest('10min', TEN_MINUTE_SPAN)).toBe('2026-12-23T09:00:00Z');
  });

  it('of other intervals, and of a station that ended, is that of the inventory without a request', async () => {
    expect(await newest('day', ['1874-01-01', '2026-12-23'])).toBe('2026-12-23');
    expect(await newest('10min', ['2010-01-01T00:00:00Z', '2016-12-31T23:50:00Z'])).toBe(
      '2016-12-31T23:50:00Z',
    );
    expect(dwd.sent).toEqual([]);
  });
});

describe('global_radiation in readSeries', () => {
  it('routes daily global_radiation to daily solar files and merges WFS tails', async () => {
    dwd.answer(
      dailySolarStationListFile(),
      dailySolarStationListAnswer([
        ['01443', '19730101', '20261130', 'Freiburg', 'Baden-Württemberg'],
      ]),
    );
    dwd.answer(
      dailySolarFile('1443'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20261129', 1, 261],
            ['20261130', 1, -999],
          ],
          station: '1443',
        }),
      ),
    );
    const wfsRows = Array.from({ length: 144 }, (_, slot) => ({
      code: '1443',
      flag: 111,
      level: 3,
      stamp: new Date(Date.parse('2026-11-30T00:00:00Z') + slot * 600_000)
        .toISOString()
        .slice(0, 19),
      value: slot === 72 ? 177.9 : 0,
    }));
    dwd.answer(
      CLIMATE,
      ...times(
        3,
        measurementAnswer(
          { 'PT10M_RAD-G': wfsRows },
          { series: [['1443', 'PT10M_RAD-G', '2008-10-21T00:00:00', '2026-12-23T23:50:00']] },
        ),
      ),
    );
    const reading = await read({
      element: 'global_radiation',
      interval: 'day',
      period: ['2026-11-29', '2026-11-30'],
      span: ['1973-01-01', '2026-12-23'],
    });
    expect(reading).toEqual({
      source: 'wfs_and_files',
      values: [
        { level: 1, time: '2026-11-29', value: 725 },
        { time: '2026-11-30', value: 494.2 },
      ],
    });
  });

  it('merges GS_10 from solar/now on 10min', async () => {
    serve({
      'PT10M_RAD-G': [
        { code: '1443', flag: 111, level: 3, stamp: '2026-12-24T05:50:00', value: 0 },
      ],
    });
    dwd.answer(
      nowFile('SOLAR', '1443'),
      zipAnswer(
        nowArchive({
          group: 'SOLAR',
          rows: [['202612240600', 0, 18.7, 0.167, -999]],
          station: '1443',
        }),
      ),
    );
    const withNow = await read({
      element: 'global_radiation',
      interval: '10min',
      period: ['2026-12-24T05:50:00Z', '2026-12-24T06:00:00Z'],
      span: ['2008-10-21T00:00:00Z', '2026-12-23T23:50:00Z'],
    });
    expect(withNow).toMatchObject({
      source: 'wfs_and_files',
      values: [
        { flag: 111, level: 3, time: '2026-12-24T05:50:00Z', value: 0 },
        { time: '2026-12-24T06:00:00Z', value: 51.9 },
      ],
    });
  });

  it('degrades cleanly to wfs on 10min when no solar/now file exists', async () => {
    serve({
      'PT10M_RAD-G': [
        { code: '1443', flag: 111, level: 3, stamp: '2026-12-24T05:50:00', value: 9 },
      ],
    });
    dwd.answer(nowFile('SOLAR', '1443'), notFound());
    const withoutNow = await read({
      element: 'global_radiation',
      interval: '10min',
      period: ['2026-12-24T05:50:00Z', '2026-12-24T06:00:00Z'],
      span: ['2008-10-21T00:00:00Z', '2026-12-23T23:50:00Z'],
    });
    expect(withoutNow).toEqual({
      source: 'wfs',
      values: [{ flag: 111, level: 3, time: '2026-12-24T05:50:00Z', value: 25 }],
    });
    expect(withoutNow).not.toHaveProperty('newestUnreadable');
  });
});

describe('soil daily elements in readSeries', () => {
  it('routes recent-only, multi-year, future, and non-soil requests without WFS calls', async () => {
    dwd.answer(
      soilRecentFile('1443'),
      soilGzipAnswer(
        soilDailyGzip({
          rows: [
            ['20260101', 118, 101, '1.1', 0],
            ['20260831', 59, 34, '3.9', 0],
            ['20261223', 112, 96, '0.7', 0],
          ],
          station: '1443',
        }),
      ),
    );
    const recent = await read({
      element: 'soil_moisture',
      interval: 'day',
      period: ['2026-08-01', '2026-08-31'],
    });
    expect(recent).toEqual({
      recentOnlyFirst: '2026-01-01',
      source: 'files',
      span: { first: '2026-01-01', last: '2026-12-23' },
      values: [
        { time: '2026-01-01', value: 118 },
        { time: '2026-08-31', value: 59 },
        { time: '2026-12-23', value: 112 },
      ],
    });
    // Future period (past NOW = 2026-12-24) still returns the file's span so coverage reports not_published_yet instead of not_measured.
    const future = await read({
      element: 'soil_moisture',
      interval: 'day',
      period: ['2026-12-26', '2026-12-27'],
    });
    expect(future.span).toEqual({ first: '2026-01-01', last: '2026-12-23' });
    expect(dwd.sent).toHaveLength(1);

    // Earlier period triggers historical and drops recentOnlyFirst.
    dwd.answer(
      soilHistoricalFile('1443'),
      soilGzipAnswer(
        soilDailyGzip({
          rows: [
            ['19910101', 115, 120, '1.1', 0],
            ['20030831', 47, 25, '4.2', 0],
          ],
          station: '1443',
        }),
      ),
    );
    const multiYear = await read({
      element: 'soil_moisture',
      interval: 'day',
      period: ['2003-08-31', '2026-08-31'],
    });
    expect(multiYear.recentOnlyFirst).toBeUndefined();
    expect(multiYear.span).toEqual({ first: '1991-01-01', last: '2026-12-23' });
    expect(multiYear.values.map(({ time, value }) => [time, value])).toContainEqual([
      '2003-08-31',
      47,
    ]);
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);
  });

  it('refuses non-day intervals for soil elements with zero requests', async () => {
    for (const interval of ['10min', 'hour', 'month', 'year'] as const) {
      await expect(
        read({
          element: 'soil_moisture',
          interval,
          period:
            interval === 'year'
              ? ['2026', '2026']
              : interval === 'month'
                ? ['2026-08', '2026-08']
                : ['2026-08-01T00:00:00Z', '2026-08-01T01:00:00Z'],
        }),
      ).rejects.toMatchObject({ data: { available: ['day'], reason: 'element_not_in_interval' } });
    }
    expect(dwd.sent).toEqual([]);
  });
});
