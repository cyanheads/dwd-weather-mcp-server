/**
 * @fileoverview Process-lifetime cache for KOSTRA-DWD-2020 duration archives, two-at-a-time
 * loading, and non-extrapolating rain return-period bracketing.
 * @module services/kostra/return-periods
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwd } from '@/services/dwd/dwd-client.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import type { KostraCell } from './epsg3035.js';
import {
  formatDurationLabel,
  isKostraDuration,
  KOSTRA_DURATIONS,
  type KostraDuration,
  type KostraDurationGrid,
  type KostraReturnPeriod,
  type KostraSlotMap,
  lookupCell,
  parseKostraArchive,
  type ReturnPeriodValue,
} from './kostra-grid.js';

export const KOSTRA_ASC_ROOT =
  '/climate_environment/CDC/grids_germany/return_periods/precipitation/KOSTRA/KOSTRA_DWD_2020/asc';

/** Path on `opendata.dwd.de` for one KOSTRA-DWD-2020 ESRI ASCII Grid archive. */
export function kostraArchivePath(duration: KostraDuration): string {
  return `${KOSTRA_ASC_ROOT}/StatRR_KOSTRA-DWD-2020_D${String(duration).padStart(5, '0')}_ASC.zip`;
}

let sharedSlotMap: KostraSlotMap | undefined;

const durationGrids = new SharedLoad<KostraDurationGrid>({
  freshUntil: () => undefined,
  keepOldForMs: Number.POSITIVE_INFINITY,
  load: (key, deadline) => {
    const duration = Number(key);
    if (!isKostraDuration(duration)) {
      throw new Error(`Invalid KOSTRA duration key: ${key}`);
    }
    return fetchDwd(
      {
        limit: 'kostra_zip',
        parse: ({ bytes }) => {
          const { grid } = parseKostraArchive(bytes, duration, sharedSlotMap);
          sharedSlotMap ??= { cellCount: grid.cellCount, slots: grid.slots };
          return grid;
        },
        path: kostraArchivePath(duration),
        source: 'rain_return_periods',
      },
      deadline,
    );
  },
  maxEntries: KOSTRA_DURATIONS.length,
  refresh: 'wait',
  source: 'rain_return_periods',
});

/** Return-period row for one duration at one grid cell. */
export interface KostraDurationValues {
  readonly durationLabel: string;
  readonly durationMinutes: KostraDuration;
  readonly returnPeriods: readonly ReturnPeriodValue[];
}

/** Loads (or serves from the process-lifetime cache) one duration's compact KOSTRA grid. */
export async function getKostraDurationGrid(
  duration: KostraDuration,
  deadline: Deadline,
): Promise<KostraDurationGrid> {
  const { value } = await durationGrids.get(String(duration), deadline);
  return value;
}

/**
 * Reads return periods for one grid cell across the requested durations in caller order.
 * Uncached durations are loaded two at a time (matching `regional-series.ts`) so a cold
 * 22-duration request never floods `opendata.dwd.de`'s queue.
 * Returns `undefined` when the cell has no published KOSTRA values (sea or unpopulated border/foreign cell).
 */
export async function getKostraReturnPeriods(
  cell: KostraCell,
  durations: readonly KostraDuration[],
  deadline: Deadline,
): Promise<readonly KostraDurationValues[] | undefined> {
  const rows: KostraDurationValues[] = [];
  for (let at = 0; at < durations.length; at += 2) {
    const pair = durations.slice(at, at + 2);
    const grids = await Promise.all(
      pair.map((duration) => getKostraDurationGrid(duration, deadline)),
    );
    for (const grid of grids) {
      const returnPeriods = lookupCell(grid, cell);
      if (!returnPeriods) return;
      rows.push({
        durationLabel: formatDurationLabel(grid.duration),
        durationMinutes: grid.duration,
        returnPeriods,
      });
    }
  }
  return rows;
}

export const ASSESSMENT_STATUSES = ['below_1_year', 'exact', 'between', 'above_100_years'] as const;

export type AssessmentStatus = (typeof ASSESSMENT_STATUSES)[number];

/** Bracketing classification of a caller-supplied rainfall amount without extrapolation. */
export interface RainAssessment {
  readonly amountMm?: number;
  readonly durationMinutes: KostraDuration;
  readonly lowerAmountMm?: number;
  readonly lowerReturnPeriodYears?: KostraReturnPeriod;
  readonly lowerTolerancePct?: number;
  readonly rainMm: number;
  readonly returnPeriodYears?: KostraReturnPeriod;
  readonly status: AssessmentStatus;
  readonly summary: string;
  readonly tolerancePct?: number;
  readonly upperAmountMm?: number;
  readonly upperReturnPeriodYears?: KostraReturnPeriod;
  readonly upperTolerancePct?: number;
}

/**
 * Classifies `rainMm` against the 9 KOSTRA return periods (1 to 100 years) without extrapolating
 * below 1 year or above 100 years.
 */
export function assessRain(
  rainMm: number,
  durationMinutes: KostraDuration,
  periods: readonly ReturnPeriodValue[],
): RainAssessment {
  const first = periods[0];
  const last = periods.at(-1);
  if (!first || !last) {
    throw new Error('KOSTRA return periods cannot be empty.');
  }

  if (rainMm < first.amountMm) {
    return {
      durationMinutes,
      rainMm,
      status: 'below_1_year',
      summary: 'more often than once a year',
      upperAmountMm: first.amountMm,
      upperReturnPeriodYears: first.returnPeriodYears,
      upperTolerancePct: first.tolerancePct,
    };
  }

  if (rainMm > last.amountMm) {
    return {
      durationMinutes,
      lowerAmountMm: last.amountMm,
      lowerReturnPeriodYears: last.returnPeriodYears,
      lowerTolerancePct: last.tolerancePct,
      rainMm,
      status: 'above_100_years',
      summary: 'rarer than once in 100 years',
    };
  }

  const exact = periods.find(({ amountMm }) => rainMm === amountMm);
  if (exact) {
    const years = exact.returnPeriodYears;
    return {
      amountMm: exact.amountMm,
      durationMinutes,
      rainMm,
      returnPeriodYears: years,
      status: 'exact',
      summary: years === 1 ? 'once a year' : `once in ${years} years`,
      tolerancePct: exact.tolerancePct,
    };
  }

  for (let index = 0; index < periods.length - 1; index++) {
    const lower = periods[index];
    const upper = periods[index + 1];
    if (lower && upper && rainMm > lower.amountMm && rainMm < upper.amountMm) {
      const lowerWords =
        lower.returnPeriodYears === 1 ? 'once a year' : `once in ${lower.returnPeriodYears} years`;
      return {
        durationMinutes,
        lowerAmountMm: lower.amountMm,
        lowerReturnPeriodYears: lower.returnPeriodYears,
        lowerTolerancePct: lower.tolerancePct,
        rainMm,
        status: 'between',
        summary: `between ${lowerWords} and once in ${upper.returnPeriodYears} years`,
        upperAmountMm: upper.amountMm,
        upperReturnPeriodYears: upper.returnPeriodYears,
        upperTolerancePct: upper.tolerancePct,
      };
    }
  }

  throw new Error(`Could not bracket ${rainMm} mm against KOSTRA return periods.`);
}
