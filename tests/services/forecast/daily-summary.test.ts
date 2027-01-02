/**
 * @fileoverview The days of a forecast: which hours each figure covers, at home, at the two clock changes and far away.
 * Every test reads a file and sums up what is in it. The expected figures are worked out by hand.
 * @module tests/services/forecast/daily-summary.test
 */

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayForecast } from '@/services/forecast/daily-summary.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type ElementName,
  forecastAddress,
  forecastAnswer,
  forecastXml,
  hourly,
  type Step,
  type StepValues,
} from '../../helpers/forecast-file.js';
import { startCall } from '../../helpers/test-deadline.js';

const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let services: typeof import('@/services/forecast/daily-summary.js') &
  typeof import('@/services/forecast/day-calendar.js') &
  typeof import('@/services/forecast/mosmix.js');
beforeEach(async () => {
  vi.resetModules();
  services = {
    ...(await import('@/services/forecast/daily-summary.js')),
    ...(await import('@/services/forecast/day-calendar.js')),
    ...(await import('@/services/forecast/mosmix.js')),
  };
});

async function daysOfFile(code: string, xml: string): Promise<DayForecast[]> {
  dwd.answer(forecastAddress(code), forecastAnswer(xml));
  const forecast = await services.getPointForecast(`mosmix:${code}`, startCall().deadline);
  if (!forecast) throw new Error('There is no forecast');
  return services.summarizeDays(forecast.steps, services.calendarAt(forecast.point.longitude));
}
const FREIBURG = '7.83,48.02,236.0';
const daysOf = (steps: readonly Step[], coordinates = FREIBURG) =>
  daysOfFile('10803', forecastXml({ coordinates, steps }));

/** Values for a few steps, by `2026-12-24T10`, and the same ones for all the others. */
const at =
  (few: Readonly<Record<string, StepValues>>, others: StepValues = {}) =>
  (hour: string): StepValues => ({ ...others, ...few[hour] });

/** One field of each day, by date. */
const byDate = <F extends keyof DayForecast>(days: readonly DayForecast[], field: F) =>
  Object.fromEntries(days.map((day) => [day.date, day[field]]));
const hoursOf = (days: readonly DayForecast[]) =>
  Object.fromEntries(days.map((day) => [day.date, [day.hours_covered, day.hours_in_day]]));

/** Degrees Celsius as the file has them. */
const kelvin = (celsius: number) => celsius + 273.15;

describe('the real file for Hamburg', () => {
  it('gives a first day of 20 hours and a second of 7', async () => {
    const xml = readFileSync(
      new URL('../../fixtures/dwd/MOSMIX_L_2026122403_P0489.kml', import.meta.url),
      'latin1',
    );
    expect(await daysOfFile('P0489', xml)).toEqual([
      {
        cloud_cover_mean_pct: 90,
        conditions: { code: 61, text: 'light rain' },
        date: '2026-12-24',
        global_radiation_wh_m2: 275,
        ground_temperature_min_c: 6.6,
        hours_covered: 20,
        hours_in_day: 24,
        precipitation_mm: 3,
        precipitation_probability_pct: 99,
        snow_mm: 0,
        sunshine_hours: 1.1,
        temperature_max_c: 9.5,
        temperature_min_c: 6.8,
        wind_gust_max_kmh: 46.3,
        wind_speed_max_kmh: 22.2,
      },
      {
        cloud_cover_mean_pct: 100,
        conditions: { code: 61, text: 'light rain' },
        date: '2026-12-25',
        global_radiation_wh_m2: 0,
        ground_temperature_min_c: 7.4,
        hours_covered: 7,
        hours_in_day: 24,
        precipitation_mm: 1.5,
        snow_mm: 0,
        sunshine_hours: 0,
        temperature_min_c: 7.6,
        wind_gust_max_kmh: 9.3,
        wind_speed_max_kmh: 5.5,
      },
    ]);
  });
});

