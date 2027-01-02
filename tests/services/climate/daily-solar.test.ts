/**
 * @fileoverview Daily global radiation: Latin-1 station list without `Abgabe`, `tageswerte_ST_*_row.zip`
 * parsing with exact `25/9` conversion, 144-slot UTC WFS `OBS_DEU_PT10M_RAD-G` tail aggregation,
 * 31-day WFS cap across all station kinds, and worst-case regex timing.
 * @module tests/services/climate/daily-solar.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { describeCoverage } from '@/services/climate/coverage.js';
import { readValues } from '@/services/climate/series-record.js';
import { dateToStep, stepText } from '@/services/climate/time-steps.js';
import { isReporting } from '@/services/stations/inventory.js';
import {
  dailySolarArchive,
  dailySolarFile,
  dailySolarStationListAnswer,
  dailySolarStationListFile,
  notFound,
  zipAnswer,
} from '../../helpers/climate-files.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  measurementQueries,
} from '../../helpers/measurement-server.js';
import { CLIMATE, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2027-01-02T09:00:00Z');
const dwd = useFakeDwd();

let dailySolar: typeof import('@/services/climate/daily-solar.js');
let sourceStatus: typeof import('@/services/dwd/source-status.js');
beforeEach(async () => {
  vi.resetModules();
  dailySolar = await import('@/services/climate/daily-solar.js');
  sourceStatus = await import('@/services/dwd/source-status.js');
});

/** Generates 144 UTC 10-minute WFS rows (`00:00`–`23:50`) whose raw `J/cm²` sum equals `totalJCm2`. */
function radGDay(
  code: string,
  date: string,
  totalJCm2: number,
  options: {
    readonly flagAt?: Readonly<Record<number, number>>;
    readonly omitSlot?: number;
    readonly repeatSlot?: number;
  } = {},
): MeasuredRow[] {
  const dayMs = Date.parse(`${date}T00:00:00Z`);
  // Spread across 10 daytime slots (08:00..09:30 UTC) with non-integer tenths to catch premature rounding.
  const perDaytime = Math.floor((totalJCm2 / 10) * 10) / 10;
  const remainder = Number((totalJCm2 - perDaytime * 9).toFixed(1));
  const rows: MeasuredRow[] = [];
  for (let slot = 0; slot < 144; slot++) {
    if (slot === options.omitSlot) continue;
    const stamp = new Date(dayMs + slot * 600_000).toISOString().slice(0, 19);
    let value = 0;
    if (slot >= 48 && slot < 57) value = perDaytime;
    else if (slot === 57) value = remainder;
    const row: MeasuredRow = {
      code,
      flag: options.flagAt?.[slot] ?? 111,
      level: 3,
      stamp,
      value,
    };
    rows.push(row);
    if (slot === options.repeatSlot) rows.push(row);
  }
  return rows;
}

const CHANGED = expect.objectContaining({
  data: expect.objectContaining({ reason: 'upstream_changed' }),
});

