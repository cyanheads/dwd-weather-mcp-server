/**
 * @fileoverview Daily modelled soil values: Latin-1 active station list, raw gzipped 33-column
 * AMBETI parsing, single-pass multi-element reuse, lazy `historical` loading with `recent`
 * precedence, ended/non-soil handling, stale refresh fallback, and 64x worst-case parser timing.
 * @module tests/services/climate/soil-daily.test
 */

import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readValues } from '@/services/climate/series-record.js';
import { dateToStep, stepText } from '@/services/climate/time-steps.js';
import {
  notFound,
  type SoilStationRow,
  soilDailyGzip,
  soilGzipAnswer,
  soilHistoricalFile,
  soilRecentFile,
  soilStationListAnswer,
  soilStationListFile,
} from '../../helpers/climate-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

/** Measures 64x CPU growth (5k -> 320k, doubling) using process.threadCpuUsage(). */
function measureGrowth64x<T>(run: (input: T) => void, build: (size: number) => T): number {
  const sizes = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];
  const inputs = sizes.map(build);
  const measure = (input: T, iters: number): number => {
    const before = process.threadCpuUsage();
    for (let i = 0; i < iters; i++) run(input);
    const { system, user } = process.threadCpuUsage(before);
    return system + user;
  };
  let iters = 1;
  while (measure(inputs[0] as T, iters) < 2_000) iters *= 2;
  const best = (input: T) => Math.min(...Array.from({ length: 3 }, () => measure(input, iters)));
  const times = inputs.map((input) => {
    const us = best(input);
    // Per-size CPU check ensures no intermediate size spikes super-linearly.
    expect(us).toBeLessThan(2_000_000 * iters);
    return us;
  });
  return (times.at(-1) as number) / Math.max(1, times[0] as number);
}

useFakeClock('2027-01-02T09:00:00Z');
const dwd = useFakeDwd();

let soilDaily: typeof import('@/services/climate/soil-daily.js');
let sourceStatus: typeof import('@/services/dwd/source-status.js');
beforeEach(async () => {
  vi.resetModules();
  soilDaily = await import('@/services/climate/soil-daily.js');
  sourceStatus = await import('@/services/dwd/source-status.js');
});

const CHANGED = expect.objectContaining({
  data: expect.objectContaining({ reason: 'upstream_changed' }),
});

describe('parseSoilDailyStationList', () => {
  it('parses Latin-1 semicolon-delimited rows with umlauts and strips padding', () => {
    const text = Buffer.from(
      [
        'Stationsindex; Höhe in m;Breite   ;Länge    ;Name ;Bundesland',
        '           44;        44;    52.93;     8.24;Großenkneten                                ;Niedersachsen',
        '          131;       296;    51.09;    12.93;Geringswalde-Altgeringswalde                ;Sachsen',
        '         1443;       237;    48.02;     7.83;Freiburg                                    ;Baden-Württemberg',
        '        19856;       625;    47.61;    12.98;Schönau am Königssee                        ;Bayern',
        '',
      ].join('\r\n'),
      'latin1',
    ).toString('latin1');
    expect([...soilDaily.parseSoilDailyStationList(text)]).toEqual([
      'cdc:44',
      'cdc:131',
      'cdc:1443',
      'cdc:19856',
    ]);
  });

  it.each([
    ['missing Stationsindex column', 'ID;Name\r\n1443;Freiburg\r\n'],
    ['missing Name column', 'Stationsindex;Bundesland\r\n1443;BW\r\n'],
    ['non-numeric Stationsindex', 'Stationsindex;Name\r\nabc;Freiburg\r\n'],
    ['empty table', 'Stationsindex;Name\r\n'],
    ['row with wrong field count', 'Stationsindex;Name\r\n1443\r\n'],
    ['truncated without trailing newline', 'Stationsindex;Name\r\n1443;Freiburg'],
  ])('rejects %s as upstream_changed', (_, text) => {
    expect(() => soilDaily.parseSoilDailyStationList(text)).toThrow();
    try {
      soilDaily.parseSoilDailyStationList(text);
    } catch (error) {
      expect(error).toEqual(CHANGED);
    }
  });

  it.each<[string, (size: number) => string]>([
    [
      'long single line ending in LF',
      (size) => `Stationsindex;Name\n1443;Freiburg${' '.repeat(size)}end\n`,
    ],
    [
      'repeated blank CRLF lines',
      (size) => `Stationsindex;Name\r\n1443;Freiburg\r\n${'  \r\n'.repeat(Math.floor(size / 4))}`,
    ],
    ['long padded station id', (size) => `Stationsindex;Name\n${' '.repeat(size)}1443;Freiburg\n`],
  ])(
    'stays linear over 64x growth for %s',
    (_, build) => {
      const ratio = measureGrowth64x((text) => {
        soilDaily.parseSoilDailyStationList(text);
      }, build);
      expect(ratio).toBeLessThan(256);
    },
    0,
  );
});

