/**
 * @fileoverview Which requests are told of a value that DWD withdrew or that its daily data lacks: those for its station
 * and those for a place near it, when they ask for the element and the day.
 * @module tests/services/climate/absent-values.test
 */

import { describe, expect, it } from 'vitest';
import { type AbsentValueRequest, describeAbsentValues } from '@/services/climate/absent-values.js';

const WITHDRAWN = /^DWD withdrew the 42\.6 °C reported at Lingen /;
const NAMED = /^DWD names -37\.8 °C at Wolnzach-Hüll /;

const LINGEN_TOWN = { point: { latitude: 52.523, longitude: 7.323 } };
const WOLNZACH = { point: { latitude: 48.6, longitude: 11.62 } };

const HOT: AbsentValueRequest = {
  elements: ['temperature_max'],
  first: '2019-07-25',
  interval: 'day',
  last: '2019-07-25',
  place: LINGEN_TOWN,
  stationId: 'cdc:15813',
};
const COLD: AbsentValueRequest = {
  elements: ['temperature_min'],
  first: '1900-01-01',
  interval: 'day',
  last: '2026-12-23',
  order: 'lowest',
  place: WOLNZACH,
  stationId: 'cdc:5404',
};

describe('the value withdrawn at Lingen', () => {
  it.each<[string, Partial<AbsentValueRequest>]>([
    ['a town near the station', {}],
    ['one of several elements', { elements: ['precipitation', 'temperature_max'] }],
    ['10-minute values', { interval: '10min' }],
    ['the highest values', { order: 'highest' }],
    ['the days of July', { month: 7 }],
    ['the station itself', { place: undefined, stationId: 'cdc:3023' }],
    ['both, once', { stationId: 'cdc:3023' }],
    [
      'another element of the station, which lost all its data',
      { elements: ['precipitation'], place: undefined, stationId: 'cdc:3023' },
    ],
  ])('is named for %s', (_title, change) => {
    expect(describeAbsentValues({ ...HOT, ...change })).toEqual([expect.stringMatching(WITHDRAWN)]);
  });

  it.each<[string, Partial<AbsentValueRequest>]>([
    ['another element at the town', { elements: ['temperature', 'temperature_min'] }],
    ['the day before', { first: '2019-07-01', last: '2019-07-24' }],
    ['the day after', { first: '2019-07-26', last: '2019-08-31' }],
    ['monthly means', { interval: 'month' }],
    ['the lowest values', { order: 'lowest' }],
    ['the days of August', { month: 8 }],
    ['a place 40 km away', { place: { point: { latitude: 52.88, longitude: 7.3081 } } }],
    ['another station without a place', { place: undefined }],
    [
      'the station before its data was removed',
      { last: '2016-12-31', place: undefined, stationId: 'cdc:3023' },
    ],
  ])('is not named for %s', (_title, change) => {
    expect(describeAbsentValues({ ...HOT, ...change })).toEqual([]);
  });
});

describe('the lowest temperature DWD names', () => {
  it.each<[string, Partial<AbsentValueRequest>]>([
    ['a place near the station', {}],
    ['the station itself', { place: undefined, stationId: 'cdc:2360' }],
    ['the day itself', { first: '1929-02-12', last: '1929-02-12', order: undefined }],
    ['the days of February', { month: 2 }],
  ])('is told for %s', (_title, change) => {
    expect(describeAbsentValues({ ...COLD, ...change })).toEqual([expect.stringMatching(NAMED)]);
  });

  it.each<[string, Partial<AbsentValueRequest>]>([
    ['the highest minima', { order: 'highest' }],
    ['the days of January', { month: 1 }],
    ['the daily maximum', { elements: ['temperature_max'] }],
    ['yearly means', { interval: 'year' }],
    ['Munich', { place: { point: { latitude: 48.137, longitude: 11.575 } } }],
    [
      'the station after that winter',
      { first: '1936-01-01', place: undefined, stationId: 'cdc:2360' },
    ],
  ])('is not told for %s', (_title, change) => {
    expect(describeAbsentValues({ ...COLD, ...change })).toEqual([]);
  });
});
