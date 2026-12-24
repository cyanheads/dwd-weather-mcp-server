/**
 * @fileoverview Stations with values that DWD's list of stations lacks, so that nobody can tell their state: six rain
 * gauges in December 2026. Whatever lists the stations of a state names them.
 * @module services/stations/unplaced-stations
 */

import type { Inventory, RecordSpan } from './inventory.js';
import type { ClimateStation } from './station-index.js';

/** Ids of the stations without a location whose record `fits`. */
export function findUnplaced(
  inventory: Inventory,
  stations: ReadonlyMap<string, ClimateStation>,
  fits: (span: RecordSpan) => boolean,
): string[] {
  return [...inventory].flatMap(([id, span]) => (!stations.has(id) && fits(span) ? [id] : []));
}

/** The sentence added to results. */
export function describeUnplaced(ids: readonly string[]): string | undefined {
  if (ids.length === 0) return;
  const [they, are] = ids.length === 1 ? ['it', 'is'] : ['they', 'are'];
  return `DWD's list of stations gives no location for ${ids.join(', ')}, so whether ${they} ${are} in this state is not known, and ${they} ${are} left out.`;
}
