/**
 * @fileoverview The region tables against DWD's own lists: state keys and English names from its CAP profile, the header
 * of its regional averages, its folder of outlook texts, its list of warning cells and its map layer of lakes.
 * @module tests/services/places/regions.test
 */

import { describe, expect, it } from 'vitest';
import {
  COAST_AREAS,
  findState,
  GERMAN_STATES,
  GERMANY,
  isGermany,
  LAKE_AREAS,
  REGIONAL_COLUMNS,
  SEA_AREAS,
  type WaterArea,
} from '@/services/places/regions.js';
import { spellingKey } from '@/services/text/spelling-key.js';

/** CAP DWD Profile, section 3.6.2: the first two digits of the municipality key. Codes as in the list of warning cells. */
const STATES = [
  ['01', 'SH', 'Schleswig-Holstein', 'Schleswig-Holstein'],
  ['02', 'HH', 'Hamburg', 'Hamburg'],
  ['03', 'NI', 'Niedersachsen', 'Lower Saxony'],
  ['04', 'HB', 'Bremen', 'Bremen'],
  ['05', 'NW', 'Nordrhein-Westfalen', 'North Rhine-Westphalia'],
  ['06', 'HE', 'Hessen', 'Hesse'],
  ['07', 'RP', 'Rheinland-Pfalz', 'Rhineland-Palatinate'],
  ['08', 'BW', 'Baden-Württemberg', 'Baden-Württemberg'],
  ['09', 'BY', 'Bayern', 'Bavaria'],
  ['10', 'SL', 'Saarland', 'Saarland'],
  ['11', 'BE', 'Berlin', 'Berlin'],
  ['12', 'BB', 'Brandenburg', 'Brandenburg'],
  ['13', 'MV', 'Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern'],
  ['14', 'SN', 'Sachsen', 'Saxony'],
  ['15', 'ST', 'Sachsen-Anhalt', 'Saxony-Anhalt'],
  ['16', 'TH', 'Thüringen', 'Thuringia'],
] as const;

/** The second line of `regional_averages_tm_year.txt` as served, 2026-12-02. */
const REGIONAL_HEADER =
  'Jahr;Jahr;Brandenburg/Berlin;Brandenburg;Baden-Wuerttemberg;Bayern;Hessen;Mecklenburg-Vorpommern;Niedersachsen;Niedersachsen/Hamburg/Bremen;Nordrhein-Westfalen;Rheinland-Pfalz;Schleswig-Holstein;Saarland;Sachsen;Sachsen-Anhalt;Thueringen/Sachsen-Anhalt;Thueringen;Deutschland;';

/** The regions in `https://opendata.dwd.de/weather/text_forecasts/json/` that have a `VHDL01_{…}_latest.json`. */
const OUTLOOK_REGIONS = [
  'Baden-Wuerttemberg',
  'Berlin',
  'Brandenburg',
  'Bremen',
  'Hamburg',
  'Hessen',
  'Mecklenburg-Vorpommern',
  'Niedersachsen',
  'Nordbayern',
  'Nordrhein-Westfalen',
  'Rheinland-Pfalz',
  'Saarland',
  'Sachsen',
  'Sachsen-Anhalt',
  'Schleswig-Holstein',
  'Suedbayern',
  'Thueringen',
];

/** Rows of DWD's list of warning cells, `WARNCELLID;NAME`. */
const SEAS = `
401000001;Engl. Kanal Westteil
401000002;Engl. Kanal Ostteil
401000003;Südwestliche Nordsee
401000004;Dogger
401000005;Forties
401000006;Viking
401000007;Ijsselmeer
401000008;Deutsche Bucht
401000009;Fischer
401000010;Utsira
401000011;Skagerrak
401000012;Kattegat
401000013;Belte und Sund
401000014;Westliche Ostsee
401000015;Boddengewässer Ost
401000016;Südliche Ostsee
401000017;Südöstliche Ostsee
401000018;Zentrale Ostsee
401000019;Nördliche Ostsee
401000020;Rigaischer Meerbusen`;

