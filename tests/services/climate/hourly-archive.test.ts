/**
 * @fileoverview Hours from DWD's archive files: the clock each value was stamped in, which of two files counts, what the
 * inventory does not list, and archives that are not what they should be. Layout and wording are those of the files of
 * Potsdam and Freiburg; the instants are worked out by hand.
 * @module tests/services/climate/hourly-archive.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIMATE_ELEMENTS, type ElementName } from '@/services/climate/elements.js';
import { readValues } from '@/services/climate/series-record.js';
import { stepText, toStep } from '@/services/climate/time-steps.js';
import {
  type ClockRow,
  type HourlyArchive,
  type HourlyGroup,
  hourlyArchive,
  notFound,
  pastFileName,
  pastFolder,
  pastListing,
  recentFile,
  recentFileName,
  recentFolder,
  recentListing,
  zipAnswer,
} from '../../helpers/climate-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, delayed, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';
import { type DecodingWatch, watchDecoding } from '../../helpers/watch-decoding.js';

/** How many archives are being unpacked, by the streams of zlib that are open. */
const unpacking = vi.hoisted(() => ({ most: 0, open: 0 }));
vi.mock('node:zlib', async (importActual) => {
  const zlib = await importActual<typeof import('node:zlib')>();
  const createInflateRaw: typeof zlib.createInflateRaw = (options) => {
    unpacking.most = Math.max(unpacking.most, ++unpacking.open);
    return zlib.createInflateRaw(options).once('close', () => unpacking.open--);
  };
  return { ...zlib, createInflateRaw };
});

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let archive: typeof import('@/services/climate/hourly-archive.js');
beforeEach(async () => {
  vi.resetModules();
  archive = await import('@/services/climate/hourly-archive.js');
});

const STATION = '3987';
const FROM_THEN_ON = { first: '1893-01-01T00:00:00Z', last: '2026-12-22T23:00:00Z' };

interface Files {
  readonly past?: Answer;
  readonly recent?: Answer;
}

const zipOf = (content: Omit<HourlyArchive, 'station'> & { readonly station?: string }): Response =>
  zipAnswer(hourlyArchive({ station: STATION, ...content }));

/** Answers for the archives of Potsdam. One that is left out does not exist. */
function serve(group: HourlyGroup, { past, recent }: Files): void {
  dwd.answer(
    pastFolder(group),
    pastListing(group, [
      pastFileName(group, '1443'),
      ...(past ? [pastFileName(group, STATION, '18930101')] : []),
    ]),
  );
  if (past) {
    dwd.answer(`${pastFolder(group)}${pastFileName(group, STATION, '18930101')}`, past);
  }
  dwd.answer(recentFile(group, STATION), recent ?? notFound());
}

async function read(
  element: ElementName,
  period: readonly [from: string, to: string] = ['1893-01-01T00:00:00Z', '2026-12-31T23:00:00Z'],
  span = FROM_THEN_ON,
) {
  const archived = await archive.readHourlyArchive(
    { element, stationId: `cdc:${STATION}` },
    { period: { from: toStep(period[0], 'hour'), to: toStep(period[1], 'hour') }, span },
    startCall({ requestMs: 50_000, totalMs: 52_000 }).deadline,
  );
  if (!archived) throw new Error('There is no file.');
  return archived;
}

/** Time in UTC and value of each hour read. */
async function hours(...args: Parameters<typeof read>): Promise<[string, number][]> {
  const { record } = await read(...args);
  return Array.from(readValues(record), ({ step, value }) => [stepText(step, 'hour'), value]);
}

const CHANGED = expect.objectContaining({
  data: expect.objectContaining({ reason: 'upstream_changed' }),
});

const TEMPERATURE_CLOCK: readonly ClockRow[] = [
  {
    column: 'RF_TU',
    from: '18930101',
    info: 'Stundenwerte in UTC',
  },
  {
    column: 'TT_TU',
    from: '18930101',
    info: 'Stundenwerte in MEZ (MD)',
    source: 'Daten der Temperatur (Stundenwerte) aus dem Archiv des eMD (EMDS) bis 1991',
    to: '19960101',
  },
  { column: 'TT_TU', from: '19960101' },
];
const temperatures = (...rows: readonly (readonly [string, number])[]) =>
  zipOf({
    clock: TEMPERATURE_CLOCK,
    group: 'TU',
    rows: rows.map(([stamp, value]) => [stamp, 3, value, 50]),
  });

