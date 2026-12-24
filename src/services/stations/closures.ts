/**
 * @fileoverview When a station was closed. DWD's inventory gives only the first and last value of a record, so a station
 * that was taken down and set up again years later looks as if it had measured in between. Its list of sites shows it.
 * @module services/stations/closures
 */

import { addDays } from '@/services/time/calendar-date.js';
import type { StationSite } from './station-index.js';

/** First and last day without a site, `YYYY-MM-DD`. */
export interface Closure {
  readonly from: string;
  readonly to: string;
}

/**
 * The time between two sites that a date falls in. A date before the first site or after the last says nothing, because
 * some records are older than the first site DWD lists.
 */
export function findClosure(
  { sites }: { readonly sites: readonly Pick<StationSite, 'from' | 'to'>[] },
  date: string,
): Closure | undefined {
  let ended: string | undefined;
  let begins: string | undefined;
  for (const { from, to } of sites) {
    if (from <= date && date <= to) return;
    if (to < date && (ended === undefined || to > ended)) ended = to;
    if (from > date && (begins === undefined || from < begins)) begins = from;
  }
  if (ended === undefined || begins === undefined) return;
  return { from: addDays(ended, 1), to: addDays(begins, -1) };
}
