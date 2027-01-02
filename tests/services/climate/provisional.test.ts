/**
 * @fileoverview The value of a day that DWD has not published yet: which 144 values it is made of, which of them count,
 * and what is said when some are missing or a source fails. The station is Freiburg; the values are invented, and every
 * extreme just outside the day would change the result if it were counted.
 * @module tests/services/climate/provisional.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIMATE_ELEMENTS } from '@/services/climate/elements.js';
import {
  dayUnderWay,
  hasProvisional,
  isProvisionalDayOver,
  provisionalDayPeriod,
  STEPS_PER_DAY,
  summarizeProvisional,
} from '@/services/climate/provisional.js';
import { stepText } from '@/services/climate/time-steps.js';
import { notFound, nowFile } from '../../helpers/climate-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type Measurements,
  measurementAnswer,
  measurementQueries,
} from '../../helpers/measurement-server.js';
import { CLIMATE, type SeriesRow, times } from '../../helpers/station-server.js';
import {
  measuredTenMinutes,
  newestTenMinutes,
  type TenMinuteValue,
  tenMinutes,
} from '../../helpers/ten-minute-values.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let provisional: typeof import('@/services/climate/provisional.js');
beforeEach(async () => {
  vi.resetModules();
  provisional = await import('@/services/climate/provisional.js');
});

/** The inventory is a day behind the values. */
const NEWEST = '2026-12-23T09:00:00';
const TEN_MINUTE_SERIES: readonly SeriesRow[] = [
  ['1443', 'PT10M_T2M_X', '2001-11-01T00:00:00', NEWEST],
  ['1443', 'PT10M_T2M_N', '2001-11-01T00:00:00', NEWEST],
  ['1443', 'PT10M_F_X', '2001-11-01T00:00:00', NEWEST],
  ['1443', 'PT10M_RR', '2001-11-01T00:00:00', NEWEST],
  ['3023', 'PT10M_T2M_X', '2009-12-01T00:00:00', '2016-12-31T23:50:00'],
];
const serve = (measurements: Measurements): void =>
  dwd.answer(CLIMATE, ...times(4, measurementAnswer(measurements, { series: TEN_MINUTE_SERIES })));

type Request = Parameters<typeof provisional.readProvisional>[0];
const read = (
  element: Request['element'],
  date: string,
  { deadline } = startCall(),
  stationId = 'cdc:1443',
) => provisional.readProvisional({ date, element, now: new Date(), stationId }, deadline);

describe('the day under way', () => {
  const underWay = (element: Request['element'], now: string) =>
    stepText(dayUnderWay(element, new Date(now)), 'day');

  it.each(['temperature_max', 'temperature_min', 'wind_gust_max'] as const)(
    'begins at midnight UTC for %s',
    (element) => {
      expect(underWay(element, '2026-12-24T23:59:59Z')).toBe('2026-12-24');
      expect(underWay(element, '2026-12-25T00:00:00Z')).toBe('2026-12-25');
    },
  );

  it('begins at 06:00 UTC for precipitation, also at the turn of a month and year', () => {
    expect(underWay('precipitation', '2026-12-24T05:59:59Z')).toBe('2026-12-23');
    expect(underWay('precipitation', '2026-12-24T06:00:00Z')).toBe('2026-12-24');
    expect(underWay('precipitation', '2027-01-01T05:59:59Z')).toBe('2026-12-31');
    expect(underWay('precipitation', '2027-01-01T06:00:00Z')).toBe('2027-01-01');
    expect(underWay('precipitation', '2028-03-01T00:00:00Z')).toBe('2028-02-29');
  });

  it('has a value for the four elements the design names', () => {
    const elements = CLIMATE_ELEMENTS.map(({ name }) => name).filter(hasProvisional);
    expect(elements.toSorted()).toEqual([
      'precipitation',
      'temperature_max',
      'temperature_min',
      'wind_gust_max',
    ]);
  });

  it('computes the 144-step day window and end boundary for every provisional element', () => {
    const temp = provisionalDayPeriod('temperature_max', '2026-12-30');
    expect(temp.to - temp.from + 1).toBe(STEPS_PER_DAY);
    expect(stepText(temp.from, '10min')).toBe('2026-12-30T00:00:00Z');
    expect(stepText(temp.to, '10min')).toBe('2026-12-30T23:50:00Z');
    expect(isProvisionalDayOver(temp, new Date('2026-12-30T23:49:59Z'))).toBe(false);
    expect(isProvisionalDayOver(temp, new Date('2026-12-30T23:50:00Z'))).toBe(true);

    const rain = provisionalDayPeriod('precipitation', '2026-12-30');
    expect(rain.to - rain.from + 1).toBe(STEPS_PER_DAY);
    expect(stepText(rain.from, '10min')).toBe('2026-12-30T06:00:00Z');
    expect(stepText(rain.to, '10min')).toBe('2026-12-31T05:50:00Z');
    expect(isProvisionalDayOver(rain, new Date('2026-12-31T05:49:59Z'))).toBe(false);
    expect(isProvisionalDayOver(rain, new Date('2026-12-31T05:50:00Z'))).toBe(true);
  });

  it('summarizes provisional values consistently and rejects empty input for extremes', () => {
    expect(summarizeProvisional('temperature_max', [-5, -0, -2])).toBe(0);
    expect(Object.is(summarizeProvisional('temperature_max', [-0]), 0)).toBe(true);
    expect(summarizeProvisional('temperature_min', [4.1, -3.2, 0])).toBe(-3.2);
    expect(summarizeProvisional('wind_gust_max', [10.1, 21.3, 18.4])).toBe(21.3);
    expect(summarizeProvisional('precipitation', [0.07, 0.08, 1])).toBe(1.2);
    expect(summarizeProvisional('precipitation', [0.02, 0.02])).toBe(0);
    expect(() => summarizeProvisional('temperature_max', [])).toThrow();
    expect(() => summarizeProvisional('temperature_min', [])).toThrow();
  });
});

