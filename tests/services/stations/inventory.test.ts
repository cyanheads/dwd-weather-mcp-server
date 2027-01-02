/**
 * @fileoverview What DWD's inventory says a station measured and when, and whether a series still reports. The rows are
 * those served for Buchenbach, Freiburg and their neighbours on 24 December 2026.
 * @module tests/services/stations/inventory.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  firstDay,
  hasYears,
  isReporting,
  isUpToDate,
  lastDay,
  newestSpan,
  type RecordSpan,
} from '@/services/stations/inventory.js';
import {
  type ArchiveStationRow,
  dailySolarStationListAnswer,
  dailySolarStationListFile,
  pastFileName,
  pastFolder,
  pastListing,
  recentFileName,
  recentFolder,
  recentListing,
  stationDescriptionAnswer,
  stationDescriptionFile,
} from '../../helpers/climate-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  CLIMATE,
  climateAnswer,
  SERIES,
  type SeriesRow,
  times,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let inventory: typeof import('@/services/stations/inventory.js');
beforeEach(async () => {
  vi.resetModules();
  inventory = await import('@/services/stations/inventory.js');
});

type Args = Parameters<typeof inventory.getInventory>;
const read = (element: Args[0], interval: Args[1] = 'day') =>
  inventory.getInventory(element, interval, startCall().deadline);

describe('the inventory of an element', () => {
  it('has first and last value by station', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    const spans = await read('precipitation');
    expect(Object.fromEntries(spans)).toEqual({
      'cdc:1346': { first: '1941-01-01', last: '2026-12-23' },
      'cdc:1443': { first: '1874-01-01', last: '2026-12-23' },
      'cdc:1447': { first: '1931-01-01', last: '1985-06-30' },
      'cdc:1550': { first: '1936-01-01', last: '2026-12-23' },
      'cdc:2039': { first: '1936-01-01', last: '2026-12-23' },
      'cdc:2115': { first: '1952-05-01', last: '2026-12-23' },
      'cdc:3426': { first: '1887-06-01', last: '2026-12-23' },
      'cdc:4104': { first: '1879-01-01', last: '2026-12-23' },
      'cdc:5792': { first: '1901-01-01', last: '2026-01-31' },
      'cdc:6288': { first: '2003-10-26', last: '2026-12-23' },
      'cdc:757': { first: '1990-10-01', last: '2026-12-23' },
    });
  });

  it('asks for one series in one language', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    await read('temperature');
    const { searchParams } = dwd.sent[0]?.url ?? new URL('about:blank');
    expect(searchParams.get('typeNames')).toBe('CDC:WMDR_REPORT_RESULTSETS_I18N');
    expect(searchParams.get('CQL_FILTER')).toBe(
      "(LANGUAGE='en') AND (OBSERVED_PROPERTY_CODE='OBS_DEU_P1D_T2M')",
    );
  });

  it.each([
    ['snow_depth', 'day', 'P1D_SH', { first: '1990-10-01', last: '2026-12-23' }],
    ['temperature', 'month', 'P1M_T2M', { first: '1990-10', last: '2026-11' }],
    ['temperature', 'year', 'P1Y_T2M', { first: '1991', last: '2025' }],
    [
      'precipitation',
      'hour',
      'PT1H_RR',
      { first: '2004-06-01T00:00:00Z', last: '2026-12-24T08:00:00Z' },
    ],
    [
      'temperature',
      '10min',
      'PT10M_T2M',
      { first: '2006-09-06T11:30:00Z', last: '2026-12-24T00:20:00Z' },
    ],
  ] as const)('writes %s by %s in the form of the interval', async (element, interval, _, span) => {
    const tenMinutes: SeriesRow = [
      '757',
      'PT10M_T2M',
      '2006-09-06T11:30:00',
      '2026-12-24T00:20:00',
    ];
    dwd.answer(CLIMATE, climateAnswer({ series: [...SERIES, tenMinutes] }));
    expect((await read(element, interval)).get('cdc:757')).toEqual(span);
  });

  it('spans all the rows of a station that has several, in any order', async () => {
    const rows: SeriesRow[] = [
      ['2115', 'P1D_T2M', '1964-02-29T00:00:00', '2006-07-30T00:00:00'],
      ['2115', 'P1D_T2M', '1952-05-01T00:00:00', '1964-02-28T00:00:00'],
      ['2115', 'P1D_T2M', '2006-07-31T00:00:00', '2026-12-23T00:00:00'],
      ['2115', 'P1D_T2M', '1997-06-04T00:00:00', '1997-10-15T00:00:00'],
    ];
    for (const series of [rows, rows.toReversed()]) {
      vi.resetModules();
      const fresh = await import('@/services/stations/inventory.js');
      dwd.answer(CLIMATE, climateAnswer({ series }));
      const spans = await fresh.getInventory('temperature', 'day', startCall().deadline);
      expect([...spans]).toEqual([['cdc:2115', { first: '1952-05-01', last: '2026-12-23' }]]);
    }
  });

  it('refuses a series DWD does not have without asking', async () => {
    await expect(read('snow_depth', 'hour')).rejects.toMatchObject({
      data: { reason: 'element_not_in_interval' },
    });
    for (const element of [
      'soil_moisture',
      'soil_moisture_sand',
      'potential_evapotranspiration',
      'frost_depth',
    ] as const) {
      await expect(read(element, 'day')).rejects.toMatchObject({
        data: {
          available: [],
          element,
          interval: 'day',
          reason: 'element_not_in_interval',
          recovery: { hint: 'Use dwd_get_observations for one station.' },
        },
      });
    }
    expect(dwd.sent).toEqual([]);
  });

  it('takes a table without rows, or with an unknown time, for a changed layout', async () => {
    dwd.answer(CLIMATE, climateAnswer({ series: [] }));
    await expect(read('temperature')).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining('the inventory has no station for OBS_DEU_P1D_T2M.'),
    });
    dwd.answer(CLIMATE, climateAnswer({ series: [['757', 'P1D_T2M', '1990-10-01', '']] }));
    await expect(read('temperature')).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining('the inventory has the unknown time "1990-10-01".'),
    });
  });

  it('takes a day that does not exist for a changed layout', async () => {
    const last = '2026-02-30T00:00:00';
    dwd.answer(
      CLIMATE,
      climateAnswer({ series: [['757', 'P1D_T2M', '1990-10-01T00:00:00', last]] }),
    );
    await expect(read('temperature')).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining(`the inventory has the unknown time "${last}".`),
    });
  });
});

describe('a copy of the inventory', () => {
  const UNTIL_UPDATE_MS = 75 * 60 * 1000;

  it('serves until DWD has new data at 10:15 UTC, and is then read again', async () => {
    dwd.answer(CLIMATE, ...times(2, climateAnswer()));
    await read('temperature');
    await pass(UNTIL_UPDATE_MS - 1);
    await read('temperature');
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    await read('temperature');
    expect(dwd.sent).toHaveLength(2);
  });

  it('stands in when it cannot be read again', async () => {
    dwd.answer(CLIMATE, climateAnswer(), htmlPage(504));
    const before = await read('temperature');
    await pass(UNTIL_UPDATE_MS);
    expect(await read('temperature')).toBe(before);
    expect(dwd.sent).toHaveLength(2);
  });

  it('is one per series', async () => {
    dwd.answer(CLIMATE, ...times(2, climateAnswer()));
    await Promise.all([read('temperature'), read('precipitation'), read('temperature')]);
    expect(dwd.sent).toHaveLength(2);
  });
});

describe('the archive inventories for hourly gusts and vapour pressure', () => {
  const FX_ROWS: readonly ArchiveStationRow[] = [
    ['00003', '19900701', '20110401', 'Aachen', 'Nordrhein-Westfalen', 'Frei'],
    ['00005', '19900705', '19950626', 'Aachen-Merzbrück', 'Nordrhein-Westfalen', ''],
    ['00706', '19900921', '19920602', 'Eschbach', 'Baden-Württemberg', 'Frei'],
    ['01443', '19900701', '20261223', 'Freiburg', 'Baden-Württemberg', 'Frei'],
    ['03987', '19900602', '20261223', 'Potsdam', 'Brandenburg', 'Frei'],
    ['14047', '20230313', '20261223', 'Freinsheim', 'Rheinland-Pfalz', ''],
    ['14048', '20230313', '20261223', 'Testort', 'Rheinland-Pfalz', 'Nicht frei'],
    ['19912', '20260715', '20261223', 'Bichl', 'Bayern', 'Frei'],
  ];
  const TF_ROWS: readonly ArchiveStationRow[] = [
    ['00003', '19500401', '20110401', 'Aachen', 'Nordrhein-Westfalen', 'Frei'],
    ['00757', '19901001', '20261223', 'Buchenbach', 'Baden-Württemberg', 'Frei'],
    ['07325', '20110901', '20151231', 'Schneefernerhaus', 'Bayern', 'Frei'],
    ['15987', '20231101', '20261223', 'Wascheid', 'Rheinland-Pfalz', 'Frei'],
  ];

  const serveArchive = (
    group: 'FX' | 'TF',
    rows: readonly ArchiveStationRow[],
    pastIds: readonly string[],
    recentIds: readonly string[],
  ): void => {
    dwd.answer(stationDescriptionFile(group), stationDescriptionAnswer(rows));
    dwd.answer(
      pastFolder(group),
      pastListing(
        group,
        pastIds.map((id) => pastFileName(group, id, '19900701')),
      ),
    );
    dwd.answer(
      recentFolder(group),
      recentListing(
        group,
        recentIds.map((id) => recentFileName(group, id)),
      ),
    );
  };

  it('decodes Latin-1, keeps only Frei stations with a zip, and expands YYYYMMDD to UTC hour bounds', async () => {
    serveArchive('FX', FX_ROWS, ['00003', '01443', '03987'], ['01443', '03987', '19912']);
    const spans = await read('wind_gust_max', 'hour');
    expect(Object.fromEntries(spans)).toEqual({
      'cdc:1443': { first: '1990-07-01T00:00:00Z', last: '2026-12-23T23:00:00Z' },
      'cdc:19912': { first: '2026-07-15T00:00:00Z', last: '2026-12-23T23:00:00Z' },
      'cdc:3': { first: '1990-07-01T00:00:00Z', last: '2011-04-01T23:00:00Z' },
      'cdc:3987': { first: '1990-06-02T00:00:00Z', last: '2026-12-23T23:00:00Z' },
    });
    // Non-Frei (00005, 14047 Freinsheim, 14048 Nicht frei) and Frei-without-zip (00706) are dropped; zero WFS requests.
    expect(spans.has('cdc:5')).toBe(false);
    expect(spans.has('cdc:14047')).toBe(false);
    expect(spans.has('cdc:14048')).toBe(false);
    expect(spans.has('cdc:706')).toBe(false);
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toEqual([]);
  });

  it('caches archive inventories until the next climate update at 10:15 UTC', async () => {
    serveArchive('FX', FX_ROWS, ['00003', '01443', '03987'], ['01443', '03987', '19912']);
    await read('wind_gust_max', 'hour');
    const afterFirst = dwd.sent.length;
    await pass(75 * 60 * 1000 - 1);
    await read('wind_gust_max', 'hour');
    expect(dwd.sent).toHaveLength(afterFirst);
    dwd.answer(stationDescriptionFile('FX'), stationDescriptionAnswer(FX_ROWS));
    dwd.answer(
      recentFolder('FX'),
      recentListing(
        'FX',
        ['01443', '03987', '19912'].map((id) => recentFileName('FX', id)),
      ),
    );
    await pass(1);
    await read('wind_gust_max', 'hour');
    expect(dwd.sent.length).toBeGreaterThan(afterFirst);
  });

  it('drops Frei stations without a zip such as Schneefernerhaus (07325) for vapor_pressure', async () => {
    serveArchive('TF', TF_ROWS, ['00003', '00757'], ['00757', '15987']);
    const spans = await read('vapor_pressure', 'hour');
    expect(Object.fromEntries(spans)).toEqual({
      'cdc:15987': { first: '2023-11-01T00:00:00Z', last: '2026-12-23T23:00:00Z' },
      'cdc:3': { first: '1950-04-01T00:00:00Z', last: '2011-04-01T23:00:00Z' },
      'cdc:757': { first: '1990-10-01T00:00:00Z', last: '2026-12-23T23:00:00Z' },
    });
    expect(spans.has('cdc:7325')).toBe(false);
  });

  it('rejects a changed station-list layout or impossible date as upstream_changed', async () => {
    dwd.answer(
      stationDescriptionFile('FX'),
      stationDescriptionAnswer([
        ['03987', '20260230', '20261223', 'Potsdam', 'Brandenburg', 'Frei'],
      ]),
    );
    dwd.answer(pastFolder('FX'), pastListing('FX', [pastFileName('FX', '03987', '19900602')]));
    dwd.answer(recentFolder('FX'), recentListing('FX', [recentFileName('FX', '03987')]));
    await expect(read('wind_gust_max', 'hour')).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
    });
  });

  it('propagates cancellation while optional archive listings are pending', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    dwd.answer(dailySolarStationListFile(), never);
    for (const group of ['FX', 'TF'] as const) {
      dwd.answer(stationDescriptionFile(group), never);
      dwd.answer(pastFolder(group), never);
      dwd.answer(recentFolder(group), never);
    }
    const call = startCall();
    const pending = inventory.fetchStationInventories(['cdc:757'], call.deadline);
    await pass(0);
    expect(dwd.sent.some(({ url }) => url.pathname.includes('/hourly/'))).toBe(true);
    call.cancel();
    await expect(pending).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });

  it('merges archive and daily solar inventories into fetchStationInventories in element-table order and degrades gracefully when opendata fails', async () => {
    dwd.answer(
      CLIMATE,
      climateAnswer({
        series: [...SERIES, ['757', 'PT10M_RAD-G', '2010-05-01T00:00:00', '2026-12-23T23:50:00']],
      }),
    );
    dwd.answer(
      dailySolarStationListFile(),
      dailySolarStationListAnswer([
        ['00757', '19901001', '20261130', 'Buchenbach', 'Baden-Württemberg'],
      ]),
    );
    serveArchive(
      'FX',
      [['00757', '19950101', '20261223', 'Buchenbach', 'Baden-Württemberg', 'Frei']],
      ['00757'],
      ['00757'],
    );
    serveArchive('TF', TF_ROWS, ['00003', '00757'], ['00757', '15987']);
    const own = await inventory.fetchStationInventories(['cdc:757'], startCall().deadline);
    expect(own.unavailable).toEqual([]);
    expect(
      own.stations.get('cdc:757')?.map(({ element, interval }) => `${element} ${interval}`),
    ).toEqual([
      'temperature day',
      'temperature month',
      'temperature year',
      'precipitation hour',
      'precipitation day',
      'snow_depth day',
      'sunshine day',
      'global_radiation 10min',
      'global_radiation day',
      'wind_gust_max hour',
      'vapor_pressure hour',
    ]);
    // Daily global_radiation merged min(first)=1990-10-01 and max(last)=2026-12-23 from WFS without extra WFS call.
    expect(
      own.stations
        .get('cdc:757')
        ?.find(({ element, interval }) => element === 'global_radiation' && interval === 'day'),
    ).toEqual({
      element: 'global_radiation',
      first: '1990-10-01',
      interval: 'day',
      last: '2026-12-23',
    });
    expect(dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de')).toHaveLength(1);
    expect(dwd.sent.some(({ url }) => url.pathname.includes('/soil/daily/'))).toBe(false);

    // When opendata.dwd.de fails, fetchStationInventories still returns the WFS series cleanly.
    vi.resetModules();
    const fresh = await import('@/services/stations/inventory.js');
    dwd.answer(CLIMATE, climateAnswer());
    dwd.answer(dailySolarStationListFile(), htmlPage(504));
    for (const group of ['FX', 'TF'] as const) {
      dwd.answer(stationDescriptionFile(group), htmlPage(504));
      dwd.answer(pastFolder(group), htmlPage(504));
      dwd.answer(recentFolder(group), htmlPage(504));
    }
    const degraded = await fresh.fetchStationInventories(['cdc:757'], startCall().deadline);
    expect(degraded.unavailable).toEqual(['global_radiation', 'wind_gust_max', 'vapor_pressure']);
    expect(
      degraded.stations.get('cdc:757')?.map(({ element, interval }) => `${element} ${interval}`),
    ).toEqual([
      'temperature day',
      'temperature month',
      'temperature year',
      'precipitation hour',
      'precipitation day',
      'snow_depth day',
      'sunshine day',
    ]);
  });

  it('merges ST_Tageswerte_Beschreibung_Stationen.txt and WFS RAD-G in getInventory(global_radiation, day)', async () => {
    dwd.answer(
      CLIMATE,
      climateAnswer({
        series: [
          ['3987', 'PT10M_RAD-G', '2009-07-06T00:50:00', '2026-12-23T23:50:00'],
          ['1443', 'PT10M_RAD-G', '2008-10-21T00:00:00', '2026-12-23T23:50:00'],
          ['9001', 'PT10M_RAD-G', '2015-01-01T00:00:00', '2026-12-23T23:50:00'],
        ],
      }),
    );
    dwd.answer(
      dailySolarStationListFile(),
      dailySolarStationListAnswer([
        ['03987', '19451231', '20261130', 'Potsdam', 'Brandenburg'],
        ['01443', '19730101', '20150131', 'Freiburg', 'Baden-Württemberg'],
        ['07365', '20090101', '20261130', 'Bochum', 'Nordrhein-Westfalen'],
      ]),
    );
    const spans = await read('global_radiation', 'day');
    expect(Object.fromEntries(spans)).toEqual({
      'cdc:1443': { first: '1973-01-01', last: '2026-12-23' },
      'cdc:3987': { first: '1945-12-31', last: '2026-12-23' },
      'cdc:7365': { first: '2009-01-01', last: '2026-11-30', reportingDays: 62 },
      'cdc:9001': { first: '2015-01-01', last: '2026-12-23' },
    });
  });
});

describe('the series of single stations', () => {
  const readOwn = (...ids: string[]) =>
    inventory.fetchStationInventories(ids, startCall().deadline, { includeArchive: false });

  it('are those of the element table, in its order', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    const own = await readOwn('cdc:757');
    expect(own.unavailable).toEqual([]);
    expect([...own.stations]).toEqual([
      [
        'cdc:757',
        [
          { element: 'temperature', interval: 'day', first: '1990-10-01', last: '2026-12-23' },
          { element: 'temperature', interval: 'month', first: '1990-10', last: '2026-11' },
          { element: 'temperature', interval: 'year', first: '1991', last: '2025' },
          {
            element: 'precipitation',
            interval: 'hour',
            first: '2004-06-01T00:00:00Z',
            last: '2026-12-24T08:00:00Z',
          },
          { element: 'precipitation', interval: 'day', first: '1990-10-01', last: '2026-12-23' },
          { element: 'snow_depth', interval: 'day', first: '1990-10-01', last: '2026-12-23' },
          { element: 'sunshine', interval: 'day', first: '1990-10-01', last: '2020-11-01' },
        ],
      ],
    ]);
  });

  it('are asked for together, and a station without any has none', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    const own = await readOwn('cdc:10510', 'cdc:10803');
    expect(dwd.sent[0]?.url.searchParams.get('CQL_FILTER')).toBe(
      "(LANGUAGE='en') AND (OBSERVING_FACILITY_CODE IN ('10510','10803'))",
    );
    expect(
      own.stations.get('cdc:10510')?.map(({ element, interval }) => [element, interval]),
    ).toEqual([
      ['wind_speed', 'hour'],
      ['wind_speed', 'day'],
    ]);
    expect(own.stations.get('cdc:10803')).toEqual([]);
  });
});

/** A span with the same first and last value. */
const only = (time: string): RecordSpan => ({ first: time, last: time });