describe('parseSoilDailyGzip', () => {
  it('extracts all four columns in one pass, keeps values above 100 and 0, skips -999 and blank cells, and emits no quality codes', () => {
    const gz = soilDailyGzip({
      rows: [
        ['20260101', 118, 126, '0.0', 0],
        ['20260102', 128, 163, '1.1', 14],
        ['20260103', -999, '', '4.7', -999],
        ['20260831', 59, 34, '3.9', 0],
      ],
      station: '1443',
    });
    const parsed = soilDaily.parseSoilDailyGzip(gz, '1443');
    expect(parsed.firstStep).toBe(dateToStep('2026-01-01', 'day'));
    expect(parsed.lastStep).toBe(dateToStep('2026-08-31', 'day'));
    const dump = (element: (typeof soilDaily.SOIL_DAILY_ELEMENTS)[number]) =>
      Array.from(readValues(parsed.records[element]), ({ step, ...rest }) => ({
        date: stepText(step, 'day'),
        ...rest,
      }));
    expect(dump('soil_moisture')).toEqual([
      { date: '2026-01-01', value: 118 },
      { date: '2026-01-02', value: 128 },
      { date: '2026-08-31', value: 59 },
    ]);
    expect(dump('soil_moisture_sand')).toEqual([
      { date: '2026-01-01', value: 126 },
      { date: '2026-01-02', value: 163 },
      { date: '2026-08-31', value: 34 },
    ]);
    expect(dump('potential_evapotranspiration')).toEqual([
      { date: '2026-01-01', value: 0 },
      { date: '2026-01-02', value: 1.1 },
      { date: '2026-01-03', value: 4.7 },
      { date: '2026-08-31', value: 3.9 },
    ]);
    expect(dump('frost_depth')).toEqual([
      { date: '2026-01-01', value: 0 },
      { date: '2026-01-02', value: 14 },
      { date: '2026-08-31', value: 0 },
    ]);
  });

  it('rejects non-gzip, corrupt gzip, invalid UTF-8, wrong station id, impossible date, non-numeric value, and missing column', () => {
    const nonGzip = new TextEncoder().encode('Stationsindex;Datum\n');
    const valid = soilDailyGzip({ rows: [['20260831', 59, 34, '3.9', 0]], station: '1443' });
    const truncatedGzip = valid.subarray(0, Math.max(20, valid.byteLength - 6));
    const invalidUtf8 = gzipSync(Buffer.from([0xff, 0xfe, 0x0a]));
    const wrongStation = soilDailyGzip({
      rows: [['20260831', 59, 34, '3.9', 0]],
      station: '1443',
      stationInRows: '3987',
    });
    const badDate = soilDailyGzip({ rows: [['20260230', 59, 34, '3.9', 0]], station: '1443' });
    const badValue = soilDailyGzip({ rows: [['20260831', 'k.A.', 34, '3.9', 0]], station: '1443' });
    const missingColumn = gzipSync(
      Buffer.from('Stationsindex;Datum;BFGL_AG\r\n1443;20260831;59\r\n', 'utf-8'),
    );
    for (const bad of [
      nonGzip,
      truncatedGzip,
      new Uint8Array(invalidUtf8),
      wrongStation,
      badDate,
      badValue,
      new Uint8Array(missingColumn),
    ]) {
      let caught: unknown;
      try {
        soilDaily.parseSoilDailyGzip(bad, '1443');
      } catch (error) {
        caught = error;
      }
      expect(caught).toEqual(CHANGED);
    }
  });

  it.each<[string, (size: number) => Uint8Array]>([
    [
      'long single line ending in LF',
      (size) =>
        new Uint8Array(
          gzipSync(
            Buffer.from(
              `Stationsindex;Datum;BFGL_AG;BFGS_AG;VPGFAO;ZFUMI;eor\n1443;20260831;59;34;3.9;0;eor${' '.repeat(size)}\n`,
              'utf-8',
            ),
          ),
        ),
    ],
    [
      'repeated blank CRLF lines',
      (size) =>
        new Uint8Array(
          gzipSync(
            Buffer.from(
              `Stationsindex;Datum;BFGL_AG;BFGS_AG;VPGFAO;ZFUMI;eor\r\n1443;20260831;59;34;3.9;0;eor\r\n${'  \r\n'.repeat(Math.floor(size / 4))}`,
              'utf-8',
            ),
          ),
        ),
    ],
  ])(
    'stays linear over 64x growth for %s',
    (_, build) => {
      const ratio = measureGrowth64x((bytes) => {
        soilDaily.parseSoilDailyGzip(bytes, '1443');
      }, build);
      expect(ratio).toBeLessThan(256);
    },
    0,
  );
});

