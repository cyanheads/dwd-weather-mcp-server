/**
 * @fileoverview Where a station stood over a period, for the `relocations` block of results.
 * @module services/stations/relocations
 */

import type { ClimateStation, StationSite } from './station-index.js';

/** One location, in the field names of results. Dates are `YYYY-MM-DD`, both included. */
export interface Relocation {
  elevation_m: number;
  from: string;
  latitude: number;
  longitude: number;
  to: string;
}

/**
 * The locations of a station that reach into a period, oldest first. Empty when it did not move in it. DWD also begins a
 * new site when only its description changed, and such sites count as one location here.
 */
export function findRelocations(
  { sites }: ClimateStation,
  { first, last }: { first: string; last: string },
): Relocation[] {
  const found: Relocation[] = [];
  for (const site of sites) {
    if (site.from > last || site.to < first) continue;
    const before = found.at(-1);
    if (before && isSameLocation(before, site)) {
      // One site can lie inside the other.
      if (site.to > before.to) before.to = site.to;
    } else {
      found.push({
        from: site.from,
        to: site.to,
        ...site.point,
        elevation_m: site.elevationM,
      });
    }
  }
  return found.length > 1 ? found : [];
}

function isSameLocation(location: Relocation, { elevationM, point }: StationSite): boolean {
  return (
    location.latitude === point.latitude &&
    location.longitude === point.longitude &&
    location.elevation_m === elevationM
  );
}

/** Overlapping records describe possible sites, not a sequence of moves. */
export function overlapNotice(locations: readonly Relocation[], name: string): string | undefined {
  for (const [index, location] of locations.entries()) {
    const next = locations[index + 1];
    if (next && next.from <= location.to) {
      return `DWD lists overlapping locations for ${name}. The site of a reading during the overlap is uncertain.`;
    }
  }
  return;
}
