/**
 * @fileoverview Arithmetic on calendar dates written `YYYY-MM-DD`. A date is not an instant, so no time zone is involved.
 * @module services/time/calendar-date
 */

const DAY_MS = 86_400_000;
/** 9999-12-31, the last date written with four digits. People send it for a period without an end. */
export const LAST_DATE_MS = Date.parse('9999-12-31T00:00:00Z');

/** The date as milliseconds, for differences only. `Date.UTC` reads the years 0 to 99 as 1900 to 1999, parsing does not. */
function toMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Whether the text is a date that exists, written `YYYY-MM-DD`. */
export function isCalendarDate(text: string): boolean {
  const [year = 0, month = 0, day = 0] = DATE.exec(text)?.slice(1).map(Number) ?? [];
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** The date `days` later, or earlier when negative, and never after 9999-12-31. */
export function addDays(date: string, days: number): string {
  const ms = Math.min(toMs(date) + days * DAY_MS, LAST_DATE_MS);
  return new Date(ms).toISOString().slice(0, 10);
}

/** Days from the first date to the second: 0 when they are equal, negative when the second is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

const MONTH_NAMES = new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' });

/** `June` for 6. */
export function monthName(month: number): string {
  return MONTH_NAMES.format(Date.UTC(2000, month - 1));
}

/** Number of days in a month, 1 to 12, of the Gregorian calendar. */
export function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}