describe('readSoilDaily and findNewestSoilStep', () => {
  const read = async (
    element: (typeof soilDaily.SOIL_DAILY_ELEMENTS)[number],
    stationId: string,
    from: string,
    to: string,
  ) => {
    const reading = await soilDaily.readSoilDaily(
      {
        element,
        period: { from: dateToStep(from, 'day'), to: dateToStep(to, 'day') },
        stationId,
      },
      startCall().deadline,
    );
    return {
      recentOnlyFirst: reading.recentOnlyFirst,
      source: reading.source,
      span: reading.span,
      values: Array.from(readValues(reading.record), ({ step, value }) => [
        stepText(step, 'day'),
        value,
      ]),
    };
  };

  it('fetches only recent using unpadded station id when period starts on or after recent first, and shares one fetch across all 4 elements', async () => {
    dwd.answer(
      soilRecentFile('131'),
      soilGzipAnswer(
        soilDailyGzip({
          rows: [
            ['20260101', 110, 95, '0.4', 2],
            ['20260831', 59, 34, '3.9', 0],
            ['20261231', 118, 101, '1.1', 0],
          ],
          station: '131',
        }),
      ),
    );
    const results = await Promise.all(
      soilDaily.SOIL_DAILY_ELEMENTS.map((element) =>
        read(element, 'cdc:131', '2026-08-01', '2026-08-31'),
      ),
    );
    expect(dwd.sent.map(({ url }) => url.pathname)).toEqual([
      '/climate_environment/CDC/derived_germany/soil/daily/recent/derived_germany_soil_daily_recent_v2_131.txt.gz',
    ]);
    for (const result of results) {
      expect(result.source).toBe('files');
      expect(result.recentOnlyFirst).toBe('2026-01-01');
      expect(result.span).toEqual({ first: '2026-01-01', last: '2026-12-31' });
    }
    expect(results[0]?.values).toEqual([
      ['2026-01-01', 110],
      ['2026-08-31', 59],
      ['2026-12-31', 118],
    ]);
    expect(results[2]?.values[1]).toEqual(['2026-08-31', 3.9]);
    expect(
      sourceStatus.listSourceStatus().find(({ source }) => source === 'soil_daily')?.lastReadAt,
    ).toBeInstanceOf(Date);
  });

  it('fetches historical lazily when period precedes recent, gives recent precedence on overlap, and shares 2 fetches across all 4 elements', async () => {
    dwd.answer(
      soilRecentFile('1443'),
      soilGzipAnswer(
        soilDailyGzip({
          rows: [
            // Overlaps with historical 20251231 — recent value (115) must win over historical (99).
            ['20251231', 115, 100, '0.8', 0],
            ['20260101', 118, 101, '1.1', 0],
            ['20260831', 59, 34, '3.9', 0],
          ],
          station: '1443',
        }),
      ),
    );
    dwd.answer(
      soilHistoricalFile('1443'),
      soilGzipAnswer(
        soilDailyGzip({
          rows: [
            ['19910101', 115, 120, '1.1', 0],
            ['20030831', 47, 25, '4.2', 0],
            ['20180831', 43, 22, '4.5', 0],
            ['20251231', 99, 88, '0.2', 5],
          ],
          station: '1443',
        }),
      ),
    );
    const results = await Promise.all(
      soilDaily.SOIL_DAILY_ELEMENTS.map((element) =>
        read(element, 'cdc:1443', '2003-08-31', '2026-08-31'),
      ),
    );
    expect(dwd.sent.map(({ url }) => url.pathname).toSorted()).toEqual([
      '/climate_environment/CDC/derived_germany/soil/daily/historical/derived_germany_soil_daily_historical_v2_1443.txt.gz',
      '/climate_environment/CDC/derived_germany/soil/daily/recent/derived_germany_soil_daily_recent_v2_1443.txt.gz',
    ]);
    expect(results[0]).toEqual({
      recentOnlyFirst: undefined,
      source: 'files',
      span: { first: '1991-01-01', last: '2026-08-31' },
      values: [
        ['1991-01-01', 115],
        ['2003-08-31', 47],
        ['2018-08-31', 43],
        ['2025-12-31', 115],
        ['2026-01-01', 118],
        ['2026-08-31', 59],
      ],
    });
  });

  it('handles missing historical (404) cleanly without setting recentOnlyFirst', async () => {
    dwd.answer(
      soilRecentFile('20098'),
      soilGzipAnswer(soilDailyGzip({ rows: [['20260101', 90, 80, '0.5', 0]], station: '20098' })),
    );
    dwd.answer(soilHistoricalFile('20098'), notFound());
    const result = await read('soil_moisture', 'cdc:20098', '2025-01-01', '2026-01-01');
    expect(result).toEqual({
      recentOnlyFirst: undefined,
      source: 'files',
      span: { first: '2026-01-01', last: '2026-01-01' },
      values: [['2026-01-01', 90]],
    });
  });

  it('returns empty spanless reading on 404 (non-soil station) and caches the miss', async () => {
    dwd.answer(soilRecentFile('1346'), notFound());
    const [first, second] = await Promise.all([
      read('soil_moisture', 'cdc:1346', '2026-08-01', '2026-08-31'),
      read('frost_depth', 'cdc:1346', '2026-08-01', '2026-08-31'),
    ]);
    expect(first).toEqual({
      recentOnlyFirst: undefined,
      source: 'files',
      span: undefined,
      values: [],
    });
    expect(second).toEqual(first);
    expect(dwd.sent).toHaveLength(1);
  });

  it('reads ended station last day via findNewestSoilStep and reuses cached recent in readSoilDaily', async () => {
    dwd.answer(
      soilRecentFile('2362'),
      soilGzipAnswer(
        soilDailyGzip({
          rows: [
            ['20260101', 112, 99, '0.6', 0],
            ['20260906', 64, 41, '2.8', 0],
          ],
          station: '2362',
        }),
      ),
    );
    dwd.answer(soilRecentFile('1346'), notFound());
    const newest = await soilDaily.findNewestSoilStep(
      'soil_moisture',
      'cdc:2362',
      startCall().deadline,
    );
    expect(newest).toBe(dateToStep('2026-09-06', 'day'));
    // Reuses the cached recent file without a second fetch.
    const reading = await read('soil_moisture', 'cdc:2362', '2026-08-01', '2026-09-06');
    expect(reading.span).toEqual({ first: '2026-01-01', last: '2026-09-06' });
    expect(dwd.sent).toHaveLength(1);

    const missing = await soilDaily.findNewestSoilStep(
      'soil_moisture',
      'cdc:1346',
      startCall().deadline,
    );
    expect(missing).toBeUndefined();
  });

  it('serves stale station list and records refresh failure when opendata fails after next climate update', async () => {
    const rows: readonly SoilStationRow[] = [
      ['1443', 237, '48.02', '7.83', 'Freiburg', 'Baden-Württemberg'],
      ['3987', 81, '52.38', '13.06', 'Potsdam', 'Brandenburg'],
    ];
    dwd.answer(soilStationListFile(), soilStationListAnswer(rows), htmlPage(504));
    const first = await soilDaily.getSoilDailyStationList(startCall().deadline);
    expect([...first]).toEqual(['cdc:1443', 'cdc:3987']);
    await pass(75 * 60 * 1000);
    const call = startCall();
    const stale = await soilDaily.getSoilDailyStationList(call.deadline);
    expect(stale).toBe(first);
    expect(call.deadline.fallbacks.has('soil_daily')).toBe(true);
  });
});
