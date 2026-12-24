/**
 * @fileoverview The form in which place names are compared: the seven steps of "Normalising a name" one by one, the
 * abbreviations DWD's municipality layer uses and those people add, and the short name inside a long one.
 * @module tests/services/places/normalize-name.test
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { bareVowelKey, cleanName, placeKey, shortName } from '@/services/places/normalize-name.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';

const DIAERESIS = '\u0308';
const SOFT_HYPHEN = '\u00AD';

/** Every name in the older of DWD's two layers, 2019. */
const municipalityNames = (): string[] => {
  const text = readFileSync(new URL('../../../data/municipalities.csv', import.meta.url), 'utf8');
  return Array.from(readDelimited(text, ',', ['GEN']), ({ GEN }) => GEN);
};

describe('one key for every way to write a name', () => {
  it.each([
    // Step 1: compatibility forms and invisible characters.
    ['a combining diaeresis', `Mu${DIAERESIS}nchen`, 'München'],
    ['a no-break space', 'Bad\u00A0Tölz', 'Bad Tölz'],
    ['a narrow no-break space', 'Bad\u202FTölz', 'Bad Tölz'],
    ['a soft hyphen', `Garmisch-Parten${SOFT_HYPHEN}kirchen`, 'Garmisch-Partenkirchen'],
    ['a zero-width space', 'Frei\u200Bburg', 'Freiburg'],
    ['a byte order mark', '\uFEFFKiel', 'Kiel'],
    ['a ligature', 'O\uFB00enbach am Main', 'Offenbach am Main'],
    ['full-width letters', 'Ｋｉｅｌ', 'Kiel'],
    // Step 2: dashes and quotes.
    ['a hyphen of its own', 'Köln\u2010Porz', 'Köln-Porz'],
    ['a no-break hyphen', 'Köln\u2011Porz', 'Köln-Porz'],
    ['a figure dash', 'Köln\u2012Porz', 'Köln-Porz'],
    ['an en dash', 'Köln–Porz', 'Köln-Porz'],
    ['an em dash', 'Köln—Porz', 'Köln-Porz'],
    ['a horizontal bar', 'Köln\u2015Porz', 'Köln-Porz'],
    ['a minus sign', 'Köln\u2212Porz', 'Köln-Porz'],
    ['German quotes', '„Bad Tölz“', 'Bad Tölz'],
    ['English quotes', '“Bad Tölz”', 'Bad Tölz'],
    ['straight quotes', '"Bad Tölz"', 'Bad Tölz'],
    ['angle quotes', '»Bad Tölz«', 'Bad Tölz'],
    ['single quotes', "'Bad Tölz'", 'Bad Tölz'],
    ['a curly apostrophe', 'Fürstl. Löwenstein’scher Park', "Fürstl. Löwenstein'scher Park"],
    ['a backtick', 'Fürstl. Löwenstein`scher Park', "Fürstl. Löwenstein'scher Park"],
    ['an acute accent for an apostrophe', 'Löwenstein´scher Park', "Löwenstein'scher Park"],
    ['no apostrophe', 'Löwensteinscher Park', "Löwenstein'scher Park"],
    // Step 3: the word that lists put last.
    ['Bad put last', 'Muskau, Bad', 'Bad Muskau'],
    ['Bad put last in capitals', 'NAUHEIM, BAD', 'Bad Nauheim'],
    ['Sankt put last', 'Augustin, Sankt', 'Sankt Augustin'],
    ['St. put last', 'Ingbert, St.', 'St. Ingbert'],
    ['St put last', 'Wendel, St', 'St. Wendel'],
    // Step 4: case, umlauts and accents.
    ['capitals', 'MÜNCHEN', 'München'],
    ['small letters', 'garmisch-partenkirchen', 'Garmisch-Partenkirchen'],
    ['ue for ü', 'Muenchen', 'München'],
    ['ae for ä', 'Schwaebisch Gmuend', 'Schwäbisch Gmünd'],
    ['oe for ö', 'Koeln', 'Köln'],
    ['ss for ß', 'Gross-Gerau', 'Groß-Gerau'],
    ['a capital ß', 'GROẞ-GERAU', 'Groß-Gerau'],
    ['another accent', 'Bérlin', 'Berlin'],
    // Step 5: Sankt.
    ['St.', 'St. Goar', 'Sankt Goar'],
    ['St without a point', 'St Goar', 'Sankt Goar'],
    ['ST. in capitals', 'ST. GOARSHAUSEN', 'Sankt Goarshausen'],
    ['St. after the city', 'Hamburg-St. Pauli', 'Hamburg-Sankt Pauli'],
    ['St. without a space', 'St.Goar', 'Sankt Goar'],
    // Step 6: punctuation and spaces.
    ['spaces around a hyphen', 'Köln - Porz', 'Köln-Porz'],
    ['a space for a hyphen', 'Garmisch Partenkirchen', 'Garmisch-Partenkirchen'],
    ['two spaces', 'Bad  Tölz', 'Bad Tölz'],
    ['a tab and a line break around it', '\tBad Tölz\n', 'Bad Tölz'],
    ['a full stop behind it', 'Kiel.', 'Kiel'],
    // Step 7: connecting words.
    ['a slash', 'Frankfurt/Oder', 'Frankfurt an der Oder'],
    ['brackets', 'Frankfurt (Oder)', 'Frankfurt an der Oder'],
    ['the river alone', 'Frankfurt Main', 'Frankfurt am Main'],
    ['v.d. for vor der', 'Bad Homburg v.d. Höhe', 'Bad Homburg vor der Höhe'],
    ['i. for im', 'Aschau i. Chiemgau', 'Aschau im Chiemgau'],
    ['b. for bei', 'Altdorf b. Nürnberg', 'Altdorf bei Nürnberg'],
    ['a.d. for an der', 'Neustadt a.d. Aisch', 'Neustadt an der Aisch'],
    ['ob', 'Rothenburg/Tauber', 'Rothenburg ob der Tauber'],
    ['auf', 'Wyk/Föhr', 'Wyk auf Föhr'],
    ['auf den', 'Neuhausen/Fildern', 'Neuhausen auf den Fildern'],
    ['u. for und', 'Omerz u. Roter Berg', 'Omerz und Roter Berg'],
    ['unter', 'Kirchheim/Teck', 'Kirchheim unter Teck'],
  ])('reads %s', (_, written, plain) => {
    expect(placeKey(written)).toBe(placeKey(plain));
  });

  /** Every abbreviation in `GEN` of `dwd:VG250_Gemeinden`, each with a town that has it. */
  it.each([
    ['Weißenburg i. Bay.', 'Weißenburg in Bayern'],
    ['Breitenbrunn/Erzgeb.', 'Breitenbrunn/Erzgebirge'],
    ['Sachsenwald (Forstgutsbez.)', 'Sachsenwald (Forstgutsbezirk)'],
    ['Neukirchen b. Hl. Blut', 'Neukirchen beim Heiligen Blut'],
    ['Neufahrn i. NB', 'Neufahrn in Niederbayern'],
    ['Weilheim i. OB', 'Weilheim in Oberbayern'],
    ['Höchst i. Odw.', 'Höchst im Odenwald'],
    ['Michelau i. OFr.', 'Michelau in Oberfranken'],
    ['Großpostwitz/O.L.', 'Großpostwitz/Oberlausitz'],
    ['Hude (Oldb)', 'Hude (Oldenburg)'],
    ['Weiden i.d. OPf.', 'Weiden in der Oberpfalz'],
    ['Steinacher Forst r.d. Saale', 'Steinacher Forst rechts der Saale'],
    ['Leichlingen (Rhld.)', 'Leichlingen (Rheinland)'],
    ['Frankenberg/Sa.', 'Frankenberg/Sachsen'],
    ['Königstein/Sächs. Schw.', 'Königstein/Sächsische Schweiz'],
    ['Kirchheim i. Schw.', 'Kirchheim in Schwaben'],
    ['Brünn/Thür.', 'Brünn/Thüringen'],
    ['Tambach-Dietharz/Thür. Wald', 'Tambach-Dietharz/Thüringer Wald'],
    ['Hofheim i. UFr.', 'Hofheim in Unterfranken'],
    ['Auerbach/Vogtl.', 'Auerbach/Vogtland'],
    ['Gronau (Westf.)', 'Gronau (Westfalen)'],
  ])('spells out DWD’s %s', (written, plain) => {
    expect(placeKey(written)).toBe(placeKey(plain));
  });

  it.each([
    ['Weiden i.d.OPf.', 'Weiden in der Oberpfalz'],
    ['Weiden i. d. Opf.', 'Weiden in der Oberpfalz'],
    ['Boxberg OL', 'Boxberg/O.L.'],
    ['Freiburg i. Br.', 'Freiburg im Breisgau'],
    ['Freiburg i.Br.', 'Freiburg im Breisgau'],
    ['Frankfurt a.M.', 'Frankfurt am Main'],
    ['Frankfurt/M.', 'Frankfurt am Main'],
    ['Frankfurt a.d.O.', 'Frankfurt (Oder)'],
    ['Esslingen a.N.', 'Esslingen am Neckar'],
    ['Ludwigshafen a. Rh.', 'Ludwigshafen am Rhein'],
    ['Halle/S.', 'Halle (Saale)'],
    ['Halle a.d.S.', 'Halle (Saale)'],
    ['Wangen i. Allg.', 'Wangen im Allgäu'],
    ['Königstein i. Ts.', 'Königstein im Taunus'],
    ['Landau i.d. Pf.', 'Landau in der Pfalz'],
    ['Neustadt a.d. Weinstr.', 'Neustadt an der Weinstraße'],
    ['Neustadt i. Holst.', 'Neustadt in Holstein'],
    ['Friedberg/Hess.', 'Friedberg (Hessen)'],
    ['Freudenberg (Westf)', 'Freudenberg (Westfalen)'],
  ])('spells out %s, which people write', (written, plain) => {
    expect(placeKey(written)).toBe(placeKey(plain));
  });

  it.each([
    ['Weiden i.d. OPf.', 'weiden oberpfalz'],
    ['„Köln – Porz“', 'koeln porz'],
    ['Großpostwitz/O.L.', 'grosspostwitz oberlausitz'],
    ['St. Georgen im Schwarzwald', 'sankt georgen schwarzwald'],
    ['Muskau, Bad', 'bad muskau'],
    ['Kreis 7', 'kreis 7'],
  ])('writes %s as "%s"', (name, key) => {
    expect(placeKey(name)).toBe(key);
  });

  it.each(['', '   ', '-', '„“', '(...)', '\u200B'])('gives no key for %j', (text) => {
    expect(placeKey(text)).toBe('');
    expect(bareVowelKey(text)).toBe('');
  });
});

