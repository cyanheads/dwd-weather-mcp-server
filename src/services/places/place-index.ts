/**
 * @fileoverview Every place DWD's layers name: municipalities, city quarters, districts, states and waters, with the
 * warning cells each consists of and the names that find it. The layers change about once a year, so their rows come with
 * the package, in `data/`, and `scripts/update-places.ts` writes them anew.
 *
 * The cell layer has key, district, state, inhabitants and height of every municipality, as of 2021. The municipality
 * layer, as of 2019, adds the centres and the municipalities merged away since.
 * @module services/places/place-index
 */

import { readFile } from 'node:fs/promises';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { type GeoPoint, parseDecimalPoint } from './geo-point.js';
import { bareVowelKey, placeKey, shortName } from './normalize-name.js';
import { ALIASES, dropTypeWord, NAMES_BY_KEY } from './place-aliases.js';
import {
  COAST_AREAS,
  GERMAN_STATES,
  type GermanState,
  LAKE_AREAS,
  SEA_AREAS,
  stateOfKey,
  type WaterArea,
} from './regions.js';

/** One area DWD issues warnings for. */
export interface WarningCell {
  /** DWD's credit line for a quarter, whose boundary comes from the city or OpenStreetMap. Absent for other cells. */
  readonly credit?: string;
  /** `WARNCELLID`, as text. */
  readonly id: string;
  readonly kind: 'coast' | 'lake' | 'municipality' | 'quarter' | 'sea';
  readonly name: string;
  /** Inhabitants of the municipality. 0 for water. */
  readonly population: number;
}

export interface Place {
  /** Keys of the district and, for a quarter, of the city: what may follow the name after a comma. */
  readonly areaKeys: ReadonlySet<string>;
  readonly cells: readonly WarningCell[];
  /** Absent for districts, states and sea areas. */
  readonly centre?: GeoPoint;
  /** The municipality a quarter belongs to. */
  readonly city?: Place;
  /** As DWD writes it, without `Landkreis`. An independent city is its own district. */
  readonly district?: string;
  readonly kind: 'coast' | 'district' | 'lake' | 'municipality' | 'quarter' | 'sea' | 'state';
  /** Lowest ground in metres, for municipalities and quarters. Mines are left out. */
  readonly lowestGroundM?: number;
  /** As shown: `Freiburg im Breisgau`, `Berlin-Wannsee`, `Landkreis Harz`. */
  readonly name: string;
  /** Further names, one of which finds the place where `name` finds another one. */
  readonly otherNames: readonly string[];
  /** Inhabitants. 0 for water, uninhabited areas and four municipalities formed too recently to have a count. */
  readonly population: number;
  readonly state?: GermanState;
}

export interface NameEntry {
  readonly by: 'alias' | 'name' | 'short_name';
  readonly place: Place;
}

/** A municipality of the older layer that has no cell of its own any more. */
export interface MergedMunicipality {
  readonly areaKeys: ReadonlySet<string>;
  readonly centre: GeoPoint;
  readonly name: string;
  readonly state: GermanState;
}

export interface PlaceIndex {
  /** Names with umlauts as bare vowels, by `bareVowelKey`. */
  readonly bareNames: ReadonlyMap<string, readonly NameEntry[]>;
  readonly cells: ReadonlyMap<string, WarningCell>;
  /** By `placeKey`. */
  readonly merged: ReadonlyMap<string, readonly MergedMunicipality[]>;
  /** By `placeKey`. Names of states are read with `findState` instead. */
  readonly names: ReadonlyMap<string, readonly NameEntry[]>;
  /** The quarter, municipality or water area a cell is or belongs to, by cell id. */
  readonly placesByCell: ReadonlyMap<string, Place>;
  readonly states: ReadonlyMap<GermanState, Place>;
}

/** Columns of `data/warning-cells.csv`, named as in the layer `dwd:Warngebiete_Gemeinden`. */
export const CELL_COLUMNS = [
  'WARNCELLID',
  'TYPE',
  'NAME',
  'AGS',
  'KREIS',
  'KRSID',
  'BLID',
  'EWZ_AX_GEM',
  'MIN_HEIGHT',
  'COPYRIGHT',
] as const;
export type CellRow = Readonly<Record<(typeof CELL_COLUMNS)[number], string>>;