describe('the days of a span', () => {
  it.each([
    ['1990-10-01', '1990-10-01', '1990-10-01'],
    ['1990-10', '1990-10-01', '1990-10-31'],
    ['2024-02', '2024-02-01', '2024-02-29'],
    ['1900-02', '1900-02-01', '1900-02-28'],
    ['1874', '1874-01-01', '1874-12-31'],
    ['2026-12-22T23:00:00Z', '2026-12-22', '2026-12-22'],
    ['2026-12-23T00:20:00Z', '2026-12-23', '2026-12-23'],
  ])('%s runs from %s to %s', (time, first, last) => {
    expect([firstDay(only(time)), lastDay(only(time))]).toEqual([first, last]);
  });
});

describe('a series still reports', () => {
  const NOW = new Date('2026-12-24T09:00:00Z');

  it.each([
    ['day', '2026-12-14', '2026-12-13'],
    ['hour', '2026-12-14T00:00:00Z', '2026-12-13T23:00:00Z'],
    ['10min', '2026-12-14T00:00:00Z', '2026-12-13T23:50:00Z'],
    ['month', '2026-10', '2026-09'],
    ['year', '2024', '2023'],
  ] as const)('by %s with a last value of %s, not of %s', (interval, reporting, ended) => {
    expect(isReporting(only(reporting), interval, NOW)).toBe(true);
    expect(isReporting(only(ended), interval, NOW)).toBe(false);
  });

  it('by the day in UTC, whatever the zone of the machine', () => {
    // The test process runs 14 hours ahead of UTC, so its own date is the 25th from 10:00 UTC on.
    expect(isReporting(only('2026-12-14'), 'day', new Date('2026-12-24T23:59:59Z'))).toBe(true);
    expect(isReporting(only('2026-12-14'), 'day', new Date('2026-12-25T00:00:00Z'))).toBe(false);
  });

  it('honors span.reportingDays when set for monthly-updated daily sources', () => {
    const jan2 = new Date('2027-01-02T09:00:00Z');
    expect(isReporting({ last: '2026-11-30' }, 'day', jan2)).toBe(false);
    expect(isReporting({ last: '2026-11-30', reportingDays: 62 }, 'day', jan2)).toBe(true);
    expect(isReporting({ last: '2026-10-31', reportingDays: 62 }, 'day', jan2)).toBe(false);
  });
});