describe('names that stay apart', () => {
  it.each([
    ['a first word that is an abbreviation elsewhere', 'Thür', 'Thüringen'],
    ['a first word that connects elsewhere', 'Am Mellensee', 'Mellensee'],
    ['two first words that connect elsewhere', 'An der Schmücke', 'Schmücke'],
    ['a last letter that connects elsewhere', 'Wakendorf I', 'Wakendorf'],
    ['numbered villages', 'Wakendorf I', 'Wakendorf II'],
    ['a vowel with and without its umlaut', 'Fürth', 'Furth'],
    ['towns told apart by a river', 'Frankfurt am Main', 'Frankfurt (Oder)'],
    ['a town and the resort of the name', 'Nauheim', 'Bad Nauheim'],
    ['a comma before a state', 'Nauheim, Hessen', 'Bad Nauheim, Hessen'],
  ])('keeps %s', (_, one, other) => {
    expect(placeKey(one)).not.toBe(placeKey(other));
  });

  it('gives two names of the municipality layer one key only for Sankt Johann', () => {
    const byKey = Map.groupBy(new Set(municipalityNames()), (name) => placeKey(name));
    const shared = [...byKey.values()].filter((names) => names.length > 1);
    expect(shared.map((names) => names.toSorted())).toEqual([['Sankt Johann', 'St. Johann']]);
  });
});

