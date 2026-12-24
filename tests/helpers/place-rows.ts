/**
 * @fileoverview The lists of places for tests: the package's own files as raw rows, and small lists of invented size
 * for the limits of a rule.
 * @module tests/helpers/place-rows
 */

import { readFileSync } from 'node:fs';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import {
  buildPlaceIndex,
  CELL_COLUMNS,
  CENTRE_COLUMNS,
  type CellRow,
  type CentreRow,
  MUNICIPALITY_COLUMNS,
  type MunicipalityRow,
  type Place,
  type PlaceIndex,
} from '@/services/places/place-index.js';

function readRows<C extends string>(file: string, columns: readonly C[]): Record<C, string>[] {
  const text = readFileSync(new URL(`../../data/${file}`, import.meta.url), 'utf8');
  return [...readDelimited(text, ',', columns)];
}

export const readCellRows = (): CellRow[] => readRows('warning-cells.csv', CELL_COLUMNS);
export const readCentreRows = (): CentreRow[] => readRows('centres.csv', CENTRE_COLUMNS);
export const readMunicipalityRows = (): MunicipalityRow[] =>
  readRows('municipalities.csv', MUNICIPALITY_COLUMNS);

export interface TownInput {
  /** `Landshut` when left out. */
  readonly district?: string;
  /** Official municipality key. Its first two digits are the state: `09` is Bavaria. */
  readonly key: string;
  readonly name: string;
  readonly population?: number;
  /** Names of its quarters as in the cell layer, `Köln-Porz`. Without any the town is one cell. */
  readonly quarters?: readonly string[];
}

const CREDIT = '© OpenStreetMap contributors (2017; Daten modifiziert)';

export function cellRowsOf({
  district = 'Landshut',
  key,
  name,
  population = 1000,
  quarters,
}: TownInput): CellRow[] {
  const shared = {
    AGS: key,
    BLID: key.slice(0, 2),
    EWZ_AX_GEM: String(population),
    KREIS: district,
    KRSID: key.slice(0, 5),
    MIN_HEIGHT: '400',
  };
  if (!quarters) {
    return [
      { ...shared, COPYRIGHT: '', NAME: `Gemeinde ${name}`, TYPE: '8', WARNCELLID: `8${key}` },
    ];
  }
  return quarters.map((quarter, at) => ({
    ...shared,
    COPYRIGHT: CREDIT,
    NAME: quarter,
    TYPE: '7',
    WARNCELLID: String(Number(`7${key}`) + at + 1),
  }));
}

export const municipalityRowOf = ({
  district = 'Landshut',
  key,
  name,
}: TownInput): MunicipalityRow => ({
  AGS: key,
  BEZ: 'Gemeinde',
  GEN: name,
  KREIS: district,
  LAT_DEZ: '48.5',
  LON_DEZ: '12.1',
});

/** An index of these towns alone, beside the states and waters, which are always there. */
export const indexOf = (...towns: readonly TownInput[]): PlaceIndex =>
  buildPlaceIndex({
    cells: towns.flatMap(cellRowsOf),
    centres: [],
    municipalities: towns.map(municipalityRowOf),
  });

/** Every place of an index once. */
export const placesOf = ({ names, placesByCell, states }: PlaceIndex): Set<Place> =>
  new Set([
    ...placesByCell.values(),
    ...states.values(),
    ...[...names.values()].flat().map(({ place }) => place),
  ]);
