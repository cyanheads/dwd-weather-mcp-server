/**
 * @fileoverview Where the days of a forecast begin and end, and the offset its times are written with. Around Germany
 * that is German time. Elsewhere it follows from the longitude, because DWD gives no time zones.
 * @module services/forecast/day-calendar
 */

import {
  berlinDate,
  berlinDayOfStep,
  berlinDayStart,
  hoursInBerlinDay,
  toBerlinIso,
} from '@/services/time/berlin-time.js';

const HOUR_MS = 3_600_000;

export interface DayCalendar {
  /** The date at an instant, `YYYY-MM-DD`. */
  dateOf(instant: Date): string;
  /** The day a step belongs to. A step at midnight belongs to the day that ends there. */
  dayOfStep(step: Date): string;
  /** The first instant of a date. */
  dayStart(date: string): Date;
  hoursInDay(date: string): number;
  /** Whether days follow the clock in Germany. */
  readonly isGerman: boolean;
  /** `Europe/Berlin`, or an offset such as `UTC+09:00`. */
  readonly timezone: string;
  /** An instant as ISO 8601 with the offset of this calendar, to the second. */
  toIso(instant: Date): string;
}

const GERMAN: DayCalendar = {
  dateOf: berlinDate,
  dayOfStep: berlinDayOfStep,
  dayStart: berlinDayStart,
  hoursInDay: hoursInBerlinDay,
  isGerman: true,
  timezone: 'Europe/Berlin',
  toIso: toBerlinIso,
};

/** Longitudes, both included, between which days are German days. */
const GERMAN_WEST = -10;
const GERMAN_EAST = 30;

function offsetCalendar(offsetHours: number): DayCalendar {
  const offsetMs = offsetHours * HOUR_MS;
  const sign = offsetHours < 0 ? '-' : '+';
  const offset = `${sign}${String(Math.abs(offsetHours)).padStart(2, '0')}:00`;
  const clock = (instantMs: number) => new Date(instantMs + offsetMs).toISOString().slice(0, 19);
  return {
    dateOf: (instant) => clock(instant.getTime()).slice(0, 10),
    dayOfStep: (step) => clock(step.getTime() - HOUR_MS).slice(0, 10),
    dayStart: (date) => new Date(Date.parse(`${date}T00:00:00Z`) - offsetMs),
    hoursInDay: () => 24,
    isGerman: false,
    timezone: `UTC${offset}`,
    toIso: (instant) => `${clock(instant.getTime())}${offset}`,
  };
}

/** The calendar for a forecast point: 15 degrees of longitude are one hour, rounded to whole hours. */
export function calendarAt(longitude: number): DayCalendar {
  return longitude >= GERMAN_WEST && longitude <= GERMAN_EAST
    ? GERMAN
    : offsetCalendar(Math.round(longitude / 15));
}
