/**
 * @fileoverview Which times of a series count, and the runs of them without a value. DWD stores hourly sunshine for the
 * hours that end at 03 to 20 UTC, so there a gap runs on over the night.
 * @module tests/services/climate/slots.test
 */

import { describe, expect, it } from 'vitest';
import type { ClimateSeries } from '@/services/climate/elements.js';
import { RecordBuilder } from '@/services/climate/series-record.js';
import {
  findGaps,
  isNight,
  mayLackNights,
  slotFrom,
  slotsIn,
  slotToStep,
  slotUpTo,
} from '@/services/climate/slots.js';
import { stepText, toStep } from '@/services/climate/time-steps.js';

const SUNSHINE = { element: 'sunshine', interval: 'hour' } as const satisfies ClimateSeries;
const RAIN_HOURS = { element: 'precipitation', interval: 'hour' } as const satisfies ClimateSeries;
const RAIN_DAYS = { element: 'precipitation', interval: 'day' } as const satisfies ClimateSeries;
const SUNNY_DAYS = { element: 'sunshine', interval: 'day' } as const satisfies ClimateSeries;

const hour = (time: string): number => toStep(`${time}:00:00Z`, 'hour');
const HOURS_OF_DAY = Array.from({ length: 24 }, (_, at) => String(at).padStart(2, '0'));

describe('the hours of sunshine that count', () => {
  // The first date has negative steps: hours count from 1970.
  it.each(['1951-07-01', '1970-01-01', '2026-12-23'])('end at 03 to 20 UTC on %s', (date) => {
    const counted = HOURS_OF_DAY.filter((at) => !isNight(hour(`${date}T${at}`), SUNSHINE));
    expect(counted).toEqual(HOURS_OF_DAY.slice(3, 21));
  });

  it.each([
    ['rain by the hour', RAIN_HOURS, false],
    ['sunshine by the day', SUNNY_DAYS, false],
    ['sunshine by the hour', SUNSHINE, true],
  ] as const)('are a matter of hourly sunshine alone: %s', (_, series, expected) => {
    expect(mayLackNights(series)).toBe(expected);
    expect(isNight(hour('2021-07-14T23'), series)).toBe(expected);
  });

  it.each(['1951-07-01', '2026-12-23'])('have numbers without a break on %s', (date) => {
    const slots = HOURS_OF_DAY.slice(3, 21).map((at) => slotUpTo(hour(`${date}T${at}`), SUNSHINE));
    const [first = 0] = slots;
    expect(slots).toEqual(Array.from({ length: 18 }, (_, index) => first + index));
    const previousDay = new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);
    expect(slotUpTo(hour(`${previousDay}T20`), SUNSHINE)).toBe(first - 1);
    expect(slots.map((slot) => stepText(slotToStep(slot, SUNSHINE), 'hour').slice(0, 13))).toEqual(
      HOURS_OF_DAY.slice(3, 21).map((at) => `${date}T${at}`),
    );
  });

  it.each([
    ['2021-07-14T21', '2021-07-14T20', '2021-07-15T03'],
    ['2021-07-14T23', '2021-07-14T20', '2021-07-15T03'],
    ['2021-07-15T00', '2021-07-14T20', '2021-07-15T03'],
    ['2021-07-15T02', '2021-07-14T20', '2021-07-15T03'],
    ['2021-07-15T03', '2021-07-15T03', '2021-07-15T03'],
    ['1951-07-01T00', '1951-06-30T20', '1951-07-01T03'],
  ])('on either side of %s are %s and %s', (time, before, after) => {
    const textOf = (slot: number) => stepText(slotToStep(slot, SUNSHINE), 'hour').slice(0, 13);
    expect(textOf(slotUpTo(hour(time), SUNSHINE))).toBe(before);
    expect(textOf(slotFrom(hour(time), SUNSHINE))).toBe(after);
  });

  it('are every step for another series', () => {
    const period = { from: hour('2021-07-13T23'), to: hour('2021-07-14T22') };
    expect(slotsIn(period, RAIN_HOURS)).toEqual(period);
    expect(slotToStep(period.from, RAIN_HOURS)).toBe(period.from);
  });
});

/** The gaps in a period, as first and last time. `times` are those with a value, in any order. */
function gapsBetween(
  [from, to]: readonly [string, string],
  times: readonly string[],
  series: ClimateSeries,
): string[] {
  const { interval } = series;
  const isHour = interval === 'hour';
  const step = (time: string) => (isHour ? hour(time) : toStep(time, interval));
  const record = new RecordBuilder(interval);
  for (const time of times) record.add({ step: step(time), value: 0 });
  const gaps = findGaps(record.build(), { from: step(from), to: step(to) }, series);
  const text = (slot: number) =>
    stepText(slotToStep(slot, series), interval).slice(0, isHour ? 13 : undefined);
  return gaps.map((gap) => `${text(gap.from)} to ${text(gap.to)}`);
}

