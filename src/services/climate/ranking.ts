/**
 * @fileoverview Ranks the values of one station's record: all of them, or those of one calendar month. Values DWD objected
 * to are set apart. It also tells for which years there are no values, since a rank holds only for the years covered.
 * @module services/climate/ranking
 */

import type { ClimateInterval } from './elements.js';
import { isDoubtful } from './quality.js';
import { compareValues, type RankOrder, ranksAbove } from './ranking-parts.js';
import { type RecordValue, readValues, type SeriesRecord } from './series-record.js';
import { type StepRange, stepText } from './time-steps.js';

/** The daily, monthly or yearly values of a station, best first. Equal ones are in order of date. */
export interface RecordRanking {
  /** Values DWD objected to, which have no rank. */
  readonly doubtful: readonly DoubtfulValue[];
  readonly order: RankOrder;
  readonly ranked: readonly RecordValue[];
}

export type DoubtfulValue = RecordValue & { readonly flag: number };

export interface RankedValue extends RecordValue {
  /** Equal values share a rank, and the next one counts all before it: 1, 2, 2, 4. */
  readonly rank: number;
}

export interface RankingPage {
  /** All values DWD objected to that would rank on this page, best first. */
  readonly doubtful: readonly DoubtfulValue[];
  readonly hasMore: boolean;
  readonly rows: readonly RankedValue[];
}

const isObjectedTo = (value: RecordValue): value is DoubtfulValue => isDoubtful(value.flag);

/** @param month 1 to 12, to rank only this calendar month of every year. Yearly values have none. */
export function rankRecord(
  record: SeriesRecord,
  { month, order }: { month?: number | undefined; order: RankOrder },
): RecordRanking {
  const values = [...readValues(record)]
    .filter(({ step }) => month === undefined || monthOf(step, record.interval) === month)
    .sort((a, b) => compareValues[order](a.value, b.value) || a.step - b.step);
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
  const { interval, steps } = record;
  const isWanted = (step: number) => month === undefined || monthOf(step, interval) === month;
  const expected = new Map<number, number>();
  for (let step = life.from; step <= life.to; step++) {
    if (isWanted(step)) countUp(expected, yearOf(step, interval));
  }
  const present = new Map<number, number>();
  for (const step of steps) if (isWanted(step)) countUp(present, yearOf(step, interval));

  const withoutData: number[] = [];
  let incompleteCount = 0;
  for (const [year, count] of expected) {
    const found = present.get(year) ?? 0;
    if (found === 0) withoutData.push(year);
    else if (found < count) incompleteCount++;
  }
  return { incompleteCount, withoutData };
}

function countUp(counts: Map<number, number>, key: number): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function yearOf(step: number, interval: ClimateInterval): number {
  return Number(stepText(step, interval).slice(0, 4));
}

/** The calendar month of a day or month, 1 to 12. */
export function monthOf(step: number, interval: ClimateInterval): number {
  return Number(stepText(step, interval).slice(5, 7));
}
