/**
 * @fileoverview The form in which two spellings of a fixed term are compared, for enum values, elements and states.
 * @module services/text/spelling-key
 */

/** Characters of the longest text that is compared. The longest name of an element or state has under 50. */
const LONGEST_TERM = 200;

/**
 * Letters and digits only, in lower case, with umlauts written out: `Max. Temperature`, `max-temperature` and
 * `MAX_TEMPERATURE` agree, and so do `Höchsttemperatur` and `hoechsttemperatur`. Text without a letter or digit gives an
 * empty key, and so does text of more than 200 characters.
 */
export function spellingKey(text: string): string {
  if (text.length > LONGEST_TERM) return '';
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('ä', 'ae')
    .replaceAll('ö', 'oe')
    .replaceAll('ü', 'ue')
    .replaceAll('ß', 'ss')
    .normalize('NFD')
    .replace(/[^\p{L}\p{N}]/gu, '');
}
