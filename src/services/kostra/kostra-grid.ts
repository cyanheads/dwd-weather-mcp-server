/**
 * @fileoverview KOSTRA-DWD-2020 ESRI ASCII Grid linear-time parser, selective ZIP archive reader,
 * and compact dense typed-array storage (~9.7 MB for all 22 durations together).
 * @module services/kostra/kostra-grid
 */

import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { readZip } from '@/services/dwd/zip.js';
import {
  cellLinearIndex,
  KOSTRA_CELL_SIZE_M,
  KOSTRA_COLS,
  KOSTRA_GRID_CELLS,
  KOSTRA_ROWS,
  KOSTRA_XLL_CORNER,
  KOSTRA_YLL_CORNER,
  type KostraCell,
} from './epsg3035.js';

/** The 22 rainfall durations published by KOSTRA-DWD-2020, in minutes (5 min to 7 days). */
export const KOSTRA_DURATIONS = [
  5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 360, 540, 720, 1080, 1440, 2880, 4320, 5760, 7200,
  8640, 10080,
] as const;

export type KostraDuration = (typeof KOSTRA_DURATIONS)[number];

/** The 9 return periods published by KOSTRA-DWD-2020, in years. */
export const KOSTRA_RETURN_PERIODS = [1, 2, 3, 5, 10, 20, 30, 50, 100] as const;

export type KostraReturnPeriod = (typeof KOSTRA_RETURN_PERIODS)[number];

/** Default durations returned when the caller omits `duration_minutes`. */
export const DEFAULT_KOSTRA_DURATIONS: readonly KostraDuration[] = [60, 1440];

const DURATION_SET: ReadonlySet<number> = new Set(KOSTRA_DURATIONS);
const PERIOD_COUNT = KOSTRA_RETURN_PERIODS.length;
const ALL_PERIODS_MASK = (1 << PERIOD_COUNT) - 1;
const MAX_SLOT = 32_767;
const MAX_HN_TENTHS = 65_535;
const MAX_UC_PCT = 255;

const SPACE = 0x20;
const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;
const DOT = 0x2e;
const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;
const NODATA = -1;
const INVALID = -2;

/** Expected header contract for one ESRI ASCII Grid file. */
export interface AsciiGridSpec {
  readonly cellsize: number;
  readonly cols: number;
  readonly kind: 'hn' | 'uc';
  readonly nodata: string;
  readonly rows: number;
  readonly xllcorner: number;
  readonly yllcorner: number;
}

export const KOSTRA_HN_SPEC: AsciiGridSpec = {
  cellsize: KOSTRA_CELL_SIZE_M,
  cols: KOSTRA_COLS,
  kind: 'hn',
  nodata: '-99.9',
  rows: KOSTRA_ROWS,
  xllcorner: KOSTRA_XLL_CORNER,
  yllcorner: KOSTRA_YLL_CORNER,
};

export const KOSTRA_UC_SPEC: AsciiGridSpec = {
  cellsize: KOSTRA_CELL_SIZE_M,
  cols: KOSTRA_COLS,
  kind: 'uc',
  nodata: '-99',
  rows: KOSTRA_ROWS,
  xllcorner: KOSTRA_XLL_CORNER,
  yllcorner: KOSTRA_YLL_CORNER,
};

/** Shared row-major mapping from 300 × 300 grid index to dense populated-cell slot (`-1` = nodata). */
export interface KostraSlotMap {
  readonly cellCount: number;
  readonly slots: Int16Array;
}

/** Compact in-memory store for all 9 return periods of one KOSTRA duration. */
export interface KostraDurationGrid {
  readonly cellCount: number;
  readonly duration: KostraDuration;
  /** Rainfall depths in tenths of mm, indexed as `slot * 9 + periodIndex`. */
  readonly hnTenths: Uint16Array;
  /** Row-major `row * 300 + col -> slot` (`-1` for nodata). Shared when masks match. */
  readonly slots: Int16Array;
  /** Uncertainty tolerances in integer %, indexed as `slot * 9 + periodIndex`. */
  readonly ucPct: Uint8Array;
}

