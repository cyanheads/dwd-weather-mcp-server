/**
 * @fileoverview The names that climate stations give to villages and quarters, and the ways a text can name one with the
 * municipality it belongs to. Stations are real ones of DWD's list, with invented ones for the limits of a rule.
 * @module tests/services/places/local-names.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  findLocalPlaces,
  NAMES_SHARED_WITH_VILLAGES,
  readLocalText,
} from '@/services/places/local-names.js';
import { matchPlace } from '@/services/places/match-place.js';
import { getPlaceIndex, type PlaceIndex } from '@/services/places/place-index.js';
import type { ClimateStation } from '@/services/stations/station-index.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';

const station = (
  name: string,
  { id = `cdc:${name}`, latitude = 50, longitude = 10, to = '2000-12-31' } = {},
): ClimateStation => {
  const point = { latitude, longitude };
  return {
    elevationM: 100,
    id,
    name,
    point,
    sites: [{ elevationM: 100, from: '1950-01-01', point, to }],
  };
};

const listOf = (...stations: readonly ClimateStation[]): ReadonlyMap<string, ClimateStation> =>
  new Map(stations.map((one) => [one.id, one]));

/** The names of the stations found. */
const find = (stations: ReadonlyMap<string, ClimateStation>, name: string): string[] =>
  findLocalPlaces(stations, name).map((one) => one.name);

describe('the names a station gives', () => {
  it.each([
    ['Westerland/Sylt (Ph)', ['Westerland', 'Westerland/Sylt', 'Westerland auf Sylt']],
    ['Rostock-Warnemünde', ['Warnemünde', 'Warnemuende', 'Warnemunde', 'Rostock-Warnemünde']],
    ['Titisee-Neustadt-Titisee', ['Titisee', 'Neustadt-Titisee']],
    ['Godesberg, Bad', ['Bad Godesberg']],
    ['Lippstadt-Waldliesborn, Bad', ['Bad Waldliesborn']],
    ['Groitzsch b. Pegau-Berndorf', ['Groitzsch']],
  ])('%s', (name, texts) => {
    for (const text of texts) expect(find(listOf(station(name)), text), text).toEqual([name]);
  });

  it.each([
    ['Marlow b. Ribnitz-Damgarten', 'Damgarten'],
    ['Polch, Kr. Mayen-Koblenz', 'Koblenz'],
    ['Burgen, Kreis Mayen-Koblenz', 'Koblenz'],
    ['Rostock-Warnemünde', 'Rostock'],
    ['Rostock-Warnemünde', ''],
  ])('%s does not name %j', (name, text) => {
    expect(find(listOf(station(name)), text)).toEqual([]);
  });

  it('with an umlaut answer for the bare vowel only while no name is written so', () => {
    const buechenbach = station('Erlangen-Büchenbach', { latitude: 49.59 });
    const buchenbach = station('Buchenbach', { latitude: 47.96 });
    expect(find(listOf(buechenbach), 'Buchenbach')).toEqual(['Erlangen-Büchenbach']);
    expect(find(listOf(buechenbach, buchenbach), 'Buchenbach')).toEqual(['Buchenbach']);
  });
});

describe('stations of one name', () => {
  it('stand for one place up to 10 km apart, and for two beyond', () => {
    // 0.0899° of latitude are 9.996 km and 0.0901° are 10.02 km.
    const first = station('Keitum', { id: 'cdc:1' });
    const near = station('Keitum', { id: 'cdc:2', latitude: 50.0899 });
    const far = station('Keitum', { id: 'cdc:3', latitude: 50.0901 });
    expect(findLocalPlaces(listOf(first, near), 'Keitum')).toHaveLength(1);
    expect(findLocalPlaces(listOf(first, far), 'Keitum')).toEqual([first, far]);
  });

  it('are represented by the one with the newest site, then the shortest name', () => {
    const old = station('Westerland', { to: '1990-12-31' });
    const long = station('Westerland/Sylt (Ph)', { to: '2006-12-31' });
    const short = station('Westerland/Sylt', { to: '2006-12-31' });
    expect(find(listOf(old, long, short), 'Westerland')).toEqual(['Westerland/Sylt']);
  });
});

describe('readLocalText', () => {
  it('reads the text as it stands first, then with the municipality in front or behind', () => {
    expect(readLocalText('Bonn-Bad Godesberg')).toEqual([
      { name: 'Bonn-Bad Godesberg', qualifiers: [] },
      { name: 'Bad Godesberg', qualifiers: ['bonn'] },
      { name: 'Godesberg', qualifiers: ['bonn bad'] },
      { name: 'Bonn', qualifiers: ['bad godesberg'] },
      { name: 'Bonn-Bad', qualifiers: ['godesberg'] },
    ]);
    expect(readLocalText('Keitum auf Sylt')).toContainEqual({
      name: 'Keitum',
      qualifiers: ['sylt'],
    });
  });

  it('keeps what stands after a comma', () => {
    expect(readLocalText('Rostock Warnemünde, Mecklenburg')).toContainEqual({
      name: 'Warnemünde',
      qualifiers: ['rostock', 'Mecklenburg'],
    });
  });

  it('looks for no name in a sentence', () => {
    expect(readLocalText('Is it cold in Keitum on Sylt today')).toHaveLength(1 + 2 * 7);
    expect(readLocalText('Is it cold in Keitum on Sylt this week')).toHaveLength(1);
  });

  it.each<[string, (size: number) => string]>([
    ['words', (size) => 'a '.repeat(size / 2)],
    ['hyphens', (size) => 'Sylt'.padEnd(size, '-')],
    ['spaces', (size) => `Sylt${' '.repeat(size)}Keitum`],
  ])('grows in step with the length of a text of %s', (_, build) => {
    expect(cpuGrowth((text) => void readLocalText(text), build)).toBeLessThan(IN_STEP);
  });
});

describe('NAMES_SHARED_WITH_VILLAGES', () => {
  let index: PlaceIndex;
  beforeAll(async () => {
    index = await getPlaceIndex();
  });

  it('holds names that each find one municipality of fewer than 5,000 inhabitants', () => {
    const wrong = [...NAMES_SHARED_WITH_VILLAGES].filter((name) => {
      const match = matchPlace(index, name);
      if (match.found !== 'place') return true;
      return match.place.kind !== 'municipality' || match.place.population >= 5000;
    });
    expect(wrong).toEqual([]);
    expect(NAMES_SHARED_WITH_VILLAGES.has('norddeich')).toBe(true);
  });
});
