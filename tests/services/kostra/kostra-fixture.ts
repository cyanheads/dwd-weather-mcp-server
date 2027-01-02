/**
 * @fileoverview Synthetic 300 × 300 KOSTRA-DWD-2020 ESRI ASCII Grid and archive builders for tests.
 * @module tests/services/kostra/kostra-fixture
 */

import {
  cellLinearIndex,
  KOSTRA_COLS,
  KOSTRA_ROWS,
  type KostraCell,
} from '@/services/kostra/epsg3035.js';
import { KOSTRA_RETURN_PERIODS, type KostraDuration } from '@/services/kostra/kostra-grid.js';
import { type ZipInput, zipFile } from '../../helpers/zip-file.js';

export interface CellFixture {
  readonly cell: KostraCell;
  readonly hn: readonly (number | string)[];
  readonly uc: readonly (number | string)[];
}

/** Builds one 300 × 300 ESRI ASCII Grid with selected cells populated and all others nodata. */
export function buildKostraAsc(kind: 'hn' | 'uc', values: ReadonlyMap<number, string>): string {
  const nodata = kind === 'hn' ? '-99.9' : '-99';
  const blankRow = Array.from({ length: KOSTRA_COLS }, () => nodata).join(' ');
  const lines: string[] = [
    `ncols ${KOSTRA_COLS}`,
    `nrows ${KOSTRA_ROWS}`,
    'xllcorner 3600000',
    'yllcorner 2300000',
    'cellsize 5000',
    `nodata_value ${nodata}`,
  ];
  const byRow = new Map<number, Map<number, string>>();
  for (const [linear, token] of values) {
    const row = Math.floor(linear / KOSTRA_COLS);
    const col = linear % KOSTRA_COLS;
    let rowMap = byRow.get(row);
    if (!rowMap) {
      rowMap = new Map();
      byRow.set(row, rowMap);
    }
    rowMap.set(col, token);
  }
  for (let row = 0; row < KOSTRA_ROWS; row++) {
    const rowMap = byRow.get(row);
    if (!rowMap) {
      lines.push(blankRow);
    } else {
      const cols = Array.from({ length: KOSTRA_COLS }, (_, col) => rowMap.get(col) ?? nodata);
      lines.push(cols.join(' '));
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Builds a synthetic KOSTRA-DWD-2020 `*_ASC.zip` with 9 Hn, 9 Rn, and 9 UC entries. */
export function buildKostraZip(
  duration: KostraDuration,
  cells: readonly CellFixture[],
  options: {
    readonly includeRn?: boolean;
    readonly omitEntries?: readonly string[];
    readonly rnEntryOverride?: (name: string) => ZipInput;
  } = {},
): Uint8Array<ArrayBuffer> {
  const { includeRn = true, omitEntries = [], rnEntryOverride } = options;
  const d5 = String(duration).padStart(5, '0');
  const omitted = new Set(omitEntries);
  const files: ZipInput[] = [];
  for (const [periodIndex, period] of KOSTRA_RETURN_PERIODS.entries()) {
    const t3 = String(period).padStart(3, '0');
    const hnName = `Hn_KOSTRA-DWD-2020_D${d5}_T${t3}.asc`;
    const rnName = `Rn_KOSTRA-DWD-2020_D${d5}_T${t3}.asc`;
    const ucName = `UC_KOSTRA-DWD-2020_D${d5}_T${t3}.asc`;

    if (!omitted.has(hnName)) {
      const hnMap = new Map<number, string>();
      for (const { cell, hn } of cells) {
        const raw = hn[periodIndex];
        hnMap.set(
          cellLinearIndex(cell.row, cell.col),
          typeof raw === 'number' ? raw.toFixed(1) : String(raw),
        );
      }
      files.push({ content: buildKostraAsc('hn', hnMap), name: hnName });
    }
    if (includeRn && !omitted.has(rnName)) {
      files.push(
        rnEntryOverride ? rnEntryOverride(rnName) : { content: 'Rn skipped', name: rnName },
      );
    }
    if (!omitted.has(ucName)) {
      const ucMap = new Map<number, string>();
      for (const { cell, uc } of cells) {
        ucMap.set(cellLinearIndex(cell.row, cell.col), String(uc[periodIndex]));
      }
      files.push({ content: buildKostraAsc('uc', ucMap), name: ucName });
    }
  }
  return zipFile(files);
}