describe('parseDailySolarStationList', () => {
  it('parses Latin-1 fixed-width rows without an Abgabe column', () => {
    const text = Buffer.from(
      [
        'Stations_id von_datum bis_datum Stationshoehe geoBreite geoLaenge Stationsname Bundesland',
        '----------- --------- --------- ------------- --------- --------- ----------------------------------------- ----------',
        `${'03987 19451231 20261130             81     52.3812   13.0622 Potsdam                                  Brandenburg'.padEnd(900)}`,
        `${'07365 20090101 20261130            130     51.4998    7.2698 Bochum                                   Nordrhein-Westfalen'.padEnd(900)}`,
        `${'15444 20221029 20261130            593     48.4418    9.9216 Ulm-Mähringen                            Baden-Württemberg'.padEnd(900)}`,
      ].join('\r\n'),
      'latin1',
    ).toString('latin1');
    expect(Object.fromEntries(dailySolar.parseDailySolarStationList(text))).toEqual({
      'cdc:15444': { first: '2022-10-29', last: '2026-11-30' },
      'cdc:3987': { first: '1945-12-31', last: '2026-11-30' },
      'cdc:7365': { first: '2009-01-01', last: '2026-11-30' },
    });
  });

  it.each([
    [
      'unexpected header',
      'Stations_id;von_datum\n---\n03987 19451231 20261130 81 52.3 13.0 Potsdam BB',
    ],
    [
      'missing rule line',
      'Stations_id von_datum bis_datum\n03987 19451231 20261130 81 52.3 13.0 Potsdam BB',
    ],
    ['malformed row', 'Stations_id von_datum bis_datum\n-----\n3987 bad'],
    [
      'impossible calendar date',
      'Stations_id von_datum bis_datum\n-----\n03987 20260230 20261130 81 52.3 13.0 Potsdam BB',
    ],
    [
      'start after end',
      'Stations_id von_datum bis_datum\n-----\n03987 20261201 20261130 81 52.3 13.0 Potsdam BB',
    ],
    ['no usable stations', 'Stations_id von_datum bis_datum\n-----\n\n'],
  ])('rejects %s as upstream_changed', (_, text) => {
    expect(() => dailySolar.parseDailySolarStationList(text)).toThrow();
    try {
      dailySolar.parseDailySolarStationList(text);
    } catch (error) {
      expect(error).toEqual(CHANGED);
    }
  });

  it.each<[string, (size: number) => string]>([
    [
      'long single line ending in LF',
      (size) =>
        `Stations_id von_datum bis_datum\n-----\n03987 19451231 20261130 81 52.3812 13.0622 Potsdam ${' '.repeat(size)}BB\n`,
    ],
    [
      'repeated blank CRLF lines',
      (size) =>
        `Stations_id von_datum bis_datum\n-----\n03987 19451231 20261130 81 52.3812 13.0622 Potsdam BB\r\n${'  \r\n'.repeat(Math.floor(size / 4))}`,
    ],
    [
      'unmatched long prefix line',
      (size) =>
        `Stations_id von_datum bis_datum\n-----\n03987 19451231 20261130 81 52.3812 13.0622${' '.repeat(size)}\n`,
    ],
  ])(
    'stays linear over 8x growth for %s',
    (_, build) => {
      const ratio = cpuGrowth((text) => {
        try {
          dailySolar.parseDailySolarStationList(text);
        } catch {
          // Malformed worst-case inputs still run the regex to rejection.
        }
      }, build);
      expect(ratio).toBeLessThan(IN_STEP);
    },
    0,
  );
});

describe('mergeDailySolarInventory', () => {
  it('deduplicates overlapping stations and tags only daily-solar-only stations with monthly reporting lag', () => {
    const fileSpans = new Map([
      ['cdc:3987', { first: '1945-12-31', last: '2026-11-30' }],
      ['cdc:1443', { first: '1973-01-01', last: '2015-01-31' }],
      ['cdc:7365', { first: '2009-01-01', last: '2026-11-30' }],
      ['cdc:1580', { first: '1976-01-01', last: '2013-12-31' }],
    ]);
    const wfsSpans = new Map([
      ['cdc:3987', { first: '2009-07-06T00:50:00Z', last: '2026-12-31T23:50:00Z' }],
      ['cdc:1443', { first: '2008-10-21T00:00:00Z', last: '2026-12-31T23:50:00Z' }],
      ['cdc:1001', { first: '2010-05-01T00:00:00Z', last: '2026-12-31T23:50:00Z' }],
    ]);
    const merged = dailySolar.mergeDailySolarInventory(fileSpans, wfsSpans);
    expect(Object.fromEntries(merged)).toEqual({
      'cdc:1001': { first: '2010-05-01', last: '2026-12-31' },
      'cdc:1443': { first: '1973-01-01', last: '2026-12-31' },
      'cdc:1580': { first: '1976-01-01', last: '2013-12-31', reportingDays: 62 },
      'cdc:3987': { first: '1945-12-31', last: '2026-12-31' },
      'cdc:7365': { first: '2009-01-01', last: '2026-11-30', reportingDays: 62 },
    });

    const now = new Date('2027-01-02T09:00:00Z');
    // Monthly-updated Bochum (33 days behind) stays reporting; ended Geisenheim stays ended.
    expect(isReporting(merged.get('cdc:7365')!, 'day', now)).toBe(true);
    expect(isReporting(merged.get('cdc:1580')!, 'day', now)).toBe(false);
    // WFS-backed station uses the standard 10-day window (not 62).
    expect(isReporting({ last: '2026-12-01' }, 'day', now)).toBe(false);
  });
});

