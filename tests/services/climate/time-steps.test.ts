/**
 * @fileoverview Times of climate values as whole numbers. The expected numbers are counted by hand from 1970-01-01, and
 * the German days from the dates on which clocks changed.
 * @module tests/services/climate/time-steps.test
 */

import { describe, expect, it } from 'vitest';
import { CLIMATE_INTERVALS, type ClimateInterval } from '@/services/climate/elements.js';
import {
  countSteps,
  currentStep,
  datesOfSteps,
  dateToStep,
  intersectSteps,
  isClockTime,
  stampToStep,
  stepInstant,
  stepsCovered,
  stepText,
  toStep,
} from '@/services/climate/time-steps.js';
import type { DateValue } from '@/services/time/date-input.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';

/** The time as results write it, the stamp DWD puts on it, and the number of the step. */
const KNOWN: readonly [ClimateInterval, time: string, stamp: string, step: number][] = [
  ['day', '1970-01-01', '1970-01-01T00:00:00', 0],
  ['day', '1969-12-31', '1969-12-31T00:00:00', -1],
  ['day', '2000-02-29', '2000-02-29T00:00:00', 11_016],
  ['day', '2019-07-25', '2019-07-25T00:00:00', 18_102],
  // 31 days of December, 250 years, and 61 leap days, since 1800 and 1900 had none.
  ['day', '1719-12-01', '1719-12-01T00:00:00', -91_342],
  ['hour', '2019-07-25T15:00:00Z', '2019-07-25T15:00:00', 18_102 * 24 + 15],
  ['hour', '1969-12-31T23:00:00Z', '1969-12-31T23:00:00', -1],
  ['hour', '1893-01-01T00:00:00Z', '1893-01-01T00:00:00', -28_123 * 24],
  ['hour', '2000-01-01T00:00:00Z', '2000-01-01T00:00:00', 10_957 * 24],
  ['10min', '2019-07-25T15:10:00Z', '2019-07-25T15:10:00', 18_102 * 144 + 91],
  ['10min', '2019-12-31T23:50:00Z', '2019-12-31T23:50:00', 18_262 * 144 - 1],
  ['month', '1970-01', '1970-01-01T00:00:00', 0],
  ['month', '1969-12', '1969-12-01T00:00:00', -1],
  ['month', '2019-07', '2019-07-01T00:00:00', 594],
  ['month', '1881-01', '1881-01-01T00:00:00', -1068],
  ['year', '1881', '1881-01-01T00:00:00', 1881],
  ['year', '2025', '2025-01-01T00:00:00', 2025],
];

describe('a step', () => {
  it.each(KNOWN)('of interval %s at %s is the stamp %s and the number %i', (...known) => {
    const [interval, time, stamp, step] = known;
    expect(stampToStep(stamp, interval)).toBe(step);
    expect(toStep(time, interval)).toBe(step);
    expect(stepText(step, interval)).toBe(time);
  });

  it.each([
    ['day', -100, 100],
    ['day', 11_000, 11_030],
    ['hour', -30, 30],
    ['10min', 18_262 * 144 - 200, 18_262 * 144 + 200],
    ['month', -30, 30],
    ['year', 1719, 2026],
  ] as const)('of interval %s from %i to %i comes back from its text', (interval, from, to) => {
    const steps = Array.from({ length: to - from + 1 }, (_, at) => from + at);
    const texts = steps.map((step) => stepText(step, interval));
    expect(texts.map((text) => toStep(text, interval))).toEqual(steps);
    // Later steps are later times, also across 1970 and the turn of a year.
    expect(texts.toSorted()).toEqual(texts);
    expect(new Set(texts).size).toBe(steps.length);
  });

  it('of a day may carry any clock time, as snow does', () => {
    for (const time of ['00:00:00', '06:00:00', '07:00:00', '23:59:59']) {
      expect(stampToStep(`2021-02-10T${time}`, 'day')).toBe(18_668);
      expect(stampToStep(`1901-01-01T${time}`, 'day')).toBe(-25_202);
    }
  });

  it.each(['hour', '10min'] as const)(
    'of interval %s ends at the instant DWD stamps',
    (interval) => {
      const time = '2019-07-25T15:00:00Z';
      expect(stepInstant(toStep(time, interval), interval)).toEqual(new Date(time));
    },
  );
});

