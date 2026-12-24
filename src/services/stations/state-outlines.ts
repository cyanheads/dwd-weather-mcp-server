/**
 * @fileoverview The federal state a station is in, from DWD's outlines of the sixteen states. The climate layers carry
 * no state of their own.
 * @module services/stations/state-outlines
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import { type Feature, fetchFeatures, type Geometry, oneOf } from '@/services/dwd/wfs.js';
import type { GeoPoint } from '@/services/places/geo-point.js';
import { GERMAN_STATES, type GermanState } from '@/services/places/regions.js';

/** Gives the state of anything with a position: `undefined` at sea and abroad. */
export type StateLookup = (site: { readonly point: GeoPoint }) => GermanState | undefined;

interface Outline {
  readonly east: number;
  /**
   * Four numbers for each edge: longitude and latitude of its start and its end. Mainland, islands and holes alike: a
   * point is inside when a line from it crosses an odd number of edges.
   */
  readonly edges: Float64Array;
  readonly north: number;
  readonly south: number;
  readonly state: GermanState;
  readonly west: number;
}

/**
 * The outlines are drawn for a map at 1 : 1,000,000, so a station beside the border can lie just outside all of them.
 * Stations at sea and in Austria are farther out than this.
 */
const BORDER_TOLERANCE_KM = 1;
const KM_PER_DEGREE = 111.32;

function ringsOf(geometry: Geometry | null): number[][][] {
  if (geometry?.type === 'Polygon') return geometry.coordinates;
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates.flat();
  return [];
}

function toOutline({ geometry, properties }: Feature<'DWD_CODE'>): Outline {
  const state = GERMAN_STATES.find(({ code }) => code === properties.DWD_CODE);
  const edges: number[] = [];
  const box = { east: -180, north: -90, south: 90, west: 180 };
  for (const ring of ringsOf(geometry)) {
    let start: readonly [number, number] | undefined;
    // A ring ends on the position it begins with. GeoJSON has the longitude first.
    for (const [longitude = Number.NaN, latitude = Number.NaN] of ring) {
      if (start) edges.push(...start, longitude, latitude);
      start = [longitude, latitude];
      box.east = Math.max(box.east, longitude);
      box.north = Math.max(box.north, latitude);
      box.south = Math.min(box.south, latitude);
      box.west = Math.min(box.west, longitude);
    }
  }
  if (!state || edges.length === 0) throw upstreamChanged('a state has no outline.');
  return { ...box, edges: Float64Array.from(edges), state };
}

/** Calls `visit` with every edge. A state filter puts 14,000 stations through some 45,000 edges, so nothing is copied. */
function visitEdges(
  { edges }: Outline,
  visit: (fromX: number, fromY: number, toX: number, toY: number) => void,
): void {
  for (let at = 0; at < edges.length; at += 4) {
    visit(edges[at] ?? 0, edges[at + 1] ?? 0, edges[at + 2] ?? 0, edges[at + 3] ?? 0);
  }
}

function contains(outline: Outline, { latitude, longitude }: GeoPoint): boolean {
  if (latitude < outline.south || latitude > outline.north) return false;
  if (longitude < outline.west || longitude > outline.east) return false;
  let inside = false;
  visitEdges(outline, (fromX, fromY, toX, toY) => {
    if (fromY > latitude === toY > latitude) return;
    const crossing = fromX + ((latitude - fromY) / (toY - fromY)) * (toX - fromX);
    if (longitude < crossing) inside = !inside;
  });
  return inside;
}

/** Distance to the nearest edge, on a flat map around the point. Good for the few kilometres it is asked about. */
function kmToEdge(outline: Outline, { latitude, longitude }: GeoPoint): number {
  const kmPerLongitude = KM_PER_DEGREE * Math.cos((latitude * Math.PI) / 180);
  let nearest = Number.POSITIVE_INFINITY;
  visitEdges(outline, (fromX, fromY, toX, toY) => {
    const x = (fromX - longitude) * kmPerLongitude;
    const y = (fromY - latitude) * KM_PER_DEGREE;
    const dx = (toX - fromX) * kmPerLongitude;
    const dy = (toY - fromY) * KM_PER_DEGREE;
    const length = dx * dx + dy * dy;
    const along = length === 0 ? 0 : Math.min(1, Math.max(0, -(x * dx + y * dy) / length));
    nearest = Math.min(nearest, Math.hypot(x + along * dx, y + along * dy));
  });
  return nearest;
}

function findState(outlines: readonly Outline[], point: GeoPoint): GermanState | undefined {
  const around = outlines.find((outline) => contains(outline, point));
  if (around) return around.state;
  const [nearest] = outlines
    .map((outline) => ({ km: kmToEdge(outline, point), state: outline.state }))
    .sort((a, b) => a.km - b.km);
  return nearest && nearest.km <= BORDER_TOLERANCE_KM ? nearest.state : undefined;
}

/** Remembers the answer for as long as the station's record is in use. */
function createLookup(outlines: readonly Outline[]): StateLookup {
  const found = new WeakMap<object, { readonly state: GermanState | undefined }>();
  return (site) => {
    const known = found.get(site);
    if (known) return known.state;
    const state = findState(outlines, site.point);
    found.set(site, { state });
    return state;
  };
}

const lookup = new SharedLoad<StateLookup>({
  freshUntil: () => undefined,
  keepOldForMs: Number.POSITIVE_INFINITY,
  load: (_key, deadline) =>
    fetchFeatures(
      {
        columns: ['DWD_CODE'],
        // The layer also has the pairs and triples of states that DWD averages together.
        filter: oneOf(
          'DWD_CODE',
          GERMAN_STATES.map(({ code }) => code),
        ),
        geometry: 'GEOM',
        layer: 'CDC:BKG_VG1000_LAN_DWD',
        source: 'state_outlines',
      },
      (features) => {
        const outlines = features.map(toOutline);
        if (new Set(outlines.map(({ state }) => state)).size !== GERMAN_STATES.length) {
          throw upstreamChanged('the outline of a state is missing.');
        }
        return createLookup(outlines);
      },
      deadline,
    ),
  maxEntries: 1,
  refresh: 'wait',
  source: 'state_outlines',
});

/** For a result whose stations lack their state, because {@link getStateLookup} failed. */
export const STATE_UNREAD = "state is missing, because DWD's state boundaries could not be read.";

/** The outlines are read once in the life of the process. */
export async function getStateLookup(deadline: Deadline): Promise<StateLookup> {
  const { value } = await lookup.get('all', deadline);
  return value;
}