describe('the steps of a German day', () => {
  it('run from 01:00 to midnight in winter', async () => {
    const days = await daysOf(
      hourly(
        '2026-12-23T00',
        '2026-12-25T23',
        at(
          {
            '2026-12-23T23': { RR1c: 1 }, // 00:00 on the 24th: it fell on the 23rd
            '2026-12-24T00': { RR1c: 2 },
            '2026-12-24T23': { RR1c: 4 }, // 00:00 on the 25th
            '2026-12-25T00': { RR1c: 8 },
          },
          { RR1c: 0 },
        ),
      ),
    );
    expect(byDate(days, 'precipitation_mm')).toEqual({
      '2026-12-23': 1,
      '2026-12-24': 6,
      '2026-12-25': 8,
    });
    expect(hoursOf(days)).toEqual({
      '2026-12-23': [24, 24],
      '2026-12-24': [24, 24],
      '2026-12-25': [24, 24],
    });
  });

  it('run from 01:00 to midnight in summer', async () => {
    const days = await daysOf(
      hourly(
        '2026-06-29T23',
        '2026-07-02T22',
        at(
          {
            '2026-06-30T22': { RR1c: 1 }, // 00:00 on 1 July
            '2026-06-30T23': { RR1c: 2 },
            '2026-07-01T22': { RR1c: 4 },
            '2026-07-01T23': { RR1c: 8 },
          },
          { RR1c: 0 },
        ),
      ),
    );
    expect(byDate(days, 'precipitation_mm')).toEqual({
      '2026-06-30': 1,
      '2026-07-01': 6,
      '2026-07-02': 8,
    });
  });

  it.each([
    ['23 when the clocks go forward', '2026-03-27T23', '2026-03-30T22', '2026-03-29', 23, 2.3],
    ['25 when they go back', '2026-10-23T22', '2026-10-26T23', '2026-10-25', 25, 2.5],
  ])('are %s', async (_, first, last, date, hours, precipitation) => {
    const days = await daysOf(hourly(first, last, () => ({ RR1c: 0.1 })));
    expect(hoursOf(days)[date]).toEqual([hours, hours]);
    expect(byDate(days, 'precipitation_mm')[date]).toBe(precipitation);
    // The days on either side are whole ones of 24 hours.
    const full = days.filter((day) => day.hours_in_day === 24 && day.hours_covered === 24);
    expect(full).toHaveLength(2);
  });

  it('may be a single one, at midnight', async () => {
    const days = await daysOf(hourly('2026-12-24T23', '2026-12-25T00', () => ({ RR1c: 0.3 })));
    expect(hoursOf(days)).toEqual({ '2026-12-24': [1, 24], '2026-12-25': [1, 24] });
  });
});

describe('high and low of a German day', () => {
  /** The highs and lows DWD writes at both hours. Those of the other half of the day are off by 20 degrees. */
  const EXTREMES = {
    '2026-12-24T06': { TN: kelvin(-3.2), TX: kelvin(21) },
    '2026-12-24T18': { TN: kelvin(-21), TX: kelvin(4.7) },
    '2026-12-25T06': { TN: kelvin(-0.5), TX: kelvin(22) },
    '2026-12-25T18': { TN: kelvin(-22), TX: kelvin(6.1) },
  } satisfies Record<string, StepValues>;
  const extremesFrom = async (first: string) => {
    const days = await daysOf(hourly(first, '2026-12-25T23', at(EXTREMES, { TTT: kelvin(1) })));
    return days.map((day) => [day.date, day.temperature_max_c, day.temperature_min_c]);
  };

  it('are the high at 18 and the low at 06 UTC, not those of the hourly steps', async () => {
    expect(await extremesFrom('2026-12-24T00')).toEqual([
      ['2026-12-24', 4.7, -3.2],
      ['2026-12-25', 6.1, -0.5],
    ]);
  });

  it.each([
    ['06 UTC', '2026-12-24T06', 4.7, -3.2],
    ['07 UTC, after the low', '2026-12-24T07', 4.7, undefined],
    ['18 UTC', '2026-12-24T18', 4.7, undefined],
    ['19 UTC, after both', '2026-12-24T19', undefined, undefined],
  ])('are those left when the run starts at %s', async (_, first, high, low) => {
    expect(await extremesFrom(first)).toEqual([
      ['2026-12-24', high, low],
      ['2026-12-25', 6.1, -0.5],
    ]);
  });

  it('round to tenths without a negative 0', async () => {
    const [day] = await daysOf(
      hourly(
        '2026-12-24T00',
        '2026-12-24T23',
        at({ '2026-12-24T06': { TN: 273.12 }, '2026-12-24T18': { TX: 273.24 } }),
      ),
    );
    expect(day).toMatchObject({ temperature_max_c: 0.1, temperature_min_c: 0 });
  });
});

