/**
 * @fileoverview The hours a caller gets for `start` and `end` as they are sent, and the values of one hour. The steps
 * come from a file, and the inputs go through the parser every tool uses for dates.
 * @module tests/services/forecast/hourly-window.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { calendarAt } from '@/services/forecast/day-calendar.js';
import { type HourForecast, readWindow, selectHours } from '@/services/forecast/hourly-window.js';
import { parseDateRange } from '@/services/time/date-input.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  forecastAddress,
  forecastAnswer,
  hourly,
  type Step,
  type StepValues,
} from '../../helpers/forecast-file.js';
import { startCall } from '../../helpers/test-deadline.js';

const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let getPointForecast: typeof import('@/services/forecast/mosmix.js')['getPointForecast'];
beforeEach(async () => {
  vi.resetModules();
  ({ getPointForecast } = await import('@/services/forecast/mosmix.js'));
});

interface Asked {
  readonly coordinates?: string;
  readonly end?: string;
  readonly now?: string;
  readonly start?: string;
  /** From the morning of 24 December 2026, 05:00 in Germany, to 3 January, 11:00. */
  readonly steps?: readonly Step[];
}

async function hoursFor({
  coordinates = '7.83,48.02,236.0',
  end,
  now = '2026-12-24T09:30:00Z',
  start,
  steps = hourly('2026-12-24T04', '2027-01-03T10'),
}: Asked): Promise<HourForecast[]> {
  dwd.answer(forecastAddress('10803'), forecastAnswer({ coordinates, steps }));
  const forecast = await getPointForecast('mosmix:10803', startCall().deadline);
  if (!forecast) throw new Error('There is no forecast');
  const calendar = calendarAt(forecast.point.longitude);
  const at = new Date(now);
  return selectHours(
    forecast.steps,
    readWindow(parseDateRange({ end, start }, at), calendar, at),
    calendar,
  );
}

/** Number of rows with the first and the last time. */
const spanOf = async (asked: Asked) => {
  const rows = await hoursFor(asked);
  return [rows.length, rows[0]?.time, rows.at(-1)?.time];
};

describe('the hours of a forecast', () => {
  it.each<[string, Asked, number, string, string]>([
    [
      'nothing: the next 24, from the hour under way',
      {},
      24,
      '2026-12-24T11:00:00+01:00',
      '2026-12-25T10:00:00+01:00',
    ],
    [
      'nothing at a full hour: not the one that has just ended',
      { now: '2026-12-24T09:00:00Z' },
      24,
      '2026-12-24T11:00:00+01:00',
      '2026-12-25T10:00:00+01:00',
    ],
    [
      'a date: its day, from 01:00 to midnight',
      { start: '2026-12-26' },
      24,
      '2026-12-26T01:00:00+01:00',
      '2026-12-27T00:00:00+01:00',
    ],
    [
      'a date in the German form',
      { start: '26.12.2026' },
      24,
      '2026-12-26T01:00:00+01:00',
      '2026-12-27T00:00:00+01:00',
    ],
    [
      'today: the hours before now, too, as far as the run has them',
      { end: 'today', start: 'today' },
      20,
      '2026-12-24T05:00:00+01:00',
      '2026-12-25T00:00:00+01:00',
    ],
    [
      'tomorrow',
      { start: 'Tomorrow' },
      24,
      '2026-12-25T01:00:00+01:00',
      '2026-12-26T00:00:00+01:00',
    ],
    [
      'a month: all of its hours, as far as the run has them',
      { start: '2026-12' },
      188,
      '2026-12-24T05:00:00+01:00',
      '2027-01-01T00:00:00+01:00',
    ],
    ['a year', { start: '2027' }, 59, '2027-01-01T01:00:00+01:00', '2027-01-03T11:00:00+01:00'],
    [
      'a clock time without offset: German time',
      { start: '2026-12-25T15:00' },
      24,
      '2026-12-25T15:00:00+01:00',
      '2026-12-26T14:00:00+01:00',
    ],
    [
      'a clock time in UTC',
      { start: '2026-12-25T15:00Z' },
      24,
      '2026-12-25T16:00:00+01:00',
      '2026-12-26T15:00:00+01:00',
    ],
    [
      'a clock time with another offset, between two steps',
      { start: '2026-12-25T15:00+05:30' },
      24,
      '2026-12-25T11:00:00+01:00',
      '2026-12-26T10:00:00+01:00',
    ],
    [
      'two clock times: both included',
      { end: '2026-12-25T15:00', start: '2026-12-25T12:00' },
      4,
      '2026-12-25T12:00:00+01:00',
      '2026-12-25T15:00:00+01:00',
    ],
    [
      'the same clock time twice',
      { end: '2026-12-25T15:00', start: '2026-12-25T15:00' },
      1,
      '2026-12-25T15:00:00+01:00',
      '2026-12-25T15:00:00+01:00',
    ],
    [
      'two dates: the whole second one',
      { end: '2026-12-27', start: '2026-12-26' },
      48,
      '2026-12-26T01:00:00+01:00',
      '2026-12-28T00:00:00+01:00',
    ],
    [
      'only an end, a date: from now to its midnight',
      { end: '2026-12-25' },
      38,
      '2026-12-24T11:00:00+01:00',
      '2026-12-26T00:00:00+01:00',
    ],
    [
      'only an end, a clock time',
      { end: '2026-12-24T12:00' },
      2,
      '2026-12-24T11:00:00+01:00',
      '2026-12-24T12:00:00+01:00',
    ],
    [
      'only an end far away: as far as the run goes',
      { end: '2027-01' },
      241,
      '2026-12-24T11:00:00+01:00',
      '2027-01-03T11:00:00+01:00',
    ],
  ])('for %s', async (_, asked, count, first, last) => {
    expect(await spanOf(asked)).toEqual([count, first, last]);
  });

  it.each<[string, Asked]>([
    ['after the last step', { start: '2027-01-03T12:00' }],
    ['before the first', { end: '2026-12-24T04:00', start: '2026-12-23' }],
    ['between two steps', { end: '2026-12-25T12:50', start: '2026-12-25T12:10' }],
    ['that end before now', { end: '2026-12-24T09:00' }],
  ])('are none for a window %s', async (_, asked) => {
    expect(await hoursFor(asked)).toEqual([]);
  });

  it('reach the last step', async () => {
    expect(await spanOf({ start: '2027-01-03T11:00' })).toEqual([
      1,
      '2027-01-03T11:00:00+01:00',
      '2027-01-03T11:00:00+01:00',
    ]);
  });

  it('are 23 on the day the clocks go forward', async () => {
    const steps = hourly('2026-03-28T04', '2026-04-01T10');
    const asked = { end: '2026-03-29', now: '2026-03-28T09:30:00Z', start: '2026-03-29', steps };
    expect(await spanOf(asked)).toEqual([
      23,
      '2026-03-29T01:00:00+01:00',
      '2026-03-30T00:00:00+02:00',
    ]);
  });

  it('are 25 on the day they go back, with 02:00 twice', async () => {
    const steps = hourly('2026-10-24T04', '2026-10-28T10');
    const asked = { end: '2026-10-25', now: '2026-10-24T09:30:00Z', start: '2026-10-25', steps };
    const times = (await hoursFor(asked)).map(({ time }) => time);
    expect(times).toHaveLength(25);
    expect(times.slice(0, 4)).toEqual([
      '2026-10-25T01:00:00+02:00',
      '2026-10-25T02:00:00+02:00',
      '2026-10-25T02:00:00+01:00',
      '2026-10-25T03:00:00+01:00',
    ]);
    expect(times.at(-1)).toBe('2026-10-26T00:00:00+01:00');
  });

  it('of a date in Tokyo are those of the day there', async () => {
    const asked = { coordinates: '139.77,35.68,5.0', end: '2026-12-26', start: '2026-12-26' };
    expect(await spanOf(asked)).toEqual([
      24,
      '2026-12-26T01:00:00+09:00',
      '2026-12-27T00:00:00+09:00',
    ]);
  });

  it('of a clock time in Tokyo without offset are read as German time', async () => {
    const asked = {
      coordinates: '139.77,35.68,5.0',
      end: '2026-12-26T16:00',
      start: '2026-12-26T15:00',
    };
    expect(await spanOf(asked)).toEqual([
      2,
      '2026-12-26T23:00:00+09:00',
      '2026-12-27T00:00:00+09:00',
    ]);
  });
});

