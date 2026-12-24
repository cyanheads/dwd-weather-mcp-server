/**
 * @fileoverview The 30 years over which DWD averages what is usual.
 * @module services/climate/reference-periods
 */

/** Newest first. */
export const REFERENCE_PERIODS = ['1991-2020', '1981-2010', '1971-2000', '1961-1990'] as const;
export type ReferencePeriod = (typeof REFERENCE_PERIODS)[number];

/** First and last year of a reference period. */
export function yearsOf(period: ReferencePeriod): { from: number; to: number } {
  return { from: Number(period.slice(0, 4)), to: Number(period.slice(5)) };
}
