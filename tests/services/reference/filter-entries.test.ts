/**
 * @fileoverview Which rows a filter keeps, on rows written here. The real lists are filtered in
 * `reference-topics.test.ts`.
 * @module tests/services/reference/filter-entries.test
 */

import { describe, expect, it } from 'vitest';
import {
  matchesFilter,
  referenceWords,
  type Searchable,
} from '@/services/reference/filter-entries.js';

const HIGHEST: Searchable = {
  names: ['temperature_max', 'Highest temperature', 'Höchsttemperatur', 'TXK'],
  texts: ['elements', 'Highest air temperature of a day, 2 m above ground.', 'unit', '°C'],
};
const HOT_DAYS: Searchable = {
  names: ['hot_days', 'Hot days', 'Heiße Tage'],
  texts: ['elements', 'Days with a maximum of 30 °C or more.', 'unit', 'days'],
};
const STATE: Searchable = {
  names: ['BW', 'Baden-Württemberg'],
  texts: ['regions', 'Federal state.', 'kind', 'state'],
};
const LIGHT_RAIN: Searchable = {
  names: ['61', 'light rain'],
  texts: ['weather_codes', 'Weather expected in an hour or on a day.', 'table', 'forecast'],
};
const PERSISTENT_RAIN: Searchable = {
  names: ['63', 'persistent rain', 'DAUERREGEN'],
  texts: ['warning_events', 'Weather warning.', 'level', '2', 'hazards', 'rain'],
};
const HUMIDITY: Searchable = {
  names: ['humidity', 'Relative humidity', 'Relative Feuchte'],
  texts: ['elements', 'Share of water vapour in the air.', 'unit', '%'],
};
const SUNSHINE: Searchable = {
  names: ['sunshine', 'Sunshine', 'Sonnenscheindauer'],
  texts: ['elements', 'Time with direct sunshine.', 'unit', 'h'],
};

describe('a row is kept', () => {
  it.each([
    ['as it is shown', 'Höchsttemperatur'],
    ['with a combining mark', 'Ho\u0308chsttemperatur'],
    ['with oe', 'Hoechsttemperatur'],
    ['with the bare vowel', 'Hochsttemperatur'],
    ['in capitals', 'HÖCHSTTEMPERATUR'],
    ['in capitals with a combining mark', 'HO\u0308CHSTTEMPERATUR'],
    ['with a soft hyphen', 'Höchst\u00ADtemperatur'],
    ['with a zero-width space', '\u200BHöchsttemperatur'],
    ['in German quotes', '„Höchsttemperatur“'],
    ['in curly quotes', '\u201CHöchsttemperatur\u201D'],
    ['between spaces and a line break', ' Höchsttemperatur\n'],
    ['by the start of a compound', 'Höchst'],
    ['by the end of a compound', 'temperatur'],
  ])('for a German name %s', (_, filter) => {
    expect(matchesFilter(HIGHEST, filter)).toBe(true);
  });

  it.each([
    ['with ß', 'Heiße Tage'],
    ['with ss', 'Heisse Tage'],
    ['in capitals', 'HEISSE TAGE'],
    ['with a capital ẞ', 'HEIẞE TAGE'],
  ])('for a sharp s %s', (_, filter) => {
    expect(matchesFilter(HOT_DAYS, filter)).toBe(true);
  });

  it.each([
    ['a hyphen', 'Baden-Württemberg'],
    ['a hyphen that does not break', 'Baden\u2011Württemberg'],
    ['an en dash', 'Baden\u2013Württemberg'],
    ['a minus sign', 'Baden\u2212Württemberg'],
    ['a space', 'Baden Württemberg'],
    ['a no-break space', 'Baden\u00A0Württemberg'],
    ['nothing', 'BadenWürttemberg'],
    ['a dash between spaces, and ue', 'Baden \u2013 Wuerttemberg'],
  ])('for a name in two parts with %s between them', (_, filter) => {
    expect(matchesFilter(STATE, filter)).toBe(true);
  });

  it.each([
    ['its code', 'temperature_max'],
    ['its code with a hyphen', 'temperature-max'],
    ['its code as one word', 'temperaturemax'],
    ['a name that is not shown', 'txk'],
    ['the words of a name in another order', 'temperature highest'],
    ['a word of its name and one of its text', 'day highest'],
    ['the plural', 'temperatures'],
    ['its unit', '°C'],
    ['its unit in one character', '℃'],
    ['the name of its topic and its code', 'elements TXK'],
  ])('for %s', (_, filter) => {
    expect(matchesFilter(HIGHEST, filter)).toBe(true);
  });
});

describe('a number', () => {
  it.each([
    ['61', true],
    ['code 61', true],
    ['６１', true],
    ['6', false],
    ['1', false],
    ['code 6', false],
    ['code 612', false],
    ['061', false],
  ])('%j is the whole number of a row, or nothing', (filter, isKept) => {
    expect(matchesFilter(LIGHT_RAIN, filter)).toBe(isKept);
  });
});

describe('a single letter', () => {
  it('is a whole word, such as a unit', () => {
    expect(matchesFilter(SUNSHINE, 'h')).toBe(true);
    expect(matchesFilter(HUMIDITY, 'h')).toBe(false);
  });
});

describe('a word', () => {
  it('of four letters or more may stand inside another', () => {
    expect(matchesFilter(PERSISTENT_RAIN, 'regen')).toBe(true);
    expect(matchesFilter(PERSISTENT_RAIN, 'rain')).toBe(true);
    expect(matchesFilter(LIGHT_RAIN, 'regen')).toBe(false);
  });

  it('of two or three letters only begins one', () => {
    const row: Searchable = { names: ['ice_days'], texts: ['An ice day has frost all day.'] };
    expect(matchesFilter(row, 'ice')).toBe(true);
    expect(matchesFilter({ names: ['notice'], texts: [] }, 'ice')).toBe(false);
    expect(matchesFilter(row, 'fro')).toBe(true);
    expect(matchesFilter(row, 'ost')).toBe(false);
  });

  it.each(['temperature snow', 'Höchsttemperatur 3', 'TXK elephant', 'temperature_min'])(
    'that a row does not have drops it, whatever else %j says',
    (filter) => {
      expect(matchesFilter(HIGHEST, filter)).toBe(false);
    },
  );

  it.each(['__proto__', 'constructor', 'toString', '.*', '\\p{L}', '%', '[a-z]'])(
    '%j has no meaning of its own',
    (filter) => {
      expect(matchesFilter(HIGHEST, filter)).toBe(false);
    },
  );
});

describe('a filter without a letter or digit', () => {
  it('preserves codes, units and umlauts across dash variants', () => {
    expect(referenceWords('01 °C Höchst–Temperatur')).toEqual(['01', 'C', 'Höchst', 'Temperatur']);
  });
  it.each(['', ' ', '-', '???', '„“', '_', '\u00AD', '\u200B', '\u{1F327}'])(
    'keeps no row: %j',
    (filter) => {
      expect(referenceWords(filter)).toEqual([]);
      expect(matchesFilter(HIGHEST, filter)).toBe(false);
      // Nor one whose own name has none, which would be equal to it once both are cut down to nothing.
      expect(matchesFilter({ names: ['-', ''], texts: ['-'] }, filter)).toBe(false);
    },
  );

  // The mark counts as a word, is empty once compared, and every word of a row begins with nothing.
  it.each([
    ['an emoji with the mark that asks for its coloured form', '\u{1F327}\uFE0F'],
    ['a combining mark alone', '\u0308'],
  ])('keeps no row: %s', (_, filter) => {
    expect(matchesFilter(HIGHEST, filter)).toBe(false);
  });
});
