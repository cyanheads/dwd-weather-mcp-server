/**
 * @fileoverview Ranks the values of one station's record: all of them, or those of one calendar month. Values DWD objected
 * to are set apart. It also tells for which years there are no values, since a rank holds only for the years covered.
 * @module services/climate/ranking
 */

import { daysInMonth } from '@/services/time/calendar-date.js';
import type { ClimateInterval } from './elements.js';
import { isObjectedTo } from './quality.js';
import { compareValues, type Ranked, type RankOrder, ranksAbove } from './ranking-parts.js';
import { type RecordValue, readValues, type SeriesRecord, sliceRecord } from './series-record.js';
import {
  countSteps,
  datesOfSteps,
  intersectSteps,
  type StepRange,
  stepText,
  toStep,
} from './time-steps.js';

/** The daily, monthly or yearly values of a station, best first. Equal ones are in order of date. */
export interface RecordRanking {
  /** Values DWD objected to, which have no rank. */
  readonly doubtful: readonly DoubtfulValue[];
  readonly order: RankOrder;
  readonly ranked: readonly RecordValue[];
}

export type DoubtfulValue = RecordValue & { readonly flag: number };

export type RankedValue = Ranked<RecordValue>;

export interface RankingPage {
  /** All values DWD objected to that would rank on this page, best first. */
  readonly doubtful: readonly DoubtfulValue[];
  readonly hasMore: boolean;
  readonly rows: readonly RankedValue[];
}

/** @param month 1 to 12, to rank only this calendar month of every year. Yearly values have none. */
export function rankRecord(
  record: SeriesRecord,
  { month, order }: { month?: number | undefined; order: RankOrder },
): RecordRanking {
  const values = [...valuesOf(record, month)].sort(
    (a, b) => compareValues[order](a.value, b.value) || a.step - b.step,
  );
  return {
    doubtful: values.filter(isObjectedTo),
    order,
    ranked: values.filter((value) => !isObjectedTo(value)),
  };
}

/** The rank a value has, or would have if it were added: one more than the number of better values. */
export function rankOf({ order, ranked }: RecordRanking, value: number): number {
  let from = 0;
  let to = ranked.length;
  while (from < to) {
    const middle = Math.floor((from + to) / 2);
    const other = ranked[middle];
    if (other && ranksAbove[order](other.value, value)) from = middle + 1;
    else to = middle;
  }
  return from + 1;
}

export function pageOf(
  ranking: RecordRanking,
  { limit, offset }: { limit: number; offset: number },
): RankingPage {
  const end = offset + limit;
  const { length } = ranking.ranked;
  const hasMore = end < length;
  const isPastEnd = offset > 0 && offset >= length;
  return {
    doubtful: ranking.doubtful.filter(({ value }) => {
      const rank = rankOf(ranking, value);
      // One that is worse than every ranked value is on the last page.
      return !isPastEnd && rank > offset && (rank <= end || !hasMore);
    }),
    hasMore,
    rows: ranking.ranked
      .slice(offset, end)
      .map((row) => ({ ...row, rank: rankOf(ranking, row.value) })),
  };
}

export interface RecordYears {
  /** Number of years in which some values are missing, but not all. */
  readonly incompleteCount: number;
  /** Ascending. */
  readonly withoutData: readonly number[];
}

/**
 * The years a record lacks, between its first and its last value. What a year has before the first or after the last value
 * is not missing.
 * @param life first and last step of the record
 * @param month 1 to 12, to look only at this calendar month of every year
 */
export function findMissingYears(
  record: SeriesRecord,
  life: StepRange,
  month?: number,
): RecordYears {
  const withoutData: number[] = [];
  let incompleteCount = 0;
  for (const [year, steps] of stepsByYear(life, record.interval, month)) {
    const found = sliceRecord(record, steps).steps.length;
    if (found === 0) withoutData.push(year);
    else if (found < countSteps(steps)) incompleteCount++;
  }
  return { incompleteCount, withoutData };
}

/** The part of each year that lies in a range, or of one calendar month of each year. Years without any are left out. */
function* stepsByYear(
  range: StepRange,
  interval: ClimateInterval,
  month?: number,
): Generator<[year: number, steps: StepRange]> {
  if (countSteps(range) === 0) return;
  const { first, last } = datesOfSteps(range, interval);
  const [from, to] = [month ?? 1, month ?? 12].map((it) => String(it).padStart(2, '0'));
  for (let year = Number(first.slice(0, 4)); year <= Number(last.slice(0, 4)); year++) {
    const begin = toStep(`${year}-${from}-01`.slice(0, interval === 'year' ? 4 : 10), interval);
    const end = toStep(
      `${year}-${to}-${daysInMonth(year, month ?? 12)}`.slice(0, interval === 'year' ? 4 : 10),
      interval,
    );
    const steps = intersectSteps(range, { from: begin, to: end });
    if (countSteps(steps) > 0) yield [year, steps];
  }
}

/** The values of a record, or those of one calendar month of every year. */
function* valuesOf(record: SeriesRecord, month?: number): Generator<RecordValue> {
  const [from, to] = [record.steps.at(0), record.steps.at(-1)];
  if (month === undefined || from === undefined || to === undefined) yield* readValues(record);
  else {
    for (const [, steps] of stepsByYear({ from, to }, record.interval, month)) {
      yield* readValues(sliceRecord(record, steps));
    }
  }
}

/**
 * The rank a value has among those of one calendar month, one more than the number of better values, and how many values
 * are ranked there.
 */
export function rankInMonth(
  record: SeriesRecord,
  { month, order, value }: { month: number; order: RankOrder; value: number },
): { of: number; rank: number } {
  let of = 0;
  let rank = 1;
  for (const other of valuesOf(record, month)) {
    if (isObjectedTo(other)) continue;
    of++;
    if (ranksAbove[order](other.value, value)) rank++;
  }
  return { of, rank };
}

/** The calendar month of a day or month, 1 to 12. */
export function monthOf(step: number, interval: ClimateInterval): number {
  return Number(stepText(step, interval).slice(5, 7));
}
