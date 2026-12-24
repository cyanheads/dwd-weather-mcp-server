/**
 * @fileoverview German legal time. Expected instants follow the EU rule: summer time begins on the last Sunday of March
 * and ends on the last Sunday of October, both at 01:00 UTC. In winter the clock is one hour ahead of UTC, in summer
 * two. In 2026 those Sundays are 29 March and 25 October.
 * @module tests/services/time/berlin-time.test
 */

import { describe, expect, it } from 'vitest';
import {
  berlinClockToInstant,
  berlinDate,
  berlinDayOfStep,
  berlinDayStart,
  hoursInBerlinDay,
  toBerlinIso,
} from '@/services/time/berlin-time.js';

const HOUR_MS = 3_600_000;

/** Hourly steps counted by the Berlin day the server gives them. */
function countStepsByDay(firstStep: string, steps: number): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let index = 0; index < steps; index++) {
    const day = berlinDayOfStep(new Date(Date.parse(firstStep) + index * HOUR_MS));
    counts[day] = (counts[day] ?? 0) + 1;
  }
  return counts;
}

describe('the machine these tests run on', () => {
  it('is in a zone that is neither German time nor UTC, so a date read in its own zone shows', () => {
    const january = new Date('2026-01-01T00:00:00Z').getTimezoneOffset();
    const july = new Date('2026-07-01T00:00:00Z').getTimezoneOffset();
    expect({ january, july }).toEqual({ january: -14 * 60, july: -14 * 60 });
  });
});

describe('berlinClockToInstant', () => {
  it.each([
    ['2026-01-15T12:00:00', '2026-01-15T11:00:00.000Z'],
    ['2026-07-01T12:00:00', '2026-07-01T10:00:00.000Z'],
    ['2026-07-01T00:30:00', '2026-06-30T22:30:00.000Z'],
    ['2026-01-01T00:00:00', '2025-12-31T23:00:00.000Z'],
    ['2028-02-29T23:59:59', '2028-02-29T22:59:59.000Z'],
    ['2026-07-01T12:00:00.250', '2026-07-01T10:00:00.250Z'],
  ])('reads %s in Berlin as %s', (clock, instant) => {
    expect(berlinClockToInstant(clock)?.toISOString()).toBe(instant);
  });

  it.each([
    ['the last second before the March gap', '2026-03-29T01:59:59', '2026-03-29T00:59:59.000Z'],
    ['the first second after it', '2026-03-29T03:00:00', '2026-03-29T01:00:00.000Z'],
    ['the last second before October’s hour', '2026-10-25T01:59:59', '2026-10-24T23:59:59.000Z'],
    // 02:00 to 02:59 occurs twice and is read as the first one.
    ['the start of that hour', '2026-10-25T02:00:00', '2026-10-25T00:00:00.000Z'],
    ['the end of that hour', '2026-10-25T02:59:59', '2026-10-25T00:59:59.000Z'],
    ['the first second after both', '2026-10-25T03:00:00', '2026-10-25T02:00:00.000Z'],
  ])('reads %s', (_, clock, instant) => {
    expect(berlinClockToInstant(clock)?.toISOString()).toBe(instant);
  });

  it.each(['2026-03-29T02:00:00', '2026-03-29T02:30:00', '2026-03-29T02:59:59'])(
    'has no instant for %s, which the clock skips',
    (clock) => {
      expect(berlinClockToInstant(clock)).toBeUndefined();
    },
  );
});

describe('berlinDate', () => {
  it.each([
    ['a minute before midnight in winter', '2026-01-14T22:59:00Z', '2026-01-14'],
    ['midnight in winter', '2026-01-14T23:00:00Z', '2026-01-15'],
    ['a minute before midnight in summer', '2026-06-30T21:59:00Z', '2026-06-30'],
    ['midnight in summer', '2026-06-30T22:00:00Z', '2026-07-01'],
    ['the last minute of a year', '2026-12-31T22:59:00Z', '2026-12-31'],
    ['the first minute of a year', '2026-12-31T23:00:00Z', '2027-01-01'],
    ['the start of 29 February', '2028-02-28T23:00:00Z', '2028-02-29'],
    ['noon in the year the oldest series begins', '1719-01-01T12:00:00Z', '1719-01-01'],
  ])('gives the date at %s', (_, instant, date) => {
    expect(berlinDate(new Date(instant))).toBe(date);
  });
});