describe('the chance of rain of a day', () => {
  it('is that of the 24 hours to 06 UTC of the next day', async () => {
    const days = await daysOf(
      hourly(
        '2026-12-24T00',
        '2026-12-26T10',
        at({
          '2026-12-24T06': { Rd02: 11 },
          '2026-12-24T07': { Rd02: 12 },
          '2026-12-25T00': { Rd02: 13 },
          '2026-12-25T06': { Rd02: 24 },
          '2026-12-25T07': { Rd02: 14 },
          '2026-12-25T18': { Rd02: 15 },
          '2026-12-26T06': { Rd02: 25 },
        }),
      ),
    );
    expect(byDate(days, 'precipitation_probability_pct')).toEqual({
      '2026-12-24': 24,
      '2026-12-25': 25,
      '2026-12-26': undefined,
    });
  });

  it('keeps to UTC in summer', async () => {
    const days = await daysOf(
      hourly(
        '2026-06-30T23',
        '2026-07-02T22',
        at({ '2026-07-02T04': { Rd02: 40 }, '2026-07-02T06': { Rd02: 60 } }),
      ),
    );
    expect(byDate(days, 'precipitation_probability_pct')['2026-07-01']).toBe(60);
  });

  it('is absent when that step has none, whatever the others have', async () => {
    const days = await daysOf(
      hourly(
        '2026-12-24T00',
        '2026-12-25T23',
        at({ '2026-12-25T05': { Rd02: 30 }, '2026-12-25T07': { Rd02: 30 } }),
      ),
    );
    expect(byDate(days, 'precipitation_probability_pct')['2026-12-24']).toBeUndefined();
  });
});