describe('the clock of an archive', () => {
  it('changes from Central European Time to UTC in the middle of a file', async () => {
    serve('TU', {
      past: temperatures(
        ['1893010101', -12.3],
        ['1995123122', 1],
        ['1995123123', 2],
        // Stamped at the end of the last day in Central European Time.
        ['1996010100', 3],
        ['1996010101', 4],
        ['1996010102', 5],
        ['2025070112', 6],
      ),
    });
    expect(await hours('temperature')).toEqual([
      ['1893-01-01T00:00:00Z', -12.3],
      ['1995-12-31T21:00:00Z', 1],
      ['1995-12-31T22:00:00Z', 2],
      ['1995-12-31T23:00:00Z', 3],
      ['1996-01-01T01:00:00Z', 4],
      ['1996-01-01T02:00:00Z', 5],
      ['2025-07-01T12:00:00Z', 6],
    ]);
  });

  it('counts 24:00 of the last day in the old clock to the old clock', async () => {
    serve('TU', { past: temperatures(['1995123124', 3], ['1996010101', 4]) });
    expect(await hours('temperature')).toEqual([
      ['1995-12-31T23:00:00Z', 3],
      ['1996-01-01T01:00:00Z', 4],
    ]);
  });

  it('is read for the column asked for, not for the one beside it', async () => {
    serve('TU', { past: temperatures(['1950070112', 20]) });
    expect(await hours('humidity')).toEqual([['1950-07-01T12:00:00Z', 50]]);
    expect(await hours('temperature')).toEqual([['1950-07-01T11:00:00Z', 20]]);
  });

  it('is UTC for wind from SYNOP reports, although the file says otherwise', async () => {
    const wind = (from: string, to: string, source: string) => ({
      column: 'F',
      from,
      info: 'Stundenwerte in MEZ',
      source,
      to,
    });
    serve('FF', {
      past: zipOf({
        clock: [
          wind('18930101', '19661231', 'Winddaten generiert aus analogen Registrierungen.'),
          wind(
            '19670101',
            '19901231',
            'Winddaten (Stundenwerte als 10-Minutenmittel) generiert aus SYNOP-Meldungen, 36-teilige Windrose.',
          ),
          wind('19910101', '19920731', 'Winddaten generiert aus analogen Registrierungen.'),
        ],
        group: 'FF',
        rows: [
          ['1960060112', 10, 1, 40],
          ['1985060100', 10, 3, 40],
          ['1985060101', 10, 3, 40],
          ['1991060112', 10, 5, 40],
        ],
      }),
    });
    expect(await hours('wind_speed')).toEqual([
      ['1960-06-01T11:00:00Z', 3.6],
      ['1985-06-01T00:00:00Z', 10.8],
      ['1985-06-01T01:00:00Z', 10.8],
      ['1991-06-01T11:00:00Z', 18],
    ]);
  });

  it('is left as it is for sunshine in true solar time', async () => {
    serve('SD', {
      past: zipOf({
        clock: [{ column: 'SD_SO', from: '19510101', info: 'Stundenwerte in WOZ' }],
        group: 'SD',
        rows: [['1960070112', 10, '45.00']],
      }),
    });
    expect(await hours('sunshine')).toEqual([['1960-07-01T12:00:00Z', 0.75]]);
  });

  it('of soil temperature stands in the description of the readings, and the later of two rows holds', async () => {
    serve('EB', {
      past: zipOf({
        clock: [
          {
            column: 'V_TE005',
            from: '19610101',
            info: 'Stundenwerte ',
            source:
              'Erdbodentemperaturen an den drei Klimaterminen ( 07, 14, 21 MOZ, ab 01.01.1987 um 07:30,14:30,21:30 MEZ) ',
            to: '20041231',
          },
          {
            column: 'V_TE005',
            from: '20010401',
            info: 'Stundenwerte',
            source:
              'Erdbodentemperaturen generiert aus dem stündlichen BOT-Teil des SYNOP-Bulletins (ab  01.04.2001).',
          },
        ],
        group: 'EB',
        rows: [
          ['1990060114', 3, -999, 20.9, -999, -999, -999, -999],
          ['2001033123', 3, -999, 9, -999, -999, -999, -999],
          ['2003060114', 3, -999, 21, -999, -999, -999, -999],
        ],
      }),
    });
    expect(await hours('soil_temperature_5cm')).toEqual([
      ['1990-06-01T13:00:00Z', 20.9],
      ['2001-03-31T22:00:00Z', 9],
      ['2003-06-01T14:00:00Z', 21],
    ]);
  });

  it('is read from rows in any order', async () => {
    serve('TU', {
      past: zipOf({
        clock: TEMPERATURE_CLOCK.toReversed(),
        group: 'TU',
        rows: [
          ['1995123123', 3, 2, 50],
          ['1996010101', 3, 4, 50],
        ],
      }),
    });
    expect(await hours('temperature')).toEqual([
      ['1995-12-31T22:00:00Z', 2],
      ['1996-01-01T01:00:00Z', 4],
    ]);
  });

  it.each([
    ['has no row for the column', [{ column: 'RF_TU', from: '18930101' }]],
    ['is not in the archive', null],
    ['begins on no date at all', [{ column: 'TT_TU', from: 'unbekannt' }]],
  ])('is not guessed when it %s', async (_, clock) => {
    serve('TU', { recent: zipOf({ clock, group: 'TU', rows: [['2026010112', 3, 1, 50]] }) });
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it('is not guessed when it begins on a date in another form', async () => {
    const clock = [{ column: 'TT_TU', from: '01.02.1893' }];
    serve('TU', { recent: zipOf({ clock, group: 'TU', rows: [['2026010112', 3, 1, 50]] }) });
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });
});

describe('the two files of a station', () => {
  const PAST = [
    ['2025123122', 1],
    ['2025123123', 2],
  ] as const;
  const RECENT = [
    ['2025123123', 20],
    ['2026010100', 30],
  ] as const;
  const BOTH = [
    ['2025-12-31T22:00:00Z', 1],
    ['2025-12-31T23:00:00Z', 20],
    ['2026-01-01T00:00:00Z', 30],
  ];

  it('are joined, and the recent one counts where both have an hour', async () => {
    serve('TU', { past: temperatures(...PAST), recent: temperatures(...RECENT) });
    expect(await hours('temperature')).toEqual(BOTH);
  });

  it('are missing for some stations, which is told apart from files without values', async () => {
    serve('TU', {});
    await expect(read('temperature')).rejects.toThrow('There is no file.');
  });

  it('count the same whichever arrives first', async () => {
    serve('TU', {
      past: delayed(5000, temperatures(...PAST)),
      recent: temperatures(...RECENT),
    });
    const call = track(hours('temperature'));
    await pass(5000);
    await vi.waitFor(() => expect(call.status).not.toBe('pending'));
    expect(call.value).toEqual(BOTH);
  });

  it('keep a value of the past file where the recent one has none', async () => {
    serve('TU', {
      past: temperatures(['2025123123', 2]),
      recent: temperatures(['2025123123', -999]),
    });
    expect(await hours('temperature')).toEqual([['2025-12-31T23:00:00Z', 2]]);
  });

  it('are enough one by one', async () => {
    serve('TU', { recent: temperatures(...RECENT) });
    expect(await hours('temperature')).toHaveLength(2);
    serve('SD', {
      past: zipOf({
        clock: [{ column: 'SD_SO', from: '19510101' }],
        group: 'SD',
        rows: [['2025070112', 10, '60.00']],
      }),
    });
    expect(await hours('sunshine')).toEqual([['2025-07-01T12:00:00Z', 1]]);
  });

  it('are read from DWD once, for every element and period in them', async () => {
    serve('TU', { past: temperatures(...PAST), recent: temperatures(...RECENT) });
    await Promise.all([hours('temperature'), hours('humidity')]);
    await hours('temperature', ['2025-12-31T23:00:00Z', '2025-12-31T23:00:00Z']);
    expect(dwd.sent.map(({ url }) => `${url.host}${url.pathname}`).toSorted()).toEqual(
      [
        pastFolder('TU'),
        `${pastFolder('TU')}stundenwerte_TU_03987_18930101_20251231_hist.zip`,
        recentFile('TU', STATION),
      ].toSorted(),
    );
    expect(recentFile('TU', STATION)).toMatch(/\/stundenwerte_TU_03987_akt\.zip$/);
  });
});

describe('the values', () => {
  it('that are -999 are missing, and a level of -999 is none', async () => {
    serve('TU', {
      recent: zipOf({
        clock: [{ column: 'TT_TU', from: '18930101' }],
        group: 'TU',
        rows: [
          ['2026010101', 3, -999, 50],
          ['2026010102', 10, 0, 50],
          ['2026010103', -999, -0.4, 50],
        ],
      }),
    });
    const { record } = await read('temperature');
    expect([...readValues(record)]).toEqual([
      { level: 10, step: toStep('2026-01-01T02:00:00Z', 'hour'), value: 0 },
      { step: toStep('2026-01-01T03:00:00Z', 'hour'), value: -0.4 },
    ]);
  });

  it('are those of the period in UTC, both ends included', async () => {
    serve('TU', {
      past: temperatures(
        ['1995063023', 1],
        ['1995070100', 2],
        ['1995070101', 3],
        ['1995070102', 4],
      ),
    });
    // Stamped 00:00 and 01:00 in Central European Time.
    expect(await hours('temperature', ['1995-06-30T23:00:00Z', '1995-07-01T00:00:00Z'])).toEqual([
      ['1995-06-30T23:00:00Z', 2],
      ['1995-07-01T00:00:00Z', 3],
    ]);
  });

  it('that the inventory does not list are left out and counted, once when both files have them', async () => {
    const span = { first: '1996-01-01T02:00:00Z', last: '2025-12-31T22:00:00Z' };
    const files = {
      past: temperatures(
        ['1996010101', 1],
        ['1996010102', 2],
        ['2025123122', 3],
        ['2025123123', 4],
      ),
      recent: temperatures(['2025123123', 5], ['2026010100', 6], ['2026010101', -999]),
    };
    serve('TU', files);
    const all = await read('temperature', undefined, span);
    expect([...all.record.values]).toEqual([2, 3]);
    // 01:00 on the first day, and the two hours at the end.
    expect(all.outsideRecord).toBe(3);

    const part = await read('temperature', ['1996-01-01T02:00:00Z', '2025-12-31T23:00:00Z'], span);
    expect([...part.record.values]).toEqual([2, 3]);
    expect(part.outsideRecord).toBe(1);
  });

  /** Element, group and column of the design's table; the fields of a row and the value in the result. */
  const COLUMNS = [
    ['temperature', 'TU', 'TT_TU', [20.9, 80], 20.9],
    ['humidity', 'TU', 'RF_TU', [20.9, 80], 80],
    ['dew_point', 'TD', 'TD', [13.9, 8.3], 8.3],
    ['precipitation', 'RR', 'R1', [1.2, 1, 6], 1.2],
    ['sunshine', 'SD', 'SD_SO', [30], 0.5],
    ['wind_speed', 'FF', 'F', [2.5, 270], 9],
    ['wind_gust_max', 'FX', 'FX_911', [11.7], 42.1],
    ['wind_direction', 'FF', 'D', [2.5, 270], 270],
    ['vapor_pressure', 'TF', 'VP_STD', [9.3, 12.3, 10.9, 1003.6, 12, 87.5, 10], 12.3],
    ['pressure_sea_level', 'P0', 'P', [1025.3, 1013.6], 1025.3],
    ['pressure_station', 'P0', 'P0', [1025.3, 1013.6], 1013.6],
    ['cloud_cover', 'N', 'V_N', ['P', 7], 7],
    ['soil_temperature_5cm', 'EB', 'V_TE005', [1, 2, 3, 4, 5, 6], 2],
    ['soil_temperature_10cm', 'EB', 'V_TE010', [1, 2, 3, 4, 5, 6], 3],
    ['soil_temperature_20cm', 'EB', 'V_TE020', [1, 2, 3, 4, 5, 6], 4],
    ['soil_temperature_50cm', 'EB', 'V_TE050', [1, 2, 3, 4, 5, 6], 5],
    ['soil_temperature_100cm', 'EB', 'V_TE100', [1, 2, 3, 4, 5, 6], 6],
  ] as const;

  it.each(COLUMNS)('of %s are in group %s, column %s', async (...known) => {
    const [element, group, column, fields, value] = known;
    serve(group, {
      recent: zipOf({
        clock: [{ column, from: '19930101' }],
        group,
        rows: [['2026070112', 3, ...fields]],
      }),
    });
    expect(await hours(element)).toEqual([['2026-07-01T12:00:00Z', value]]);
  });

  it('skips -99.9 and -999 as missing for hourly vapor_pressure and -999 for wind_gust_max', async () => {
    serve('TF', {
      past: zipOf({
        clock: [{ column: 'VP_STD', from: '19750701', info: 'in UTC' }],
        group: 'TF',
        rows: [
          ['1977092721', 3, 5.1, 6.6, 2.7, 1003.6, 4.0, 80.7, 1.0],
          ['1977092722', 3, -99.9, -99.9, 2.7, 1003.6, 4.0, -99.9, 1.0],
          ['1977092723', 3, -999, -999, 2.7, 1003.6, 4.0, -999, 1.0],
          ['1977092800', 8, 5.4, 7.1, 3.0, 1003.8, 4.5, 82.0, 1.5],
        ],
      }),
    });
    const { record } = await read(
      'vapor_pressure',
      ['1977-09-27T21:00:00Z', '1977-09-28T00:00:00Z'],
      { first: '1975-07-01T00:00:00Z', last: '2026-12-23T23:00:00Z' },
    );
    expect([...readValues(record)]).toEqual([
      { level: 3, step: toStep('1977-09-27T21:00:00Z', 'hour'), value: 6.6 },
      { level: 8, step: toStep('1977-09-28T00:00:00Z', 'hour'), value: 7.1 },
    ]);

    serve('FX', {
      recent: zipOf({
        clock: [{ column: 'FX_911', from: '19900602', info: 'in UTC' }],
        group: 'FX',
        rows: [
          ['2026122321', 1, -999],
          ['2026122322', 3, 11.7],
        ],
      }),
    });
    const gusts = await read('wind_gust_max', ['2026-12-23T21:00:00Z', '2026-12-23T22:00:00Z'], {
      first: '1990-06-02T00:00:00Z',
      last: '2026-12-23T23:00:00Z',
    });
    expect([...readValues(gusts.record)]).toEqual([
      { level: 3, step: toStep('2026-12-23T22:00:00Z', 'hour'), value: 42.1 },
    ]);
  });

  it('skips hist.zip when akt.zip covers period.from, then loads hist.zip for an older window without re-fetching akt.zip', async () => {
    const recentZip = zipOf({
      clock: [{ column: 'FX_911', from: '19900602', info: 'in UTC' }],
      group: 'FX',
      rows: [
        ['2025062200', 3, 4.4],
        ['2026122322', 1, 10.0],
        ['2026122323', 1, 11.7],
      ],
    });
    const pastZip = zipOf({
      clock: [{ column: 'FX_911', from: '19900602', info: 'in UTC' }],
      group: 'FX',
      rows: [
        ['1991110913', 1, 12.9],
        ['2025123123', 3, 10.8],
      ],
    });
    dwd.answer(recentFile('FX', STATION), recentZip);
    const span = { first: '1990-06-02T00:00:00Z', last: '2026-12-23T23:00:00Z' };
    expect(
      await hours('wind_gust_max', ['2026-12-23T22:00:00Z', '2026-12-23T23:00:00Z'], span),
    ).toEqual([
      ['2026-12-23T22:00:00Z', 36],
      ['2026-12-23T23:00:00Z', 42.1],
    ]);
    expect(dwd.sent.map(({ url }) => `${url.host}${url.pathname}`)).toEqual([
      recentFile('FX', STATION),
    ]);

    // A later historical query loads hist.zip and reuses the cached recent series without fetching akt.zip again.
    dwd.answer(pastFolder('FX'), pastListing('FX', [pastFileName('FX', STATION, '19900602')]));
    dwd.answer(`${pastFolder('FX')}${pastFileName('FX', STATION, '19900602')}`, pastZip);
    expect(
      await hours('wind_gust_max', ['1991-11-09T13:00:00Z', '1991-11-09T13:00:00Z'], span),
    ).toEqual([['1991-11-09T13:00:00Z', 46.4]]);
    expect(dwd.sent.map(({ url }) => `${url.host}${url.pathname}`)).toEqual([
      recentFile('FX', STATION),
      pastFolder('FX'),
      `${pastFolder('FX')}${pastFileName('FX', STATION, '19900602')}`,
    ]);
  });

  it('skips a doomed akt.zip 404 when the cached recent directory listing lacks the station', async () => {
    const aachen = '3';
    dwd.answer(pastFolder('FX'), pastListing('FX', [pastFileName('FX', aachen, '19900701')]));
    dwd.answer(recentFolder('FX'), recentListing('FX', [recentFileName('FX', STATION)]));
    dwd.answer(
      `${pastFolder('FX')}${pastFileName('FX', aachen, '19900701')}`,
      zipOf({
        clock: [{ column: 'FX_911', from: '19900701', info: 'in UTC' }],
        group: 'FX',
        rows: [['2011033123', 3, 5.0]],
        station: aachen,
      }),
    );
    const { getHourlyArchiveStations } = await import('@/services/climate/hourly-archive-index.js');
    await getHourlyArchiveStations('extreme_wind', startCall().deadline);
    const archived = await archive.readHourlyArchive(
      { element: 'wind_gust_max', stationId: 'cdc:3' },
      {
        period: {
          from: toStep('2011-03-31T00:00:00Z', 'hour'),
          to: toStep('2011-03-31T23:00:00Z', 'hour'),
        },
        span: { first: '1990-07-01T00:00:00Z', last: '2011-04-01T23:00:00Z' },
      },
      startCall({ requestMs: 50_000, totalMs: 52_000 }).deadline,
    );
    expect(
      Array.from(readValues(archived!.record), ({ step, value }) => [
        stepText(step, 'hour'),
        value,
      ]),
    ).toEqual([['2011-03-31T23:00:00Z', 18]]);
    expect(dwd.sent.map(({ url }) => `${url.host}${url.pathname}`)).not.toContain(
      recentFile('FX', aachen),
    );
  });

  it('serves a recent-only station such as 19912 even when the requested period begins before its akt.zip', async () => {
    const bichl = '19912';
    dwd.answer(pastFolder('FX'), pastListing('FX', [pastFileName('FX', STATION, '19900602')]));
    dwd.answer(
      recentFile('FX', bichl),
      zipOf({
        clock: [{ column: 'FX_911', from: '20260715', info: 'in UTC' }],
        group: 'FX',
        rows: [
          ['2026071500', 3, 7.6],
          ['2026122323', 1, 2.8],
        ],
        station: bichl,
      }),
    );
    const archived = await archive.readHourlyArchive(
      { element: 'wind_gust_max', stationId: 'cdc:19912' },
      {
        period: {
          from: toStep('2026-07-01T00:00:00Z', 'hour'),
          to: toStep('2026-12-23T23:00:00Z', 'hour'),
        },
        span: { first: '2026-07-15T00:00:00Z', last: '2026-12-23T23:00:00Z' },
      },
      startCall({ requestMs: 50_000, totalMs: 52_000 }).deadline,
    );
    expect(
      Array.from(readValues(archived!.record), ({ step, value }) => [
        stepText(step, 'hour'),
        value,
      ]),
    ).toEqual([
      ['2026-07-15T00:00:00Z', 27.4],
      ['2026-12-23T23:00:00Z', 10.1],
    ]);
  });

  it('exist for every element that has hours', () => {
    expect(COLUMNS.map(([element]) => element).toSorted()).toEqual(
      CLIMATE_ELEMENTS.filter(({ layers }) => layers.hour)
        .map(({ name }) => name)
        .toSorted(),
    );
  });
});

describe('an archive that is not what it should be', () => {
  const clock = [{ column: 'TT_TU', from: '18930101' }];
  const row = ['2026010112', 3, 1, 50] as const;
  it.each<[string, Omit<HourlyArchive, 'group' | 'station'>]>([
    ['another station in its rows', { clock, rows: [row], stationInRows: '1443' }],
    ['no file of values', { clock, rows: [], withoutValues: true }],
    ['text for a value', { clock, rows: [['2026010112', 3, 'k.A.', 50]] }],
    ['text for a level', { clock, rows: [['2026010112', 'x', 1, 50]] }],
    ['a stamp without an hour', { clock, rows: [['20260101', 3, 1, 50]] }],
    ['a stamp with minutes', { clock, rows: [['202601011200', 3, 1, 50]] }],
    ['a row with a field too few', { clock, rows: [row, ['2026010113', 3, 1]] }],
    [
      'no column of levels',
      { clock, header: 'STATIONS_ID;MESS_DATUM;QX_9;TT_TU;RF_TU;eor', rows: [row] },
    ],
    [
      'no column of the element',
      { clock, header: 'STATIONS_ID;MESS_DATUM;QN_9;TT;RF_TU;eor', rows: [row] },
    ],
  ])('has %s', async (_, content) => {
    serve('TU', { recent: zipOf({ group: 'TU', ...content }) });
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it('is cut off', async () => {
    const whole = hourlyArchive({ clock, group: 'TU', rows: [row], station: STATION });
    serve('TU', { recent: zipAnswer(whole.slice(0, whole.length - 40)) });
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });
});

describe('files that DWD does not deliver', () => {
  const UNAVAILABLE = expect.objectContaining({
    data: expect.objectContaining({ reason: 'upstream_unavailable' }),
  });

  it.each([
    ['the recent file', { past: temperatures(['2025070112', 1]), recent: htmlPage(504) }],
    ['the past file', { past: htmlPage(504), recent: temperatures(['2026010112', 1]) }],
  ])('fail the series, since a missing half would read as a gap: %s', async (_, files) => {
    serve('TU', files);
    await expect(read('temperature')).rejects.toEqual(UNAVAILABLE);
  });

  it('fail it when the folder cannot be listed', async () => {
    dwd.answer(pastFolder('TU'), htmlPage(504));
    dwd.answer(recentFile('TU', STATION), temperatures(['2026010112', 1]));
    await expect(read('temperature')).rejects.toEqual(UNAVAILABLE);
  });

  it('fail it when the folder has no archive at all', async () => {
    dwd.answer(pastFolder('TU'), pastListing('TU', []));
    dwd.answer(recentFile('TU', STATION), temperatures(['2026010112', 1]));
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });
});

describe('a long file', () => {
  const ROWS = 10_000;
  /** What one file of so many rows holds at least: 44 bytes a row. */
  const FILE_BYTES = ROWS * 44;
  const HOUR_MS = 3_600_000;
  const longRows = (...fields: readonly number[]) =>
    Array.from({ length: ROWS }, (_, hour) => {
      const time = new Date(Date.UTC(2000, 0, 1) + hour * HOUR_MS).toISOString().slice(0, 13);
      return [time.replaceAll(/[-T]/g, ''), 3, ...fields] as const;
    });
  const inUtc = (...columns: readonly string[]) =>
    columns.map((column) => ({ column, from: '19510101' }));
  const serveLong = (): void => {
    serve('TU', {
      past: zipOf({ clock: inUtc('TT_TU', 'RF_TU'), group: 'TU', rows: longRows(1.5, 80) }),
    });
    serve('FF', { past: zipOf({ clock: inUtc('F', 'D'), group: 'FF', rows: longRows(5, 270) }) });
  };
  const PERIOD = {
    from: toStep('1951-01-01T00:00:00Z', 'hour'),
    to: toStep('2025-12-31T23:00:00Z', 'hour'),
  };
  const FOUR = ['temperature', 'humidity', 'wind_speed', 'wind_direction'] as const;
  const ask = (element: ElementName, call = startCall({ requestMs: 50_000, totalMs: 52_000 })) =>
    archive.readHourlyArchive(
      { element, stationId: `cdc:${STATION}`, together: FOUR },
      { period: PERIOD, span: FROM_THEN_ON },
      call.deadline,
    );

  let decoded: DecodingWatch;
  beforeEach(async () => {
    await vi.waitFor(() => expect(unpacking.open).toBe(0));
    unpacking.most = 0;
    decoded = watchDecoding();
  });
  afterEach(() => decoded.stop());

  it('is read in small steps and one at a time, once for all series and callers', async () => {
    serveLong();
    const series = await Promise.all([...FOUR, ...FOUR].map((element) => ask(element)));
    expect(series.map((one) => one?.record.steps.length)).toEqual(Array(8).fill(ROWS));
    expect(decoded.total).toBeGreaterThan(2 * FILE_BYTES);
    expect(decoded.total).toBeLessThan(2.5 * FILE_BYTES);
    // A step has 64 KB and the line that began before it.
    expect(decoded.mostInOneTurn).toBeLessThan(70_000);
    expect(unpacking).toMatchObject({ most: 1, open: 0 });
  });

  it('is not read again for the next page', async () => {
    serveLong();
    await Promise.all(FOUR.map((element) => ask(element)));
    const { total } = decoded;
    const again = await Promise.all(FOUR.map((element) => ask(element)));
    expect(again.map((one) => one?.record.steps.length)).toEqual(Array(4).fill(ROWS));
    expect(decoded.total).toBe(total);
  });

  it('is late for a caller whose time runs out while it is read, and is there for the next call', async () => {
    serveLong();
    const call = track(ask('temperature'));
    await decoded.reaches(200_000);
    await pass(50_000);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      status: 'rejected',
    });
    expect(decoded.total).toBeLessThan(FILE_BYTES);
    const requests = dwd.sent.length;
    expect((await ask('temperature'))?.record.steps).toHaveLength(ROWS);
    expect(dwd.sent).toHaveLength(requests);
    expect(decoded.total).toBeLessThan(1.5 * FILE_BYTES);
  });

  it('is read no further once the three minutes of a load are over', async () => {
    serveLong();
    const call = track(ask('temperature'));
    await decoded.reaches(200_000);
    await pass(3 * 60_000);
    const { total } = decoded;
    await vi.waitFor(() => expect(unpacking.open).toBe(0));
    expect(call.status).toBe('rejected');
    expect(decoded.total - total).toBeLessThan(70_000);
  });
});

describe('a file that cannot be read', () => {
  const clock = [{ column: 'TT_TU', from: '18930101' }];
  const good = () => zipOf({ clock, group: 'TU', rows: [['2026010112', 3, 1, 50]] });

  it.each([
    ['is damaged', () => zipAnswer(new Uint8Array(5000).fill(80))],
    ['has a row in another form', () => zipOf({ clock, group: 'TU', rows: [['x', 3, 1, 50]] })],
  ])('because it %s is not kept: the next caller gets a new one', async (_, bad) => {
    const { listSourceStatus } = await import('@/services/dwd/source-status.js');
    serve('TU', { recent: bad() });
    await expect(read('temperature')).rejects.toEqual(CHANGED);
    expect(listSourceStatus().find(({ source }) => source === 'hourly_archive')).toMatchObject({
      lastFailure: { reason: 'upstream_changed' },
    });
    dwd.answer(recentFile('TU', STATION), good());
    expect(await hours('temperature')).toEqual([['2026-01-01T12:00:00Z', 1]]);
  });

  it('for one column leaves the other one readable', async () => {
    serve('TU', { recent: good() });
    const ask = (element: ElementName) =>
      archive.readHourlyArchive(
        { element, stationId: `cdc:${STATION}`, together: ['temperature', 'humidity'] },
        { period: { from: 0, to: 600_000 }, span: FROM_THEN_ON },
        startCall({ requestMs: 50_000, totalMs: 52_000 }).deadline,
      );
    const [humidity, temperature] = await Promise.allSettled([ask('humidity'), ask('temperature')]);
    expect(humidity).toMatchObject({ reason: CHANGED, status: 'rejected' });
    expect(temperature).toMatchObject({ status: 'fulfilled', value: { outsideRecord: 0 } });
  });
});