describe('the gaps of a period of days', () => {
  const WEEK = ['2021-07-12', '2021-07-17'] as const;
  const days = (...numbers: readonly number[]) => numbers.map((day) => `2021-07-${day}`);

  it.each<[string, string[], string[]]>([
    ['none, when every day has a value', days(12, 13, 14, 15, 16, 17), []],
    ['one inside', days(12, 13, 16, 17), ['2021-07-14 to 2021-07-15']],
    ['one at the first day', days(13, 14, 15, 16, 17), ['2021-07-12 to 2021-07-12']],
    ['one at the last day', days(12, 13, 14, 15, 16), ['2021-07-17 to 2021-07-17']],
    ['one over all of it', [], ['2021-07-12 to 2021-07-17']],
    [
      'several, oldest first',
      days(15, 13),
      ['2021-07-12 to 2021-07-12', '2021-07-14 to 2021-07-14', '2021-07-16 to 2021-07-17'],
    ],
    [
      'one over all of it, when the values lie before and after',
      days(10, 11, 18, 19),
      ['2021-07-12 to 2021-07-17'],
    ],
    ['cut to it, when values go on outside', days(11, 12, 17, 18), ['2021-07-13 to 2021-07-16']],
  ])('are %s', (_, times, expected) => {
    expect(gapsBetween(WEEK, times, RAIN_DAYS)).toEqual(expected);
  });

  it('take in the 29th of February', () => {
    const period = ['2024-02-28', '2024-03-01'] as const;
    expect(gapsBetween(period, ['2024-02-28', '2024-03-01'], RAIN_DAYS)).toEqual([
      '2024-02-29 to 2024-02-29',
    ]);
    const nextYear = ['2025-02-28', '2025-03-01'] as const;
    expect(gapsBetween(nextYear, [...nextYear], RAIN_DAYS)).toEqual([]);
  });

  it('are found in years and months alike', () => {
    const series = { element: 'precipitation', interval: 'month' } as const;
    expect(gapsBetween(['2020-11', '2021-02'], ['2020-11', '2021-02'], series)).toEqual([
      '2020-12 to 2021-01',
    ]);
    const years = { element: 'precipitation', interval: 'year' } as const;
    expect(gapsBetween(['1943', '1950'], ['1943', '1944', '1949'], years)).toEqual([
      '1945 to 1948',
      '1950 to 1950',
    ]);
  });
});

describe('the gaps of hours of sunshine', () => {
  const at = (date: string, first: number, last: number) =>
    HOURS_OF_DAY.slice(first, last + 1).map((time) => `${date}T${time}`);
  /** The German day of 14 July 2021 in hours of UTC. */
  const DAY = ['2021-07-13T23', '2021-07-14T22'] as const;
  const TWO_DAYS = ['2021-07-13T23', '2021-07-15T22'] as const;

  it('leave the night out', () => {
    expect(gapsBetween(DAY, at('2021-07-14', 3, 20), SUNSHINE)).toEqual([]);
    // The same hours of rain lack those of the night.
    expect(gapsBetween(DAY, at('2021-07-14', 3, 20), RAIN_HOURS)).toEqual([
      '2021-07-13T23 to 2021-07-14T02',
      '2021-07-14T21 to 2021-07-14T22',
    ]);
  });

  it('run on over a night as one', () => {
    const times = [...at('2021-07-14', 3, 17), ...at('2021-07-15', 6, 20)];
    expect(gapsBetween(TWO_DAYS, times, SUNSHINE)).toEqual(['2021-07-14T18 to 2021-07-15T05']);
  });

  it('hold the evening hour of 20 UTC even when DWD has the night after it', () => {
    const times = [...at('2026-12-14', 3, 19), ...at('2026-12-14', 21, 22)];
    const day = ['2026-12-13T23', '2026-12-14T22'] as const;
    expect(gapsBetween(day, times, SUNSHINE)).toEqual(['2026-12-14T20 to 2026-12-14T20']);
  });

  it('do not end with a value of the night', () => {
    const times = [
      ...at('2026-12-13', 3, 17),
      ...at('2026-12-13', 21, 23),
      ...at('2026-12-14', 5, 20),
    ];
    const days = ['2026-12-12T23', '2026-12-14T22'] as const;
    expect(gapsBetween(days, times, SUNSHINE)).toEqual(['2026-12-13T18 to 2026-12-14T04']);
  });

  it('are none in a night', () => {
    expect(gapsBetween(['2021-07-14T21', '2021-07-15T02'], [], SUNSHINE)).toEqual([]);
    expect(gapsBetween(['2021-07-14T21', '2021-07-15T03'], [], SUNSHINE)).toEqual([
      '2021-07-15T03 to 2021-07-15T03',
    ]);
  });

  it('are found before 1970', () => {
    const times = [...at('1959-08-01', 3, 11), ...at('1959-08-01', 14, 20)];
    expect(gapsBetween(['1959-07-31T23', '1959-08-01T22'], times, SUNSHINE)).toEqual([
      '1959-08-01T12 to 1959-08-01T13',
    ]);
  });
});
