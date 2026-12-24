/**
 * @fileoverview Arithmetic on calendar dates.
 * @module tests/services/time/calendar-date.test
 */

import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysBetween,
  daysInMonth,
  isCalendarDate,
} from '@/services/time/calendar-date.js';

describe('addDays', () => {
  it.each([
    ['2026-07-01', 0, '2026-07-01'],
    ['2026-12-31', 1, '2027-01-01'],
    ['2026-01-01', -1, '2025-12-31'],
    ['2026-02-28', 1, '2026-03-01'],
    ['2028-02-28', 1, '2028-02-29'],
    ['2028-03-01', -1, '2028-02-29'],
    // 1900 had no 29 February, 2000 had one.
    ['1900-02-28', 1, '1900-03-01'],
    ['2000-02-28', 1, '2000-02-29'],
    // The days around both clock changes of 2026.
    ['2026-03-28', 2, '2026-03-30'],
    ['2026-10-24', 2, '2026-10-26'],
    ['1719-12-31', 1, '1720-01-01'],
    ['2026-01-01', 365, '2027-01-01'],
  ])('%s and %i days is %s', (date, days, result) => {
    expect(addDays(date, days)).toBe(result);
  });
});

describe('isCalendarDate', () => {
  it.each(['1719-01-01', '1900-02-28', '2000-02-29', '2026-12-31', '9999-12-31'])(
    'takes %s',
    (date) => {
      expect(isCalendarDate(date)).toBe(true);
    },
  );

  it.each([
    '',
    '1900-02-29',
    '2026-00-10',
    '2026-02-30',
    '2026-04-31',
    '2026-12-00',
    '2026-13-01',
    '2026-1-1',
    '20261231',
    '31.12.2026',
    '2026-12-31T00:00:00',
    ' 2026-12-31',
    '2026-12-31\n',
  ])('does not take %j', (text) => {
    expect(isCalendarDate(text)).toBe(false);
  });
});

describe('daysBetween', () => {
  it.each([
    ['2026-07-01', '2026-07-01', 0],
    ['2026-07-02', '2026-07-01', -1],
    ['2026-01-01', '2027-01-01', 365],
    ['2028-01-01', '2029-01-01', 366],
    ['2026-03-28', '2026-03-30', 2],
    ['2026-10-24', '2026-10-26', 2],
    // 307 years of 365 days, 77 years divisible by 4 less 1800 and 1900.
    ['1719-01-01', '2026-01-01', 307 * 365 + 77 - 2],
  ])('from %s to %s is %i', (from, to, days) => {
    expect(daysBetween(from, to)).toBe(days);
  });
});

describe('daysInMonth', () => {
  it('knows every month of an ordinary year', () => {
    const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    const lengths = months.map((month) => daysInMonth(2026, month));
    expect(lengths).toEqual([31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]);
  });

  it.each([
    [2028, 29],
    [2000, 29],
    [1900, 28],
    [2100, 28],
    [1720, 29],
  ])('gives February %i %i days', (year, days) => {
    expect(daysInMonth(year, 2)).toBe(days);
  });
});