/** Columns of `data/municipalities.csv`, named as in the layer `dwd:VG250_Gemeinden`. */
export const MUNICIPALITY_COLUMNS = ['AGS', 'GEN', 'BEZ', 'KREIS', 'LON_DEZ', 'LAT_DEZ'] as const;
export type MunicipalityRow = Readonly<Record<(typeof MUNICIPALITY_COLUMNS)[number], string>>;

/**
 * Columns of `data/centres.csv`: the middle of each place that has no row in the municipality layer, by the ids of its
 * cells with a space between them.
 */
export const CENTRE_COLUMNS = ['CELLS', 'LAT_DEZ', 'LON_DEZ'] as const;
export type CentreRow = Readonly<Record<(typeof CENTRE_COLUMNS)[number], string>>;

export interface PlaceRows {
  readonly cells: readonly CellRow[];
  readonly centres: readonly CentreRow[];
  readonly municipalities: readonly MunicipalityRow[];
}

/** `data/` lies beside `src/` and `dist/`, so the way there is the same from either. */
async function readRows<C extends string>(
  file: string,
  columns: readonly C[],
): Promise<Record<C, string>[]> {
  const text = await readFile(new URL(`../../../data/${file}`, import.meta.url), 'utf8');
  return [...readDelimited(text, ',', columns)];
}

let index: Promise<PlaceIndex> | undefined;

/** Reads the files on the first call, which takes about a quarter of a second. */
export function getPlaceIndex(): Promise<PlaceIndex> {
  index ??= loadPlaceIndex();
  return index;
}

async function loadPlaceIndex(): Promise<PlaceIndex> {
  const [cells, centres, municipalities] = await Promise.all([
    readRows('warning-cells.csv', CELL_COLUMNS),
    readRows('centres.csv', CENTRE_COLUMNS),
    readRows('municipalities.csv', MUNICIPALITY_COLUMNS),
  ]);
  return buildPlaceIndex({ cells, centres, municipalities });
}

/** Every warning cell by its id: municipalities, quarters, coasts, lakes and sea areas. */
export async function getWarningCells(): Promise<ReadonlyMap<string, WarningCell>> {
  const { cells } = await getPlaceIndex();
  return cells;
}

/** Exported for `scripts/update-places.ts`. Callers use {@link getPlaceIndex}. */
export function buildPlaceIndex({
  cells: cellRows,
  centres,
  municipalities: municipalityRows,
}: PlaceRows): PlaceIndex {
  const names = new NameTable();
  const centreOf = readCentres(centres);
  const placesByCell = new Map<string, Place>();
  const olderRows = new Map(municipalityRows.map((row) => [row.AGS, row]));
  const districts = new Set([...cellRows, ...municipalityRows].map(({ KREIS }) => KREIS));
  const districtKeys = new Map([...districts].map((name) => [name, keysOfDistrict(name)]));
  const municipalities: Place[] = [];
  const uninhabited: Place[] = [];

  for (const [key, rows] of Map.groupBy(cellRows, ({ AGS }) => AGS)) {
    const older = olderRows.get(key);
    const municipality = readMunicipality(key, rows, older, districtKeys, centreOf);
    municipalities.push(municipality);
    for (const { WARNCELLID } of rows) placesByCell.set(WARNCELLID, municipality);
    if (isUninhabited(rows, older)) {
      uninhabited.push(municipality);
      continue;
    }
    names.add(municipality, 'name', [municipality.name, ...municipality.otherNames]);
    names.add(municipality, 'short_name', shortNames(municipality.name));
    for (const quarter of readQuarters(rows, municipality, centreOf)) {
      names.add(quarter, 'name', [quarter.name, ...quarter.otherNames]);
      for (const { id } of quarter.cells) placesByCell.set(id, quarter);
    }
  }
  const towns = new Set(names.written.keys().filter((key) => names.hasFullName(key)));
  for (const area of uninhabited) {
    if (!towns.has(placeKey(area.name))) names.add(area, 'name', [area.name]);
  }
  for (const district of readDistricts(cellRows, municipalities)) {
    const { name, short } = districtNames(district.district as string);
    names.add(district, 'name', name);
    names.add(district, 'short_name', short);
  }
  const waters = WATER_AREAS.map((area) => readWater([area], centreOf));
  for (const water of waters) placesByCell.set((water.cells[0] as WarningCell).id, water);
  for (const water of [...waters, ...JOINED_WATERS.map((areas) => readWater(areas, centreOf))]) {
    names.add(water, 'name', [water.name]);
    names.add(water, 'alias', water.otherNames);
  }
  names.addAliases();
  const present = new Set(cellRows.map(({ AGS }) => AGS));

  return {
    bareNames: names.bare,
    cells: new Map(
      [...municipalities, ...waters].flatMap(({ cells }) =>
        cells.map((cell): [string, WarningCell] => [cell.id, cell]),
      ),
    ),
    merged: readMerged(
      municipalityRows.filter(({ AGS }) => !present.has(AGS)),
      districtKeys,
    ),
    names: names.written,
    placesByCell,
    states: readStates(municipalities),
  };
}