describe('parseDailySolarZip', () => {
  it('converts FG_STRAHL with exact 25/9 to 1 decimal, skips -999, keeps QN_592 level and 0', () => {
    const zip = dailySolarArchive({
      rows: [
        ['19451231', 1, -999],
        ['20260620', 1, '1595.00'],
        ['20260621', 1, '1729.00'],
        ['20260622', 1, '2815.00'],
        ['20261129', 1, '0.00'],
        ['20261130', 1, -999],
      ],
      station: '3987',
    });
    const record = dailySolar.parseDailySolarZip(zip, '03987');
    expect(
      Array.from(readValues(record), ({ step, ...rest }) => ({
        date: stepText(step, 'day'),
        ...rest,
      })),
    ).toEqual([
      { date: '2026-06-20', level: 1, value: 4430.6 },
      { date: '2026-06-21', level: 1, value: 4802.8 },
      // 2815 * 25 / 9 = 7819.444... -> 7819.4 (truncated 2.7778 would wrongly give 7819.5).
      { date: '2026-06-22', level: 1, value: 7819.4 },
      { date: '2026-11-29', level: 1, value: 0 },
    ]);
  });

  it('rejects missing produkt_st_tag_, wrong station id, non-numeric FG_STRAHL, and bad date', () => {
    const noProduct = dailySolarArchive({ name: 'liesmich.txt', rows: [], station: '3987' });
    const wrongStation = dailySolarArchive({
      rows: [['20260620', 1, 1595]],
      station: '3987',
      stationInRows: '1443',
    });
    const badValue = dailySolarArchive({ rows: [['20260620', 1, 'k.A.']], station: '3987' });
    const badDate = dailySolarArchive({ rows: [['20260230', 1, 1595]], station: '3987' });
    for (const bad of [noProduct, wrongStation, badValue, badDate]) {
      expect(() => dailySolar.parseDailySolarZip(bad, '03987')).toThrow();
    }
  });
});

describe('aggregateDailySolarRows', () => {
  const toWfsRows = (rows: readonly MeasuredRow[]) =>
    rows.map(({ flag = 111, level = 3, stamp, value }) => ({
      QUALITAET_BYTE: String(flag),
      QUALITAET_NIVEAU: String(level),
      WERT: String(value),
      ZEITSTEMPEL: stamp,
    }));

  it('sums raw unrounded J/cm² across 144 UTC slots (DST days included) before converting once', () => {
    // 144 slots summing to 1729.8 J/cm²: 1729.8 * 25 / 9 = 4805.0 Wh/m² (summing rounded 10min would drift).
    const rows = [
      ...radGDay('3987', '2026-03-29', 1100.9),
      ...radGDay('3987', '2026-06-21', 1729.8),
      ...radGDay('3987', '2026-10-25', 413.4),
    ];
    const record = dailySolar.aggregateDailySolarRows(toWfsRows(rows), {
      from: dateToStep('2026-03-29', 'day'),
      to: dateToStep('2026-10-25', 'day'),
    });
    expect(
      Array.from(readValues(record), ({ step, ...rest }) => ({
        date: stepText(step, 'day'),
        ...rest,
      })),
    ).toEqual([
      { date: '2026-03-29', value: 3058.1 },
      { date: '2026-06-21', value: 4805 },
      { date: '2026-10-25', value: 1148.3 },
    ]);
  });

  it('omits any day with fewer than 144 unique slots, duplicate-masked missing slots, or any doubtful slot (5 or 7)', () => {
    const rows = [
      ...radGDay('3987', '2026-11-30', 177.9),
      ...radGDay('3987', '2026-12-01', 200, { omitSlot: 70 }),
      // 143 unique slots with 1 duplicated slot = 144 raw rows, still missing slot 70 -> omitted!
      ...radGDay('3987', '2026-12-02', 200, { omitSlot: 70, repeatSlot: 71 }),
      ...radGDay('3987', '2026-12-03', 200, { flagAt: { 50: 5 } }),
      ...radGDay('3987', '2026-12-04', 200, { flagAt: { 50: 7 } }),
    ];
    const record = dailySolar.aggregateDailySolarRows(toWfsRows(rows), {
      from: dateToStep('2026-11-30', 'day'),
      to: dateToStep('2026-12-04', 'day'),
    });
    expect(
      Array.from(readValues(record), ({ step, value }) => [stepText(step, 'day'), value]),
    ).toEqual([['2026-11-30', 494.2]]);
  });
});

