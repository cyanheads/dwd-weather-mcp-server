/**
 * @fileoverview The fixed regions: the 16 federal states with their codes and file names, the columns of DWD's regional
 * averages, and the sea, coast and lake areas with their warning cells.
 *
 * Sources: state keys, codes, water areas and cells come from DWD's list of warning cells. English state names come from
 * DWD's CAP profile, English sea and coast names from its English bulletins FQEN70 and FQEN71. FQEN70 names 9 of the 20
 * sea areas; the English names of the others, and of the lakes, are translations.
 * @module services/places/regions
 */

import { spellingKey } from '@/services/text/spelling-key.js';

export interface GermanState {
  /** Two-letter code, as in ISO 3166-2 after `DE-`. */
  code: StateCode;
  /** First two digits of the official municipality key, `BLID` in the warning-cell layer. */
  key: string;
  name: string;
  nameEn: string;
  /** The part of `VHDL01_{…}_latest.json` that names the state's outlook. DWD writes two for Bavaria. */
  outlookRegions: readonly string[];
  /** Header of the state's column in the regional files. Three states appear only together with a neighbour. */
  regionalColumn: string;
  /** Accepted names beside `name`, `nameEn` and `code`. */
  spellings: readonly string[];
}

export type StateCode =
  | 'BB'
  | 'BE'
  | 'BW'
  | 'BY'
  | 'HB'
  | 'HE'
  | 'HH'
  | 'MV'
  | 'NI'
  | 'NW'
  | 'RP'
  | 'SH'
  | 'SL'
  | 'SN'
  | 'ST'
  | 'TH';