describe('a stamp that is none', () => {
  it.each([
    ['hour', '2019-07-25T15:30:00'],
    ['hour', '2019-07-25T15:00:01'],
    ['hour', '1955-07-25T15:59:59'],
    ['10min', '2019-07-25T15:05:00'],
    ['10min', '2019-07-25T15:10:01'],
  ] as const)('is refused for interval %s when it is %s, between two values', (interval, stamp) => {
    expect(() => stampToStep(stamp, interval)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_changed' }),
        message: expect.stringContaining(`"${stamp}", which is between two values`),
      }),
    );
  });

  it.each(
    [
      '',
      '2019-07-25',
      '2019-07-25T15:00:00Z',
      '2019-07-25 15:00:00',
      '25.07.2019 15:00:00',
      '2019-13-01T00:00:00',
      '2019-07-32T00:00:00',
      '2019-07-25T15:00:00\n',
    ].flatMap((stamp) => CLIMATE_INTERVALS.map((interval) => [interval, stamp] as const)),
  )('is refused for interval %s when it is %j', (interval, stamp) => {
    expect(() => stampToStep(stamp, interval)).toThrow(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_changed' }),
        message: expect.stringContaining('unknown time'),
      }),
    );
  });

  it('is told in time in step with its length', () => {
    const read = (stamp: string) => {
      expect(() => stampToStep(stamp, 'hour')).toThrow();
    };
    expect(cpuGrowth(read, (size) => `2019-07-25T15:00:00${'0'.repeat(size)}`)).toBeLessThan(
      IN_STEP,
    );
  });
});

const day = (date: string): DateValue => ({ date, precision: 'day' });
const instant = (time: string): DateValue => ({ instant: new Date(time), precision: 'instant' });

/** First and last stamp of what a date covers, and how many there are. */
function covered(value: DateValue, interval: ClimateInterval) {
  const range = stepsCovered(value, interval);
  return [stepText(range.from, interval), stepText(range.to, interval), countSteps(range)];
}

describe('the steps of a German day', () => {
  it.each([
    ['a winter day', '2026-12-23', '2026-12-23T00:00:00Z', '2026-12-23T23:00:00Z', 24],
    ['a summer day', '2019-07-25', '2019-07-24T23:00:00Z', '2019-07-25T22:00:00Z', 24],
    ['clocks put forward', '2026-03-29', '2026-03-29T00:00:00Z', '2026-03-29T22:00:00Z', 23],
    ['clocks put back', '2026-10-25', '2026-10-24T23:00:00Z', '2026-10-25T23:00:00Z', 25],
    ['before 1970', '1965-01-01', '1965-01-01T00:00:00Z', '1965-01-01T23:00:00Z', 24],
    ['a leap day', '2024-02-29', '2024-02-29T00:00:00Z', '2024-02-29T23:00:00Z', 24],
  ])('in hours: %s, %s', (_, date, first, last, count) => {
    expect(covered(day(date), 'hour')).toEqual([first, last, count]);
  });

  it.each([
    ['a winter day', '2026-12-23', '2026-12-22T23:10:00Z', '2026-12-23T23:00:00Z', 144],
    ['a summer day', '2019-07-25', '2019-07-24T22:10:00Z', '2019-07-25T22:00:00Z', 144],
    ['clocks put forward', '2026-03-29', '2026-03-28T23:10:00Z', '2026-03-29T22:00:00Z', 138],
    ['clocks put back', '2026-10-25', '2026-10-24T22:10:00Z', '2026-10-25T23:00:00Z', 150],
  ])('in 10 minutes: %s, %s', (_, date, first, last, count) => {
    expect(covered(day(date), '10min')).toEqual([first, last, count]);
  });

  it('follows on the day before without a hole or a step twice', () => {
    for (const interval of ['hour', '10min'] as const) {
      const days = ['2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27'].map((date) =>
        stepsCovered(day(date), interval),
      );
      expect(days.slice(1).map(({ from }) => from)).toEqual(
        days.slice(0, -1).map(({ to }) => to + 1),
      );
    }
  });

  it('adds up to months and years', () => {
    expect(covered({ month: '2026-10', precision: 'month' }, 'hour')).toEqual([
      '2026-09-30T23:00:00Z',
      '2026-10-31T23:00:00Z',
      31 * 24 + 1,
    ]);
    expect(covered({ precision: 'year', year: '2024' }, 'hour')).toEqual([
      '2024-01-01T00:00:00Z',
      '2024-12-31T23:00:00Z',
      366 * 24,
    ]);
  });
});

describe('the steps of an instant', () => {
  it('are the one that ends at it', () => {
    expect(covered(instant('2026-12-23T09:00:00Z'), 'hour')).toEqual([
      '2026-12-23T09:00:00Z',
      '2026-12-23T09:00:00Z',
      1,
    ]);
    expect(covered(instant('2026-12-23T09:10:00Z'), '10min')).toEqual([
      '2026-12-23T09:10:00Z',
      '2026-12-23T09:10:00Z',
      1,
    ]);
  });

  it('are none between two values, and begin after it and end before it', () => {
    expect(covered(instant('2026-12-23T09:05:00Z'), 'hour')).toEqual([
      '2026-12-23T10:00:00Z',
      '2026-12-23T09:00:00Z',
      0,
    ]);
    expect(covered(instant('2026-12-23T09:05:00Z'), '10min')).toEqual([
      '2026-12-23T09:10:00Z',
      '2026-12-23T09:00:00Z',
      0,
    ]);
  });

  it('are its German date for longer intervals', () => {
    const lateEvening = instant('2025-12-31T23:30:00Z');
    expect(covered(lateEvening, 'day')).toEqual(['2026-01-01', '2026-01-01', 1]);
    expect(covered(lateEvening, 'month')).toEqual(['2026-01', '2026-01', 1]);
    expect(covered(lateEvening, 'year')).toEqual(['2026', '2026', 1]);
  });
});

