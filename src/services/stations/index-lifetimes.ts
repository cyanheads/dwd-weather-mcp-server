/**
 * @fileoverview How long the station lists and indexes are kept. An old copy stands in for up to 30 days when DWD
 * cannot be read.
 * @module services/stations/index-lifetimes
 */

import { freshFor, nextClimateUpdate, type SharedLoadOptions } from '@/services/dwd/shared-load.js';

type Lifetime = Pick<SharedLoadOptions<unknown>, 'freshUntil' | 'keepOldForMs' | 'refresh'>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** For lists that DWD writes anew each day and that hardly change: a caller gets the old one while the new one loads. */
export const DAILY_LIST = {
  freshUntil: freshFor(DAY_MS),
  keepOldForMs: 30 * DAY_MS,
  refresh: 'background',
} as const satisfies Lifetime;

/** For what the climate servers say about their stations. A caller waits, since the last dates tell who still reports. */
export const CLIMATE_INDEX = {
  freshUntil: nextClimateUpdate,
  keepOldForMs: 30 * DAY_MS,
  refresh: 'wait',
} as const satisfies Lifetime;