/** In the order of their German names. */
export const GERMAN_STATES: readonly GermanState[] = [
  {
    code: 'BW',
    key: '08',
    name: 'Baden-Württemberg',
    nameEn: 'Baden-Württemberg',
    regionalColumn: 'Baden-Wuerttemberg',
    outlookRegions: ['Baden-Wuerttemberg'],
    spellings: ['Baden-Wurttemberg', 'BaWü'],
  },
  {
    code: 'BY',
    key: '09',
    name: 'Bayern',
    nameEn: 'Bavaria',
    regionalColumn: 'Bayern',
    outlookRegions: ['Nordbayern', 'Suedbayern'],
    spellings: ['Freistaat Bayern', 'Free State of Bavaria', 'BAY'],
  },
  {
    code: 'BE',
    key: '11',
    name: 'Berlin',
    nameEn: 'Berlin',
    regionalColumn: 'Brandenburg/Berlin',
    outlookRegions: ['Berlin'],
    spellings: [],
  },
  {
    code: 'BB',
    key: '12',
    name: 'Brandenburg',
    nameEn: 'Brandenburg',
    regionalColumn: 'Brandenburg',
    outlookRegions: ['Brandenburg'],
    spellings: ['BRB'],
  },
  {
    code: 'HB',
    key: '04',
    name: 'Bremen',
    nameEn: 'Bremen',
    regionalColumn: 'Niedersachsen/Hamburg/Bremen',
    outlookRegions: ['Bremen'],
    spellings: ['Hansestadt Bremen', 'Freie Hansestadt Bremen', 'Free Hanseatic City of Bremen'],
  },
  {
    code: 'HH',
    key: '02',
    name: 'Hamburg',
    nameEn: 'Hamburg',
    regionalColumn: 'Niedersachsen/Hamburg/Bremen',
    outlookRegions: ['Hamburg'],
    spellings: [
      'Hansestadt Hamburg',
      'Freie und Hansestadt Hamburg',
      'Free and Hanseatic City of Hamburg',
    ],
  },
  {
    code: 'HE',
    key: '06',
    name: 'Hessen',
    nameEn: 'Hesse',
    regionalColumn: 'Hessen',
    outlookRegions: ['Hessen'],
    spellings: ['Hessia'],
  },
  {
    code: 'MV',
    key: '13',
    name: 'Mecklenburg-Vorpommern',
    nameEn: 'Mecklenburg-Vorpommern',
    regionalColumn: 'Mecklenburg-Vorpommern',
    outlookRegions: ['Mecklenburg-Vorpommern'],
    spellings: [
      'Mecklenburg-Western Pomerania',
      'Mecklenburg-West Pomerania',
      'Mecklenburg and Western Pomerania',
      'Meck-Pomm',
      'MVP',
    ],
  },
  {
    code: 'NI',
    key: '03',
    name: 'Niedersachsen',
    nameEn: 'Lower Saxony',
    regionalColumn: 'Niedersachsen',
    outlookRegions: ['Niedersachsen'],
    spellings: ['NDS'],
  },
  {
    code: 'NW',
    key: '05',
    name: 'Nordrhein-Westfalen',
    nameEn: 'North Rhine-Westphalia',
    regionalColumn: 'Nordrhein-Westfalen',
    outlookRegions: ['Nordrhein-Westfalen'],
    spellings: ['NRW', 'Northrhine-Westphalia', 'North Rhine-Westfalia'],
  },
  {
    code: 'RP',
    key: '07',
    name: 'Rheinland-Pfalz',
    nameEn: 'Rhineland-Palatinate',
    regionalColumn: 'Rheinland-Pfalz',
    outlookRegions: ['Rheinland-Pfalz'],
    spellings: ['RLP'],
  },
  {
    code: 'SL',
    key: '10',
    name: 'Saarland',
    nameEn: 'Saarland',
    regionalColumn: 'Saarland',
    outlookRegions: ['Saarland'],
    spellings: [],
  },
  {
    code: 'SN',
    key: '14',
    name: 'Sachsen',
    nameEn: 'Saxony',
    regionalColumn: 'Sachsen',
    outlookRegions: ['Sachsen'],
    spellings: ['Freistaat Sachsen', 'Free State of Saxony'],
  },
  {
    code: 'ST',
    key: '15',
    name: 'Sachsen-Anhalt',
    nameEn: 'Saxony-Anhalt',
    regionalColumn: 'Sachsen-Anhalt',
    outlookRegions: ['Sachsen-Anhalt'],
    spellings: ['LSA'],
  },
  {
    code: 'SH',
    key: '01',
    name: 'Schleswig-Holstein',
    nameEn: 'Schleswig-Holstein',
    regionalColumn: 'Schleswig-Holstein',
    outlookRegions: ['Schleswig-Holstein'],
    spellings: [],
  },
  {
    code: 'TH',
    key: '16',
    name: 'Thüringen',
    nameEn: 'Thuringia',
    regionalColumn: 'Thueringen',
    outlookRegions: ['Thueringen'],
    spellings: ['Thuringen', 'Freistaat Thüringen', 'Free State of Thuringia'],
  },
];

const statesBySpelling = new Map(
  GERMAN_STATES.flatMap((state) => {
    const names = [state.name, state.nameEn, ...state.spellings];
    return [
      state.code,
      `DE-${state.code}`,
      ...names,
      ...names.map((name) => `Land ${name}`),
      ...names.map((name) => `Bundesland ${name}`),
      ...names.map((name) => `State of ${name}`),
    ].map((spelling): [string, GermanState] => [spellingKey(spelling), state]);
  }),
);

/** The state that an official key belongs to: the key of a district or municipality begins with that of its state. */
export const stateOfKey = (key: string): GermanState | undefined =>
  GERMAN_STATES.find((state) => key.startsWith(state.key));

/**
 * The state a name or code stands for: `Bayern`, `Bavaria`, `BY`, `DE-BY`, `Land Bayern` and `Bavaria, Germany` give
 * Bavaria.
 */
export function findState(text: string): GermanState | undefined {
  const [name = '', country, ...rest] = text.split(',');
  const isPlain = country !== undefined && rest.length === 0 && isGermany(country);
  return statesBySpelling.get(spellingKey(isPlain ? name : text));
}

/** Germany as a whole, where a tool accepts it. */
export const GERMANY = {
  name: 'Deutschland',
  nameEn: 'Germany',
  regionalColumn: 'Deutschland',
} as const;