describe('a whole day', () => {
  /** Two days before today, so the files of the last hours are not needed. */
  const PAST = '2026-12-21';
  const WHOLE_DAY = {
    asOf: '2026-12-21T23:50:00Z',
    date: PAST,
    isDayOver: true,
    missing: 0,
    newestUnreadable: false,
  };
  type Run = NonNullable<Parameters<typeof tenMinutes>[2]>;
  /** From noon before the day to noon after it. */
  const around = (run: Run) => tenMinutes('2026-12-20T12:00:00', '2026-12-22T12:00:00', run);

  it.each([
    ['at its first', '2026-12-21T00:00'],
    ['at its last', '2026-12-21T23:50'],
  ])('has its highest temperature %s value', async (_, stamp) => {
    const outside = { '2026-12-20T23:50': 30, '2026-12-22T00:00': 30 };
    serve({ PT10M_T2M_X: measuredTenMinutes(around({ other: { ...outside, [stamp]: 9.4 } })) });
    expect(await read('temperature_max', PAST)).toEqual({ ...WHOLE_DAY, value: 9.4 });
  });

  it('has its lowest temperature, below zero too', async () => {
    const outside = { '2026-12-20T23:50': -20, '2026-12-22T00:00': -20 };
    const values = around({ other: { ...outside, '2026-12-21T07:10': -3.1 } });
    serve({ PT10M_T2M_N: measuredTenMinutes(values) });
    expect(await read('temperature_min', PAST)).toEqual({ ...WHOLE_DAY, value: -3.1 });
  });

  it('has its highest gust in km/h', async () => {
    const outside = { '2026-12-20T23:50': 40, '2026-12-22T00:00': 40 };
    const values = around({ other: { ...outside, '2026-12-21T15:00': 21.3 } });
    serve({ PT10M_F_X: measuredTenMinutes(values) });
    // 21.3 m/s is 76.68 km/h.
    expect(await read('wind_gust_max', PAST)).toEqual({ ...WHOLE_DAY, value: 76.7 });
  });

  it.each([
    ['at its first', '2026-12-21T06:00'],
    ['at its last', '2026-12-22T05:50'],
  ])('of rain lasts from 06:00 to 05:50, with a shower %s value', async (_, stamp) => {
    const outside = { '2026-12-21T05:50': 200, '2026-12-22T06:00': 200 };
    const values = around({ other: { ...outside, [stamp]: 7.5 }, usual: 0 });
    serve({ PT10M_RR: measuredTenMinutes(values) });
    expect(await read('precipitation', PAST)).toEqual({
      ...WHOLE_DAY,
      asOf: '2026-12-22T05:50:00Z',
      value: 7.5,
    });
  });

  it.each([
    // As floating-point sums, 1.15 and 0.35 lie just below the half.
    [[0.07, 0.08, 1], 1.2],
    [[0.17, 0.18], 0.4],
    [[0.02, 0.02], 0],
    [[0.29, 0.29, 0.29, 0.07], 0.9],
    [[0.1, 0.2], 0.3],
  ])('of rain adds hundredths and is rounded once: %j', async (showers, value) => {
    const values = showers.map((shower, at) => ({
      stamp: `2026-12-21T1${at}:00:00`,
      value: shower,
    }));
    serve({ PT10M_RR: measuredTenMinutes(values) });
    expect(await read('precipitation', PAST)).toMatchObject({ value });
  });

  it('counts no value DWD objected to, and keeps those with a flag it does not explain', async () => {
    const values = around({
      other: {
        '2026-12-21T10:00': 35,
        '2026-12-21T10:10': 34,
        '2026-12-21T10:20': 12,
        '2026-12-21T10:30': 11,
      },
    });
    const flags = {
      '2026-12-21T10:00': 5,
      '2026-12-21T10:10': 7,
      '2026-12-21T10:20': 111,
      '2026-12-21T10:30': 11,
    };
    serve({ PT10M_T2M_X: measuredTenMinutes(values, flags) });
    expect(await read('temperature_max', PAST)).toEqual({ ...WHOLE_DAY, missing: 2, value: 12 });
  });

  it('counts every value it lacks, the first and the last one included', async () => {
    const lacksOne = around({ other: { '2026-12-21T11:00': null } });
    const lacksEnds = around({ other: { '2026-12-21T00:00': null, '2026-12-21T23:50': null } });
    serve({
      PT10M_T2M_N: measuredTenMinutes(lacksEnds),
      PT10M_T2M_X: measuredTenMinutes(lacksOne),
    });
    expect(await read('temperature_max', PAST)).toMatchObject({ missing: 1 });
    expect(await read('temperature_min', PAST)).toMatchObject({
      asOf: '2026-12-21T23:40:00Z',
      missing: 2,
    });
  });

  it('is none when it has only values DWD objected to', async () => {
    const values = tenMinutes('2026-12-21T10:00:00', '2026-12-21T10:00:00');
    serve({ PT10M_T2M_X: measuredTenMinutes(values, { '2026-12-21T10:00': 5 }) });
    expect(await read('temperature_max', PAST)).toBe('no_values');
  });
});