/** The centre of a place by its cells. */
type CentreOf = (cells: readonly WarningCell[]) => { centre?: GeoPoint };

/** The key of a place in `data/centres.csv`. */
export const centreKey = (cells: readonly WarningCell[]): string =>
  cells.map(({ id }) => id).join(' ');

function readCentres(rows: readonly CentreRow[]): CentreOf {
  const centres = new Map(
    rows.map(({ CELLS, LAT_DEZ, LON_DEZ }) => [CELLS, parseDecimalPoint(LAT_DEZ, LON_DEZ)]),
  );
  return (cells) => {
    const centre = centres.get(centreKey(cells));
    return centre ? { centre } : {};
  };
}

/** The names of all layers, each with the places it can mean. */
class NameTable {
  readonly bare = new Map<string, NameEntry[]>();
  readonly written = new Map<string, NameEntry[]>();

  add(place: Place, by: NameEntry['by'], names: readonly string[]): void {
    for (const name of names) {
      this.#append(this.written, placeKey(name), { by, place });
      this.#append(this.bare, bareVowelKey(name), { by, place });
    }
  }

  /** Lets each alias find whatever the full name it stands for finds. */
  addAliases(): void {
    for (const [alias, name] of ALIASES) {
      const meant = this.written.get(name)?.filter(({ by }) => by !== 'short_name') ?? [];
      for (const { place } of meant) this.#append(this.written, alias, { by: 'alias', place });
    }
  }

  hasFullName(key: string): boolean {
    const entries = this.written.get(key) ?? [];
    return entries.some(({ by, place }) => by === 'name' && place.kind === 'municipality');
  }

  /** A place stays listed once for a key, under the way it was added first, so add full names first. */
  #append(table: Map<string, NameEntry[]>, key: string, entry: NameEntry): void {
    const entries = table.get(key);
    if (!entries) table.set(key, [entry]);
    else if (!entries.some(({ place }) => place === entry.place)) entries.push(entry);
  }
}

const shortNames = (name: string): string[] => {
  const short = shortName(name);
  return short ? [short] : [];
};

function readState(key: string): GermanState {
  const state = stateOfKey(key);
  if (!state) throw new Error(`The key ${key} is in no known state.`);
  return state;
}

function readWhole(row: CellRow, column: 'EWZ_AX_GEM' | 'MIN_HEIGHT'): number {
  const value = Number(row[column]);
  if (row[column] === '' || !Number.isInteger(value)) {
    throw new Error(`The warning cell ${row.WARNCELLID} has "${row[column]}" in ${column}.`);
  }
  return value;
}

/** Nobody in Germany lives lower than this. DWD's list goes down to -291 m, at the bottom of open-pit mines. */
const LOWEST_INHABITED_M = -4;

const readLowestGround = (row: CellRow): number =>
  Math.max(LOWEST_INHABITED_M, readWhole(row, 'MIN_HEIGHT'));

const isUninhabited = (rows: readonly CellRow[], older: MunicipalityRow | undefined): boolean =>
  older?.BEZ === 'Gemeindefreies Gebiet' ||
  rows.some(({ NAME }) => NAME.toLowerCase().startsWith('gemeindefreies gebiet '));

/** `rows` are all cells of the municipality: one, or one for each quarter. */
function readMunicipality(
  key: string,
  rows: readonly CellRow[],
  older: MunicipalityRow | undefined,
  districtKeys: DistrictKeys,
  centreOf: CentreOf,
): Place {
  const [first] = rows as readonly [CellRow, ...CellRow[]];
  const name = currentName(first, older);
  const cells = rows.map((row) => readCell(row, name));
  const centre = older && parseDecimalPoint(older.LAT_DEZ, older.LON_DEZ);
  const otherNames = [NAMES_BY_KEY.get(key), older?.GEN].filter((other) => other !== undefined);
  return {
    areaKeys: districtKeys.get(first.KREIS) ?? new Set(),
    cells,
    district: first.KREIS,
    kind: 'municipality',
    lowestGroundM: Math.min(...rows.map(readLowestGround)),
    name,
    otherNames: otherNames.filter((other) => other !== name),
    population: readWhole(first, 'EWZ_AX_GEM'),
    state: readState(first.BLID),
    ...(centre ? { centre } : centreOf(cells)),
  };
}

