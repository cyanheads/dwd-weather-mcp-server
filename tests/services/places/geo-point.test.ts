/**
 * @fileoverview Coordinates as DWD writes them, and distances. The distances were worked out apart from the code, from
 * the angle between two unit vectors on a sphere of 6371.0088 km.
 * @module tests/services/places/geo-point.test
 */

import { describe, expect, it } from 'vitest';
import {
  distanceKm,
  parseDecimalPoint,
  parseDegreesMinutesPoint,
} from '@/services/places/geo-point.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';

const FREIBURG = { latitude: 48.0232, longitude: 7.8343 };
const ZUGSPITZE = { latitude: 47.421, longitude: 10.9848 };

describe('parseDecimalPoint', () => {
  it.each([
    ['47.995', '7.85', { latitude: 47.995, longitude: 7.85 }],
    ['  48.0232', ' 7.8343 ', FREIBURG],
    ['-33.02', '+27.5', { latitude: -33.02, longitude: 27.5 }],
    ['51.29', '-0.27', { latitude: 51.29, longitude: -0.27 }],
    ['0', '0', { latitude: 0, longitude: 0 }],
    ['90', '180', { latitude: 90, longitude: 180 }],
    ['-90', '-180', { latitude: -90, longitude: -180 }],
  ])('reads latitude %j and longitude %j', (latitude, longitude, point) => {
    expect(parseDecimalPoint(latitude, longitude)).toEqual(point);
  });

  it.each([
    ['an empty latitude', '', '7.85'],
    ['an empty longitude', '47.995', ' '],
    ['a latitude past the pole', '90.01', '7.85'],
    ['a latitude past the other pole', '-90.01', '7.85'],
    ['a longitude past the date line', '47.995', '180.01'],
    ['a longitude past it westwards', '47.995', '-180.01'],
    ['a decimal comma', '47,995', '7,85'],
    ['two points', '47.99.5', '7.85'],
    ['an exponent', '4e1', '7.85'],
    ['hexadecimal digits', '0x2f', '7.85'],
    ['a compass letter', '47.995N', '7.85E'],
    ['a word', 'NaN', '7.85'],
  ])('refuses %s', (_, latitude, longitude) => {
    expect(parseDecimalPoint(latitude, longitude)).toBeUndefined();
  });
});

describe('parseDegreesMinutesPoint', () => {
  it.each([
    // Rows of the MOSMIX catalogue.
    ['FREIBURG', '48.01', '7.50', 48 + 1 / 60, 7 + 50 / 60],
    ['ZUGSPITZE', '47.25', '10.59', 47 + 25 / 60, 10 + 59 / 60],
    ['LONDON, west of Greenwich by less than a degree', '51.29', '-0.27', 51 + 29 / 60, -27 / 60],
    ['EAST LONDON, south of the equator', '-33.02', '27.50', -(33 + 2 / 60), 27 + 50 / 60],
    ['TOKIO', '35.38', '139.51', 35 + 38 / 60, 139 + 51 / 60],
    // Whole minutes rounded up without carrying over.
    ['60 minutes, which mean the next degree', '53.60', '-0.60', 54, -1],
    ['the pole', '90.00', '180.00', 90, 180],
  ])('reads %s', (_, latitude, longitude, north, east) => {
    const point = parseDegreesMinutesPoint(latitude, longitude);
    expect(point?.latitude).toBeCloseTo(north, 10);
    expect(point?.longitude).toBeCloseTo(east, 10);
  });

  it('does not read them as decimal degrees', () => {
    expect(parseDegreesMinutesPoint('53.41', '10.30')).not.toEqual(
      parseDecimalPoint('53.41', '10.30'),
    );
  });

  it.each([
    ['61 minutes', '53.61', '10.30'],
    ['one digit of minutes', '53.4', '10.30'],
    ['three digits of minutes', '53.410', '10.30'],
    ['no minutes', '53', '10.30'],
    ['an empty longitude', '53.41', ''],
    ['a minute past the pole', '90.01', '10.30'],
    ['a minute past the date line', '53.41', '180.01'],
  ])('refuses %s', (_, latitude, longitude) => {
    expect(parseDegreesMinutesPoint(latitude, longitude)).toBeUndefined();
  });
});

describe('distanceKm', () => {
  const at = (latitude: number, longitude: number) => ({ latitude, longitude });

  it.each([
    ['a point to itself', FREIBURG, FREIBURG, 0],
    ['one degree of latitude', at(47, 8), at(48, 8), 111.19508],
    ['one degree of longitude at 60° north', at(60, 10), at(60, 11), 55.59701],
    ['across the date line', at(0, 179.5), at(0, -179.5), 111.19508],
    ['Freiburg to the Zugspitze', FREIBURG, ZUGSPITZE, 244.97779],
    ['Berlin to Munich', at(52.52, 13.405), at(48.137, 11.575), 504.3386],
    ['the opposite side of the globe', at(10, 20), at(-10, -160), 20015.11444],
    ['the poles', at(90, 0), at(-90, 77), 20015.11444],
  ])('measures %s, in both directions', (_, from, to, kilometres) => {
    expect(distanceKm(from, to)).toBeCloseTo(kilometres, 3);
    expect(distanceKm(to, from)).toBeCloseTo(kilometres, 3);
  });
});

describe('the cost of reading coordinates', () => {
  it.each<[string, (size: number) => string]>([
    ['text 1', (size) => '1'.repeat(size)],
    ['text 2', (size) => `1.${'1'.repeat(size)}x`],
    ['text 3', (size) => `${' '.repeat(size)}x`],
    ['text 4', (size) => '1.'.repeat(size / 2)],
  ])('grows in step with the length of %s', (_, build) => {
    const read = (text: string) => {
      parseDecimalPoint(text, '7.85');
      parseDegreesMinutesPoint(text, '7.50');
    };
    expect(cpuGrowth(read, build)).toBeLessThan(IN_STEP);
  });
});
