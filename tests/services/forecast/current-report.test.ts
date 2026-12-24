/**
 * @fileoverview The current report of a place: which station it is from, how old it may be, how its file is read, and
 * what is said when there is none. The stations stand due north of Freiburg at chosen distances.
 * @module tests/services/forecast/current-report.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { answerPointLists, type PointInput } from '../../helpers/points-around.js';
import {
  type Report,
  type ReportValues,
  reportAddress,
  reportAnswer,
  reportCsv,
} from '../../helpers/report-file.js';
import { STATION_LIST, stationListAnswer } from '../../helpers/station-list.js';
import {
  CATALOGUE,
  catalogueAnswer,
  REPORT_FOLDER,
  reportsAnswer,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let findCurrentReport: typeof import('@/services/forecast/current-report.js')['findCurrentReport'];
beforeEach(async () => {
  vi.resetModules();
  ({ findCurrentReport } = await import('@/services/forecast/current-report.js'));
});

const MINUTE_MS = 60_000;
const PLACE = { point: { latitude: 48, longitude: 7.85 } };
const GUNDELFINGEN = { code: '10803', name: 'Gundelfingen', northKm: 5 } satisfies PointInput;
const DENZLINGEN = { code: '10805', name: 'Denzlingen', northKm: 9 } satisfies PointInput;
const EMMENDINGEN = { code: 'E123', name: 'Emmendingen', northKm: 13 } satisfies PointInput;
const KENZINGEN = { code: '10807', name: 'Kenzingen', northKm: 14 } satisfies PointInput;

/** At 08:00 UTC, an hour ago. */
const report = (values: ReportValues = {}, at = '2026-12-24T08:00'): Report => ({
  at,
  temperature: '9,3',
  weather: '8',
  ...values,
});

const ask = (place: Parameters<typeof findCurrentReport>[0] = PLACE) =>
  findCurrentReport(place, startCall().deadline);

/** What one station's file gives, when it is the only station. */
async function readFile(...reports: readonly (Report | string)[]) {
  answerPointLists(dwd, PLACE.point, [GUNDELFINGEN]);
  dwd.answer(reportAddress('10803'), reportAnswer('10803', ...reports));
  return ask();
}
const measuredIn = async (...reports: readonly (Report | string)[]) => {
  const found = await readFile(...reports);
  if ('missing' in found) throw new Error(found.missing);
  return found.measured;
};

/** The station whose report is used, when each of the files answers in turn. */
async function stationAmong(
  points: readonly PointInput[],
  files: Readonly<Record<string, Answer>>,
): Promise<string> {
  answerPointLists(dwd, PLACE.point, points);
  for (const [code, answer] of Object.entries(files)) dwd.answer(reportAddress(code), answer);
  const found = await ask();
  return 'missing' in found ? found.missing : found.station.name;
}

