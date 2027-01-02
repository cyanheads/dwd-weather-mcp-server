/**
 * @fileoverview Where a station stood over a period, for the `relocations` block of results.
 * @module services/stations/relocations
 */

import { addDays } from '@/services/time/calendar-date.js';
import type { ClimateStation, StationSite } from './station-index.js';

/** One location, in the field names of results. Dates are `YYYY-MM-DD`, both included. */
export interface Relocation {
  elevation_m: number;
  from: string;
  latitude: number;
  longitude: number;
  to: string;
}

/** One inclusive date range, `YYYY-MM-DD`. */
export interface DateRange {
  readonly from: string;
  readonly to: string;
}

/** Real moves and merged overlapping date ranges of a station within a period. */
export interface RelocationSummary {
  /** Transitions between distinct single-site intervals (collapsing the same site across a temporary overlap). */
  readonly moves: number;
  /** Chronological merged date ranges clipped to the period where multiple distinct sites overlap. */
  readonly overlaps: readonly DateRange[];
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

function isSameRelocation(a: Relocation, b: Relocation): boolean {
  return (
    a.latitude === b.latitude && a.longitude === b.longitude && a.elevation_m === b.elevation_m
  );
}

function distinctLocations(locations: readonly Relocation[]): Relocation[] {
  const unique: Relocation[] = [];
  for (const location of locations) {
    if (!unique.some((seen) => isSameRelocation(seen, location))) unique.push(location);
  }
  return unique;
}

/**
 * Partitions `period` across `locations` to find every clipped overlapping date range (merged when adjacent) and
 * count real moves as transitions between distinct single-site intervals.
 */
export function summarizeRelocations(
  locations: readonly Relocation[],
  { first, last }: { readonly first: string; readonly last: string },
): RelocationSummary {
  if (locations.length < 2 || first > last) return { moves: 0, overlaps: [] };
  const clipped = locations
    .map((location) => ({
      from: location.from < first ? first : location.from,
      location,
      to: location.to > last ? last : location.to,
    }))
    .filter(({ from, to }) => from <= to);
  if (clipped.length < 2) return { moves: 0, overlaps: [] };

  const starts = new Set<string>();
  for (const { from, to } of clipped) {
    starts.add(from);
    if (to < last) starts.add(addDays(to, 1));
  }
  const boundaries = [...starts].sort();
  const overlaps: { from: string; to: string }[] = [];
  let lastSingle: Relocation | undefined;
  let moves = 0;

  for (const [index, from] of boundaries.entries()) {
    const next = boundaries[index + 1];
    const to = next ? addDays(next, -1) : last;
    const active = distinctLocations(
      clipped
        .filter((entry) => entry.from <= from && from <= entry.to)
        .map(({ location }) => location),
    );
    if (active.length === 0) continue;
    if (active.length === 1) {
      const [current] = active;
      if (current && lastSingle && !isSameRelocation(lastSingle, current)) moves++;
      lastSingle = current;
    } else {
      const previous = overlaps.at(-1);
      if (previous && addDays(previous.to, 1) === from) previous.to = to;
      else overlaps.push({ from, to });
    }
  }
  return { moves, overlaps };
}

const conjunction = new Intl.ListFormat('en-GB');

/** Overlapping records describe possible sites, not a sequence of moves. */
export function overlapNotice(overlaps: readonly DateRange[], name: string): string | undefined {
  if (overlaps.length === 0) return;
  const when = conjunction.format(
    overlaps.map(({ from, to }) => (from === to ? from : `${from} to ${to}`)),
  );
  const scope = overlaps.length === 1 ? 'the overlap' : 'these overlaps';
  return `DWD lists overlapping locations for ${name}: ${when}. The site of a reading during ${scope} is uncertain.`;
}