const COASTS = `
501000001;Ostfriesische Küste
501000002;Helgoland
501000003;Elbe-/Wesermündung
501000004;Elbe von Hamburg bis Cuxhaven
501000005;Nordfriesische Küste
501000006;Flensburg bis Fehmarn
501000007;Östlich Fehmarn bis Rügen
501000008;Östlich Rügen`;

/** Rows of `dwd:Warngebiete_Binnenseen`, in the order of their cells. */
const LAKES = `
201068000;Ostholsteinische Seen
202006000;Alster
203159000;Northeimer Seenplatte
203258000;Dümmer See
203259000;Steinhuder Meer
203464000;Zwischenahner Meer
208438000;Bodensee - Mitte
208439000;Bodensee - West
208440000;Bodensee - Ost
209901000;Altmühlsee/Brombachsee/Igelsbachsee
209902000;Rothsee
209903000;Forggensee
209904000;Starnberger See
209905000;Ammersee
209906000;Wörthsee
209908000;Walchensee
209909000;Staffel-/Riegsee
209910000;Tegernsee
209911000;Schliersee
209912000;Simssee
209913000;Chiemsee
209914000;Waginger/Tachinger See
213010000;Müritz`;

function rowsOf(list: string): string[] {
  return list.trim().split('\n');
}

function cellsAndNames(areas: readonly WaterArea[]): string[] {
  return areas.map(({ cell, name }) => `${cell};${name}`);
}

function area(cell: string): WaterArea | undefined {
  return [...SEA_AREAS, ...COAST_AREAS, ...LAKE_AREAS].find((row) => row.cell === cell);
}

describe('the federal states', () => {
  it('have the keys, codes and names of DWD', () => {
    const rows = GERMAN_STATES.map(({ code, key, name, nameEn }) => [key, code, name, nameEn]);
    expect(rows.toSorted()).toEqual(STATES);
  });

  it('name each outlook file of DWD once, Bavaria two of them', () => {
    expect(GERMAN_STATES.flatMap(({ outlookRegions }) => outlookRegions).toSorted()).toEqual(
      OUTLOOK_REGIONS,
    );
    expect(findState('Bayern')?.outlookRegions).toEqual(['Nordbayern', 'Suedbayern']);
  });

  it.each([
    ['Berlin', 'Brandenburg/Berlin'],
    ['Hamburg', 'Niedersachsen/Hamburg/Bremen'],
    ['Bremen', 'Niedersachsen/Hamburg/Bremen'],
    ['Brandenburg', 'Brandenburg'],
    ['Niedersachsen', 'Niedersachsen'],
    ['Thüringen', 'Thueringen'],
    ['Sachsen-Anhalt', 'Sachsen-Anhalt'],
    ['Baden-Württemberg', 'Baden-Wuerttemberg'],
  ])('%s is in the regional column %s', (state, column) => {
    expect(findState(state)?.regionalColumn).toBe(column);
  });
});

describe('the columns of the regional files', () => {
  it('have the headers of the file, in its order', () => {
    const headers = REGIONAL_HEADER.split(';').slice(2, -1);
    expect(REGIONAL_COLUMNS.map(({ header }) => header)).toEqual(headers);
    expect(headers).toContain(GERMANY.regionalColumn);
  });

  it('hold the column of every state', () => {
    const headers = REGIONAL_COLUMNS.map(({ header }) => header);
    const missing = GERMAN_STATES.filter(({ regionalColumn }) => !headers.includes(regionalColumn));
    expect(missing).toEqual([]);
  });

  it('are marked where they join several states', () => {
    expect(REGIONAL_COLUMNS.filter(({ combined }) => combined).map(({ name }) => name)).toEqual([
      'Brandenburg/Berlin',
      'Niedersachsen/Hamburg/Bremen',
      'Thüringen/Sachsen-Anhalt',
    ]);
  });

  it('are shown with their umlauts', () => {
    const changed = REGIONAL_COLUMNS.filter(({ header, name }) => header !== name);
    expect(changed.map(({ name }) => name)).toEqual([
      'Baden-Württemberg',
      'Thüringen/Sachsen-Anhalt',
      'Thüringen',
    ]);
  });
});