const GERMANY_KEYS = new Set(
  [
    GERMANY.name,
    GERMANY.nameEn,
    'DE',
    'Bundesrepublik',
    'Bundesrepublik Deutschland',
    'BRD',
    'Federal Republic of Germany',
  ].map(spellingKey),
);

/** True for `Germany`, `Deutschland`, `DE` and the names of the federal republic. */
export function isGermany(text: string): boolean {
  return GERMANY_KEYS.has(spellingKey(text));
}

/** A column of `regional_averages_*.txt`. */
export interface RegionalColumn {
  /** True for a column that joins several states and so overlaps the columns of single states. */
  combined: boolean;
  /** The header as DWD writes it. */
  header: string;
  /** The header with its umlauts, as shown in results. */
  name: string;
}

/** The columns in file order, after the two that hold the year and the period. */
export const REGIONAL_COLUMNS: readonly RegionalColumn[] = [
  { header: 'Brandenburg/Berlin', name: 'Brandenburg/Berlin', combined: true },
  { header: 'Brandenburg', name: 'Brandenburg', combined: false },
  { header: 'Baden-Wuerttemberg', name: 'Baden-Württemberg', combined: false },
  { header: 'Bayern', name: 'Bayern', combined: false },
  { header: 'Hessen', name: 'Hessen', combined: false },
  { header: 'Mecklenburg-Vorpommern', name: 'Mecklenburg-Vorpommern', combined: false },
  { header: 'Niedersachsen', name: 'Niedersachsen', combined: false },
  { header: 'Niedersachsen/Hamburg/Bremen', name: 'Niedersachsen/Hamburg/Bremen', combined: true },
  { header: 'Nordrhein-Westfalen', name: 'Nordrhein-Westfalen', combined: false },
  { header: 'Rheinland-Pfalz', name: 'Rheinland-Pfalz', combined: false },
  { header: 'Schleswig-Holstein', name: 'Schleswig-Holstein', combined: false },
  { header: 'Saarland', name: 'Saarland', combined: false },
  { header: 'Sachsen', name: 'Sachsen', combined: false },
  { header: 'Sachsen-Anhalt', name: 'Sachsen-Anhalt', combined: false },
  { header: 'Thueringen/Sachsen-Anhalt', name: 'Thüringen/Sachsen-Anhalt', combined: true },
  { header: 'Thueringen', name: 'Thüringen', combined: false },
  { header: 'Deutschland', name: 'Deutschland', combined: false },
];

/** A stretch of water with a warning cell of its own. */
export interface WaterArea {
  /** DWD's number of the warning cell. */
  cell: string;
  kind: 'coast' | 'lake' | 'sea';
  /** DWD's name, abbreviations written out. */
  name: string;
  nameEn: string;
  /** Other names. One that several areas share, such as `Bodensee`, means all of them together. */
  spellings: readonly string[];
  /** The state DWD assigns a lake to. Absent for coasts and seas. */
  state?: StateCode;
}