const FILE = nowFile('extrema_temp', '1443');
const newest = (values: readonly TenMinuteValue[]) => newestTenMinutes('extrema_temp', values);
/** What the map server has by the morning. */
const UNTIL_EVENING = tenMinutes('2026-12-22T00:00:00', '2026-12-23T19:00:00');

describe('today', () => {
  it('comes from the file of the last hours, up to its newest value', async () => {
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    const hours = tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00', {
      other: { '2026-12-24T04:00': 8.8 },
    });
    dwd.answer(FILE, newest(hours));
    expect(await read('temperature_max', '2026-12-24')).toEqual({
      asOf: '2026-12-24T08:10:00Z',
      date: '2026-12-24',
      isDayOver: false,
      // What is still to come is not missing.
      missing: 0,
      newestUnreadable: false,
      value: 8.8,
    });
  });

  it('lacks what is missing before its newest value', async () => {
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    const other = { '2026-12-24T00:00': null, '2026-12-24T03:20': null, '2026-12-24T08:10': null };
    dwd.answer(FILE, newest(tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00', { other })));
    expect(await read('temperature_max', '2026-12-24')).toMatchObject({
      asOf: '2026-12-24T08:00:00Z',
      isDayOver: false,
      missing: 2,
    });
  });

  it('has no value before the first one of the day', async () => {
    vi.setSystemTime('2026-12-24T00:05:00Z');
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    dwd.answer(FILE, newest(tenMinutes('2026-12-23T00:00:00', '2026-12-23T23:10:00')));
    expect(await read('temperature_max', '2026-12-24')).toBe('no_values');
  });

  it('has none at a station without a file', async () => {
    serve({ PT10M_T2M_X: [] });
    dwd.answer(FILE, notFound());
    expect(await read('temperature_max', '2026-12-24')).toBe('no_values');
  });

  it('of rain is yesterday until 06:00 UTC, with the hours after midnight', async () => {
    vi.setSystemTime('2026-12-24T05:30:00Z');
    const evening = tenMinutes('2026-12-23T00:00:00', '2026-12-23T19:00:00', {
      other: { '2026-12-23T05:50': 50, '2026-12-23T06:00': 1.1 },
      usual: 0,
    });
    const night = tenMinutes('2026-12-23T19:10:00', '2026-12-24T04:40:00', {
      other: { '2026-12-24T04:40': 0.23 },
      usual: 0,
    });
    serve({ PT10M_RR: measuredTenMinutes(evening) });
    dwd.answer(nowFile('nieder', '1443'), newestTenMinutes('nieder', night));
    expect(await read('precipitation', '2026-12-23')).toEqual({
      asOf: '2026-12-24T04:40:00Z',
      date: '2026-12-23',
      isDayOver: false,
      missing: 0,
      newestUnreadable: false,
      value: 1.3,
    });
  });
});

