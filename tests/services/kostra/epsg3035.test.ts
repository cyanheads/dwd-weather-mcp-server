/**
 * @fileoverview Ellipsoidal EPSG:3035 (ETRS89 / LAEA Europe) projection and KOSTRA-DWD-2020 5 km
 * grid indexing verified against EPSG Guidance Note 7-2 and DWD's official GIS grid.
 * @module tests/services/kostra/epsg3035.test
 */

import { describe, expect, it } from 'vitest';
import {
  cellLinearIndex,
  formatIndexRc,
  KOSTRA_COLS,
  KOSTRA_ROWS,
  pointToKostraCell,
  projectToEpsg3035,
} from '@/services/kostra/epsg3035.js';

describe('projectToEpsg3035', () => {
  it('matches the EPSG Guidance Note 7-2 test point (50°N, 5°E)', () => {
    const projected = projectToEpsg3035({ latitude: 50, longitude: 5 });
    expect(projected).toBeDefined();
    expect(projected!.easting).toBeCloseTo(3_962_799.45, 2);
    expect(projected!.northing).toBeCloseTo(2_999_718.85, 2);
  });

  it('maps the projection origin (52°N, 10°E) to exact false easting and northing', () => {
    const projected = projectToEpsg3035({ latitude: 52, longitude: 10 });
    expect(projected).toBeDefined();
    expect(projected!.easting).toBeCloseTo(4_321_000, 6);
    expect(projected!.northing).toBeCloseTo(3_210_000, 6);
  });

  it('handles poles without NaN and rejects antipode or out-of-range coordinates', () => {
    const northPole = projectToEpsg3035({ latitude: 90, longitude: 0 });
    expect(northPole).toBeDefined();
    expect(Number.isFinite(northPole!.easting)).toBe(true);
    expect(Number.isFinite(northPole!.northing)).toBe(true);

    const southPole = projectToEpsg3035({ latitude: -90, longitude: 0 });
    expect(southPole).toBeDefined();
    expect(Number.isFinite(southPole!.easting)).toBe(true);
    expect(Number.isFinite(southPole!.northing)).toBe(true);

    expect(projectToEpsg3035({ latitude: -52, longitude: -170 })).toBeUndefined();
    expect(projectToEpsg3035({ latitude: 91, longitude: 10 })).toBeUndefined();
    expect(projectToEpsg3035({ latitude: 50, longitude: 181 })).toBeUndefined();
    expect(projectToEpsg3035({ latitude: Number.NaN, longitude: 10 })).toBeUndefined();
    expect(
      projectToEpsg3035({ latitude: 50, longitude: Number.POSITIVE_INFINITY }),
    ).toBeUndefined();
  });
});

describe('pointToKostraCell', () => {
  it.each<[string, number, number, number, number, string]>([
    ['Ahrbrück', 50.4838, 6.9845, 150, 101, '150101'],
    ['Blankenheim-Ahrhütte', 50.3917, 6.7278, 152, 97, '152097'],
    ['Blankenheim', 50.4391, 6.6452, 151, 96, '151096'],
    ['Berlin', 52.5177, 13.4055, 105, 190, '105190'],
    ['Freiburg im Breisgau', 47.9948, 7.8499, 206, 112, '206112'],
    ['Zugspitze', 47.421, 10.9854, 219, 159, '219159'],
    ['Flensburg', 54.7825, 9.4375, 56, 136, '056136'],
    ['Helgoland', 54.1816, 7.8871, 69, 116, '069116'],
    ['List auf Sylt', 55.02, 8.4362, 50, 124, '050124'],
    ['Büsingen am Hochrhein', 47.6971, 8.6904, 213, 124, '213124'],
    ['Basel (CH border)', 47.5596, 7.5886, 216, 107, '216107'],
    ['Salzburg (AT border)', 47.8095, 13.055, 210, 189, '210189'],
    ['Zurich (CH)', 47.3769, 8.5417, 220, 122, '220122'],
    ['Paris (FR)', 48.8566, 2.3522, 182, 32, '182032'],
    ['North Sea', 55.0, 6.0, 49, 93, '049093'],
    ['Baltic Sea', 54.8, 12.5, 55, 176, '055176'],
    ['Projection origin (52°N, 10°E)', 52.0, 10.0, 118, 144, '118144'],
  ])('maps %s (%d, %d) to row=%i, col=%i (%s)', (_name, latitude, longitude, row, col, indexRc) => {
    expect(pointToKostraCell({ latitude, longitude })).toEqual({ col, indexRc, row });
  });

  it.each<[string, number, number]>([
    ['New York', 40.7128, -74.006],
    ['Tokyo', 35.6762, 139.6503],
    ['Sydney', -33.8688, 151.2093],
    ['Null Island', 0, 0],
    ['North Pole', 90, 0],
    ['South Pole', -90, 0],
    ['Antipode', -52, -170],
    ['Just west of grid (Iceland)', 64.15, -21.95],
    ['Just east of grid (Moscow)', 55.75, 37.62],
    ['Just north of grid (Trondheim)', 63.43, 10.4],
    ['Just south of grid (Rome)', 41.9, 12.5],
  ])('returns undefined off-grid for %s (%d, %d)', (_name, latitude, longitude) => {
    expect(pointToKostraCell({ latitude, longitude })).toBeUndefined();
  });

  it('formats INDEX_RC with leading zeros and computes linear indices', () => {
    expect(formatIndexRc(0, 0)).toBe('000000');
    expect(formatIndexRc(56, 136)).toBe('056136');
    expect(formatIndexRc(299, 299)).toBe('299299');
    expect(cellLinearIndex(0, 0)).toBe(0);
    expect(cellLinearIndex(KOSTRA_ROWS - 1, KOSTRA_COLS - 1)).toBe(89_999);
  });
});