export const SEA_AREAS: readonly WaterArea[] = [
  {
    cell: '401000001',
    kind: 'sea',
    name: 'Englischer Kanal Westteil',
    nameEn: 'English Channel West',
    spellings: ['Engl. Kanal Westteil', 'Western English Channel'],
  },
  {
    cell: '401000002',
    kind: 'sea',
    name: 'Englischer Kanal Ostteil',
    nameEn: 'English Channel East',
    spellings: ['Engl. Kanal Ostteil', 'Eastern English Channel'],
  },
  {
    cell: '401000003',
    kind: 'sea',
    name: 'Südwestliche Nordsee',
    nameEn: 'Southwestern North Sea',
    spellings: ['Southwest North Sea'],
  },
  { cell: '401000004', kind: 'sea', name: 'Dogger', nameEn: 'Dogger', spellings: ['Dogger Bank'] },
  { cell: '401000005', kind: 'sea', name: 'Forties', nameEn: 'Forties', spellings: [] },
  { cell: '401000006', kind: 'sea', name: 'Viking', nameEn: 'Viking', spellings: [] },
  { cell: '401000007', kind: 'sea', name: 'Ijsselmeer', nameEn: 'IJsselmeer', spellings: [] },
  {
    cell: '401000008',
    kind: 'sea',
    name: 'Deutsche Bucht',
    nameEn: 'German Bight',
    spellings: [],
  },
  { cell: '401000009', kind: 'sea', name: 'Fischer', nameEn: 'Fischer', spellings: ['Fisher'] },
  { cell: '401000010', kind: 'sea', name: 'Utsira', nameEn: 'Utsira', spellings: [] },
  { cell: '401000011', kind: 'sea', name: 'Skagerrak', nameEn: 'Skagerrak', spellings: [] },
  { cell: '401000012', kind: 'sea', name: 'Kattegat', nameEn: 'Kattegat', spellings: [] },
  {
    cell: '401000013',
    kind: 'sea',
    name: 'Belte und Sund',
    nameEn: 'Belts and Sound',
    spellings: [],
  },
  {
    cell: '401000014',
    kind: 'sea',
    name: 'Westliche Ostsee',
    nameEn: 'Western Baltic',
    spellings: ['Western Baltic Sea'],
  },
  {
    cell: '401000015',
    kind: 'sea',
    name: 'Boddengewässer Ost',
    nameEn: 'Bodden Waters East',
    spellings: ['Eastern Bodden Waters'],
  },
  {
    cell: '401000016',
    kind: 'sea',
    name: 'Südliche Ostsee',
    nameEn: 'Southern Baltic',
    spellings: ['Southern Baltic Sea'],
  },
  {
    cell: '401000017',
    kind: 'sea',
    name: 'Südöstliche Ostsee',
    nameEn: 'Southeastern Baltic',
    spellings: ['Southeastern Baltic Sea'],
  },
  {
    cell: '401000018',
    kind: 'sea',
    name: 'Zentrale Ostsee',
    nameEn: 'Central Baltic',
    spellings: ['Central Baltic Sea'],
  },
  {
    cell: '401000019',
    kind: 'sea',
    name: 'Nördliche Ostsee',
    nameEn: 'Northern Baltic',
    spellings: ['Northern Baltic Sea'],
  },
  {
    cell: '401000020',
    kind: 'sea',
    name: 'Rigaischer Meerbusen',
    nameEn: 'Gulf of Riga',
    spellings: [],
  },
];

export const COAST_AREAS: readonly WaterArea[] = [
  {
    cell: '501000001',
    kind: 'coast',
    name: 'Ostfriesische Küste',
    nameEn: 'East Frisian coast',
    spellings: [],
  },
  {
    cell: '501000002',
    kind: 'coast',
    name: 'Helgoland',
    nameEn: 'Helgoland',
    spellings: ['Heligoland', 'Seegebiet Helgoland'],
  },
  {
    cell: '501000003',
    kind: 'coast',
    name: 'Elbe-/Wesermündung',
    nameEn: 'Elbe and Weser estuaries',
    spellings: ['Elbmündung', 'Elbemündung', 'Wesermündung', 'Elbe estuary', 'Weser estuary'],
  },
  {
    cell: '501000004',
    kind: 'coast',
    name: 'Elbe von Hamburg bis Cuxhaven',
    nameEn: 'Elbe from Hamburg to Cuxhaven',
    spellings: [],
  },
  {
    cell: '501000005',
    kind: 'coast',
    name: 'Nordfriesische Küste',
    nameEn: 'North Frisian coast',
    spellings: [],
  },
  {
    cell: '501000006',
    kind: 'coast',
    name: 'Flensburg bis Fehmarn',
    nameEn: 'Flensburg to Fehmarn',
    spellings: [],
  },
  {
    cell: '501000007',
    kind: 'coast',
    name: 'Östlich Fehmarn bis Rügen',
    nameEn: 'East of Fehmarn to Rügen',
    spellings: [],
  },
  {
    cell: '501000008',
    kind: 'coast',
    name: 'Östlich Rügen',
    nameEn: 'East of Rügen',
    spellings: [],
  },
];