describe('the steps of a date, for days, months and years', () => {
  it.each([
    [day('2024-02-29'), 'day', ['2024-02-29', '2024-02-29', 1]],
    [day('2024-02-29'), 'month', ['2024-02', '2024-02', 1]],
    [{ month: '2024-02', precision: 'month' }, 'day', ['2024-02-01', '2024-02-29', 29]],
    [{ month: '1900-02', precision: 'month' }, 'day', ['1900-02-01', '1900-02-28', 28]],
    [{ precision: 'year', year: '2024' }, 'day', ['2024-01-01', '2024-12-31', 366]],
    [{ precision: 'year', year: '1969' }, 'month', ['1969-01', '1969-12', 12]],
    [{ precision: 'year', year: '1881' }, 'year', ['1881', '1881', 1]],
  ] as const)('%j as interval %s', (value, interval, expected) => {
    expect(covered(value, interval)).toEqual(expected);
  });

  it('are the one that holds a day', () => {
    expect(dateToStep('1969-12-31', 'day')).toBe(-1);
    expect(dateToStep('1969-12-31', 'month')).toBe(-1);
    expect(dateToStep('1969-12-31', 'year')).toBe(1969);
  });
});

describe('the dates of a range of steps', () => {
  const datesOf = (from: string, to: string, interval: ClimateInterval) => {
    const { first, last } = datesOfSteps(
      { from: toStep(from, interval), to: toStep(to, interval) },
      interval,
    );
    return [first, last];
  };

  it.each(['hour', '10min'] as const)(
    'put midnight into the day before, interval %s',
    (interval) => {
      expect(datesOf('2019-07-25T00:00:00Z', '2019-07-26T00:00:00Z', interval)).toEqual([
        '2019-07-24',
        '2019-07-25',
      ]);
      expect(datesOf('2020-01-01T00:00:00Z', '2020-01-01T00:00:00Z', interval)).toEqual([
        '2019-12-31',
        '2019-12-31',
      ]);
      expect(datesOf('1970-01-01T00:00:00Z', '1970-01-01T01:00:00Z', interval)).toEqual([
        '1969-12-31',
        '1970-01-01',
      ]);
    },
  );

  it('are the whole of each month and year', () => {
    expect(datesOf('2024-01', '2024-02', 'month')).toEqual(['2024-01-01', '2024-02-29']);
    expect(datesOf('1881', '1882', 'year')).toEqual(['1881-01-01', '1882-12-31']);
    expect(datesOf('2024-02-28', '2024-03-01', 'day')).toEqual(['2024-02-28', '2024-03-01']);
  });
});

describe('the step under way', () => {
  it.each([
    ['10min', '2026-12-24T09:09:59Z', '2026-12-24T09:00:00Z'],
    ['10min', '2026-12-24T09:10:00Z', '2026-12-24T09:10:00Z'],
    ['hour', '2026-12-24T09:59:59Z', '2026-12-24T09:00:00Z'],
    ['day', '2026-12-31T23:59:59Z', '2026-12-31'],
    ['month', '2026-12-31T23:59:59Z', '2026-12'],
    ['year', '2026-12-31T23:59:59Z', '2026'],
  ] as const)('of interval %s at %s is %s', (interval, now, expected) => {
    expect(stepText(currentStep(new Date(now), interval), interval)).toBe(expected);
  });
});

describe('ranges', () => {
  it('count both ends, and nothing when they are the wrong way round', () => {
    expect(countSteps({ from: -1, to: 1 })).toBe(3);
    expect(countSteps({ from: 5, to: 5 })).toBe(1);
    expect(countSteps({ from: 5, to: 4 })).toBe(0);
    expect(countSteps({ from: 5, to: -5 })).toBe(0);
  });

  it('share the steps both have', () => {
    expect(intersectSteps({ from: 1, to: 9 }, { from: 4, to: 12 })).toEqual({ from: 4, to: 9 });
    expect(intersectSteps({ from: 1, to: 9 }, { from: -Infinity, to: 3 })).toEqual({
      from: 1,
      to: 3,
    });
    expect(countSteps(intersectSteps({ from: 1, to: 3 }, { from: 4, to: 9 }))).toBe(0);
    expect(countSteps(intersectSteps({ from: 1, to: 4 }, { from: 4, to: 9 }))).toBe(1);
  });

  it('have a clock for hours and 10 minutes alone', () => {
    expect(CLIMATE_INTERVALS.filter(isClockTime).toSorted()).toEqual(['10min', 'hour']);
  });
});