describe('a day', () => {
  /** Dry, calm and grey, but for one hour. */
  const OTHERS = {
    FF: 1,
    FX1: 2,
    Neff: 60,
    RR1c: 0.1,
    RRS1c: 0.05,
    Rad1h: 10,
    SunD1: 600,
    T5cm: kelvin(1.5),
    ww: 3,
  } satisfies StepValues;
  const PEAK = {
    FF: 5,
    FX1: 10,
    Neff: 84,
    RR1c: 2.4,
    RRS1c: 1.25,
    Rad1h: 850,
    SunD1: 3600,
    T5cm: kelvin(-1.8),
    ww: 61,
  } satisfies StepValues;
  const day = (few: Readonly<Record<string, StepValues>>) =>
    daysOf(hourly('2026-12-24T00', '2026-12-24T23', at(few, OTHERS))).then(([first]) => first);

  it('sums up rain, snow, sunshine and radiation, takes ground min, strongest wind and mean cloud cover', async () => {
    expect(await day({ '2026-12-24T12': PEAK })).toEqual({
      cloud_cover_mean_pct: 61, // (23 × 60 + 84) / 24
      conditions: { code: 61, text: 'light rain' },
      date: '2026-12-24',
      global_radiation_wh_m2: 300, // (23 × 10 + 850) / 3.6 = 1080 / 3.6 = 300
      ground_temperature_min_c: -1.8,
      hours_covered: 24,
      hours_in_day: 24,
      precipitation_mm: 4.7, // 23 × 0.1 + 2.4
      snow_mm: 2.4, // 23 × 0.05 + 1.25
      sunshine_hours: 4.8, // 23 × 10 min + 60 min
      wind_gust_max_kmh: 36,
      wind_speed_max_kmh: 18,
    });
  });

  it.each<[ElementName, keyof DayForecast]>([
    ['RR1c', 'precipitation_mm'],
    ['RRS1c', 'snow_mm'],
    ['Rad1h', 'global_radiation_wh_m2'],
    ['T5cm', 'ground_temperature_min_c'],
    ['SunD1', 'sunshine_hours'],
    ['FF', 'wind_speed_max_kmh'],
    ['FX1', 'wind_gust_max_kmh'],
    ['Neff', 'cloud_cover_mean_pct'],
  ])('with one hour that lacks %s has no %s, and all the rest', async (element, field) => {
    const whole = await day({ '2026-12-24T12': PEAK });
    const { [element]: _, ...rest } = OTHERS as StepValues;
    // The hour after the peak, so that the peak alone would still look right.
    const steps = hourly('2026-12-24T00', '2026-12-24T23', (hour) =>
      hour === '2026-12-24T12' ? PEAK : hour === '2026-12-24T13' ? rest : OTHERS,
    );
    vi.resetModules();
    services = { ...services, ...(await import('@/services/forecast/mosmix.js')) };
    const { [field]: absent, ...others } = whole ?? {};
    expect(absent).toBeDefined();
    expect((await daysOf(steps))[0]).toEqual(others);
  });

  it('takes its weather from the hours that have one', async () => {
    const steps = hourly('2026-12-24T00', '2026-12-24T23', (hour) =>
      hour === '2026-12-24T12' ? { ww: 61 } : {},
    );
    expect((await daysOf(steps))[0]?.conditions).toEqual({ code: 61, text: 'light rain' });
  });

  it('without any has no weather, and no field at all without a value', async () => {
    const [only] = await daysOf(hourly('2026-12-24T00', '2026-12-24T23'));
    expect(Object.keys(only ?? {}).sort()).toEqual(['date', 'hours_covered', 'hours_in_day']);
  });

  it('takes ground_temperature_min_c over the whole calendar day, distinct from 06 UTC TN, without -0', async () => {
    const steps = hourly(
      '2026-12-24T00',
      '2026-12-24T23',
      at(
        {
          '2026-12-24T06': { TN: kelvin(0.8), T5cm: kelvin(0.5) },
          '2026-12-24T18': { TX: kelvin(6.2) },
          // Late-evening radiative frost after the 06 UTC TN window.
          '2026-12-24T22': { T5cm: kelvin(-1.8) },
        },
        { RRS1c: 0, T5cm: kelvin(2.1), TTT: kelvin(2.5) },
      ),
    );
    const [frostDay] = await daysOf(steps);
    expect(frostDay).toMatchObject({
      ground_temperature_min_c: -1.8,
      snow_mm: 0,
      temperature_max_c: 6.2,
      temperature_min_c: 0.8,
    });

    vi.resetModules();
    services = { ...services, ...(await import('@/services/forecast/mosmix.js')) };
    const [nearZero] = await daysOf(
      hourly('2026-12-24T00', '2026-12-24T23', () => ({ RRS1c: 0, T5cm: 273.12 })),
    );
    expect(Object.is(nearZero?.ground_temperature_min_c, 0)).toBe(true);
    expect(Object.is(nearZero?.snow_mm, 0)).toBe(true);
  });

  it('omits ground_temperature_min_c when T5cm is absent (mountain/abroad) while keeping snow_mm', async () => {
    const [summit] = await daysOf(
      hourly('2026-12-24T00', '2026-12-24T23', () => ({ RR1c: 0.2, RRS1c: 0.2 })),
    );
    expect(summit?.precipitation_mm).toBe(4.8);
    expect(summit?.snow_mm).toBe(4.8);
    expect('ground_temperature_min_c' in (summit ?? {})).toBe(false);
  });
});