export const LAKE_AREAS: readonly WaterArea[] = [
  {
    cell: '201068000',
    kind: 'lake',
    name: 'Ostholsteinische Seen',
    nameEn: 'East Holstein lakes',
    spellings: [],
    state: 'SH',
  },
  {
    cell: '202006000',
    kind: 'lake',
    name: 'Alster',
    nameEn: 'Alster',
    spellings: [],
    state: 'HH',
  },
  {
    cell: '203159000',
    kind: 'lake',
    name: 'Northeimer Seenplatte',
    nameEn: 'Northeim lakes',
    spellings: [],
    state: 'NI',
  },
  {
    cell: '203258000',
    kind: 'lake',
    name: 'Dümmer See',
    nameEn: 'Lake Dümmer',
    spellings: ['Dümmer'],
    state: 'NI',
  },
  {
    cell: '203259000',
    kind: 'lake',
    name: 'Steinhuder Meer',
    nameEn: 'Lake Steinhude',
    spellings: [],
    state: 'NI',
  },
  {
    cell: '203464000',
    kind: 'lake',
    name: 'Zwischenahner Meer',
    nameEn: 'Lake Zwischenahn',
    spellings: [],
    state: 'NI',
  },
  {
    cell: '208438000',
    kind: 'lake',
    name: 'Bodensee - Mitte',
    nameEn: 'Lake Constance, central part',
    spellings: ['Bodensee', 'Lake Constance'],
    state: 'BW',
  },
  {
    cell: '208439000',
    kind: 'lake',
    name: 'Bodensee - West',
    nameEn: 'Lake Constance, western part',
    spellings: ['Bodensee', 'Lake Constance'],
    state: 'BW',
  },
  {
    cell: '208440000',
    kind: 'lake',
    name: 'Bodensee - Ost',
    nameEn: 'Lake Constance, eastern part',
    spellings: ['Bodensee', 'Lake Constance'],
    state: 'BW',
  },
  {
    cell: '209901000',
    kind: 'lake',
    name: 'Altmühlsee/Brombachsee/Igelsbachsee',
    nameEn: 'Altmühlsee, Brombachsee and Igelsbachsee',
    spellings: ['Altmühlsee', 'Brombachsee', 'Igelsbachsee'],
    state: 'BY',
  },
  {
    cell: '209902000',
    kind: 'lake',
    name: 'Rothsee',
    nameEn: 'Rothsee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209903000',
    kind: 'lake',
    name: 'Forggensee',
    nameEn: 'Forggensee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209904000',
    kind: 'lake',
    name: 'Starnberger See',
    nameEn: 'Lake Starnberg',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209905000',
    kind: 'lake',
    name: 'Ammersee',
    nameEn: 'Ammersee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209906000',
    kind: 'lake',
    name: 'Wörthsee',
    nameEn: 'Wörthsee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209908000',
    kind: 'lake',
    name: 'Walchensee',
    nameEn: 'Walchensee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209909000',
    kind: 'lake',
    name: 'Staffel-/Riegsee',
    nameEn: 'Staffelsee and Riegsee',
    spellings: ['Staffelsee', 'Riegsee'],
    state: 'BY',
  },
  {
    cell: '209910000',
    kind: 'lake',
    name: 'Tegernsee',
    nameEn: 'Tegernsee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209911000',
    kind: 'lake',
    name: 'Schliersee',
    nameEn: 'Schliersee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209912000',
    kind: 'lake',
    name: 'Simssee',
    nameEn: 'Simssee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209913000',
    kind: 'lake',
    name: 'Chiemsee',
    nameEn: 'Chiemsee',
    spellings: [],
    state: 'BY',
  },
  {
    cell: '209914000',
    kind: 'lake',
    name: 'Waginger/Tachinger See',
    nameEn: 'Waginger See and Tachinger See',
    spellings: ['Waginger See', 'Tachinger See'],
    state: 'BY',
  },
  {
    cell: '213010000',
    kind: 'lake',
    name: 'Müritz',
    nameEn: 'Müritz',
    spellings: ['Lake Müritz'],
    state: 'MV',
  },
];