describe('a day that has just ended', () => {
  const YESTERDAY = '2026-12-23';

  it('has values from both sources, each time once and those DWD has checked first', async () => {
    const checked = tenMinutes('2026-12-22T00:00:00', '2026-12-23T19:00:00', {
      other: { '2026-12-23T12:00': 7.7 },
    });
    serve({ PT10M_T2M_X: measuredTenMinutes(checked) });
    // The file repeats 12:00 with a value that DWD has corrected since.
    const all = tenMinutes('2026-12-23T00:00:00', '2026-12-24T08:10:00', {
      other: { '2026-12-23T12:00': 27.7, '2026-12-23T23:50': 6.6, '2026-12-24T00:00': 19 },
    });
    dwd.answer(FILE, newest(all));
    expect(await read('temperature_max', YESTERDAY)).toEqual({
      asOf: '2026-12-23T23:50:00Z',
      date: YESTERDAY,
      isDayOver: true,
      missing: 0,
      newestUnreadable: false,
      value: 7.7,
    });
  });

  it('lacks its evening when the file has begun anew and the map server is behind', async () => {
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    dwd.answer(FILE, newest(tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00')));
    // 19:10 to 23:50 are 29 values.
    expect(await read('temperature_max', YESTERDAY)).toMatchObject({
      asOf: '2026-12-23T19:00:00Z',
      isDayOver: true,
      missing: 29,
      newestUnreadable: false,
    });
  });

  it.each([
    ['2026-12-23T23:49:59Z', false],
    ['2026-12-23T23:50:00Z', true],
  ])('is over at %s: %s', async (now, isDayOver) => {
    vi.setSystemTime(now);
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    dwd.answer(FILE, notFound());
    expect(await read('temperature_max', YESTERDAY)).toMatchObject({ isDayOver });
  });
});

describe('a source that fails', () => {
  const UNREADABLE = expect.objectContaining({
    data: expect.objectContaining({ reason: 'upstream_unavailable' }),
  });

  it('is told beside the values of the map server when it is the file', async () => {
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    dwd.answer(FILE, htmlPage(504));
    expect(await read('temperature_max', '2026-12-23')).toMatchObject({
      asOf: '2026-12-23T19:00:00Z',
      missing: 29,
      newestUnreadable: true,
      value: 5,
    });
  });

  it('is no day without values when it is the file and nothing else has any', async () => {
    serve({ PT10M_T2M_X: [] });
    dwd.answer(FILE, htmlPage(504));
    await expect(read('temperature_max', '2026-12-24')).rejects.toEqual(UNREADABLE);
  });

  it.each([
    ['the inventory', 'CDC:WMDR_REPORT_RESULTSETS_I18N'],
    ['the map server', 'CDC:OBS_DEU_PT10M_T2M_X'],
  ])('fails the reading when it is %s', async (_, layer) => {
    const usual = measurementAnswer({ PT10M_T2M_X: [] }, { series: TEN_MINUTE_SERIES });
    const answer: Answer = (request) =>
      new URL(request.url).searchParams.get('typeNames') === layer ? htmlPage(504) : usual(request);
    dwd.answer(CLIMATE, ...times(4, answer));
    dwd.answer(FILE, notFound());
    await expect(read('temperature_max', '2026-12-24')).rejects.toEqual(UNREADABLE);
  });
});

describe('a station that has no 10-minute values', () => {
  it.each([
    ['at all', 'cdc:1346'],
    ['any more', 'cdc:3023'],
  ])('%s is asked for none', async (_, stationId) => {
    serve({ PT10M_T2M_X: measuredTenMinutes(UNTIL_EVENING) });
    expect(await read('temperature_max', '2026-12-24', startCall(), stationId)).toBe('no_values');
    expect(await measurementQueries(dwd.sent)).toEqual([]);
  });
});

it('stops asking when the call is cancelled', async () => {
  const usual = measurementAnswer({}, { series: TEN_MINUTE_SERIES });
  dwd.answer(CLIMATE, usual, never);
  dwd.answer(FILE, never);
  const call = startCall();
  const reading = track(read('temperature_max', '2026-12-24', call));
  await pass(0);
  expect(dwd.sent).toHaveLength(3);
  call.cancel();
  await pass(0);
  expect(reading.status).toBe('rejected');
  expect(dwd.sent.slice(1).map(({ request }) => request.signal.aborted)).toEqual([true, true]);
});