describe('the weather of a day', () => {
  /** DWD's order, highest first. */
  const ORDER = [
    95, 57, 56, 67, 66, 86, 85, 84, 83, 82, 81, 80, 75, 73, 71, 69, 68, 55, 53, 51, 65, 63, 61, 49,
    45, 3, 2, 1, 0,
  ];

  it.each([
    ['before', 9, 15],
    ['after', 15, 9],
  ])('is the code that stands higher in the order, %s the other', async (_, high, low) => {
    // Day by day one code beside the next in the order.
    const pairs = ORDER.slice(1).map((code, index) => [ORDER[index], code] as const);
    const codes = new Map(
      pairs.flatMap(([higher, lower], index) => {
        const date = new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10);
        const hour = (of: number) => `${date}T${String(of).padStart(2, '0')}`;
        return [
          [hour(high), higher],
          [hour(low), lower],
        ] as [string, number][];
      }),
    );
    const days = await daysOf(
      hourly('2026-11-01T00', '2026-11-28T23', (hour) => {
        const code = codes.get(hour);
        return code === undefined ? {} : { ww: code };
      }),
    );
    expect(days.map(({ conditions }) => conditions?.code)).toEqual(ORDER.slice(0, -1));
  });

  it.each([
    [0, 12, 'clear'],
    [0, 13, 'partly cloudy'],
    [3, 50, 'partly cloudy'],
    [3, 51, 'mostly cloudy'],
    [1, 87, 'mostly cloudy'],
    [1, 88, 'overcast'],
  ])('of code %i with %i %% of clouds is %s', async (code, cover, text) => {
    const [day] = await daysOf(
      hourly('2026-12-24T00', '2026-12-24T23', () => ({ Neff: cover, ww: code })),
    );
    expect(day?.conditions).toEqual({ code, text });
  });

  it('is described by the mean cloud cover that stands beside the words', async () => {
    // 12 hours of 12 % and 12 of 13 % are 12.5 %, shown as 13; 87.5 % is shown as 88.
    const cover = (low: number) => (hour: string) => ({
      Neff: Number(hour.slice(-2)) < 12 ? low : low + 1,
      ww: 2,
    });
    const days = await daysOf([
      ...hourly('2026-12-24T00', '2026-12-24T23', cover(12)),
      ...hourly('2026-12-25T00', '2026-12-25T23', cover(87)),
    ]);
    expect(days.map((day) => [day.cloud_cover_mean_pct, day.conditions?.text])).toEqual([
      [13, 'partly cloudy'],
      [88, 'overcast'],
    ]);
  });
});