describe('one hour', () => {
  const rowOf = async (values: StepValues) => {
    const steps = [{ at: '2026-12-24T10', ...values }];
    return (await hoursFor({ end: '2026-12-24T11:00', steps }))[0];
  };

  it('has every value in the units of the result, rounded', async () => {
    expect(
      await rowOf({
        DD: 271.4,
        FF: 6.17,
        FX1: 12.86,
        N: 98,
        Neff: 40.4,
        PPPP: 100714,
        R101: 74.6,
        RR1c: 0.7,
        RRS1c: 0.34,
        Rad1h: 850,
        // For 24 and 12 hours, so not values of this one.
        Rd02: 99,
        SunD1: 860,
        T5cm: 271.68,
        TN: 270.15,
        TTT: 281.68,
        TX: 290.15,
        Td: 272.45,
        VV: 27440,
        ww: 2,
      }),
    ).toEqual({
      cloud_cover_pct: 40,
      conditions: { code: 2, text: 'partly cloudy' },
      dew_point_c: -0.7,
      global_radiation_wh_m2: 236,
      ground_temperature_c: -1.5,
      precipitation_mm: 0.7,
      precipitation_probability_pct: 75,
      pressure_msl_hpa: 1007.1,
      snow_mm: 0.3,
      sunshine_min: 14,
      temperature_c: 8.5,
      time: '2026-12-24T11:00:00+01:00',
      visibility_km: 27.4,
      wind_direction_deg: 271,
      wind_gust_kmh: 46.3,
      wind_speed_kmh: 22.2,
    });
  });

  it('rounds near-zero ground_temperature_c without -0 and preserves snow_mm and global_radiation_wh_m2 of 0', async () => {
    const row = await rowOf({ RRS1c: 0, Rad1h: 0, T5cm: 273.12 });
    expect(Object.is(row?.ground_temperature_c, 0)).toBe(true);
    expect(Object.is(row?.snow_mm, 0)).toBe(true);
    expect(Object.is(row?.global_radiation_wh_m2, 0)).toBe(true);
  });

  it('has only its time when DWD gives nothing else', async () => {
    expect(await rowOf({})).toEqual({ time: '2026-12-24T11:00:00+01:00' });
  });

  it('does not guess the clouds when they are missing', async () => {
    expect((await rowOf({ ww: 3 }))?.conditions).toEqual({
      code: 3,
      text: 'no rain, snow, fog or thunderstorm',
    });
  });
});