/** One return period depth and its DWD uncertainty tolerance for a single cell and duration. */
export interface ReturnPeriodValue {
  readonly amountMm: number;
  readonly returnPeriodYears: KostraReturnPeriod;
  readonly tolerancePct: number;
}

export interface ParsedKostraArchive {
  readonly grid: KostraDurationGrid;
  readonly reusedSharedSlots: boolean;
}

/** Type guard for the 22 KOSTRA-DWD-2020 durations. */
export function isKostraDuration(minutes: number): minutes is KostraDuration {
  return DURATION_SET.has(minutes);
}

/** Readable duration label (`5 min`, `1 h`, `1.5 h`, `24 h`, `48 h (2 d)` … `168 h (7 d)`). */
export function formatDurationLabel(minutes: KostraDuration): string {
  if (minutes < 60) return `${minutes} min`;
  const hours = minutes / 60;
  if (minutes <= 1440) return `${hours} h`;
  return `${hours} h (${minutes / 1440} d)`;
}

/**
 * Scans an ESRI ASCII Grid in a single linear pass with zero backtracking regexes or per-cell
 * substring allocations, invoking `onValue(cellIndex, parsed)` where `parsed` is `-1` for nodata,
 * tenths of mm (`0..65535`) for `hn`, or integer % (`0..255`) for `uc`.
 * @throws McpError `upstream_changed` on truncated files, bad headers, wrong row/column counts, or invalid tokens
 */
export function scanAsciiGrid(
  text: string,
  spec: AsciiGridSpec,
  onValue: (cellIndex: number, value: number) => void,
): void {
  const len = text.length;
  if (len === 0 || text.charCodeAt(len - 1) !== LF) {
    throw upstreamChanged('the KOSTRA grid file is cut off.');
  }

  let at = readHeader(text, spec);
  const { cols, kind, nodata, rows } = spec;
  for (let row = 0; row < rows; row++) {
    if (at >= len) {
      throw upstreamChanged(`the KOSTRA grid has ${row} rows instead of ${rows}.`);
    }
    const nl = text.indexOf('\n', at);
    if (nl === -1) throw upstreamChanged('the KOSTRA grid file is cut off.');
    const lineEnd = nl > at && text.charCodeAt(nl - 1) === CR ? nl - 1 : nl;
    let pos = at;
    const rowBase = row * cols;

    for (let col = 0; col < cols; col++) {
      while (pos < lineEnd && isHorizSpace(text.charCodeAt(pos))) pos++;
      if (pos >= lineEnd) {
        throw upstreamChanged(`KOSTRA grid row ${row} has ${col} columns instead of ${cols}.`);
      }
      const start = pos;
      while (pos < lineEnd && !isHorizSpace(text.charCodeAt(pos))) pos++;
      const parsed =
        kind === 'hn'
          ? parseHnToken(text, start, pos, nodata)
          : parseUcToken(text, start, pos, nodata);
      if (parsed === INVALID) {
        const sample = text.slice(start, Math.min(pos, start + 32));
        throw upstreamChanged(
          `invalid ${kind === 'hn' ? 'depth' : 'tolerance'} token "${sample}" at row ${row}, col ${col}.`,
        );
      }
      onValue(rowBase + col, parsed);
    }

    while (pos < lineEnd && isHorizSpace(text.charCodeAt(pos))) pos++;
    if (pos < lineEnd) {
      throw upstreamChanged(`KOSTRA grid row ${row} has more than ${cols} columns.`);
    }
    at = nl + 1;
  }

  if (at < len) {
    throw upstreamChanged(`the KOSTRA grid has extra data after row ${rows - 1}.`);
  }
}