/** `TYPE` of the cells of a municipality that DWD divides. */
const QUARTER = '7';

/**
 * The newer layer has the name behind a type word, which some names begin with too (`Stadt Wehlen`), so the older one
 * decides unless the municipality was renamed since.
 */
function currentName({ NAME, TYPE }: CellRow, older: MunicipalityRow | undefined): string {
  const name = dropTypeWord(NAME);
  if (older && (TYPE === QUARTER || NAME === older.GEN || name === older.GEN)) return older.GEN;
  return name;
}

function readCell(row: CellRow, municipality: string): WarningCell {
  const quarter = quarterName(row, municipality);
  return {
    id: row.WARNCELLID,
    kind: quarter ? 'quarter' : 'municipality',
    name: quarter ? `${townName(municipality)}-${quarter}` : municipality,
    population: readWhole(row, 'EWZ_AX_GEM'),
    ...(quarter && { credit: row.COPYRIGHT }),
  };
}

const townName = (municipality: string): string => shortName(municipality) ?? municipality;

/** What stands before a quarter where that isn't the name of the city. */
const CITY_PREFIXES = ['Berl. - ', 'HL-', 'Landau/Pfalz-'];

/**
 * `Wannsee` for the cell `Berl. - Wannsee`. Absent for a cell that is the municipality or the main part of it, which
 * has no name of its own: `Stadt Bremen`, `Potsdam Stadt`.
 */
function quarterName({ NAME, TYPE }: CellRow, municipality: string): string | undefined {
  if (TYPE !== QUARTER) return;
  const name = dropTypeWord(NAME);
  if (placeKey(name) === placeKey(municipality)) return;
  const town = townName(municipality);
  const prefix = [...CITY_PREFIXES, `${town}-`, `${town} `].find((text) => name.startsWith(text));
  const quarter = prefix ? name.slice(prefix.length) : name;
  return quarter === 'Stadt' ? undefined : quarter;
}

function* readQuarters(
  rows: readonly CellRow[],
  city: Place,
  centreOf: CentreOf,
): Generator<Place> {
  for (const [at, row] of rows.entries()) {
    const quarter = quarterName(row, city.name);
    if (!quarter) continue;
    const towns = [...new Set([townName(city.name), city.name])];
    const [name = quarter, ...otherNames] = [
      ...towns.map((town) => `${town}-${quarter}`),
      ...towns.map((town) => `${quarter}, ${town}`),
      quarter,
    ];
    const cells = city.cells.slice(at, at + 1);
    yield {
      areaKeys: new Set([...city.areaKeys, ...towns.flatMap(bothKeys)]),
      cells,
      city,
      kind: 'quarter',
      lowestGroundM: readLowestGround(row),
      name,
      otherNames,
      population: 0,
      ...centreOf(cells),
      ...(city.district && { district: city.district }),
      ...(city.state && { state: city.state }),
    };
  }
}

/** Every way to say that the district is meant: `Landkreis Harz`, `Harz, Landkreis`, `Kreis Harz`, `Harz district`. */
const asDistrict = (name: string): string[] =>
  ['Landkreis', 'Lkr.', 'LK', 'Kreis', 'District'].flatMap((word) => [
    `${word} ${name}`,
    `${name} ${word}`,
  ]);

/**
 * The names of a district. The short ones always say that they mean a district: `Landkreis Neumarkt` is what people call
 * `Neumarkt i.d. OPf.`, while `Neumarkt` alone is the town.
 */
function districtNames(district: string): { name: string[]; short: string[] } {
  return {
    name: [district, ...asDistrict(district)],
    short: shortNames(district).flatMap(asDistrict),
  };
}

const bothKeys = (name: string): string[] => [placeKey(name), bareVowelKey(name)];

/** The keys of every district by the name DWD gives it. After a comma the short name alone will do. */
type DistrictKeys = ReadonlyMap<string, ReadonlySet<string>>;

