/**
 * @fileoverview Times of climate values as whole numbers. A step counts days, hours or 10 minutes since 1970-01-01 in UTC,
 * months since January 1970, or is the year itself, so that neighbouring values differ by 1 and earlier times are smaller.
 * @module services/climate/time-steps
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { invalidDate, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { firstDay, lastDay } from '@/services/stations/inventory.js';
import { type DateValue, datesCovered, instantsCovered } from '@/services/time/date-input.js';
import type { ClimateInterval } from './elements.js';

/** A run of steps of one interval, both ends included. It is empty when `to` is below `from`. */
export interface StepRange {
  readonly from: number;
  readonly to: number;
}

/** The intervals as adjectives, for sentences. */
export const INTERVAL_WORDS: Record<ClimateInterval, string> = {
  '10min': '10-minute',
  hour: 'hourly',
  day: 'daily',
  month: 'monthly',
  year: 'yearly',
};

/** When the values of an interval end. Any other interval has a value for every date. */
const VALUES_END = {
  '10min': 'every ten minutes, on the hour and at 10, 20, 30, 40 and 50 minutes past',
  hour: 'on the full hour',
} as const;

const HOUR_MS = 3_600_000;

/** Length of a step in milliseconds, for the intervals that have a fixed one. */
const STEP_MS = { '10min': 600_000, day: 24 * HOUR_MS, hour: HOUR_MS } as const;

/** A column `ZEITSTEMPEL`, such as `2019-07-25T06:00:00`. */
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

/**
 * The step of a time stamp of DWD's series layers. A day may carry any clock time: snow is stamped 06:00 or 07:00.
 * @throws McpError `upstream_changed` for a stamp in another form or off the grid of its interval
 */
export function stampToStep(stamp: string, interval: ClimateInterval): number {
  const ms = STAMP.test(stamp) ? Date.parse(`${stamp}Z`) : Number.NaN;
  if (Number.isNaN(ms)) throw upstreamChanged(`a row has the unknown time "${stamp}".`);
  switch (interval) {
    case 'year':
    case 'month':
      return toStep(stamp.slice(0, interval === 'year' ? 4 : 7), interval);
    case 'day':
      return Math.floor(ms / STEP_MS.day);
    case 'hour':
    case '10min':
      return onGrid(ms, interval, stamp);
  }
}

function onGrid(ms: number, interval: '10min' | 'hour', stamp: string): number {
  const step = ms / STEP_MS[interval];
  if (!Number.isInteger(step)) {
    throw upstreamChanged(`a row has the time "${stamp}", which is between two values.`);
  }
  return step;
}

/**
 * The step of a time as results and the inventory write it: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or an instant such as
 * `2026-12-22T23:00:00Z`.
 */
export function toStep(time: string, interval: ClimateInterval): number {
  switch (interval) {
    case 'year':
      return Number(time);
    case 'month':
      return (Number(time.slice(0, 4)) - 1970) * 12 + Number(time.slice(5, 7)) - 1;
    default:
      return Math.floor(Date.parse(time) / STEP_MS[interval]);
  }
}

/** The time of a step, in the form {@link toStep} reads. */
export function stepText(step: number, interval: ClimateInterval): string {
  switch (interval) {
    case 'year':
      return String(step);
    case 'month': {
      const year = 1970 + Math.floor(step / 12);
      return `${year}-${String(step - (year - 1970) * 12 + 1).padStart(2, '0')}`;
    }
    case 'day':
      return new Date(step * STEP_MS.day).toISOString().slice(0, 10);
    default:
      return stepInstant(step, interval).toISOString().replace('.000', '');
  }
}

/** Hours and 10 minutes end at an instant, in UTC. Longer intervals are dates. */
export function isClockTime(interval: ClimateInterval): interval is '10min' | 'hour' {
  return interval === 'hour' || interval === '10min';
}

/** The end of an hour or of 10 minutes, which is the time DWD stamps on it. */
export function stepInstant(step: number, interval: '10min' | 'hour'): Date {
  return new Date(step * STEP_MS[interval]);
}

/** The step that is under way at an instant, or that ends at it. */
export function currentStep(now: Date, interval: ClimateInterval): number {
  return toStep(
    now.toISOString().slice(0, interval === 'year' ? 4 : interval === 'month' ? 7 : undefined),
    interval,
  );
}

/**
 * The steps a date from a caller covers. For hours and 10 minutes a date is a German calendar day, and a value belongs to
 * the time before its stamp, so the one stamped at midnight belongs to the day that ends there.
 */
export function stepsCovered(value: DateValue, interval: ClimateInterval): StepRange {
  if (isClockTime(interval)) {
    const { end, start } = instantsCovered(value);
    const from = start.getTime() / STEP_MS[interval];
    return {
      from: value.precision === 'instant' ? Math.ceil(from) : Math.floor(from) + 1,
      to: Math.floor(end.getTime() / STEP_MS[interval]),
    };
  }
  const { first, last } = datesCovered(value);
  return { from: dateToStep(first, interval), to: dateToStep(last, interval) };
}

/**
 * First and last date of a range, `YYYY-MM-DD`. Hours and 10 minutes count in UTC, and the one stamped at midnight belongs
 * to the day before.
 */
export function datesOfSteps(
  { from, to }: StepRange,
  interval: ClimateInterval,
): { first: string; last: string } {
  const back = isClockTime(interval) ? 1 : 0;
  const span = { first: stepText(from - back, interval), last: stepText(to - back, interval) };
  return { first: firstDay(span), last: lastDay(span) };
}

/** The day, month or year that holds a date, `YYYY-MM-DD`. */
export function dateToStep(date: string, interval: 'day' | 'month' | 'year'): number {
  return toStep(interval === 'year' ? date.slice(0, 4) : date, interval);
}

/** The error for a period of minutes in which no value ends. */
export function noValueBetween(interval: '10min' | 'hour'): McpError {
  return invalidDate(
    `No ${INTERVAL_WORDS[interval]} value ends between start and end. They end ${VALUES_END[interval]}.`,
  );
}

export function countSteps({ from, to }: StepRange): number {
  return Math.max(0, to - from + 1);
}

/** The steps both ranges have. Empty when they don't meet. */
export function intersectSteps(a: StepRange, b: StepRange): StepRange {
  return { from: Math.max(a.from, b.from), to: Math.min(a.to, b.to) };
}
