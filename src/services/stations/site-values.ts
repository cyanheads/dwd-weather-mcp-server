/**
 * @fileoverview Position, height and dates of a station as DWD's lists write them, or an error that names the station.
 * @module services/stations/site-values
 */

import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import type { GeoPoint } from '@/services/places/geo-point.js';
import { isCalendarDate } from '@/services/time/calendar-date.js';

const METRES = /^-?\d+(?:\.\d+)?$/;

/** Metres above sea level, which some stations on the coast are below. */
export function readElevation(text: string, station: string): number {
  if (!METRES.test(text)) {
    throw upstreamChanged(`the elevation of ${station} cannot be read.`, { station });
  }
  return Number(text);
}

/** The first or last day of one of its sites, `YYYY-MM-DD`. */
export function readSiteDate(text: string, which: 'first' | 'last', station: string): string {
  if (!isCalendarDate(text)) {
    throw upstreamChanged(`the ${which} day of a site of ${station} cannot be read.`, { station });
  }
  return text;
}

/** Takes the result of the parser for the list's way of writing coordinates. */
export function readPosition(point: GeoPoint | undefined, station: string): GeoPoint {
  if (!point) throw upstreamChanged(`the position of ${station} cannot be read.`, { station });
  return point;
}
