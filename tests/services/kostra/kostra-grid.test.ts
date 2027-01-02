/**
 * @fileoverview KOSTRA-DWD-2020 ESRI ASCII Grid scanning, selective ZIP unpacking, compact
 * typed-array storage, strict nodata/monotonicity checks, and 64× linear-time CPU growth bounds.
 * @module tests/services/kostra/kostra-grid.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import type { KostraCell } from '@/services/kostra/epsg3035.js';
import {
  type AsciiGridSpec,
  formatDurationLabel,
  isKostraDuration,
  KOSTRA_DURATIONS,
  lookupCell,
  parseKostraArchive,
  scanAsciiGrid,
} from '@/services/kostra/kostra-grid.js';
import { zipFile } from '../../helpers/zip-file.js';
import { buildKostraZip, type CellFixture } from './kostra-fixture.js';

const SMALL_HN_SPEC: AsciiGridSpec = {
  cellsize: 5_000,
  cols: 3,
  kind: 'hn',
  nodata: '-99.9',
  rows: 2,
  xllcorner: 3_600_000,
  yllcorner: 2_300_000,
};

const SMALL_UC_SPEC: AsciiGridSpec = {
  ...SMALL_HN_SPEC,
  kind: 'uc',
  nodata: '-99',
};

function smallHeader(spec: AsciiGridSpec, eol = '\n'): string {
  return [
    `ncols ${spec.cols}`,
    `nrows ${spec.rows}`,
    `xllcorner ${spec.xllcorner}`,
    `yllcorner ${spec.yllcorner}`,
    `cellsize ${spec.cellsize}`,
    `nodata_value ${spec.nodata}`,
  ].join(eol);
}

function scanAll(text: string, spec: AsciiGridSpec): number[] {
  const out = new Array<number>(spec.cols * spec.rows);
  scanAsciiGrid(text, spec, (index, value) => {
    out[index] = value;
  });
  return out;
}

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return 'no error';
}

const changed = (message?: RegExp) => ({
  code: JsonRpcErrorCode.SerializationError,
  data: { reason: 'upstream_changed' },
  ...(message && { message: expect.stringMatching(message) }),
});

describe('durations and labels', () => {
  it('recognizes all 22 KOSTRA durations and rejects others', () => {
    expect(KOSTRA_DURATIONS).toHaveLength(22);
    for (const duration of KOSTRA_DURATIONS) {
      expect(isKostraDuration(duration)).toBe(true);
    }
    for (const invalid of [-5, 0, 1, 7, 61, 1000, 1441, 20000]) {
      expect(isKostraDuration(invalid)).toBe(false);
    }
  });

  it('formats duration labels cleanly across minutes, hours, and days', () => {
    expect(formatDurationLabel(5)).toBe('5 min');
    expect(formatDurationLabel(45)).toBe('45 min');
    expect(formatDurationLabel(60)).toBe('1 h');
    expect(formatDurationLabel(90)).toBe('1.5 h');
    expect(formatDurationLabel(1440)).toBe('24 h');
    expect(formatDurationLabel(2880)).toBe('48 h (2 d)');
    expect(formatDurationLabel(10080)).toBe('168 h (7 d)');
  });
});

describe('scanAsciiGrid', () => {
  it('parses valid Hn and UC grids with LF, CRLF, tabs, and case-insensitive header keys', () => {
    const hnLf = `${smallHeader(SMALL_HN_SPEC)}\n-99.9 0 0.0\n14.7 6553.5 15 \n`;
    expect(scanAll(hnLf, SMALL_HN_SPEC)).toEqual([-1, 0, 0, 147, 65_535, 150]);

    const hnCrlf = `${smallHeader(SMALL_HN_SPEC, '\r\n').replace('ncols', 'NCOLS').replace('nodata_value', 'NODATA_value')}\r\n  -99.9\t1.2  3\r\n4.5 6.7 -99.9  \r\n`;
    expect(scanAll(hnCrlf, SMALL_HN_SPEC)).toEqual([-1, 12, 30, 45, 67, -1]);

    const uc = `${smallHeader(SMALL_UC_SPEC)}\n-99 0 6\n48 255 -99\n`;
    expect(scanAll(uc, SMALL_UC_SPEC)).toEqual([-1, 0, 6, 48, 255, -1]);
  });

  it.each<[string, string, AsciiGridSpec]>([
    ['empty text', '', SMALL_HN_SPEC],
    [
      'missing trailing newline',
      `${smallHeader(SMALL_HN_SPEC)}\n-99.9 1.0 2.0\n3.0 4.0 5.0`,
      SMALL_HN_SPEC,
    ],
    ['truncated header', 'ncols 3\nnrows 2\n', SMALL_HN_SPEC],
    [
      'wrong ncols',
      `${smallHeader(SMALL_HN_SPEC).replace('ncols 3', 'ncols 4')}\n1 2 3\n4 5 6\n`,
      SMALL_HN_SPEC,
    ],
    [
      'wrong xllcorner',
      `${smallHeader(SMALL_HN_SPEC).replace('3600000', '3500000')}\n1 2 3\n4 5 6\n`,
      SMALL_HN_SPEC,
    ],
    [
      'wrong nodata_value',
      `${smallHeader(SMALL_HN_SPEC).replace('-99.9', '-999')}\n1 2 3\n4 5 6\n`,
      SMALL_HN_SPEC,
    ],
    [
      'extra header token',
      `${smallHeader(SMALL_HN_SPEC).replace('ncols 3', 'ncols 3 extra')}\n1 2 3\n4 5 6\n`,
      SMALL_HN_SPEC,
    ],
    ['too few rows', `${smallHeader(SMALL_HN_SPEC)}\n1.0 2.0 3.0\n`, SMALL_HN_SPEC],
    [
      'extra row',
      `${smallHeader(SMALL_HN_SPEC)}\n1.0 2.0 3.0\n4.0 5.0 6.0\n7.0 8.0 9.0\n`,
      SMALL_HN_SPEC,
    ],
    ['too few columns', `${smallHeader(SMALL_HN_SPEC)}\n1.0 2.0\n4.0 5.0 6.0\n`, SMALL_HN_SPEC],
    [
      'too many columns',
      `${smallHeader(SMALL_HN_SPEC)}\n1.0 2.0 3.0 4.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'negative Hn non-sentinel',
      `${smallHeader(SMALL_HN_SPEC)}\n-0.1 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'UC sentinel inside Hn grid',
      `${smallHeader(SMALL_HN_SPEC)}\n-99 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'two decimal places in Hn',
      `${smallHeader(SMALL_HN_SPEC)}\n12.34 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'trailing dot in Hn',
      `${smallHeader(SMALL_HN_SPEC)}\n12. 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'leading dot in Hn',
      `${smallHeader(SMALL_HN_SPEC)}\n.5 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'scientific notation in Hn',
      `${smallHeader(SMALL_HN_SPEC)}\n1e2 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'Uint16 overflow in Hn',
      `${smallHeader(SMALL_HN_SPEC)}\n6553.6 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    [
      'non-numeric Hn token',
      `${smallHeader(SMALL_HN_SPEC)}\nNaN 2.0 3.0\n4.0 5.0 6.0\n`,
      SMALL_HN_SPEC,
    ],
    ['decimal in UC grid', `${smallHeader(SMALL_UC_SPEC)}\n12.5 10 10\n10 10 10\n`, SMALL_UC_SPEC],
    [
      'negative UC non-sentinel',
      `${smallHeader(SMALL_UC_SPEC)}\n-1 10 10\n10 10 10\n`,
      SMALL_UC_SPEC,
    ],
    [
      'Uint8 overflow in UC grid',
      `${smallHeader(SMALL_UC_SPEC)}\n256 10 10\n10 10 10\n`,
      SMALL_UC_SPEC,
    ],
  ])('refuses %s as upstream_changed', (_what, text, spec) => {
    expect(failureOf(() => scanAll(text, spec))).toMatchObject(changed());
  });
});

describe('parseKostraArchive', () => {
  const AHRBRUECK: KostraCell = { col: 101, indexRc: '150101', row: 150 };
  const BLANKENHEIM: KostraCell = { col: 97, indexRc: '152097', row: 152 };
  const ZURICH: KostraCell = { col: 122, indexRc: '220122', row: 220 };

  const D60_FIXTURES: readonly CellFixture[] = [
    {
      cell: AHRBRUECK,
      hn: [14.7, 18.6, 20.8, 23.6, 26.9, 30.8, 33.4, 37.1, 42.3],
      uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
    },
    {
      cell: BLANKENHEIM,
      hn: [15.0, 19.0, 21.4, 24.3, 27.8, 31.8, 34.5, 38.4, 43.8],
      uc: [14, 15, 16, 17, 18, 19, 20, 21, 22],
    },
  ];

  const D1440_FIXTURES: readonly CellFixture[] = [
    {
      cell: AHRBRUECK,
      hn: [32.3, 41.0, 45.9, 52.0, 59.2, 67.8, 73.5, 81.6, 92.9],
      uc: [11, 12, 13, 14, 16, 17, 17, 18, 18],
    },
    {
      cell: BLANKENHEIM,
      hn: [34.7, 44.3, 49.7, 56.4, 64.3, 73.8, 80.1, 89.0, 101.4],
      uc: [9, 10, 11, 12, 13, 14, 15, 15, 16],
    },
  ];

  it('skips Rn_* entries, compacts populated cells, reuses shared slot map, and never leaks nodata', () => {
    // Prove Rn_* is never inflated by giving it an oversized declaredBytes (above 15 MB limit).
    const zip60 = buildKostraZip(60, D60_FIXTURES, {
      rnEntryOverride: (name) => ({ content: 'unused', declaredBytes: 50_000_000, name }),
    });
    const parsed60 = parseKostraArchive(zip60, 60);
    expect(parsed60.reusedSharedSlots).toBe(false);
    expect(parsed60.grid.cellCount).toBe(2);
    expect(parsed60.grid.slots.byteLength).toBe(180_000);
    expect(parsed60.grid.hnTenths.byteLength).toBe(2 * 9 * 2);
    expect(parsed60.grid.ucPct.byteLength).toBe(2 * 9);

    const ahr60 = lookupCell(parsed60.grid, AHRBRUECK);
    expect(ahr60).toHaveLength(9);
    expect(ahr60![0]).toEqual({ amountMm: 14.7, returnPeriodYears: 1, tolerancePct: 15 });
    expect(ahr60![4]).toEqual({ amountMm: 26.9, returnPeriodYears: 10, tolerancePct: 21 });
    expect(ahr60![8]).toEqual({ amountMm: 42.3, returnPeriodYears: 100, tolerancePct: 24 });
    expect(lookupCell(parsed60.grid, ZURICH)).toBeUndefined();

    // Second duration with matching populated mask reuses the exact same Int16Array instance.
    const zip1440 = buildKostraZip(1440, D1440_FIXTURES);
    const parsed1440 = parseKostraArchive(zip1440, 1440, {
      cellCount: parsed60.grid.cellCount,
      slots: parsed60.grid.slots,
    });
    expect(parsed1440.reusedSharedSlots).toBe(true);
    expect(parsed1440.grid.slots).toBe(parsed60.grid.slots);
    expect(lookupCell(parsed1440.grid, BLANKENHEIM)![8]).toEqual({
      amountMm: 101.4,
      returnPeriodYears: 100,
      tolerancePct: 16,
    });

    // Different populated mask allocates its own Int16Array without corrupting the shared one.
    const zipDifferent = buildKostraZip(5, [D60_FIXTURES[0]!]);
    const parsedDiff = parseKostraArchive(zipDifferent, 5, {
      cellCount: parsed60.grid.cellCount,
      slots: parsed60.grid.slots,
    });
    expect(parsedDiff.reusedSharedSlots).toBe(false);
    expect(parsedDiff.grid.slots).not.toBe(parsed60.grid.slots);
    expect(lookupCell(parsedDiff.grid, AHRBRUECK)![0]!.amountMm).toBe(14.7);
    expect(lookupCell(parsedDiff.grid, BLANKENHEIM)).toBeUndefined();
  });

  it('refuses archives with missing entries, partial nodata, non-monotonic depths, empty mask, or bad UTF-8', () => {
    const missingUc = buildKostraZip(60, D60_FIXTURES, {
      omitEntries: ['UC_KOSTRA-DWD-2020_D00060_T100.asc'],
    });
    expect(failureOf(() => parseKostraArchive(missingUc, 60))).toMatchObject(
      changed(/missing entries.*UC_D00060_T100/),
    );

    const partialNodata = buildKostraZip(60, [
      {
        cell: AHRBRUECK,
        hn: [14.7, 18.6, 20.8, 23.6, '-99.9', 30.8, 33.4, 37.1, 42.3],
        uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
      },
    ]);
    expect(failureOf(() => parseKostraArchive(partialNodata, 60))).toMatchObject(
      changed(/missing value.*Hn_KOSTRA-DWD-2020_D00060_T010\.asc/),
    );

    const extraCellInUc = buildKostraZip(60, [
      {
        cell: AHRBRUECK,
        hn: [14.7, 18.6, 20.8, 23.6, 26.9, 30.8, 33.4, 37.1, 42.3],
        uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
      },
      {
        cell: ZURICH,
        hn: ['-99.9', '-99.9', '-99.9', '-99.9', '-99.9', '-99.9', '-99.9', '-99.9', '-99.9'],
        uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
      },
    ]);
    expect(failureOf(() => parseKostraArchive(extraCellInUc, 60))).toMatchObject(
      changed(/inconsistent nodata mask/),
    );

    const nonMonotonic = buildKostraZip(60, [
      {
        cell: AHRBRUECK,
        hn: [14.7, 18.6, 20.8, 28.0, 26.9, 30.8, 33.4, 37.1, 42.3],
        uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
      },
    ]);
    expect(failureOf(() => parseKostraArchive(nonMonotonic, 60))).toMatchObject(
      changed(/depths decrease from T=5/),
    );

    const emptyMask = buildKostraZip(60, []);
    expect(failureOf(() => parseKostraArchive(emptyMask, 60))).toMatchObject(
      changed(/no populated cells/),
    );

    const badUtf8 = zipFile([
      {
        content: Uint8Array.from([0xff, 0xfe, 0x0a]),
        name: 'Hn_KOSTRA-DWD-2020_D00060_T001.asc',
      },
    ]);
    expect(failureOf(() => parseKostraArchive(badUtf8, 60))).toMatchObject(
      changed(/not valid UTF-8/),
    );
  });
});

describe('scanAsciiGrid linear-time CPU growth (64×)', () => {
  const SIZES = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000] as const;
  const MIN_BASE_MICROS = 2_000;
  const MAX_GROWTH_RATIO = 256;

  function measureMicros(run: () => void, iterations: number): number {
    const start = process.threadCpuUsage();
    for (let index = 0; index < iterations; index++) run();
    const { system, user } = process.threadCpuUsage(start);
    return system + user;
  }

  function leastMicros(run: () => void, iterations: number): number {
    return Math.min(...Array.from({ length: 3 }, () => measureMicros(run, iterations)));
  }

  function assertLinearGrowth(
    build: (size: number) => { readonly spec: AsciiGridSpec; readonly text: string },
    expectFailure = false,
  ): void {
    const cases = SIZES.map((size) => build(size));
    const exec = (entry: { readonly spec: AsciiGridSpec; readonly text: string }) => {
      if (expectFailure) {
        try {
          scanAsciiGrid(entry.text, entry.spec, () => {});
        } catch {
          // Expected rejection after scanning the input.
        }
      } else {
        scanAsciiGrid(entry.text, entry.spec, () => {});
      }
    };

    // Warm up JIT and find an iteration count above timer noise at 5k.
    const first = cases[0]!;
    exec(first);
    let iterations = 1;
    while (measureMicros(() => exec(first), iterations) < MIN_BASE_MICROS) iterations *= 2;

    const times = cases.map((entry) => leastMicros(() => exec(entry), iterations));
    const base = times[0]!;
    const largest = times.at(-1)!;
    // Per-size sanity check + 64× end-to-end ratio (< 256 rules out quadratic O(N^2) = 4096×).
    for (const micros of times) {
      expect(micros).toBeGreaterThanOrEqual(0);
    }
    expect(largest / base).toBeLessThan(MAX_GROWTH_RATIO);
  }

  it.each<[string, (size: number) => { spec: AsciiGridSpec; text: string }, boolean]>([
    [
      'long single line of leading spaces ending in LF',
      (size) => {
        const spec: AsciiGridSpec = { ...SMALL_HN_SPEC, cols: 1, rows: 1 };
        return { spec, text: `${smallHeader(spec)}\n${' '.repeat(size)}14.7\n` };
      },
      false,
    ],
    [
      'long single line of tokens ending in LF',
      (size) => {
        const spec: AsciiGridSpec = { ...SMALL_HN_SPEC, cols: size, rows: 1 };
        return {
          spec,
          text: `${smallHeader(spec)}\n${Array.from({ length: size }, () => '14.7').join(' ')}\n`,
        };
      },
      false,
    ],
    [
      'repeated CRLF lines with horizontal padding',
      (size) => {
        const spec: AsciiGridSpec = { ...SMALL_HN_SPEC, cols: 1, rows: size };
        return { spec, text: `${smallHeader(spec, '\r\n')}\r\n${'  14.7  \r\n'.repeat(size)}` };
      },
      false,
    ],
    [
      'repeated blank-ish CRLF trailing scan on oversized header line',
      (size) => {
        const spec: AsciiGridSpec = { ...SMALL_HN_SPEC, cols: 1, rows: 1 };
        return {
          spec,
          text: `ncols ${' '.repeat(size)}1\r\n${'  \r\n'.repeat(16)}`,
        };
      },
      true,
    ],
    [
      'long near-nodata prefix token (-99.9...)',
      (size) => {
        const spec: AsciiGridSpec = { ...SMALL_HN_SPEC, cols: 1, rows: 1 };
        return { spec, text: `${smallHeader(spec)}\n-99.${'9'.repeat(size)}\n` };
      },
      true,
    ],
  ])(
    'stays linear from 5k to 320k for %s',
    (_label, build, expectFailure) => {
      assertLinearGrowth(build, expectFailure);
    },
    0,
  );
});
