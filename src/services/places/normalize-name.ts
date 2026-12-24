/**
 * @fileoverview The form in which place names are compared, so that every usual way of writing a name agrees:
 * `Weiden i.d. OPf.` and `Weiden in der Oberpfalz`, `Frankfurt/Oder` and `Frankfurt an der Oder`. The same steps run on
 * what a caller sent and on every name in the index. Each step is one pass over the text.
 * @module services/places/normalize-name
 */

/** Dropped between the first and the last word, with their abbreviations: `Kirchheim unter Teck` is `Kirchheim/Teck`. */
const CONNECTING_WORDS = new Set(
  'a am an auf b bei beim d dem den der i im in o ob u und unter v vor'.split(' '),
);

/**
 * Abbreviated words, umlauts written out. The first group is every one that occurs in DWD's municipality layer, the
 * second what people write for a river or region that ends a name there.
 */
const ABBREVIATIONS: ReadonlyMap<string, string> = new Map([
  ['bay', 'bayern'],
  ['erzgeb', 'erzgebirge'],
  ['forstgutsbez', 'forstgutsbezirk'],
  ['hl', 'heiligen'],
  ['nb', 'niederbayern'],
  ['ob', 'oberbayern'],
  ['odw', 'odenwald'],
  ['ofr', 'oberfranken'],
  ['ol', 'oberlausitz'],
  ['oldb', 'oldenburg'],
  ['opf', 'oberpfalz'],
  ['r', 'rechts'],
  ['rhld', 'rheinland'],
  ['sa', 'sachsen'],
  ['saechs', 'saechsische'],
  ['schw', 'schwaben'],
  ['thuer', 'thueringen'],
  ['ufr', 'unterfranken'],
  ['vogtl', 'vogtland'],
  ['westf', 'westfalen'],

  ['allg', 'allgaeu'],
  ['br', 'breisgau'],
  ['h', 'hoehe'],
  ['hess', 'hessen'],
  ['holst', 'holstein'],
  ['m', 'main'],
  ['n', 'neckar'],
  ['ndb', 'niederbayern'],
  ['o', 'oder'],
  ['obb', 'oberbayern'],
  ['pf', 'pfalz'],
  ['rh', 'rhein'],
  ['s', 'saale'],
  ['t', 'tauber'],
  ['ts', 'taunus'],
  ['weinstr', 'weinstrasse'],
  ['wuertt', 'wuerttemberg'],
  ['ww', 'westerwald'],
]);

/** Abbreviations that mean something else beside a certain word: `Sächs. Schw.`, `Thür. Wald`, `O.L.`. */
function expandPair(word: string, next: string | undefined): readonly [string, string] | undefined {
  if (word === 'saechs' && next === 'schw') return ['saechsische', 'schweiz'];
  if (word === 'thuer' && next === 'wald') return ['thueringer', 'wald'];
  return;
}

/** The words written behind a name in alphabetical lists: `Muskau, Bad`. */
const WORDS_PUT_LAST = new Set(['bad', 'sankt', 'st', 'st.']);

/**
 * Steps 1 to 3: one form for accents, spaces, dashes and quotes, and `Muskau, Bad` as `Bad Muskau`. Case, commas and
 * brackets stay, for the reader of qualifiers.
 */
export function cleanName(text: string): string {
  const clean = text
    .replace(/[`´]/g, '')
    .normalize('NFKC')
    .replace(/\p{Cf}/gu, '')
    .replace(/\p{Dash}/gu, '-')
    .replace(/\p{Quotation_Mark}/gu, '')
    .trim();
  const [name = '', last, ...rest] = clean.split(',');
  const isPutLast = last !== undefined && WORDS_PUT_LAST.has(last.trim().toLowerCase());
  return isPutLast ? [`${last.trim()} ${name.trim()}`, ...rest].join(',') : clean;
}

/** Whether umlauts become `ae oe ue` or, as many keyboards make people write them, the bare vowel. */
type Umlauts = 'bare' | 'written_out';

function toWords(text: string, umlauts: Umlauts): string[] {
  const lower = cleanName(text).toLowerCase().replaceAll('ß', 'ss');
  const spelled =
    umlauts === 'bare'
      ? lower
      : lower.replaceAll('ä', 'ae').replaceAll('ö', 'oe').replaceAll('ü', 'ue');
  const plain = spelled.normalize('NFD').replace(/\p{M}/gu, '');
  return plain.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Whether a text is a whole name, whose first word always counts, or may begin further on: `im Breisgau`. */
type Extent = 'part' | 'whole';

function toKey(text: string, umlauts: Umlauts, extent: Extent): string {
  const words = toWords(text, umlauts);
  const key: string[] = [];
  for (let at = 0; at < words.length; at++) {
    const word = words[at] as string;
    const next = words[at + 1];
    const isFirst = at === 0 && extent === 'whole';
    const pair = isFirst ? undefined : expandPair(word, next);
    if (word === 'st') {
      key.push('sankt');
    } else if (isFirst) {
      key.push(word);
    } else if (pair) {
      key.push(...pair);
      at++;
    } else if (word === 'o' && next === 'l') {
      key.push('oberlausitz');
      at++;
    } else if (next === undefined || !CONNECTING_WORDS.has(word)) {
      key.push(ABBREVIATIONS.get(word) ?? word);
    }
  }
  return key.join(' ');
}

/** Steps 1 to 7. Two names are the same when their keys are equal. Empty for text without a letter or digit. */
export const placeKey = (text: string, extent: Extent = 'whole'): string =>
  toKey(text, 'written_out', extent);

/** As {@link placeKey}, with `ü` as `u`. Look a `placeKey` up among these: whoever typed an umlaut meant one. */
export const bareVowelKey = (text: string, extent: Extent = 'whole'): string =>
  toKey(text, 'bare', extent);

/** Both keys of a name, for a table that either spelling must find. They are equal for a name without umlauts. */
export const bothKeys = (name: string): string[] => [placeKey(name), bareVowelKey(name)];

/** Where the part of a name begins that only tells it apart: ` am Main`, ` a.d. Ilm`, `/Saar`, ` (Oldb)`. */
const DISTINGUISHING_PART =
  /[/(]| (?:am|an|auf|bei|beim|im|in|ob|unter|vor|[abiouv]\.)(?: |[a-z]\.)/;

/** `Freiburg` for `Freiburg im Breisgau`; `undefined` for a name without such a part. */
export function shortName(name: string): string | undefined {
  const clean = cleanName(name);
  const start = clean.search(DISTINGUISHING_PART);
  return start > 0 ? clean.slice(0, start).trim() : undefined;
}
