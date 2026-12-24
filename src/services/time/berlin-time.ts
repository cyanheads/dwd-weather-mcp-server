/**
 * @fileoverview German legal time: conversions between instants and the clock in Europe/Berlin. Offsets come from the
 * runtime's time zone data. Functions that depend on the current time take it as an argument.
 * @module services/time/berlin-time
 */

import { addDays, LAST_DATE_MS } from './calendar-date.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Building a formatter is slow, so every conversion shares this one. */
const berlinClock = new Intl.DateTimeFormat('en-US', {
  calendar: 'gregory',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
  minute: '2-digit',
  month: '2-digit',
  numberingSystem: 'latn',
  second: '2-digit',
  timeZone: 'Europe/Berlin',
  year: 'numeric',
});

/** What the clock in Berlin shows, written as if it were UTC, to the second. */
function clockText(instantMs: number): string {
  const parts = new Map(
    berlinClock.formatToParts(instantMs).map(({ type, value }) => [type, value]),
  );
  const year = (parts.get('year') ?? '').padStart(4, '0');
  return `${year}-${parts.get('month')}-${parts.get('day')}T${parts.get('hour')}:${parts.get('minute')}:${parts.get('second')}Z`;
}

/** How far the Berlin clock is ahead of UTC at an instant. */
function offsetMs(instantMs: number): number {
  return Date.parse(clockText(instantMs)) - Math.floor(instantMs / 1000) * 1000;
}

/**
 * The instant at which the Berlin clock shows a time. `localMs` is that time written as if it were UTC. A time that
 * occurs twice gives the first occurrence. For a time the clock skips, `exists` is false and the instant is counted on
 * from the change, so the first skipped time gives the change itself.
 */
function matchClock(localMs: number): { exists: boolean; instantMs: number } {
  const before = offsetMs(localMs - DAY_MS);
  const after = offsetMs(Math.min(localMs + DAY_MS, LAST_DATE_MS));
  // The larger offset belongs to the earlier instant.
  for (const offset of [Math.max(before, after), Math.min(before, after)]) {
    const instantMs = localMs - offset;
    if (offsetMs(instantMs) === offset) return { exists: true, instantMs };
  }
  return { exists: false, instantMs: localMs - before };
}

/**
 * The instant of a Berlin clock time written `YYYY-MM-DDTHH:MM:SS`, optionally with a fraction of a second. The hour
 * that occurs twice in October is read as the first one.
 * @returns `undefined` for a time the clock skips in March
 */
export function berlinClockToInstant(clockTime: string): Date | undefined {
  const { exists, instantMs } = matchClock(Date.parse(`${clockTime}Z`));
  return exists ? new Date(instantMs) : undefined;
}

/** The date in Berlin at an instant, `YYYY-MM-DD`. */
export function berlinDate(instant: Date): string {
  return clockText(instant.getTime()).slice(0, 10);
}

/**
 * The Berlin day a forecast step belongs to. Sums, gusts and extremes cover the hour that ends at the step, so the step
 * at midnight belongs to the day that ends there.
 */
export function berlinDayOfStep(step: Date): string {
  return berlinDate(new Date(step.getTime() - HOUR_MS));
}

/** The first instant of a Berlin day, given as `YYYY-MM-DD`. The day ends at the start of the next one. */
export function berlinDayStart(date: string): Date {
  return new Date(matchClock(Date.parse(`${date}T00:00:00Z`)).instantMs);
}

/** Length of a Berlin day in hours: 24, 23 on the last Sunday of March and 25 on the last Sunday of October. */
export function hoursInBerlinDay(date: string): number {
  return (berlinDayStart(addDays(date, 1)).getTime() - berlinDayStart(date).getTime()) / HOUR_MS;
}

/** An instant as ISO 8601 with the Berlin offset, to the second: `2026-07-01T15:00:00+02:00`. */
export function toBerlinIso(instant: Date): string {
  const instantMs = instant.getTime();
  const minutes = Math.round(offsetMs(instantMs) / 60_000);
  const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
  return `${clockText(instantMs).slice(0, -1)}+${hours}:${String(minutes % 60).padStart(2, '0')}`;
}
