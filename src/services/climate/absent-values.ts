/**
 * @fileoverview Which results tell of a value that a caller may look for and DWD's data lacks: one it withdrew, or a
 * record older than its daily data. A result for a place shows another station, so the place counts as well as the station.
 * @module services/climate/absent-values
 */

import { distanceKm, type GeoPoint } from '@/services/places/geo-point.js';
import type { ClimateInterval, ElementName } from './elements.js';
import { MISSING_RECORDS } from './missing-records.js';
import type { RankOrder } from './ranking-parts.js';
import { findStationWithdrawals, WITHDRAWALS } from './withdrawals.js';

/** How far a place may be from the station for its value to be the one a caller has in mind. */
const NEAR_KM = 30;

/** Dates are `YYYY-MM-DD`. */
export interface AbsentValueRequest {
  readonly elements: readonly ElementName[];
  readonly first: string;
  readonly interval: ClimateInterval;
  readonly last: string;
  /** Only this calendar month was asked for. */
  readonly month?: number | undefined;
  /** Without it both the highest and the lowest values were asked for. */
  readonly order?: RankOrder | undefined;
  readonly place?: { readonly point: GeoPoint } | undefined;
  /** The station the result shows. */
  readonly stationId: string;
}

/** The sentences to add to a result. Each ends in a link, so they go last. */
export function describeAbsentValues(request: AbsentValueRequest): string[] {
  const { elements, first, interval, last, month, order, place, stationId } = request;
  // Means of a month or year say nothing about the value of one day.
  const isShort = interval !== 'month' && interval !== 'year';
  const asked = [...WITHDRAWALS, ...MISSING_RECORDS].filter(
    (value) =>
      isShort &&
      elements.includes(value.element) &&
      (order === undefined || order === value.order) &&
      (month === undefined || month === Number(value.valueDate.slice(5, 7))) &&
      first <= value.valueDate &&
      value.valueDate <= last &&
      (value.stationId === stationId ||
        (place !== undefined && distanceKm(place.point, value.point) <= NEAR_KM)),
  );
  const values = new Set([...findStationWithdrawals(stationId, last), ...asked]);
  return Array.from(values, ({ notice }) => notice);
}
