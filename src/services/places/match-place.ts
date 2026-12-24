/**
 * @fileoverview Decides which place a text names. Pure, on an index already loaded. Nothing is matched by similarity:
 * the text is read in a fixed order of ways, the first that finds anything counts, and where that could be several
 * places it says so, unless one of them is a town far larger than the others.
 * @module services/places/match-place
 */

import type { SynopticStation } from '@/services/stations/synoptic-stations.js';
import { spellingKey } from '@/services/text/spelling-key.js';
import { bothKeys, cleanName, placeKey, shortName } from './normalize-name.js';
import { ALIASES, dropPostcode, dropTypeWord } from './place-aliases.js';
import type { MergedMunicipality, NameEntry, Place, PlaceIndex } from './place-index.js';
import { findState, isGermany } from './regions.js';

/** One way to read a text: a name, and what must hold for the place that has it. */
export interface Reading {
  readonly name: string;
  /** The parts after a comma or in brackets: a district, a state, the city of a quarter, or Germany. */
  readonly qualifiers: readonly string[];
}

export interface FoundPlace {
  readonly by: NameEntry['by'] | 'spelling';
  readonly found: 'place';
  /** Other places the text could have meant, largest first. */
  readonly others: readonly Place[];
  readonly place: Place;
  /** The name as read, when the text said nothing more exact than the country about where the place is. */
  readonly unqualifiedName?: string;
}

/** A name that was found, with a part of the text that fits none of the places that have it. */
export interface Misfit {
  readonly name: string;
  readonly part: string;
}

export type MatchResult =
  | FoundPlace
  | {
      /** Municipalities first, the largest at the top; districts and quarters last. */
      readonly candidates: readonly Place[];
      readonly found: 'several';
      readonly unqualifiedName?: string;
    }
  | { readonly found: 'merged'; readonly municipality: MergedMunicipality }
  | { readonly found: 'nothing'; readonly misfit?: Misfit };

/**
 * The ways to read a text, in order. A comma can be part of a name (`Halle, Westf.`), so the whole comes first. The words
 * in front go one by one, because `Markt Erlbach` is a name and `Erlbach` another town.
 */
export function readText(text: string): Reading[] {
  const clean = cleanName(text);
  const name = dropPostcode(clean);
  return [...new Set([clean, name, dropTypeWord(name)].flatMap(withoutCountry))].flatMap((form) => [
    { name: form.replaceAll(',', ' '), qualifiers: [] },
    ...splitQualifiers(form, /,/),
    ...(form.includes('(') ? splitQualifiers(form, /[,()]/) : []),
    ...splitLastWord(form),
  ]);
}

/** A text and, for `Köln, Porz, Germany`, the same without the country. */
function withoutCountry(text: string): string[] {
  const comma = text.lastIndexOf(',');
  return comma > 0 && isGermany(text.slice(comma + 1)) ? [text, text.slice(0, comma)] : [text];
}

/** `Köln NRW` and `Berlin Germany`: a state or the country as the last word, without a comma before it. */
function splitLastWord(text: string): Reading[] {
  const space = text.lastIndexOf(' ');
  const last = text.slice(space + 1);
  if (space <= 0 || text.includes(',') || !(isGermany(last) || findState(last))) return [];
  return [{ name: text.slice(0, space), qualifiers: [last] }];
}

function splitQualifiers(text: string, separator: RegExp): Reading[] {
  const parts = text.split(separator).map((part) => part.trim());
  const [name, ...qualifiers] = parts.filter((part) => part !== '');
  if (name === undefined || qualifiers.length === 0) return [];
  // Each once, because every one is held against every place of the name.
  return [{ name, qualifiers: [...new Set(qualifiers)] }];
}

type Located = Pick<Place, 'areaKeys' | 'state'>;

const isInArea = ({ areaKeys }: Located, qualifier: string): boolean => {
  const key = placeKey(qualifier);
  return areaKeys.has(ALIASES.get(key) ?? key);
};

const fits = (place: Located, qualifier: string): boolean =>
  isGermany(qualifier) ||
  isInArea(place, qualifier) ||
  (place.state !== undefined && findState(qualifier) === place.state);

/** The first qualifier that `place` doesn't fit. */
export const findMisfit = (place: Located, qualifiers: readonly string[]): string | undefined =>
  qualifiers.find((qualifier) => !fits(place, qualifier));

export function matchPlace(index: PlaceIndex, text: string): MatchResult {
  const readings = readText(text);
  let misfit: Misfit | undefined;

  for (const spelling of ['written', 'bare_vowels'] as const) {
    for (const reading of readings) {
      const named = lookUp(index, reading.name, spelling);
      const fitting = named.filter(({ place }) => !findMisfit(place, reading.qualifiers));
      if (fitting.length > 0) return decide(index, reading, fitting, spelling);
      const [first] = named;
      misfit ??= first && describeMisfit(first.place, reading);
    }
  }
  for (const { name, qualifiers } of readings) {
    const merged = index.merged.get(placeKey(name)) ?? [];
    const fitting = merged.filter((municipality) => !findMisfit(municipality, qualifiers));
    if (fitting[0] && fitting.length === 1) return { found: 'merged', municipality: fitting[0] };
  }
  return { found: 'nothing', ...(misfit && { misfit }) };
}