/**
 * Unpacks ONLY the 18 `Hn_*` and `UC_*` ESRI ASCII Grids from a KOSTRA-DWD-2020 `*_ASC.zip`
 * archive (skipping `Rn_*`), validates header/mask consistency and monotonicity, and compacts the
 * populated cells into dense typed arrays.
 * @throws McpError `upstream_changed` when the archive is damaged, incomplete, inconsistent, or non-monotonic
 */
export function parseKostraArchive(
  archiveBytes: Uint8Array,
  duration: KostraDuration,
  sharedSlots?: KostraSlotMap,
): ParsedKostraArchive {
  const durationCode = String(duration).padStart(5, '0');
  const wanted = new Map<string, { readonly kind: 'hn' | 'uc'; readonly periodIndex: number }>();
  for (const [periodIndex, period] of KOSTRA_RETURN_PERIODS.entries()) {
    const periodCode = String(period).padStart(3, '0');
    wanted.set(`Hn_KOSTRA-DWD-2020_D${durationCode}_T${periodCode}.asc`, {
      kind: 'hn',
      periodIndex,
    });
    wanted.set(`UC_KOSTRA-DWD-2020_D${durationCode}_T${periodCode}.asc`, {
      kind: 'uc',
      periodIndex,
    });
  }

  const decoder = new TextDecoder('utf-8', { fatal: true });
  let seenHn = 0;
  let seenUc = 0;
  let slots: Int16Array | undefined;
  let cellCount = 0;
  let hnTenths: Uint16Array | undefined;
  let ucPct: Uint8Array | undefined;
  let reusedSharedSlots = false;

  for (const { bytes, name } of readZip(archiveBytes, 'kostra_zip', (entry) => wanted.has(entry))) {
    const meta = wanted.get(name);
    if (!meta) continue;
    const bit = 1 << meta.periodIndex;
    if (meta.kind === 'hn') {
      if ((seenHn & bit) !== 0) throw upstreamChanged(`duplicate KOSTRA entry ${name}.`);
      seenHn |= bit;
    } else {
      if ((seenUc & bit) !== 0) throw upstreamChanged(`duplicate KOSTRA entry ${name}.`);
      seenUc |= bit;
    }

    const text = decodeUtf8(decoder, bytes, name);
    const spec = meta.kind === 'hn' ? KOSTRA_HN_SPEC : KOSTRA_UC_SPEC;

    if (!slots || !hnTenths || !ucPct) {
      const firstValues = new Int32Array(KOSTRA_GRID_CELLS);
      let count = 0;
      scanAsciiGrid(text, spec, (cellIndex, value) => {
        firstValues[cellIndex] = value;
        if (value >= 0) count++;
      });
      if (count === 0) throw upstreamChanged('the KOSTRA grid has no populated cells.');
      if (count > MAX_SLOT) {
        throw upstreamChanged(
          `the KOSTRA grid has ${count} populated cells, over the ${MAX_SLOT} slot limit.`,
        );
      }

      if (sharedSlots && masksMatch(sharedSlots, firstValues, count)) {
        slots = sharedSlots.slots;
        reusedSharedSlots = true;
      } else {
        slots = buildSlotMap(firstValues);
      }
      cellCount = count;
      hnTenths = new Uint16Array(cellCount * PERIOD_COUNT);
      ucPct = new Uint8Array(cellCount * PERIOD_COUNT);
      const target = meta.kind === 'hn' ? hnTenths : ucPct;
      for (let cellIndex = 0; cellIndex < KOSTRA_GRID_CELLS; cellIndex++) {
        const slot = slots[cellIndex];
        if (slot !== undefined && slot >= 0) {
          target[slot * PERIOD_COUNT + meta.periodIndex] = firstValues[cellIndex] ?? 0;
        }
      }
    } else {
      const activeSlots = slots;
      const target = meta.kind === 'hn' ? hnTenths : ucPct;
      const periodOffset = meta.periodIndex;
      scanAsciiGrid(text, spec, (cellIndex, value) => {
        const slot = activeSlots[cellIndex] ?? NODATA;
        if (slot < 0) {
          if (value >= 0) {
            throw upstreamChanged(`inconsistent nodata mask in ${name} at cell ${cellIndex}.`);
          }
          return;
        }
        if (value < 0) {
          throw upstreamChanged(`missing value in ${name} at populated cell ${cellIndex}.`);
        }
        target[slot * PERIOD_COUNT + periodOffset] = value;
      });
    }
  }

  if (seenHn !== ALL_PERIODS_MASK || seenUc !== ALL_PERIODS_MASK || !slots || !hnTenths || !ucPct) {
    const missing: string[] = [];
    for (const [periodIndex, period] of KOSTRA_RETURN_PERIODS.entries()) {
      const bit = 1 << periodIndex;
      const t = String(period).padStart(3, '0');
      if ((seenHn & bit) === 0) missing.push(`Hn_D${durationCode}_T${t}`);
      if ((seenUc & bit) === 0) missing.push(`UC_D${durationCode}_T${t}`);
    }
    throw upstreamChanged(`the KOSTRA archive is missing entries: ${missing.join(', ')}.`);
  }

  verifyMonotonic(hnTenths, cellCount, duration);
  return {
    grid: { cellCount, duration, hnTenths, slots, ucPct },
    reusedSharedSlots,
  };
}