describe('the values of a report', () => {
  it('are those of the last hour, of a row as DWD wrote it', async () => {
    vi.setSystemTime(new Date('2026-12-24T04:40:00Z'));
    const row =
      '24.12.26;04:00;88;---;---;7;0;---;---;9,3;---;0;---;530;15,7;---;---;---;25;---;---;37;270;22;---;---;---;---;---;---;---;---;---;0;---;8;1007,2;86;---;8;0;0;---';
    const found = await readFile(row);
    expect(found).toEqual({
      distanceKm: expect.closeTo(5, 3),
      measured: {
        cloud_cover_pct: 88,
        conditions: { code: 8, text: 'rain' },
        dew_point_c: 7,
        humidity_pct: 86,
        precipitation_1h_mm: 0,
        pressure_msl_hpa: 1007.2,
        snow_depth_cm: 0,
        sunshine_1h_min: 0,
        temperature_c: 9.3,
        visibility_km: 15.7,
        wind_direction_deg: 270,
        wind_gust_kmh: 37,
        wind_speed_kmh: 22,
      },
      observedAt: new Date('2026-12-24T04:00:00Z'),
      station: expect.objectContaining({ id: 'mosmix:10803', name: 'Gundelfingen' }),
    });
  });

  it('are left out where the file has ---', async () => {
    expect(await measuredIn({ at: '2026-12-24T08:00', temperature: '-0,4' })).toEqual({
      temperature_c: -0.4,
    });
  });

  it.each([
    ['100', 100],
    ['0', 0],
    ['126', undefined],
    ['101', undefined],
  ])('have a cloud cover of %s as %s', async (clouds, expected) => {
    expect((await measuredIn(report({ clouds }))).cloud_cover_pct).toBe(expected);
  });

  const [HALF_PAST_7, AT_7, AT_23] = [
    report({ temperature: '7' }, '2026-12-24T07:30'),
    report({ temperature: '6' }, '2026-12-24T07:00'),
    // Later on the clock, but on the day before.
    report({ temperature: '5' }, '2026-12-23T23:00'),
  ] as const;

  it.each([
    ['first, as DWD writes it', [report(), HALF_PAST_7, AT_7, AT_23]],
    ['last', [AT_23, AT_7, HALF_PAST_7, report()]],
    ['in the middle', [HALF_PAST_7, report(), AT_23, AT_7]],
  ])('are those of the newest row, which stands %s', async (_, rows) => {
    expect((await measuredIn(...rows)).temperature_c).toBe(9.3);
  });

  it('are those of the row before when the newest has no temperature', async () => {
    const found = await readFile(
      report({ temperature: '---', weather: '15' }),
      report({ temperature: '7', weather: '5' }, '2026-12-24T07:30'),
    );
    expect(found).toMatchObject({
      measured: { conditions: { text: 'fog' }, temperature_c: 7 },
      observedAt: new Date('2026-12-24T07:30:00Z'),
    });
  });
});

describe('the age of a report', () => {
  const LINE = '2026-12-24T07:00';

  it.each([
    ['119 minutes', '2026-12-24T08:59:00Z', 'Gundelfingen'],
    ['120 minutes', '2026-12-24T09:00:00Z', 'Denzlingen'],
    ['121 minutes', '2026-12-24T09:01:00Z', 'Denzlingen'],
  ])('of %s', async (_, now, station) => {
    vi.setSystemTime(new Date(now));
    const files: Record<string, Answer> = {
      '10803': reportAnswer('10803', report({}, LINE)),
      ...(station === 'Denzlingen' && {
        '10805': reportAnswer('10805', report({}, '2026-12-24T08:30')),
      }),
    };
    expect(await stationAmong([GUNDELFINGEN, DENZLINGEN], files)).toBe(station);
  });

  it('is counted on while the file is kept, for 10 minutes', async () => {
    vi.setSystemTime(new Date('2026-12-24T08:55:00Z'));
    answerPointLists(dwd, PLACE.point, [GUNDELFINGEN]);
    dwd.answer(reportAddress('10803'), reportAnswer('10803', report({}, LINE)));
    expect(await ask()).toHaveProperty('station');
    await pass(5 * MINUTE_MS);
    expect(await ask()).toHaveProperty('missing');

    await pass(5 * MINUTE_MS);
    dwd.answer(
      reportAddress('10803'),
      reportAnswer('10803', report({}, '2026-12-24T09:00'), report({}, LINE)),
    );
    expect(await ask()).toMatchObject({ observedAt: new Date('2026-12-24T09:00:00Z') });
  });
});

