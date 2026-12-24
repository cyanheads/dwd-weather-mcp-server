/**
 * @fileoverview Which times of a series ought to have a value, and the runs of them that have none. For all but one series
 * that is every step. DWD stores hourly sunshine for the hours that end at 03 to 20 UTC, the same ones at all stations and
 * all year, and only since October 2026 for the night as well.
 * @module services/climate/slots
 */

import type { ClimateSeries } from './elements.js';
import type { SeriesRecord } from './series-record.js';
import type { StepRange } from './time-steps.js';

const HOURS = 24;
const SUN = { first: 3, hours: 18 } as const;

/** Whether the nights of a series may be without values that nobody misses. */
export function mayLackNights({ element, interval }: ClimateSeries): boolean {
  return element === 'sunshine' && interval === 'hour';
}

export const hourOfDay = (step: number): number => step - Math.floor(step / HOURS) * HOURS;

/** Whether a step is one of the hours of sunshine that are not counted. */
export function isNight(step: number, series: ClimateSeries): boolean {
  const hour = hourOfDay(step);
  return mayLackNights(series) && (hour < SUN.first || hour >= SUN.first + SUN.hours);
}

/**
 * The number of a step among those that count. Neighbours differ by 1, so a gap in hours of sunshine runs on over the
 * night. For every other series it is the step itself.
 */
export type Slot = number;

/** The slot of a step, or for a night hour the last one before it. */
export function slotUpTo(step: number, series: ClimateSeries): Slot {
  if (!mayLackNights(series)) return step;
  const hour = Math.min(hourOfDay(step) - SUN.first, SUN.hours - 1);
  return Math.floor(step / HOURS) * SUN.hours + Math.max(hour, -1);
}

/** The slot of a step, or for a night hour the first one after it. */
export const slotFrom = (step: number, series: ClimateSeries): Slot =>
  slotUpTo(step - 1, series) + 1;

export function slotToStep(slot: Slot, series: ClimateSeries): number {
  if (!mayLackNights(series)) return slot;
  const day = Math.floor(slot / SUN.hours);
  return day * HOURS + SUN.first + slot - day * SUN.hours;
}

export const slotsIn = ({ from, to }: StepRange, series: ClimateSeries): StepRange => ({
  from: slotFrom(from, series),
  to: slotUpTo(to, series),
});

/** The runs of slots without a value in a period, oldest first. */
export function findGaps(
  { steps }: SeriesRecord,
  period: StepRange,
  series: ClimateSeries,
): StepRange[] {
  const { from, to } = slotsIn(period, series);
  const lacksNights = mayLackNights(series);
  const gaps: StepRange[] = [];
  let next = from;
  for (const step of steps) {
    if (lacksNights && isNight(step, series)) continue;
    const slot = lacksNights ? slotUpTo(step, series) : step;
    if (slot === next && slot <= to) {
      next++;
      continue;
    }
    if (slot > to) break;
    if (slot > next) gaps.push({ from: next, to: slot - 1 });
    next = Math.max(next, slot + 1);
  }
  if (next <= to) gaps.push({ from: next, to });
  return gaps;
}