const describeMisfit = (place: Located, { name, qualifiers }: Reading): Misfit | undefined => {
  const part = findMisfit(place, qualifiers);
  return part === undefined ? undefined : { name, part };
};

function lookUp(
  index: PlaceIndex,
  name: string,
  spelling: 'bare_vowels' | 'written',
): readonly NameEntry[] {
  const key = placeKey(name);
  if (spelling === 'bare_vowels') return index.bareNames.get(key) ?? [];
  const named = index.names.get(key) ?? [];
  const state = findState(name);
  const place = state && index.states.get(state);
  if (!place) return named;
  const isOwnName = spellingKey(name) === spellingKey(place.name);
  return [...named, { by: isOwnName ? 'name' : 'alias', place }];
}

function decide(
  index: PlaceIndex,
  { name, qualifiers }: Reading,
  named: readonly NameEntry[],
  spelling: 'bare_vowels' | 'written',
): MatchResult {
  // With its district or city the name is exact, and a longer name nearby is no rival.
  const isAreaNamed = qualifiers.some((qualifier) =>
    named.every(({ place }) => isInArea(place, qualifier)),
  );
  const chosen = choose(named, isAreaNamed);
  const alike = spelling === 'written' ? largerWithUmlaut(index, name, qualifiers, named) : [];
  const places = [...named.map(({ place }) => place), ...alike].sort(byImportance);
  const unqualified = qualifiers.every(isGermany) ? { unqualifiedName: name } : {};
  if (!chosen) return { candidates: places, found: 'several', ...unqualified };
  return {
    by: spelling === 'written' ? chosen.by : 'spelling',
    found: 'place',
    others: places.filter((place) => place !== chosen.place),
    place: chosen.place,
    ...unqualified,
  };
}

/** The place meant, or `undefined` where the name leaves that open. */
function choose(named: readonly NameEntry[], isAreaNamed: boolean): NameEntry | undefined {
  const towns = named.filter(
    ({ by, place }) => place.kind === 'municipality' && by !== 'short_name',
  );
  const [town] = towns;
  if (!town) {
    const state = named.find(({ place }) => place.kind === 'state');
    return state ?? (named.length === 1 ? named[0] : findFarLargest(named));
  }
  const isOpen = towns.length > 1 || named.some((other) => isRival(town.place, other, isAreaNamed));
  return isOpen ? findFarLargest(named) : town;
}

/** From this many inhabitants on a town counts as one that people name without saying which. */
const WELL_KNOWN = 20_000;
/** How many times as many inhabitants as every namesake it must have. */
const FAR_LARGER = 10;

/**
 * The town meant by `Münster`, which has 300,000 inhabitants where the other municipality of that name has 15,000. A
 * quarter or lake of the name leaves it open, because DWD gives them no number to compare.
 */
function findFarLargest(named: readonly NameEntry[]): NameEntry | undefined {
  const [largest, ...others] = named
    .filter(({ place }) => place.kind === 'municipality')
    .sort((one, other) => other.place.population - one.place.population);
  if (!largest || largest.place.population < WELL_KNOWN) return;
  const { population } = largest.place;
  if (others.some(({ place }) => population < FAR_LARGER * place.population)) return;
  const isOpen = named.some(
    (other) => other.place.kind !== 'municipality' && isRival(largest.place, other, false),
  );
  return isOpen ? undefined : largest;
}

/** Whether a text that is the full name of `town` may just as well mean `other`. */
function isRival(town: Place, { by, place }: NameEntry, isAreaNamed: boolean): boolean {
  switch (place.kind) {
    case 'municipality':
      return by === 'short_name' && !isAreaNamed && place.population >= town.population;
    case 'quarter':
      return place.city !== town;
    case 'lake':
      // `Dümmer` is a village in Mecklenburg and a lake in Lower Saxony; `Chiemsee` lies in the lake of that name.
      return place.state !== town.state;
    default:
      return false;
  }
}

/**
 * Larger towns whose name has an umlaut where the text has none: `Fürth` for `Furth`, `Münster` for `Munster`. The text
 * is a name as it stands, so these are only pointed out.
 */
function largerWithUmlaut(
  index: PlaceIndex,
  name: string,
  qualifiers: readonly string[],
  named: readonly NameEntry[],
): Place[] {
  const largest = Math.max(...named.map(({ place }) => place.population));
  const isNamed = new Set(named.map(({ place }) => place));
  return lookUp(index, name, 'bare_vowels').flatMap(({ place }) =>
    place.kind === 'municipality' &&
    place.population > largest &&
    !isNamed.has(place) &&
    !findMisfit(place, qualifiers)
      ? [place]
      : [],
  );
}