describe('the station of a report', () => {
  const file = (code: string, values?: ReportValues) => reportAnswer(code, report(values));
  /** Temperature and rain, as many stations send. */
  const plain = (code: string) => reportAnswer(code, report({ rain: '0', weather: '---' }));

  it('is the nearest that has a file', async () => {
    const files = { '10803': htmlPage(404, '404 Not Found'), '10805': file('10805') };
    expect(await stationAmong([DENZLINGEN, GUNDELFINGEN], files)).toBe('Denzlingen');
  });

  it('is looked for only among the points with reports', async () => {
    const points = [{ ...GUNDELFINGEN, reports: false }, DENZLINGEN];
    expect(await stationAmong(points, { '10805': file('10805') })).toBe('Denzlingen');
  });

  it('is found by the padded name of a short code', async () => {
    expect(await stationAmong([EMMENDINGEN], { E123: file('E123') })).toBe('Emmendingen');
  });

  it.each([
    ['9.9 km farther, is that one', 14.9, 'Kenzingen'],
    ['10.1 km farther, stays the nearest', 15.1, 'Gundelfingen'],
  ])('that sends no weather, with a complete one %s', async (_, northKm, expected) => {
    const files: Record<string, Answer> = {
      '10803': plain('10803'),
      ...(expected === 'Kenzingen' && { '10807': file('10807') }),
    };
    expect(await stationAmong([GUNDELFINGEN, { ...KENZINGEN, northKm }], files)).toBe(expected);
  });

  it('that sends no weather gives way to the third one, too', async () => {
    const files = { '10803': plain('10803'), '10805': plain('10805'), E123: file('E123') };
    expect(await stationAmong([GUNDELFINGEN, DENZLINGEN, EMMENDINGEN], files)).toBe('Emmendingen');
  });

  it('is the nearest when none of three sends weather, and no fourth is asked', async () => {
    const files = { '10803': plain('10803'), '10805': plain('10805'), E123: plain('E123') };
    const points = [GUNDELFINGEN, DENZLINGEN, EMMENDINGEN, KENZINGEN];
    expect(await stationAmong(points, files)).toBe('Gundelfingen');
  });

  it('that sends no weather is kept when the next file fails', async () => {
    const files = { '10803': plain('10803'), '10805': htmlPage(504) };
    expect(await stationAmong([GUNDELFINGEN, DENZLINGEN], files)).toBe('Gundelfingen');
  });

  it('may be 59.9 km away', async () => {
    const lahr = { ...GUNDELFINGEN, name: 'Lahr', northKm: 59.9 };
    expect(await stationAmong([lahr], { '10803': file('10803') })).toBe('Lahr');
  });

  it('beyond 60 km does not replace one that sends no weather', async () => {
    const points = [
      { ...GUNDELFINGEN, northKm: 55 },
      { ...KENZINGEN, northKm: 60.1 },
    ];
    const files = { '10803': plain('10803'), '10807': file('10807') };
    expect(await stationAmong(points, files)).toBe('Gundelfingen');
  });

  it('stands in the valley of a named place, not on the mountain beside it', async () => {
    const schauinsland = { code: '10900', elevationM: 1205, name: 'Schauinsland', northKm: 2 };
    answerPointLists(dwd, PLACE.point, [schauinsland, GUNDELFINGEN]);
    dwd.answer(reportAddress('10803'), file('10803'));
    expect(await ask({ ...PLACE, lowestGroundM: 200 })).toMatchObject({
      station: { name: 'Gundelfingen' },
    });
  });

  it('is on the mountain for coordinates beside it', async () => {
    const schauinsland = { code: '10900', elevationM: 1205, name: 'Schauinsland', northKm: 2 };
    const files = { '10900': file('10900') };
    expect(await stationAmong([schauinsland, GUNDELFINGEN], files)).toBe('Schauinsland');
  });
});