describe('readDailySolar', () => {
  const STATIONS = [
    ['03987', '19451231', '20261130', 'Potsdam', 'Brandenburg'],
    ['01443', '19730101', '20150131', 'Freiburg', 'Baden-Württemberg'],
    ['07365', '20090101', '20261130', 'Bochum', 'Nordrhein-Westfalen'],
  ] as const;

  const WFS_INVENTORY = new Map([
    ['cdc:3987', { first: '2009-07-06T00:50:00Z', last: '2026-12-31T23:50:00Z' }],
    ['cdc:1443', { first: '2008-10-21T00:00:00Z', last: '2026-12-31T23:50:00Z' }],
    ['cdc:9001', { first: '2015-01-01T00:00:00Z', last: '2026-12-31T23:50:00Z' }],
  ]);

  const read = async (stationId: string, from: string, to: string) => {
    const reading = await dailySolar.readDailySolar(
      {
        getWfsInventory: async () => WFS_INVENTORY,
        period: { from: dateToStep(from, 'day'), to: dateToStep(to, 'day') },
        stationId,
      },
      startCall().deadline,
    );
    return {
      source: reading.source,
      values: Array.from(readValues(reading.record), ({ step, ...rest }) => ({
        date: stepText(step, 'day'),
        ...rest,
      })),
    };
  };

  it('reads daily file alone when period ends on or before last valid FG_STRAHL day (0 WFS calls)', async () => {
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS));
    dwd.answer(
      dailySolarFile('3987'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20260620', 1, 1595],
            ['20260621', 1, 1729],
            ['20260622', 1, 2815],
            ['20261129', 1, 261],
            ['20261130', 1, -999],
          ],
          station: '3987',
        }),
      ),
    );
    const result = await read('cdc:3987', '2026-06-20', '2026-06-22');
    expect(result.source).toBe('files');
    expect(result.values.slice(0, 3)).toEqual([
      { date: '2026-06-20', level: 1, value: 4430.6 },
      { date: '2026-06-21', level: 1, value: 4802.8 },
      { date: '2026-06-22', level: 1, value: 7819.4 },
    ]);
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);
    expect(
      sourceStatus.listSourceStatus().find(({ source }) => source === 'daily_solar')?.lastReadAt,
    ).toBeInstanceOf(Date);
  });

  it('merges WFS tail after last valid FG_STRAHL day (filling trailing -999 on 2026-11-30) with source wfs_and_files', async () => {
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS));
    dwd.answer(
      dailySolarFile('3987'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20261128', 1, 175],
            ['20261129', 1, 261],
            ['20261130', 1, -999],
          ],
          station: '3987',
        }),
      ),
    );
    dwd.answer(
      CLIMATE,
      measurementAnswer({
        'PT10M_RAD-G': [
          ...radGDay('3987', '2026-11-30', 177.9),
          ...radGDay('3987', '2026-12-01', 216),
        ],
      }),
    );
    const result = await read('cdc:3987', '2026-11-28', '2026-12-01');
    expect(result).toEqual({
      source: 'wfs_and_files',
      values: [
        { date: '2026-11-28', level: 1, value: 486.1 },
        { date: '2026-11-29', level: 1, value: 725 },
        { date: '2026-11-30', value: 494.2 },
        { date: '2026-12-01', value: 600 },
      ],
    });
    // Queries WFS for UTC 00:00..23:50 and never touches 10_minutes/solar/now/.
    const queries = (await measurementQueries(dwd.sent)).filter(({ layer }) => layer !== '');
    expect(queries).toHaveLength(1);
    expect(queries[0]?.layer).toBe('PT10M_RAD-G');
    expect(queries[0]?.filter).toContain('2026-11-30T00:00:00Z');
    expect(queries[0]?.filter).toContain('2026-12-01T23:50:00Z');
    expect(dwd.sent.some(({ url }) => url.pathname.includes('/10_minutes/'))).toBe(false);
  });

  it('skips daily ZIP download for WFS-only stations and for periods strictly past an ended daily file', async () => {
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS));
    dwd.answer(
      CLIMATE,
      ...times(
        2,
        measurementAnswer({
          'PT10M_RAD-G': [
            ...radGDay('1443', '2026-12-01', 180),
            ...radGDay('9001', '2026-12-01', 360),
          ],
        }),
      ),
    );
    expect(await read('cdc:1443', '2026-12-01', '2026-12-01')).toEqual({
      source: 'wfs',
      values: [{ date: '2026-12-01', value: 500 }],
    });
    expect(await read('cdc:9001', '2026-12-01', '2026-12-01')).toEqual({
      source: 'wfs',
      values: [{ date: '2026-12-01', value: 1000 }],
    });
    expect(dwd.sent.filter(({ url }) => url.pathname.endsWith('_row.zip'))).toEqual([]);
  });

  it('enforces the 31-day WFS cap on WFS-only stations, ended daily files, and trailing WFS tails', async () => {
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS));
    dwd.answer(
      dailySolarFile('3987'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20261129', 1, 261],
            ['20261130', 1, -999],
          ],
          station: '3987',
        }),
      ),
    );

    // 32 days on WFS-only station cdc:9001.
    await expect(read('cdc:9001', '2026-11-30', '2026-12-31')).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { days: 32, max_days: 31, reason: 'period_too_long' },
    });
    // 32 days past ended daily file on Freiburg cdc:1443 (daily file ended 2015-01-31).
    await expect(read('cdc:1443', '2026-11-30', '2026-12-31')).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { days: 32, max_days: 31, reason: 'period_too_long' },
    });
    // 32 WFS tail days on Potsdam cdc:3987 (2026-11-30 is -999 in file -> tail 11-30..12-31 = 32 days).
    await expect(read('cdc:3987', '2026-11-29', '2026-12-31')).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { days: 32, max_days: 31, reason: 'period_too_long' },
    });
    // Zero WFS measurement queries were fired for any of the refused calls.
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);

    // Exactly 31 WFS days on cdc:1443 (2026-12-01..2026-12-31) succeeds.
    dwd.answer(CLIMATE, measurementAnswer({ 'PT10M_RAD-G': radGDay('1443', '2026-12-01', 180) }));
    const ok31 = await read('cdc:1443', '2026-12-01', '2026-12-31');
    expect(ok31.source).toBe('wfs');
    expect(ok31.values).toEqual([{ date: '2026-12-01', value: 500 }]);
  });

  it('never queries WFS for a daily-solar-only station (cdc:7365 Bochum) and rejects 404 on listed ZIP', async () => {
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS));
    dwd.answer(
      dailySolarFile('7365'),
      zipAnswer(dailySolarArchive({ rows: [['20261130', 1, 205]], station: '7365' })),
    );
    const bochum = await read('cdc:7365', '2026-11-30', '2026-12-15');
    expect(bochum).toEqual({
      source: 'files',
      values: [{ date: '2026-11-30', level: 1, value: 569.4 }],
    });
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);

    // 404 on a listed ZIP surfaces upstream_unavailable and does not cache the miss.
    vi.resetModules();
    dailySolar = await import('@/services/climate/daily-solar.js');
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS));
    dwd.answer(
      dailySolarFile('7365'),
      notFound(),
      zipAnswer(dailySolarArchive({ rows: [['20261130', 1, 205]], station: '7365' })),
    );
    await expect(read('cdc:7365', '2026-11-30', '2026-11-30')).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', source: 'daily_solar', status: 404 },
    });
    expect(await read('cdc:7365', '2026-11-30', '2026-11-30')).toEqual({
      source: 'files',
      values: [{ date: '2026-11-30', level: 1, value: 569.4 }],
    });

    // When the daily solar station list itself is unreadable, a 404 ZIP falls through to WFS.
    vi.resetModules();
    dailySolar = await import('@/services/climate/daily-solar.js');
    dwd.answer(dailySolarStationListFile(), ...times(2, () => htmlPage(504)));
    dwd.answer(dailySolarFile('1443'), notFound());
    dwd.answer(CLIMATE, measurementAnswer({ 'PT10M_RAD-G': radGDay('1443', '2026-12-01', 180) }));
    const fallback = await read('cdc:1443', '2026-12-01', '2026-12-01');
    expect(fallback).toEqual({
      source: 'wfs',
      values: [{ date: '2026-12-01', value: 500 }],
    });
  });

  it('omits pre-gap file steps across unqueried WFS months and labels empty post-file WFS as wfs', async () => {
    const stationsWithTrailingMissing = [
      ...STATIONS,
      ['02928', '20090101', '20191231', 'Leipzig-Holzhausen', 'Sachsen'] as const,
    ];
    dwd.answer(
      dailySolarStationListFile(),
      dailySolarStationListAnswer(stationsWithTrailingMissing),
    );
    dwd.answer(
      dailySolarFile('2928'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20190531', 1, 1800],
            ['20190601', 1, -999],
            ['20191231', 1, -999],
          ],
          station: '2928',
        }),
      ),
    );
    const wfsInventory = new Map([
      ['cdc:2928', { first: '2019-06-01T00:00:00Z', last: '2019-10-01T04:50:00Z' }],
    ]);

    // Period after WFS ends (2019-12-01..10): gap notice must stay scoped to the checked period, not 2019-06-01.
    const decPeriod = {
      from: dateToStep('2019-12-01', 'day'),
      to: dateToStep('2019-12-10', 'day'),
    };
    const decReading = await dailySolar.readDailySolar(
      { getWfsInventory: async () => wfsInventory, period: decPeriod, stationId: 'cdc:2928' },
      startCall().deadline,
    );
    expect(decReading.source).toBe('files');
    expect([...decReading.record.steps]).toEqual([]);
    const decCoverage = describeCoverage({
      element: 'global_radiation',
      interval: 'day',
      now: new Date('2027-01-02T09:00:00Z'),
      period: decPeriod,
      record: decReading.record,
      span: { first: '2009-01-01', last: '2019-12-31' },
    });
    expect(decCoverage.notices).toEqual([
      'The record has no values from 2019-12-01 to 2019-12-10.',
    ]);

    // Period where WFS is queried after the file's last valid day and returns no full days: source is 'wfs'.
    dwd.answer(CLIMATE, measurementAnswer({ 'PT10M_RAD-G': [] }));
    const sepPeriod = {
      from: dateToStep('2019-09-25', 'day'),
      to: dateToStep('2019-09-28', 'day'),
    };
    const sepReading = await dailySolar.readDailySolar(
      { getWfsInventory: async () => wfsInventory, period: sepPeriod, stationId: 'cdc:2928' },
      startCall().deadline,
    );
    expect(sepReading.source).toBe('wfs');
    expect([...sepReading.record.steps]).toEqual([]);
  });

  it('serves stale station list and records refresh failure when opendata fails after next climate update', async () => {
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(STATIONS), htmlPage(504));
    const first = await dailySolar.getDailySolarStationList(startCall().deadline);
    expect(first.size).toBe(3);
    await pass(75 * 60 * 1000);
    const call = startCall();
    const stale = await dailySolar.getDailySolarStationList(call.deadline);
    expect(stale).toBe(first);
    expect(call.deadline.fallbacks.has('daily_solar')).toBe(true);
  });
});