describe('days abroad', () => {
  /** Hourly temperatures from 0 up, one degree for each step, so that a value names its step. */
  const rising = (first: string, last: string, few: Readonly<Record<string, StepValues>> = {}) =>
    hourly(first, last, (hour, index) => ({ TTT: kelvin(index), ...few[hour] }));
  const inShort = (days: readonly DayForecast[]) =>
    days.map((day) => [day.date, day.hours_covered, day.temperature_min_c, day.temperature_max_c]);

  it('in Tokyo end at 15 UTC and have the extremes of their own hours', async () => {
    // DWD gives the high at 12 UTC and the low at 00 UTC there. Neither fits the day.
    const steps = rising('2026-12-24T04', '2026-12-26T10', {
      '2026-12-24T12': { TX: kelvin(90) },
      '2026-12-25T00': { TN: kelvin(-90) },
      '2026-12-25T12': { TX: kelvin(90) },
    });
    expect(inShort(await daysOf(steps, '139.77,35.68,5.0'))).toEqual([
      ['2026-12-24', 12, 0, 11],
      ['2026-12-25', 24, 12, 35],
      ['2026-12-26', 19, 36, 54],
    ]);
  });

  it('keep to their own hours even if highs and lows stand at the German ones', async () => {
    const steps = rising('2026-12-24T04', '2026-12-25T15', {
      '2026-12-24T18': { TX: kelvin(90) },
      '2026-12-25T06': { TN: kelvin(-90) },
    });
    expect(inShort(await daysOf(steps, '139.77,35.68,5.0'))).toEqual([
      ['2026-12-24', 12, 0, 11],
      ['2026-12-25', 24, 12, 35],
    ]);
  });

  it('have no extremes when an hour has no temperature', async () => {
    const steps = hourly('2026-12-24T16', '2026-12-25T15', (_, index) =>
      index === 7 ? {} : { TTT: kelvin(index) },
    );
    expect(inShort(await daysOf(steps, '139.77,35.68,5.0'))).toEqual([
      ['2026-12-25', 24, undefined, undefined],
    ]);
  });

  it('on the Amazon begin at 04 UTC', async () => {
    const steps = rising('2026-12-24T04', '2026-12-26T04');
    expect(inShort(await daysOf(steps, '-54.80,-2.42,72.0'))).toEqual([
      ['2026-12-23', 1, 0, 0],
      ['2026-12-24', 24, 1, 24],
      ['2026-12-25', 24, 25, 48],
    ]);
  });

  it('in Basel are German days with highs and lows at the German hours', async () => {
    const steps = rising('2026-12-24T00', '2026-12-24T23', {
      '2026-12-24T06': { TN: kelvin(-4) },
      '2026-12-24T18': { TX: kelvin(40) },
    });
    expect(inShort(await daysOf(steps, '7.58,47.55,316.0'))).toEqual([['2026-12-24', 24, -4, 40]]);
  });

  it.each([
    ['no highs at 18 UTC', { '2026-12-24T06': { TN: kelvin(-4) } }],
    ['no lows at 06 UTC', { '2026-12-24T18': { TX: kelvin(40) } }],
    ['both at 12 and 00 UTC', { '2026-12-24T12': { TX: kelvin(40), TN: kelvin(-4) } }],
  ])('in Athens, with %s, have the extremes of their hours', async (_, few) => {
    const steps = rising('2026-12-24T00', '2026-12-24T23', few);
    expect(inShort(await daysOf(steps, '23.72,37.97,107.0'))).toEqual([['2026-12-24', 24, 0, 23]]);
  });

  it.each([
    ['Porto', -8.6, 'Europe/Berlin'],
    ['10° West', -10, 'Europe/Berlin'],
    ['just beyond it', -10.01, 'UTC-01:00'],
    ['Reykjavik', -21.9, 'UTC-01:00'],
    ['Santarém', -54.8, 'UTC-04:00'],
    ['Apia', -171.77, 'UTC-11:00'],
    ['the date line from the east', -180, 'UTC-12:00'],
    ['30° East', 30, 'Europe/Berlin'],
    ['just beyond it, too', 30.01, 'UTC+02:00'],
    ['Tokyo', 139.77, 'UTC+09:00'],
    ['Suva', 178.45, 'UTC+12:00'],
    ['the date line from the west', 180, 'UTC+12:00'],
  ])('at %s, %d, have the zone %s', (_, longitude, timezone) => {
    expect(services.calendarAt(longitude).timezone).toBe(timezone);
  });

  it('are named with their own date on either side of the date line', () => {
    const now = new Date('2026-12-24T11:30:00Z');
    expect(services.calendarAt(178.45).toIso(now)).toBe('2026-12-24T23:30:00+12:00');
    expect(services.calendarAt(-171.77).toIso(now)).toBe('2026-12-24T00:30:00-11:00');
    expect(services.calendarAt(-180).dateOf(now)).toBe('2026-12-23');
  });
});