describe('findState', () => {
  it.each([
    ['BW', 'Baden-Württemberg', 'Baden-Wu\u0308rttemberg', 'Baden-Wuerttemberg', 'BaWü', 'bw'],
    ['BW', 'baden württemberg', 'BADEN_WÜRTTEMBERG', 'Baden\u2013Württemberg', 'Baden-Wurttemberg'],
    ['BY', 'Bayern', 'Bavaria', 'BY', 'by', 'DE-BY', 'de-by', '\u201cBayern\u201d'],
    ['BY', 'Land Bayern', 'Bundesland Bayern', 'Freistaat Bayern', 'Free State of Bavaria'],
    ['BE', 'Berlin', 'BE', 'Land Berlin'],
    ['BB', 'Brandenburg', 'BB', 'Land Brandenburg'],
    ['HB', 'Bremen', 'HB', 'Land Bremen', 'Freie Hansestadt Bremen'],
    ['HH', 'Hamburg', 'HH', 'Freie und Hansestadt Hamburg'],
    ['HE', 'Hessen', 'Hesse', 'he'],
    ['MV', 'mecklenburg vorpommern', 'Mecklenburg-Western Pomerania', 'Meck-Pomm', 'MV'],
    ['NI', 'Niedersachsen', 'Lower Saxony', 'lower-saxony', 'NI', 'NDS'],
    ['NW', 'Nordrhein-Westfalen', 'North Rhine-Westphalia', 'north rhine westphalia', 'nrw'],
    ['RP', 'Rheinland-Pfalz', 'Rhineland-Palatinate', 'rheinland pfalz', 'RLP'],
    ['SH', 'Schleswig-Holstein', 'schleswig_holstein', 'SH'],
    ['SL', 'Saarland', 'SL', 'Land Saarland'],
    ['SN', 'Sachsen', 'Saxony', 'SN', 'Freistaat Sachsen'],
    ['ST', 'Sachsen-Anhalt', 'Saxony-Anhalt', 'sachsen anhalt', 'LSA'],
    ['TH', 'Thüringen', 'Thu\u0308ringen', 'Thueringen', 'THÜRINGEN', 'Thuringia', 'Thuringen'],
  ])('finds %s by what people type, such as %s', (code, ...spellings) => {
    const found = spellings.map((spelling) => [spelling, findState(spelling)?.code]);
    expect(found).toEqual(spellings.map((spelling) => [spelling, code]));
  });

  it.each(['', ' ', '-', 'Germany', 'DE', 'B', 'Franken', 'Freiburg', 'constructor', '__proto__'])(
    'finds nothing for %j',
    (text) => {
      expect(findState(text)).toBeUndefined();
    },
  );

  it('has no name or code that means two states, or a state and Germany', () => {
    const keys = [
      ...GERMAN_STATES.flatMap(({ code, name, nameEn, spellings }) => [
        ...new Set([code, `DE-${code}`, name, nameEn, ...spellings].map(spellingKey)),
      ]),
      ...['Germany', 'Deutschland', 'DE'].map(spellingKey),
    ];
    expect(keys.filter((key, index) => keys.indexOf(key) !== index)).toEqual([]);
  });
});

describe('isGermany', () => {
  it.each(['Germany', 'germany', 'Deutschland', 'DEUTSCHLAND', 'DE', 'de', ' Germany '])(
    'is true for %j',
    (text) => {
      expect(isGermany(text)).toBe(true);
    },
  );

  it.each(['', 'German', 'DE-BY', 'Bayern', 'Deutsche Bucht'])('is false for %j', (text) => {
    expect(isGermany(text)).toBe(false);
  });
});

