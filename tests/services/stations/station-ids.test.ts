/**
 * @fileoverview How station ids are read from callers and written into results. The two numbering systems overlap, so
 * what matters is that a prefix is kept, a missing one stays open, and text that is no id is told apart.
 * @module tests/services/stations/station-ids.test
 */

import { describe, expect, it } from 'vitest';
import {
  climateStationId,
  forecastPointId,
  isClimateNumber,
  parseStationId,
  stationCode,
} from '@/services/stations/station-ids.js';

describe('an id from a caller', () => {
  it.each([
    ['cdc:1443', { code: '1443', system: 'cdc' }],
    ['CDC:01443', { code: '01443', system: 'cdc' }],
    ['Cdc: 1443', { code: '1443', system: 'cdc' }],
    ['cdc : 1443', { code: '1443', system: 'cdc' }],
    ['  cdc:1443\n', { code: '1443', system: 'cdc' }],
    ['\u00a0cdc:1443\u00a0', { code: '1443', system: 'cdc' }],
    ['mosmix:10803', { code: '10803', system: 'mosmix' }],
    ['MOSMIX:e897', { code: 'E897', system: 'mosmix' }],
    ['mosmix:01001', { code: '01001', system: 'mosmix' }],
  ])('%j names its system', (text, expected) => {
    expect(parseStationId(text)).toEqual(expected);
  });

  it.each([
    ['1443', '1443'],
    ['01443', '01443'],
    ['10803', '10803'],
    ['e897', 'E897'],
    ['E897', 'E897'],
  ])('%j without a prefix leaves the system open', (text, code) => {
    const parsed = parseStationId(text);
    expect(parsed).toEqual({ code });
    expect(parsed).not.toHaveProperty('system');
  });

  it.each([
    ['', 'nothing'],
    ['   ', 'blanks'],
    ['cdc:', 'a prefix alone'],
    [':1443', 'a colon alone'],
    ['cdc:E897', 'a climate number with a letter'],
    ['cdc:100000', 'six digits'],
    ['mosmix:108030', 'a code of six characters'],
    ['wmo:10803', 'another system'],
    ['cdc:mosmix:1443', 'two prefixes'],
    ['cdc:-1443', 'a sign'],
    ['14.43', 'a point'],
    ['1443,1442', 'two ids'],
    ['Freiburg', 'a name'],
    ["1' OR '1'='1", 'part of a query'],
    ['1443\n1442', 'two lines'],
  ])('%j is no id: %s', (text) => {
    expect(parseStationId(text)).toBeUndefined();
  });
});

describe('an id in a result', () => {
  it.each([
    ['1443', 'cdc:1443'],
    ['01443', 'cdc:1443'],
    ['00003', 'cdc:3'],
    [1443, 'cdc:1443'],
  ])('of a climate station drops the zeros of %j', (number, id) => {
    expect(climateStationId(number)).toBe(id);
  });

  it('of a forecast point keeps its zeros', () => {
    expect(forecastPointId('01001')).toBe('mosmix:01001');
  });

  it('gives back the part DWD uses', () => {
    expect(stationCode('cdc:1443')).toBe('1443');
    expect(stationCode('mosmix:01001')).toBe('01001');
  });
});

it('counts one to five digits as a climate number', () => {
  expect(['3', '01443', '20000'].map(isClimateNumber)).toEqual([true, true, true]);
  expect(['', 'E897', '144300', '1443 '].map(isClimateNumber)).toEqual([
    false,
    false,
    false,
    false,
  ]);
});