describe('bareVowelKey', () => {
  it.each([
    ['München', 'Munchen'],
    ['Düsseldorf', 'Dusseldorf'],
    ['Schwäbisch Gmünd', 'Schwabisch Gmund'],
    ['Köln', 'Koln'],
    [`Lu${DIAERESIS}beck`, 'Lubeck'],
    ['Gößweinstein', 'Gossweinstein'],
  ])('has %s where someone typed %s', (name, typed) => {
    expect(bareVowelKey(name)).toBe(placeKey(typed));
  });

  it('keeps an umlaut that was written out', () => {
    expect(bareVowelKey('Muenchen')).toBe('muenchen');
    expect(bareVowelKey('München')).toBe('munchen');
  });
});

describe('cleanName', () => {
  it.each([
    ['keeps case, brackets and a state behind a comma', ' Halle (Saale), DE ', 'Halle (Saale), DE'],
    ['puts Bad in front of the name alone', 'Nauheim, Bad, Hessen', 'Bad Nauheim, Hessen'],
    ['leaves a district in Baden alone', 'Sulzburg, Badenweiler', 'Sulzburg, Badenweiler'],
    ['joins a vowel and its accent', `Mu${DIAERESIS}nster`, 'Münster'],
  ])('%s', (_, text, clean) => {
    expect(cleanName(text)).toBe(clean);
  });
});

