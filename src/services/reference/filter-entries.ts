/**
 * @fileoverview Which rows of a reference list a filter keeps, comparing words the way people type them.
 * @module services/reference/filter-entries
 */

import { spellingKey } from '@/services/text/spelling-key.js';

/** Shorter words are compared from their start, so that `ice` finds `ice_days` and not `notice`. */
const SHORTEST_INNER_PART = 4;

/** An umlaut is typed as `ue` or, on many keyboards, as the bare vowel. */
const SPELLINGS: readonly ((word: string) => string)[] = [
  spellingKey,
  (word) => spellingKey(word.normalize('NFD').replace(/\p{M}/gu, '')),
];

/** `10 min`, `10-minute` and `10 Minuten` are the interval `10min`, which is one word. */
const MINUTES = /(\p{N})[ -]?min(?:ute[ns]?)?(?!\p{L})/giu;

/** The searchable words of a filter or entry after normalizing units and typography. */
export function referenceWords(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .replace(/\p{Cf}/gu, '')
      .replace(MINUTES, '$1min')
      .match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu) ?? []
  );
}

/**
 * A number or a single letter, such as the unit h, must be the whole word. Other words may stand inside a longer one, as
 * in German compounds, and without the s of an English plural.
 */
function isFoundIn(rowWord: string, word: string): boolean {
  if (word.length === 1 || /^\p{N}+$/u.test(word)) return rowWord === word;
  if (word.length < SHORTEST_INNER_PART) return rowWord.startsWith(word);
  return rowWord.includes(word.replace(/s$/, ''));
}

/** What a filter is compared with. */
export interface Searchable {
  /** Names people write as one word or as several: `windspeed`, `wind speed`. */
  readonly names: readonly string[];
  /** Everything a row says. */
  readonly texts: readonly string[];
}

/**
 * Whether a row has every word of the filter, in any order, or a name that differs from the filter only in how it is
 * separated. A filter without a letter or digit matches nothing.
 */
export function matchesFilter({ names, texts }: Searchable, filter: string): boolean {
  const words = referenceWords(filter);
  if (words.length === 0) return false;

  const joined = spellingKey(filter);
  if (names.some((name) => spellingKey(name) === joined)) return true;

  const rowWords = [...names, ...texts].flatMap(referenceWords);
  const spelled = SPELLINGS.map((spell) => ({
    rowWords: [...new Set(rowWords)].map(spell),
    words: words.map(spell),
  }));
  return words.every((_, at) =>
    spelled.some(({ rowWords: ofRow, words: ofFilter }) => {
      const word = ofFilter[at];
      return word !== undefined && ofRow.some((rowWord) => isFoundIn(rowWord, word));
    }),
  );
}