/**
 * Looks up the 9 return-period depths and tolerances for one cell.
 * Returns `undefined` when the cell is nodata (sea or unpopulated foreign cell).
 */
export function lookupCell(
  grid: KostraDurationGrid,
  cell: KostraCell,
): readonly ReturnPeriodValue[] | undefined {
  const slot = grid.slots[cellLinearIndex(cell.row, cell.col)];
  if (slot === undefined || slot < 0) return;
  const base = slot * PERIOD_COUNT;
  return KOSTRA_RETURN_PERIODS.map((returnPeriodYears, index) => ({
    amountMm: (grid.hnTenths[base + index] ?? 0) / 10,
    returnPeriodYears,
    tolerancePct: grid.ucPct[base + index] ?? 0,
  }));
}

function readHeader(text: string, spec: AsciiGridSpec): number {
  const expected: readonly (readonly [string, string])[] = [
    ['ncols', String(spec.cols)],
    ['nrows', String(spec.rows)],
    ['xllcorner', String(spec.xllcorner)],
    ['yllcorner', String(spec.yllcorner)],
    ['cellsize', String(spec.cellsize)],
    ['nodata_value', spec.nodata],
  ];
  let at = 0;
  for (const [expectedKey, expectedValue] of expected) {
    const nl = text.indexOf('\n', at);
    if (nl === -1) throw upstreamChanged('the KOSTRA grid header is incomplete.');
    const lineEnd = nl > at && text.charCodeAt(nl - 1) === CR ? nl - 1 : nl;
    let pos = at;
    while (pos < lineEnd && isHorizSpace(text.charCodeAt(pos))) pos++;
    const keyStart = pos;
    while (pos < lineEnd && !isHorizSpace(text.charCodeAt(pos))) pos++;
    const keyEnd = pos;
    while (pos < lineEnd && isHorizSpace(text.charCodeAt(pos))) pos++;
    const valStart = pos;
    while (pos < lineEnd && !isHorizSpace(text.charCodeAt(pos))) pos++;
    const valEnd = pos;
    while (pos < lineEnd && isHorizSpace(text.charCodeAt(pos))) pos++;

    if (
      keyEnd === keyStart ||
      valEnd === valStart ||
      pos !== lineEnd ||
      keyEnd - keyStart !== expectedKey.length ||
      text.slice(keyStart, keyEnd).toLowerCase() !== expectedKey ||
      !equalsToken(text, valStart, valEnd, expectedValue)
    ) {
      const actual = text.slice(at, Math.min(lineEnd, at + 64));
      throw upstreamChanged(
        `unexpected KOSTRA grid header line "${actual}" (expected "${expectedKey} ${expectedValue}").`,
      );
    }
    at = nl + 1;
  }
  return at;
}

