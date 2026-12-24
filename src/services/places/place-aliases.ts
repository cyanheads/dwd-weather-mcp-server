/**
 * @fileoverview What people write that DWD's layers don't: foreign and everyday names of towns, and the words that
 * stand in front of a name. Names of states, coasts, seas and lakes are in `regions.ts`.
 * @module services/places/place-aliases
 */

import { cleanName, placeKey } from './normalize-name.js';

/** The key of another name, with the key of the full name it stands for. */
export const ALIASES: ReadonlyMap<string, string> = new Map(
  [
    ['Aix-la-Chapelle', 'Aachen'],
    ['Brunswick', 'Braunschweig'],
    ['Cologne', 'Köln'],
    ['Constance', 'Konstanz'],
    ['Freiburg-Ost', 'Freiburg-Ost mit Schwarzwald'],
    ['Hamelin', 'Hameln'],
    ['Hannoversch Münden', 'Hann. Münden'],
    ['Hanover', 'Hannover'],
    ['Heligoland', 'Helgoland'],
    ['Munich', 'München'],
    ['Nuremberg', 'Nürnberg'],
  ].map(([alias = '', name = '']) => [placeKey(alias), placeKey(name)]),
);

/**
 * Two municipalities that share even the district have no name that tells them apart in DWD's layers. These are the
 * names people use, by official municipality key.
 */
export const NAMES_BY_KEY: ReadonlyMap<string, string> = new Map([
  ['13075101', 'Neuenkirchen bei Anklam'],
  ['13075102', 'Neuenkirchen bei Greifswald'],
]);

/** Longest first where one begins another. The three about a `Verwaltungsgemeinschaft` or area are DWD's own. */
const TYPE_WORDS = [
  'mitgliedsgemeinde in verwaltungsgemeinschaft',
  'stadt in verwaltungsgemeinschaft',
  'gemeindefreies gebiet',
  'hanse- und universitätsstadt',
  'universitäts- und hansestadt',
  'große kreisstadt',
  'grosse kreisstadt',
  'landeshauptstadt',
  'universitätsstadt',
  'universitaetsstadt',
  'lutherstadt',
  'bundesstadt',
  'kreisstadt',
  'hansestadt',
  'gemeinde',
  'flecken',
  'stadt',
  'markt',
  'ostseebad',
  'nordseebad',
  'seebad',
];

/** `Rostock` for `Hansestadt Rostock`; the name unchanged when it has no such word in front. */
export function dropTypeWord(name: string): string {
  const lower = name.toLowerCase();
  const word = TYPE_WORDS.find((type) => lower.startsWith(`${type} `));
  return word ? name.slice(word.length + 1).trim() : name;
}

const LEADING_POSTCODE = /^(?:D[- ]?)?\d{5}[ ,]+(?=\S)/i;

/** `Markt Erlbach` for `91459 Markt Erlbach`; the text unchanged without a postcode in front. */
export const dropPostcode = (text: string): string => text.replace(LEADING_POSTCODE, '');

const LONE_POSTCODE = /^(?:D[- ]?)?\d{5}$/i;

export function isPostcode(text: string): boolean {
  return LONE_POSTCODE.test(cleanName(text));
}