describe('berlinDayStart and hoursInBerlinDay', () => {
  it.each([
    ['a winter day', '2026-01-15', '2026-01-14T23:00:00.000Z', 24],
    ['a summer day', '2026-07-01', '2026-06-30T22:00:00.000Z', 24],
    ['the day the clock goes forward', '2026-03-29', '2026-03-28T23:00:00.000Z', 23],
    ['the day after it', '2026-03-30', '2026-03-29T22:00:00.000Z', 24],
    ['the day the clock goes back', '2026-10-25', '2026-10-24T22:00:00.000Z', 25],
    ['the day after it', '2026-10-26', '2026-10-25T23:00:00.000Z', 24],
    ['29 February', '2028-02-29', '2028-02-28T23:00:00.000Z', 24],
    ['the last day of a year', '2026-12-31', '2026-12-30T23:00:00.000Z', 24],
    ['a March day before the last Sunday', '2027-03-21', '2027-03-20T23:00:00.000Z', 24],
    ['the last Sunday of another March', '2027-03-28', '2027-03-27T23:00:00.000Z', 23],
    ['the last Sunday of another October', '2027-10-31', '2027-10-30T22:00:00.000Z', 25],
  ])('covers %s', (_, date, start, hours) => {
    expect(berlinDayStart(date).toISOString()).toBe(start);
    expect(hoursInBerlinDay(date)).toBe(hours);
  });

  it('starts a day at the change itself when the clock skipped midnight', () => {
    // On 1 April 1893 Berlin moved from local mean time, 53 min 28 s ahead of UTC, to Central European Time.
    expect(berlinDayStart('1893-04-01').toISOString()).toBe('1893-03-31T23:06:32.000Z');
  });

  it('starts a day at the first midnight when the clock showed it twice', () => {
    // On 1 October 1916 the clock went back from 01:00 to 00:00.
    expect(berlinDayStart('1916-10-01').toISOString()).toBe('1916-09-30T22:00:00.000Z');
    expect(hoursInBerlinDay('1916-10-01')).toBe(25);
  });
});

describe('berlinDayOfStep', () => {
  it.each([
    ['the step at midnight ends its day', '2026-06-30T22:00:00Z', '2026-06-30'],
    ['the step at 01:00 is the first of its day', '2026-06-30T23:00:00Z', '2026-07-01'],
    ['the step at midnight ends the old year', '2026-12-31T23:00:00Z', '2026-12-31'],
    ['the next one opens the new year', '2027-01-01T00:00:00Z', '2027-01-01'],
  ])('%s', (_, step, day) => {
    expect(berlinDayOfStep(new Date(step))).toBe(day);
  });

  it('counts 23 steps on the last Sunday of March and 24 on its neighbours', () => {
    expect(countStepsByDay('2026-03-28T00:00:00Z', 71)).toEqual({
      '2026-03-28': 24,
      '2026-03-29': 23,
      '2026-03-30': 24,
    });
  });

  it('counts 25 steps on the last Sunday of October and 24 on its neighbours', () => {
    expect(countStepsByDay('2026-10-23T23:00:00Z', 73)).toEqual({
      '2026-10-24': 24,
      '2026-10-25': 25,
      '2026-10-26': 24,
    });
  });
});

describe('toBerlinIso', () => {
  it.each([
    ['2026-07-01T13:00:00Z', '2026-07-01T15:00:00+02:00'],
    ['2026-01-01T00:00:00Z', '2026-01-01T01:00:00+01:00'],
    ['2026-12-31T23:30:00Z', '2027-01-01T00:30:00+01:00'],
    ['2026-03-29T00:59:59Z', '2026-03-29T01:59:59+01:00'],
    ['2026-03-29T01:00:00Z', '2026-03-29T03:00:00+02:00'],
    // The hour that occurs twice: only the offset tells the two apart.
    ['2026-10-25T00:30:00Z', '2026-10-25T02:30:00+02:00'],
    ['2026-10-25T01:30:00Z', '2026-10-25T02:30:00+01:00'],
    ['2026-07-01T13:00:00.999Z', '2026-07-01T15:00:00+02:00'],
  ])('writes %s as %s', (instant, iso) => {
    expect(toBerlinIso(new Date(instant))).toBe(iso);
  });
});