function isHorizSpace(code: number): boolean {
  return code === SPACE || code === TAB;
}

function equalsToken(text: string, start: number, end: number, expected: string): boolean {
  if (end - start !== expected.length) return false;
  for (let index = 0; index < expected.length; index++) {
    if (text.charCodeAt(start + index) !== expected.charCodeAt(index)) return false;
  }
  return true;
}

function parseHnToken(text: string, start: number, end: number, nodata: string): number {
  if (equalsToken(text, start, end, nodata)) return NODATA;
  let pos = start;
  let intPart = 0;
  let digits = 0;
  while (pos < end) {
    const ch = text.charCodeAt(pos);
    if (ch < DIGIT_0 || ch > DIGIT_9) break;
    intPart = intPart * 10 + (ch - DIGIT_0);
    digits++;
    if (intPart > 6553) return INVALID;
    pos++;
  }
  if (digits === 0) return INVALID;
  let frac = 0;
  if (pos < end) {
    if (text.charCodeAt(pos) !== DOT) return INVALID;
    pos++;
    if (pos !== end - 1) return INVALID;
    const ch = text.charCodeAt(pos);
    if (ch < DIGIT_0 || ch > DIGIT_9) return INVALID;
    frac = ch - DIGIT_0;
  }
  const tenths = intPart * 10 + frac;
  return tenths <= MAX_HN_TENTHS ? tenths : INVALID;
}

function parseUcToken(text: string, start: number, end: number, nodata: string): number {
  if (equalsToken(text, start, end, nodata)) return NODATA;
  if (start >= end) return INVALID;
  let value = 0;
  for (let pos = start; pos < end; pos++) {
    const ch = text.charCodeAt(pos);
    if (ch < DIGIT_0 || ch > DIGIT_9) return INVALID;
    value = value * 10 + (ch - DIGIT_0);
    if (value > MAX_UC_PCT) return INVALID;
  }
  return value;
}

function decodeUtf8(decoder: TextDecoder, bytes: Uint8Array, name: string): string {
  try {
    return decoder.decode(bytes);
  } catch (cause) {
    throw upstreamChanged(`KOSTRA entry ${name} is not valid UTF-8.`, undefined, { cause });
  }
}

function masksMatch(shared: KostraSlotMap, values: Int32Array, count: number): boolean {
  if (shared.cellCount !== count) return false;
  const { slots } = shared;
  for (let index = 0; index < KOSTRA_GRID_CELLS; index++) {
    const isPopulated = (values[index] ?? NODATA) >= 0;
    const sharedPopulated = (slots[index] ?? NODATA) >= 0;
    if (isPopulated !== sharedPopulated) return false;
  }
  return true;
}

function buildSlotMap(values: Int32Array): Int16Array {
  const slots = new Int16Array(KOSTRA_GRID_CELLS).fill(NODATA);
  let nextSlot = 0;
  for (let index = 0; index < KOSTRA_GRID_CELLS; index++) {
    if ((values[index] ?? NODATA) >= 0) {
      slots[index] = nextSlot++;
    }
  }
  return slots;
}

function verifyMonotonic(hnTenths: Uint16Array, cellCount: number, duration: KostraDuration): void {
  for (let slot = 0; slot < cellCount; slot++) {
    const base = slot * PERIOD_COUNT;
    for (let index = 0; index < PERIOD_COUNT - 1; index++) {
      const lower = hnTenths[base + index] ?? 0;
      const upper = hnTenths[base + index + 1] ?? 0;
      if (lower > upper) {
        const lowerT = KOSTRA_RETURN_PERIODS[index];
        const upperT = KOSTRA_RETURN_PERIODS[index + 1];
        throw upstreamChanged(
          `KOSTRA D${duration} depths decrease from T=${lowerT} (${lower / 10} mm) to T=${upperT} (${upper / 10} mm).`,
        );
      }
    }
  }
}