function keysOfDistrict(district: string): ReadonlySet<string> {
  const { name, short } = districtNames(district);
  return new Set([...name, ...short, ...shortNames(district)].flatMap(bothKeys));
}

/** `Rhein-Neckar-Kreis` and `Region Hannover` say themselves what they are. */
const NAMED_AS_DISTRICT = /kreis|^region|^städteregion/i;

/** Districts of more than one municipality; the others are independent cities. */
function* readDistricts(
  cellRows: readonly CellRow[],
  municipalities: readonly Place[],
): Generator<Place> {
  const districtKeys = new Map(cellRows.map(({ KRSID, WARNCELLID }) => [WARNCELLID, KRSID]));
  const districts = Map.groupBy(municipalities, ({ cells }) =>
    districtKeys.get((cells[0] as WarningCell).id),
  );
  for (const members of districts.values()) {
    const { areaKeys, district = '', state } = members[0] as Place;
    if (members.length === 1) continue;
    yield {
      ...joinPlaces(members),
      areaKeys,
      district,
      kind: 'district',
      name: NAMED_AS_DISTRICT.test(district) ? district : `Landkreis ${district}`,
      otherNames: [],
      ...(state && { state }),
    };
  }
}

function readStates(municipalities: readonly Place[]): Map<GermanState, Place> {
  const members = Map.groupBy(municipalities, ({ state }) => state as GermanState);
  return new Map(
    [...members].map(([state, places]) => [
      state,
      {
        ...joinPlaces(places),
        areaKeys: NO_AREA,
        kind: 'state',
        name: state.name,
        otherNames: [`Land ${state.name}`],
        state,
      },
    ]),
  );
}

/** States and waters are in no district. */
const NO_AREA: ReadonlySet<string> = new Set();

const joinPlaces = (places: readonly Place[]): Pick<Place, 'cells' | 'population'> => ({
  cells: places.flatMap(({ cells }) => cells),
  population: places.reduce((total, { population }) => total + population, 0),
});

const WATER_AREAS = [...SEA_AREAS, ...COAST_AREAS, ...LAKE_AREAS];

/** Areas that share a name, which means all of them together: the three parts of `Bodensee`. */
const JOINED_WATERS = [
  ...Map.groupBy(
    LAKE_AREAS.filter(({ spellings }) => spellings.length > 0),
    ({ spellings }) => spellings[0],
  ).values(),
].filter((areas) => areas.length > 1);

const JOINED_NAMES = new Set(JOINED_WATERS.flatMap(([area]) => area?.spellings ?? []));

/** One area by its own names, or several by those they share. */
function readWater(areas: readonly WaterArea[], centreOf: CentreOf): Place {
  const [area] = areas as readonly [WaterArea, ...WaterArea[]];
  const ownNames = [area.name, area.nameEn, ...area.spellings].filter(
    (name) => !JOINED_NAMES.has(name),
  );
  const [name = area.name, ...otherNames] = areas.length === 1 ? ownNames : area.spellings;
  const state = GERMAN_STATES.find(({ code }) => code === area.state);
  const cells = areas.map(({ cell, kind, name }) => ({ id: cell, kind, name, population: 0 }));
  return {
    areaKeys: NO_AREA,
    cells,
    kind: area.kind,
    name,
    otherNames: [...otherNames, ...(area.kind === 'lake' ? [`Lake ${name}`] : [])],
    population: 0,
    ...centreOf(cells),
    ...(state && { state }),
  };
}

function readMerged(
  rows: readonly MunicipalityRow[],
  districtKeys: DistrictKeys,
): Map<string, MergedMunicipality[]> {
  const merged = rows.map(({ AGS, GEN, KREIS, LAT_DEZ, LON_DEZ }): MergedMunicipality => {
    const centre = parseDecimalPoint(LAT_DEZ, LON_DEZ);
    if (!centre) throw new Error(`The municipality ${AGS} has no centre.`);
    const areaKeys = districtKeys.get(KREIS) ?? NO_AREA;
    return { areaKeys, centre, name: GEN, state: readState(AGS) };
  });
  const byKey = new Map<string, MergedMunicipality[]>();
  for (const municipality of merged) {
    const names = [municipality.name, shortName(municipality.name)].filter(
      (name) => name !== undefined,
    );
    for (const key of new Set(names.flatMap((name) => [placeKey(name), bareVowelKey(name)]))) {
      byKey.set(key, [...(byKey.get(key) ?? []), municipality]);
    }
  }
  return byKey;
}
