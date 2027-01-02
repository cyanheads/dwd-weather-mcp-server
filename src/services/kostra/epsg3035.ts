/**
 * @fileoverview Ellipsoidal ETRS89 / LAEA Europe (EPSG:3035) projection and KOSTRA-DWD-2020 5 km
 * grid indexing. Parameters follow EPSG Guidance Note 7-2 and DWD's `KOSTRA-DWD-2020_Param.prj`.
 * @module services/kostra/epsg3035
 */

import type { GeoPoint } from '@/services/places/geo-point.js';

/** GRS80 ellipsoid semi-major axis in metres. */
const GRS80_A = 6_378_137;
/** GRS80 inverse flattening. */
const GRS80_INV_F = 298.257222101;
const GRS80_F = 1 / GRS80_INV_F;
const GRS80_E2 = 2 * GRS80_F - GRS80_F * GRS80_F;
const GRS80_E = Math.sqrt(GRS80_E2);

const DEG_TO_RAD = Math.PI / 180;
const LAT0_RAD = 52 * DEG_TO_RAD;
const LON0_RAD = 10 * DEG_TO_RAD;
const FALSE_EASTING = 4_321_000;
const FALSE_NORTHING = 3_210_000;

function authalicQ(phi: number): number {
  const sinPhi = Math.sin(phi);
  const eSinPhi = GRS80_E * sinPhi;
  return (
    (1 - GRS80_E2) *
    (sinPhi / (1 - eSinPhi * eSinPhi) -
      (1 / (2 * GRS80_E)) * Math.log((1 - eSinPhi) / (1 + eSinPhi)))
  );
}

const QP = authalicQ(Math.PI / 2);
const Q0 = authalicQ(LAT0_RAD);
const BETA0 = Math.asin(Q0 / QP);
const SIN_BETA0 = Math.sin(BETA0);
const COS_BETA0 = Math.cos(BETA0);
const RQ = GRS80_A * Math.sqrt(QP / 2);
const M0 = Math.cos(LAT0_RAD) / Math.sqrt(1 - GRS80_E2 * Math.sin(LAT0_RAD) ** 2);
const D = (GRS80_A * M0) / (RQ * COS_BETA0);

/** Grid dimensions of the KOSTRA-DWD-2020 5 km raster in EPSG:3035. */
export const KOSTRA_COLS = 300;
export const KOSTRA_ROWS = 300;
export const KOSTRA_XLL_CORNER = 3_600_000;
export const KOSTRA_YLL_CORNER = 2_300_000;
export const KOSTRA_CELL_SIZE_M = 5_000;
export const KOSTRA_Y_TOP = KOSTRA_YLL_CORNER + KOSTRA_ROWS * KOSTRA_CELL_SIZE_M;
export const KOSTRA_GRID_CELLS = KOSTRA_COLS * KOSTRA_ROWS;

/** Projected coordinates in ETRS89 / LAEA Europe (EPSG:3035), in metres. */
export interface Epsg3035Point {
  readonly easting: number;
  readonly northing: number;
}

/** One 5 km cell of the KOSTRA-DWD-2020 grid. Rows run north-to-south, columns west-to-east. */
export interface KostraCell {
  readonly col: number;
  /** Six-digit zero-padded `row * 1000 + col`, matching DWD's `INDEX_RC`. */
  readonly indexRc: string;
  readonly row: number;
}

/**
 * Projects a WGS 84 / ETRS89 geographic point to EPSG:3035 easting and northing in metres.
 * Returns `undefined` for out-of-range coordinates or at the projection's antipode (-52°, -170°).
 */
export function projectToEpsg3035({ latitude, longitude }: GeoPoint): Epsg3035Point | undefined {
  if (
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 ||
    Math.abs(longitude) > 180
  ) {
    return;
  }
  const phi = latitude * DEG_TO_RAD;
  const dLon = longitude * DEG_TO_RAD - LON0_RAD;
  const q = authalicQ(phi);
  const beta = Math.asin(Math.max(-1, Math.min(1, q / QP)));
  const sinBeta = Math.sin(beta);
  const cosBeta = Math.cos(beta);
  const cosDLon = Math.cos(dLon);
  const denom = 1 + SIN_BETA0 * sinBeta + COS_BETA0 * cosBeta * cosDLon;
  if (denom <= 1e-12) return;
  const b = RQ * Math.sqrt(2 / denom);
  return {
    easting: FALSE_EASTING + b * D * (cosBeta * Math.sin(dLon)),
    northing: FALSE_NORTHING + (b / D) * (COS_BETA0 * sinBeta - SIN_BETA0 * cosBeta * cosDLon),
  };
}

/** Six-digit KOSTRA `INDEX_RC` string (`row * 1000 + col`, zero-padded). */
export function formatIndexRc(row: number, col: number): string {
  return String(row * 1000 + col).padStart(6, '0');
}

/** Row-major flat index (`0..89_999`) for a valid KOSTRA grid cell. */
export function cellLinearIndex(row: number, col: number): number {
  return row * KOSTRA_COLS + col;
}

/**
 * Maps a geographic point to its KOSTRA-DWD-2020 5 km grid cell.
 * Returns `undefined` when the point lies outside the 300 × 300 raster bounds.
 */
export function pointToKostraCell(point: GeoPoint): KostraCell | undefined {
  const projected = projectToEpsg3035(point);
  if (!projected) return;
  const col = Math.floor((projected.easting - KOSTRA_XLL_CORNER) / KOSTRA_CELL_SIZE_M);
  const row = Math.floor((KOSTRA_Y_TOP - projected.northing) / KOSTRA_CELL_SIZE_M);
  if (row < 0 || row >= KOSTRA_ROWS || col < 0 || col >= KOSTRA_COLS) return;
  return { col, indexRc: formatIndexRc(row, col), row };
}