describe('shortName', () => {
  it.each([
    ['Frankfurt am Main', 'Frankfurt'],
    ['Neustadt an der Weinstraße', 'Neustadt'],
    ['Bergen auf Rügen', 'Bergen'],
    ['Ilbesheim bei Landau in der Pfalz', 'Ilbesheim'],
    ['Freiburg im Breisgau', 'Freiburg'],
    ['Neustadt in Holstein', 'Neustadt'],
    ['Rothenburg ob der Tauber', 'Rothenburg'],
    ['Bermersheim vor der Höhe', 'Bermersheim'],
    ['Kirchheim unter Teck', 'Kirchheim'],
    ['Aschau a. Inn', 'Aschau'],
    ['Landau a.d. Isar', 'Landau'],
    ['Kirchheim b. München', 'Kirchheim'],
    ['Weiden i.d. OPf.', 'Weiden'],
    ['Bad Homburg v.d. Höhe', 'Bad Homburg'],
    ['Frankfurt (Oder)', 'Frankfurt'],
    ['Auerbach/Vogtl.', 'Auerbach'],
    ['Oldenburg (Oldb)', 'Oldenburg'],
    ['St. Georgen im Schwarzwald', 'St. Georgen'],
    ['Berg b. Neumarkt i.d. OPf.', 'Berg'],
  ])('takes %s for %s', (name, short) => {
    expect(shortName(name)).toBe(short);
  });

  it.each([
    'Hamburg',
    'Garmisch-Partenkirchen',
    'Bad Tölz',
    'Am Mellensee',
    'An der Schmücke',
    'Amberg',
    'Markt Indersdorf',
    'Baden-Baden',
    'Wakendorf I',
  ])('finds none in %s', (name) => {
    expect(shortName(name)).toBeUndefined();
  });
});

describe('the cost of reading a name', () => {
  it.each<[string, (size: number) => string]>([
    ['text 1', (size) => ','.repeat(size)],
    ['text 2', (size) => `${' '.repeat(size)}x`],
    ['text 3', (size) => `x${' '.repeat(size)}x`],
    ['text 4', (size) => 'a.d. '.repeat(size / 5)],
    ['text 5', (size) => 'O.L. '.repeat(size / 5)],
    ['text 6', (size) => '('.repeat(size)],
    ['text 7', (size) => DIAERESIS.repeat(size)],
    ['text 8', (size) => '„'.repeat(size)],
  ])('grows in step with the length of %s', (_, build) => {
    const read = (text: string) => {
      placeKey(text);
      bareVowelKey(text);
      shortName(text);
    };
    expect(cpuGrowth(read, build)).toBeLessThan(IN_STEP);
  });
});