describe('the sea, coast and lake areas', () => {
  it('has the 20 sea areas of DWD, with its abbreviation written out', () => {
    const rows = rowsOf(SEAS).map((row) => row.replace('Engl.', 'Englischer'));
    expect(cellsAndNames(SEA_AREAS)).toEqual(rows);
    expect(SEA_AREAS.filter(({ kind, state }) => kind !== 'sea' || state)).toEqual([]);
  });

  it('has the 8 coast areas of DWD', () => {
    expect(cellsAndNames(COAST_AREAS)).toEqual(rowsOf(COASTS));
    expect(COAST_AREAS.filter(({ kind, state }) => kind !== 'coast' || state)).toEqual([]);
  });

  it('has the 23 lake areas of DWD', () => {
    expect(cellsAndNames(LAKE_AREAS)).toEqual(rowsOf(LAKES));
    expect(LAKE_AREAS.filter(({ kind }) => kind !== 'lake')).toEqual([]);
  });

  it('gives each lake the state whose key is in its cell number, after the first digit', () => {
    const codes = new Map<string, string>(STATES.map(([key, code]) => [key, code]));
    const expected = rowsOf(LAKES).map((row) => [row.slice(0, 9), codes.get(row.slice(1, 3))]);
    expect(LAKE_AREAS.map(({ cell, state }) => [cell, state])).toEqual(expected);
  });

  it.each([
    // The nine sea areas that the bulletin FQEN70 names.
    ['401000003', 'Southwestern North Sea'],
    ['401000008', 'German Bight'],
    ['401000009', 'Fischer'],
    ['401000011', 'Skagerrak'],
    ['401000012', 'Kattegat'],
    ['401000013', 'Belts and Sound'],
    ['401000014', 'Western Baltic'],
    ['401000016', 'Southern Baltic'],
    ['401000017', 'Southeastern Baltic'],
    // The coast areas as FQEN71 names them.
    ['501000001', 'East Frisian coast'],
    ['501000002', 'Helgoland'],
    ['501000003', 'Elbe estuary'],
    ['501000004', 'Elbe from Hamburg to Cuxhaven'],
    ['501000005', 'North Frisian coast'],
    ['501000006', 'Flensburg to Fehmarn'],
    ['501000007', 'East of Fehmarn to Ruegen'],
    ['501000008', 'East of Ruegen'],
    // Names people use for part of an area.
    ['208438000', 'Lake Constance'],
    ['208440000', 'Bodensee'],
    ['209901000', 'Brombachsee'],
    ['209909000', 'Riegsee'],
    ['209914000', 'Tachinger See'],
  ])('knows cell %s as %s', (cell, name) => {
    const row = area(cell);
    const names = [row?.name, row?.nameEn, ...(row?.spellings ?? [])];
    expect(names.map((known) => spellingKey(known ?? ''))).toContain(spellingKey(name));
  });

  it('shares a name between areas only where DWD splits one lake', () => {
    const cellsByKey = new Map<string, Set<string>>();
    for (const { cell, name, nameEn, spellings } of [...SEA_AREAS, ...COAST_AREAS, ...LAKE_AREAS]) {
      for (const key of [name, nameEn, ...spellings].map(spellingKey)) {
        cellsByKey.set(key, (cellsByKey.get(key) ?? new Set()).add(cell));
      }
    }
    const shared = [...cellsByKey].filter(([, cells]) => cells.size > 1);
    expect(shared.map(([key, cells]) => [key, [...cells]])).toEqual([
      ['bodensee', ['208438000', '208439000', '208440000']],
      ['lakeconstance', ['208438000', '208439000', '208440000']],
    ]);
  });
});