const LISTED_LAST: readonly Place['kind'][] = ['district', 'quarter'];

const byImportance = (one: Place, other: Place): number =>
  LISTED_LAST.indexOf(one.kind) - LISTED_LAST.indexOf(other.kind) ||
  other.population - one.population;

/** A name that, sent back, finds exactly this place: `Halle (Saale)`, `Neuenkirchen, Steinfurt`, `Land Bremen`. */
export function nameToSend(index: PlaceIndex, place: Place): string {
  const { district, kind, name, otherNames } = place;
  const inDistrict = kind === 'municipality' ? [`${name}, ${district}`] : [];
  const names = [name, ...inDistrict, ...otherNames];
  const finds = (text: string): boolean => {
    const match = matchPlace(index, text);
    return match.found === 'place' && match.place === place;
  };
  return names.find(finds) ?? name;
}

type StationsByName = ReadonlyMap<string, readonly SynopticStation[]>;

const stationNames = new WeakMap<readonly SynopticStation[], StationsByName>();

/** The stations of a list by both keys of their names, worked out once for each list DWD writes. */
function byName(stations: readonly SynopticStation[]): StationsByName {
  let names = stationNames.get(stations);
  if (!names) {
    const table = new Map<string, SynopticStation[]>();
    for (const station of stations) {
      for (const key of new Set(bothKeys(station.name))) {
        table.set(key, [...(table.get(key) ?? []), station]);
      }
    }
    names = table;
    stationNames.set(stations, names);
  }
  return names;
}

export const findStations = (
  stations: readonly SynopticStation[],
  name: string,
): readonly SynopticStation[] => byName(stations).get(placeKey(name)) ?? [];

/** Stations a text names. The caller checks the qualifiers, because the list doesn't say where a station is. */
export function matchStations(
  stations: readonly SynopticStation[],
  text: string,
): { qualifiers: readonly string[]; stations: readonly SynopticStation[] } | undefined {
  for (const { name, qualifiers } of readText(text)) {
    const named = findStations(stations, name);
    if (named.length > 0) return { qualifiers, stations: named };
  }
  return;
}

/** Longer texts are sentences, and no name is looked for in them. */
export const MOST_WORDS = 8;

/**
 * The towns whose names a text begins and ends with, for a quarter or site that DWD has no name for: `Hamburg` for
 * `Hamburg HafenCity`, `München` for `Flughafen München`. The longest name counts.
 */
export function findTownsIn(index: PlaceIndex, text: string): string[] {
  const words = cleanName(text).split(/[\s,/-]+/);
  if (words.length > MOST_WORDS) return [];
  const findTown = (runs: readonly string[][]): Place[] => {
    for (const run of runs) {
      const match = matchPlace(index, run.join(' '));
      if (match.found === 'place' && match.place.kind === 'municipality') return [match.place];
    }
    return [];
  };
  const towns = [
    ...findTown(words.slice(1).map((_, dropped) => words.slice(0, words.length - 1 - dropped))),
    ...findTown(words.slice(1).map((_, dropped) => words.slice(dropped + 1))),
  ];
  return [...new Set(towns)].map((town) => nameToSend(index, town));
}

const MOST_SUGGESTIONS = 5;

/**
 * Up to five names that contain every word sent, those beginning with them first, then the largest: for `Garmisch`,
 * `Garmisch-Partenkirchen`. Without a hit the part before the comma is tried alone, then the name without a river or
 * region that DWD does not write: for `Marburg an der Lahn`, `Marburg`.
 */
export function suggestNames(
  index: PlaceIndex,
  stations: readonly SynopticStation[],
  text: string,
): string[] {
  const names = readText(text).map(({ name }) => name);
  const shortNames = names.map(shortName).filter((name) => name !== undefined);
  for (const name of new Set([...names, ...shortNames])) {
    const phrase = placeKey(name);
    const words = [...new Set(phrase.split(' '))].map((word) => ` ${word} `);
    const hasAllWords = (key: string): boolean => words.every((word) => ` ${key} `.includes(word));
    const beginning = new Set<Place>();
    const containing = new Set<Place>();
    for (const [key, named] of index.names) {
      if (phrase === '' || !hasAllWords(key)) continue;
      for (const { place } of named) {
        containing.add(place);
        if (`${key} `.startsWith(`${phrase} `)) beginning.add(place);
      }
    }
    const places = [...containing].sort(
      (one, other) =>
        Number(beginning.has(other)) - Number(beginning.has(one)) || byImportance(one, other),
    );
    const sites = [...byName(stations)].filter(([key]) => phrase !== '' && hasAllWords(key));
    const found = [
      ...places.slice(0, MOST_SUGGESTIONS).map((place) => nameToSend(index, place)),
      ...sites
        .flatMap(([, named]) => named.map((station) => station.name))
        .filter((site) => matchPlace(index, site).found === 'nothing'),
    ];
    if (found.length > 0) return [...new Set(found)].slice(0, MOST_SUGGESTIONS);
  }
  return [];
}
