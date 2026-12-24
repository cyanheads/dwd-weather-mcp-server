/**
 * @fileoverview All names of the index at once, on the package's own lists: each finds something, each name offered back
 * finds exactly its place, and the usual ways to write a name find what the plain form finds. Kept apart from the other
 * tests of places because it takes some seconds of computing.
 * @module tests/integration/place-names.int.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { type MatchResult, matchPlace, nameToSend } from '@/services/places/match-place.js';
import { getPlaceIndex, type Place, type PlaceIndex } from '@/services/places/place-index.js';
import { placesOf } from '../helpers/place-rows.js';

let index: PlaceIndex;
let places: Set<Place>;
/** What each name finds as DWD writes it. */
let plain: Map<string, Place | undefined>;
beforeAll(async () => {
  index = await getPlaceIndex();
  places = placesOf(index);
  plain = new Map(Array.from(places, ({ name }) => [name, placeFor(name)]));
});

/** The place a text finds, and `undefined` when it is open or finds none. */
const placeFor = (text: string): Place | undefined => {
  const match = matchPlace(index, text);
  return match.found === 'place' ? match.place : undefined;
};

/** The names that find something else when they are written in another way. */
const readDifferently = (write: (name: string) => string): string[] =>
  [...plain]
    .filter(([name, place]) => placeFor(write(name)) !== place)
    .map(([name]) => write(name));

/** Everything a result lists, the place taken first. */
function listedIn(match: MatchResult): readonly Place[] {
  if (match.found === 'place') return [match.place, ...match.others];
  return match.found === 'several' ? match.candidates : [];
}

describe('every name of the index', () => {
  it('finds something, lists no place twice, and offers names that find exactly their place', () => {
    const texts = new Set([...index.names.keys(), ...index.bareNames.keys()]);
    for (const { name, otherNames } of places) {
      for (const text of [name, ...otherNames]) texts.add(text);
    }
    expect(texts.size).toBeGreaterThan(20_000);

    const sent = new Map<Place, string>();
    const send = (place: Place): string => {
      const name = sent.get(place) ?? nameToSend(index, place);
      sent.set(place, name);
      return name;
    };
    const twice: string[] = [];
    const without: string[] = [];
    for (const text of texts) {
      const listed = listedIn(matchPlace(index, text));
      if (listed.length === 0) without.push(text);
      if (new Set(listed.map(send)).size < listed.length) twice.push(text);
    }
    expect(without).toEqual([]);
    expect(twice).toEqual([]);

    const wrong = [...sent].filter(([place, name]) => placeFor(name) !== place);
    expect(wrong.map(([, name]) => name)).toEqual([]);
  });

  it('is one that finds the place, for all but 17 uninhabited areas called like a town', () => {
    const lost = [...places].filter((place) => placeFor(nameToSend(index, place)) !== place);
    expect(lost).toHaveLength(17);
    // The name of an uninhabited area counts only where no municipality has it.
    const isCalledLikeTown = ({ name, population }: Place): boolean =>
      population === 0 && listedIn(matchPlace(index, name)).some((other) => other.population > 0);
    expect(lost.filter((place) => !isCalledLikeTown(place))).toEqual([]);
  });

  it.each<[string, (name: string) => string]>([
    ['in capitals', (name) => name.toUpperCase()],
    ['in small letters', (name) => name.toLowerCase()],
    ['with accents apart from their letters', (name) => name.normalize('NFD')],
    [
      'with umlauts and ß written out',
      (name) =>
        name
          .replaceAll('ä', 'ae')
          .replaceAll('ö', 'oe')
          .replaceAll('ü', 'ue')
          .replaceAll('Ä', 'Ae')
          .replaceAll('Ö', 'Oe')
          .replaceAll('Ü', 'Ue')
          .replaceAll('ß', 'ss'),
    ],
    ['with an en dash', (name) => name.replaceAll('-', '–')],
    ['with no hyphen', (name) => name.replaceAll('-', ' ')],
    ['with no-break spaces', (name) => name.replaceAll(' ', '\u00A0')],
    ['in quotes', (name) => `„${name}“`],
    ['with spaces and a line break around it', (name) => `  ${name}\n`],
    ['with its country', (name) => `${name}, Germany`],
  ])('finds the same written %s', (_, write) => {
    expect(readDifferently(write)).toEqual([]);
  });

  it('finds the same written with a postcode', () => {
    expect(readDifferently((name) => `99999 ${name}`)).toEqual([]);
  });

  it('finds the place, or lists it, with its state and with its district', () => {
    const missed: string[] = [];
    for (const place of places) {
      const { district, kind, name, population, state } = place;
      if (kind !== 'municipality' || population === 0) continue;
      for (const area of [state?.name, district]) {
        const text = `${name}, ${area}`;
        if (!listedIn(matchPlace(index, text)).includes(place)) missed.push(text);
      }
    }
    expect(missed).toEqual([]);
  });
});
