/**
 * @fileoverview What the values of a period come to: their total, mean, highest and lowest, and for days how many reach a
 * threshold such as 30 °C. Every figure goes with the number of values behind it and the number the period should have.
 * @module services/climate/summarize-record
 */

import { type ClimateSeries, type ElementName, isCode, isSummed } from './elements.js';
import { isDoubtful } from './quality.js';
import type { SeriesRecord } from './series-record.js';
import { isNight, slotsIn } from './slots.js';
import { countSteps, type StepRange, stepText } from './time-steps.js';

interface Extreme {
  /** The first time it was reached, in the form of the interval. */
  time: string;
  value: number;
}

/** The `summary` block of a result, in its field names. */
export interface RecordSummary {
  /** Only for days of the elements in {@link DAY_COUNTS}. */
  day_counts?: { days: number; measure: string }[];
  highest: Extreme;
  lowest: Extreme;
  mean: number;
  /** For elements whose values add up over time. */
  total?: number;
  /** Hours whose value is a code and no amount, which no figure includes. Absent when there are none. */
  values_coded?: number;
  /** Values DWD objected to, which no figure includes. */
  values_doubtful: number;
  /** Values the whole period would have, also where it reaches beyond the record. */
  values_expected: number;
  /** Values behind every figure. */
  values_used: number;
}

interface DayCount {
  readonly counts: (value: number) => boolean;
  readonly measure: string;
}

/**
 * The days DWD counts, by the element that tells them, in the words of its normals. A day of rain has 0.1 mm or more at
 * DWD: https://www.dwd.de/DE/service/lexikon/begriffe/N/Niederschlagstag.html
 */
const DAY_COUNTS: Partial<Record<ElementName, readonly DayCount[]>> = {
  precipitation: [
    { counts: (value) => value >= 0.1, measure: 'days with 0.1 mm or more' },
    { counts: (value) => value >= 10, measure: 'days with 10 mm or more' },
    { counts: (value) => value >= 20, measure: 'days with 20 mm or more' },
  ],
  temperature_max: [
    { counts: (value) => value >= 25, measure: 'summer days, with a maximum of 25 °C or more' },
    { counts: (value) => value >= 30, measure: 'hot days, with a maximum of 30 °C or more' },
    { counts: (value) => value < 0, measure: 'ice days, with a maximum below 0 °C' },
  ],
  temperature_min: [
    { counts: (value) => value < 0, measure: 'frost days, with a minimum below 0 °C' },
    { counts: (value) => value >= 20, measure: 'tropical nights, with a minimum of 20 °C or more' },
  ],
};

/**
 * Sums up a record that was cut to `period`. Codes and values DWD objected to are left out and counted. Hours of sunshine
 * at night, which most of the record lacks, are left out too.
 * @returns `undefined` when no value is left, and for a direction, whose mean and extremes mean nothing
 */
export function summarizeRecord(
  { flags, steps, values }: SeriesRecord,
  series: ClimateSeries,
  period: StepRange,
): RecordSummary | undefined {
  const { element, interval } = series;
  if (element === 'wind_direction') return;
  const dayCounts = interval === 'day' ? (DAY_COUNTS[element] ?? []) : [];
  const days = dayCounts.map(() => 0);
  let coded = 0;
  let doubtful = 0;
  let used = 0;
  let sum = 0;
  let highest = { step: 0, value: -Infinity };
  let lowest = { step: 0, value: Infinity };

  // An hourly record has up to a million values, so they are read from the arrays, not one object each.
  for (let at = 0; at < steps.length; at++) {
    const step = steps[at] as number;
    const value = values[at] as number;
    if (isNight(step, series)) continue;
    if (isCode(value, series)) {
      coded++;
      continue;
    }
    if (isDoubtful(flags[at])) {
      doubtful++;
      continue;
    }
    used++;
    sum += value;
    if (value > highest.value) highest = { step, value };
    if (value < lowest.value) lowest = { step, value };
    for (let index = 0; index < dayCounts.length; index++) {
      if (dayCounts[index]?.counts(value)) days[index] = (days[index] ?? 0) + 1;
    }
  }
  if (used === 0) return;

  const toExtreme = ({ step, value }: typeof highest): Extreme => ({
    time: stepText(step, interval),
    value,
  });
  return {
    values_used: used,
    values_expected: countSteps(slotsIn(period, series)),
    values_doubtful: doubtful,
    ...(coded > 0 && { values_coded: coded }),
    ...(isSummed(element) && { total: roundTotal(sum) }),
    mean: Number((sum / used).toFixed(2)),
    highest: toExtreme(highest),
    lowest: toExtreme(lowest),
    ...(dayCounts.length > 0 && {
      day_counts: dayCounts.map(({ measure }, index) => ({ days: days[index] ?? 0, measure })),
    }),
  };
}

/** A sentence on the codes in a record that was cut to its period, which {@link summarizeRecord} leaves out. */
export function describeCodes(
  { flags, values }: SeriesRecord,
  series: ClimateSeries,
): string | undefined {
  const codes = new Set<number>();
  let coded = 0;
  let hasUsable = false;
  for (let at = 0; at < values.length; at++) {
    const value = values[at] as number;
    if (isCode(value, series)) {
      codes.add(value);
      coded++;
    } else {
      hasUsable ||= !isDoubtful(flags[at]);
    }
  }
  if (coded === 0) return;
  const [hours, these] = coded === 1 ? ['1 hour', 'this hour'] : [`${coded} hours`, 'these hours'];
  const written = [...codes].sort((a, b) => a - b).join(' or ');
  const left = hasUsable
    ? `summary leaves ${these} out, and its mean is that of the others`
    : 'No usable value is left for a summary';
  return `${series.element} is ${written} in ${hours} of this period. That is a code and no amount of cloud, mostly for fog, though automatic stations often give it without fog. ${left}. Interval day has the cloud cover of whole days, at most stations.`;
}

/** Sums of decimal fractions are not exact. DWD gives three decimals at most. */
export const roundTotal = (sum: number): number => Number(sum.toFixed(3));