describe('a series is up to date', () => {
  it.each([
    ['day', '2026-12-14', '2026-12-13', '2026-12-24'],
    ['hour', '2026-12-14T00:00:00Z', '2026-12-13T23:00:00Z', '2026-12-24'],
    ['10min', '2026-12-14T00:00:00Z', '2026-12-13T23:50:00Z', '2026-12-24'],
    // November was over on the 30th, and 2025 on December 31.
    ['month', '2026-10', '2026-09', '2026-12-10'],
    ['month', '2026-11', '2026-10', '2026-12-11'],
    ['year', '2024', '2023', '2026-01-10'],
    ['year', '2025', '2024', '2026-01-11'],
  ] as const)('by %s with a last value of %s, not of %s, on %s', (interval, last, old, today) => {
    const now = new Date(`${today}T09:00:00Z`);
    expect(isUpToDate(only(last), interval, now)).toBe(true);
    expect(isUpToDate(only(old), interval, now)).toBe(false);
  });
});

describe('the newest span', () => {
  it('is the one that ends last, and none without a station', () => {
    const early = { first: '1990-01-01', last: '2026-12-22' };
    const late = { first: '2001-01-01', last: '2026-12-23' };
    expect(newestSpan(new Map(Object.entries({ a: early, b: late, c: early })))).toBe(late);
    expect(newestSpan(new Map())).toBeUndefined();
  });
});

describe('a record of 30 years', () => {
  const years = (first: string, last: string) => hasYears({ first, last }, 30);

  it.each([
    ['1996-12-23', '2026-12-22', true],
    ['1996-12-24', '2026-12-22', false],
    ['1996-02-29', '2026-02-28', true],
    ['1996-02-29', '2026-02-27', false],
    ['1991', '2020', true],
    ['1991', '2019', false],
    ['1996-12', '2026-11', true],
    ['1997-01', '2026-11', false],
    ['1996-12-23T00:00:00Z', '2026-12-22T23:00:00Z', true],
  ])('%s to %s: %s', (first, last, expected) => {
    expect(years(first, last)).toBe(expected);
  });
});