describe('a file that cannot be read', () => {
  const csv = reportCsv('10803', [report()]);
  const replaced = (from: string, to: string): Response => {
    const text = csv.replace(from, to);
    if (text === csv) throw new Error(`Nothing was replaced for ${from}`);
    return new Response(text);
  };
  /** Before the unit of the temperature stands that of radiation, after it that of evaporation. */
  const kelvins = () => replaced(';W/m2;Grad C;mm;', ';W/m2;K;mm;');
  const DAMAGED: [string, () => Response][] = [
    ['has its temperature in another unit', kelvins],
    ['has its wind in another unit', () => replaced(';Grad;km/h;', ';Grad;m/s;')],
    ['belongs to another station', () => replaced('\n10803;', '\n10805;')],
    ['lacks a column', () => replaced('present_weather', 'weather_now')],
    ['has a word for a value', () => replaced(';9,3;', ';warm;')],
    ['has a decimal point', () => replaced(';9,3;', ';9.3;')],
    ['has a date that does not exist', () => replaced('\n24.12.26;', '\n24.13.26;')],
    ['has no time', () => replaced(';08:00;', ';;')],
    ['ends early', () => new Response(csv.slice(0, -30))],
  ];

  it.each(DAMAGED)('because it %s gives way to the next station', async (_, damaged) => {
    const files = { '10803': damaged(), '10805': reportAnswer('10805', report()) };
    expect(await stationAmong([GUNDELFINGEN, DENZLINGEN], files)).toBe('Denzlingen');
  });

  it('may have its columns in another order', async () => {
    const reordered = csv
      .trimEnd()
      .split('\n')
      .map((line) => {
        const [date, time, ...fields] = line.split(';');
        return [date, time, ...fields.reverse()].join(';');
      });
    answerPointLists(dwd, PLACE.point, [GUNDELFINGEN]);
    dwd.answer(reportAddress('10803'), new Response(`${reordered.join('\n')}\n`));
    expect(await ask()).toMatchObject({
      measured: { conditions: { code: 8 }, temperature_c: 9.3 },
    });
  });

  it('is told apart from a station that sends no temperature', async () => {
    expect(await stationAmong([GUNDELFINGEN], { '10803': kelvins() })).toBe(
      'The current reports of these stations could not be read: Gundelfingen.',
    );
  });

  it('is told beside the stations that send no temperature', async () => {
    const files = {
      '10803': kelvins(),
      '10805': reportAnswer('10805', report({ temperature: '---' })),
    };
    expect(await stationAmong([GUNDELFINGEN, DENZLINGEN], files)).toBe(
      'The nearest stations with current reports have sent no temperature in the last 2 hours: Denzlingen. The current reports of these stations could not be read: Gundelfingen.',
    );
  });
});

describe('without a report', () => {
  const old = (code: string) => reportAnswer(code, report({}, '2026-12-24T06:00'));

  it('the three stations that were tried are named, and no fourth is asked', async () => {
    const files = {
      '10803': old('10803'),
      '10805': reportAnswer('10805', report({ temperature: '---' })),
      E123: htmlPage(404, '404 Not Found'),
    };
    const points = [GUNDELFINGEN, DENZLINGEN, EMMENDINGEN, KENZINGEN];
    expect(await stationAmong(points, files)).toBe(
      'The nearest stations with current reports have sent no temperature in the last 2 hours: Gundelfingen; Denzlingen; Emmendingen.',
    );
  });

  it('because none is within 60 km', async () => {
    expect(await stationAmong([{ ...GUNDELFINGEN, northKm: 60.1 }], {})).toBe(
      'No station with current reports is within 60 km.',
    );
  });

  it.each([
    ['the list of reports', REPORT_FOLDER],
    ['the file', reportAddress('10803')],
  ])('because %s fails, that is said', async (_, failing) => {
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer());
    if (failing !== REPORT_FOLDER) dwd.answer(REPORT_FOLDER, reportsAnswer(['10803-BEOB.csv']));
    dwd.answer(failing, htmlPage(504));
    expect(await ask()).toEqual({ missing: "DWD's current reports could not be read." });
  });

  it('because none arrived in time, that is said after 15 s', async () => {
    answerPointLists(dwd, PLACE.point, [GUNDELFINGEN]);
    // A file that hangs is asked for a second time.
    dwd.answer(reportAddress('10803'), never, never);
    const call = track(ask());
    await pass(14_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value).toEqual({
      missing: "DWD's current reports did not arrive in time. Repeat the call to try again.",
    });
  });

  it('because the caller gave up, the call fails', async () => {
    answerPointLists(dwd, PLACE.point, [GUNDELFINGEN]);
    dwd.answer(reportAddress('10803'), never);
    const { cancel, deadline } = startCall();
    const call = track(findCurrentReport(PLACE, deadline));
    await pass(100);
    cancel();
    await pass(0);
    expect(call.status).toBe('rejected');
    expect(dwd.sent.at(-1)?.request.signal.aborted).toBe(true);
  });
});
