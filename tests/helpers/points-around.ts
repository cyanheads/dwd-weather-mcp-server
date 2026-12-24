/**
 * @fileoverview DWD's three lists of forecast points for points at chosen distances from a place. The catalogue has whole
 * minutes, so the exact positions come from the list of stations, as they do for the real ones.
 * @module tests/helpers/points-around
 */

import type { GeoPoint } from '@/services/places/geo-point.js';
import type { FakeDwd } from './fake-dwd.js';
import { STATION_LIST, stationListAnswer, stationRow } from './station-list.js';
import { CATALOGUE, catalogueAnswer, REPORT_FOLDER, reportsAnswer } from './station-server.js';

export interface PointInput {
  /** Four or five characters. */
  readonly code: string;
  readonly elevationM?: number;
  readonly name: string;
  /** Distance to the north of the place in kilometres; below 0 to the south. */
  readonly northKm: number;
  /** Whether the folder of reports has a file for it. It has unless this says no. */
  readonly reports?: boolean;
}

/** One degree of latitude on a sphere with the mean radius of the earth, 6371.0088 km. */
const KM_PER_DEGREE = 111.195;

export const northOf = ({ latitude, longitude }: GeoPoint, km: number): GeoPoint => ({
  latitude: latitude + km / KM_PER_DEGREE,
  longitude,
});

/** `48.01` for 48° 1′. */
function degreesMinutes(degrees: number): string {
  const whole = Math.trunc(degrees);
  const minutes = String(Math.round(Math.abs(degrees - whole) * 60)).padStart(2, '0');
  return `${degrees < 0 ? '-' : ''}${Math.abs(whole)}.${minutes}`;
}

export interface CatalogueInput {
  readonly code: string;
  readonly elevationM: number;
  readonly name: string;
  readonly point: GeoPoint;
}

/** A row of the catalogue, whose columns have fixed places. */
export const catalogueRow = ({ code, elevationM, name, point }: CatalogueInput): string =>
  [
    `${code.padStart(5)} ---- `,
    name.toUpperCase().slice(0, 20).padEnd(20),
    degreesMinutes(point.latitude).padStart(7),
    degreesMinutes(point.longitude).padStart(8),
    String(elevationM).padStart(6),
  ].join('');

/** Answers each of the three lists once, with these points alone. */
export function answerPointLists(
  dwd: FakeDwd,
  place: GeoPoint,
  points: readonly PointInput[],
): void {
  const placed = points.map((input) => ({
    elevationM: 250,
    ...input,
    point: northOf(place, input.northKm),
  }));
  dwd.answer(CATALOGUE, catalogueAnswer(placed.map(catalogueRow)));
  dwd.answer(
    STATION_LIST,
    // The list pairs a point with a climate station by number. Letters have none here.
    stationListAnswer(
      placed.map(({ code, name, point }) =>
        stationRow({ id: code, name, ...point }).replace(/^NaN/, ''),
      ),
    ),
  );
  dwd.answer(
    REPORT_FOLDER,
    reportsAnswer(
      placed
        .filter(({ reports = true }) => reports)
        .map(({ code }) => `${code.padEnd(5, '_')}-BEOB.csv`),
    ),
  );
}
