/**
 * @fileoverview The form in which two spellings of a fixed term are compared.
 * @module tests/services/text/spelling-key.test
 */

import { describe, expect, it } from 'vitest';
import { spellingKey } from '@/services/text/spelling-key.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';

describe('spellingKey', () => {
  it.each([
    ['composed', 'H\u00f6chsttemperatur'],
    ['decomposed', 'Ho\u0308chsttemperatur'],
    ['written out', 'Hoechsttemperatur'],
    ['in capitals', 'H\u00d6CHSTTEMPERATUR'],
    ['in decomposed capitals', 'HO\u0308CHSTTEMPERATUR'],
    ['written out in capitals', 'HOECHSTTEMPERATUR'],
    ['with a soft hyphen', 'H\u00f6chst\u00adtemperatur'],
    ['with a zero-width space', 'H\u00f6chst\u200btemperatur'],
    ['in full-width letters', 'Ｈoechsttemperatur'],
  ])('reads an umlaut %s as the same term', (_, text) => {
    expect(spellingKey(text)).toBe('hoechsttemperatur');
  });

  it.each([
    'max temperature',
    'max_temperature',
    'max-temperature',
    'Max. Temperature',
    'MAX_TEMPERATURE',
    'maxTemperature',
    ' max  temperature ',
    'max\u2013temperature',
    'max\u2011temperature',
    'max\u00a0temperature',
    '\u201cmax temperature\u201d',
    "'max temperature'",
  ])('reads %j whatever its separators and case', (text) => {
    expect(spellingKey(text)).toBe('maxtemperature');
  });

  it.each([
    ['Süden', 'sueden'],
    ['Größe', 'groesse'],
    ['GRÖẞE', 'groesse'],
    ['GRÖSSE', 'groesse'],
    ['Ländereck', 'laendereck'],
    ['Café', 'cafe'],
    ['T2M_X', 't2mx'],
    ['Erdbodentemperatur in 5 cm Tiefe', 'erdbodentemperaturin5cmtiefe'],
  ])('writes %s as %s', (text, key) => {
    expect(spellingKey(text)).toBe(key);
  });

  it('keeps terms apart that differ in a letter or digit', () => {
    const terms = ['TE5CM', 'TE50CM', 'T5CM_N', 'Bayern', 'Bayer', 'Sachsen', 'Sachsen-Anhalt'];
    expect(new Set(terms.map(spellingKey)).size).toBe(terms.length);
  });

  it.each(['', '   ', '-', '\u2014', '…', '\u200b', '😀'])(
    'gives %j, which has no letter or digit, an empty key',
    (text) => {
      expect(spellingKey(text)).toBe('');
    },
  );

  it.each<[string, (size: number) => string]>([
    ['text 1', (size) => 'a'.repeat(size)],
    ['text 2', (size) => 'ü'.repeat(size)],
    ['text 3', (size) => 'u\u0308'.repeat(size / 2)],
    ['text 4', (size) => '-_ '.repeat(size / 3)],
    ['text 5', (size) => `u${'\u0308'.repeat(size)}`],
    ['text 6', (size) => `u${'\u0301\u0323'.repeat(size / 2)}`],
  ])('takes work in step with the length of the text for %s', (_, build) => {
    expect(cpuGrowth(spellingKey, build)).toBeLessThan(IN_STEP);
  });
});
