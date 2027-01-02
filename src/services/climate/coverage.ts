/**
 * @fileoverview How much of a period a station's record fills, and why the rest is missing. DWD answers an element that was
 * never measured, a gap and a date not published yet with the same empty table; its inventory tells them apart.
 * @module services/climate/coverage
 */

import { isReporting, type RecordSpan } from '@/services/stations/inventory.js';
import {
  type ClimateInterval,
  type ClimateSeries,
  type ElementName,
  getClimateElement,
} from './elements.js';
import { type SeriesRecord, sliceRecord } from './series-record.js';
import {
  findGaps,
  isNight,
  mayLackNights,
  slotFrom,
  slotsIn,
  slotToStep,
  slotUpTo,
} from './slots.js';
import {
  countSteps,
  currentStep,
  intersectSteps,
  type StepRange,
  stepText,
  toStep,
} from './time-steps.js';

/** What a record says about a period. The last two are the ordinary ones. */
export const SERIES_STATUSES = [
  'not_measured',
  'before_record_start',
  'not_published_yet',
  'record_ended',
  'gap',
  'has_gaps',
  'complete',
] as const;
export type SeriesStatus = (typeof SERIES_STATUSES)[number];

/** The `coverage` block of a result, in its field names. Times have the form of the interval. */
export interface CoverageBlock {
  /** Of hourly sunshine only the hours that end at 03 to 20 UTC count, here and in `present` and `missing`. */
  expected: number;
  /** First value of the whole record, which can lie outside the period. */
  first: string;
  gap_count: number;
  /** The longest ones, in time order. */
  gaps: { from: string; missing: number; to: string }[];
  /** Last value of the whole record. */
  last: string;
  present: number;
}

export interface CoverageRequest {
  readonly element: ElementName;
  readonly interval: ClimateInterval;
  readonly now: Date;
  readonly period: StepRange;
  /** Values known of the series. Those outside the period show how far a gap reaches beyond it. */
  readonly record: SeriesRecord;
  /** From the inventory, which was read: `undefined` means that the station never measured the element. */
  readonly span: RecordSpan | undefined;
}

export interface SeriesCoverage {
  /** For the period, or the part of it that the record reaches. Absent when the element was never measured. */
  readonly coverage?: CoverageBlock;
  /** One sentence for each thing that is missing at an end of the period or throughout it. */
  readonly notices: readonly string[];
  readonly status: SeriesStatus;
}

const MOST_GAPS = 20;

/** Compares a record with a period. Nothing is read from DWD here. */
export function describeCoverage(request: CoverageRequest): SeriesCoverage {
  const { interval, now, period, record, span } = request;
  if (!span) return { notices: [], status: 'not_measured' };

  // The inventory can be some hours older than the values.
  const newest = Math.max(toStep(span.last, interval), record.steps.at(-1) ?? -Infinity);
  const life = { from: toStep(span.first, interval), to: newest };
  const last = stepText(newest, interval);
  const ends = { first: span.first, last };
  const nothing = { ...ends, expected: 0, gap_count: 0, gaps: [], present: 0 };

  const startNotice = `The record starts on ${span.first}.`;
  if (period.to < life.from) {
    return { coverage: nothing, notices: [startNotice], status: 'before_record_start' };
  }
  const stillReports = isReporting(
    span.reportingDays !== undefined ? { last, reportingDays: span.reportingDays } : { last },
    interval,
    now,
  );
  const endNotice = stillReports
    ? newestValueNotice(request, last)
    : `The record ended on ${last}.`;
  if (period.from > life.to) {
    return {
      coverage: nothing,
      notices: [endNotice],
      status: stillReports ? 'not_published_yet' : 'record_ended',
    };
  }

  const covered = intersectSteps(period, life);
  const notices = [
    ...(period.from < life.from ? [startNotice] : []),
    ...(period.to > life.to ? [endNotice] : []),
  ];
  const measured = measure(record, covered, request);
  const coverage = { ...ends, ...measured };
  if (measured.gap_count === 0) return { coverage, notices, status: 'complete' };
  if (measured.present > 0) return { coverage, notices, status: 'has_gaps' };

  const gap = aroundGap(record, covered, request);
  return {
    coverage,
    notices: [
      ...notices,
      `The record has no values from ${stepText(gap.from, interval)} to ${stepText(gap.to, interval)}.`,
    ],
    status: 'gap',
  };
}

function newestValueNotice(
  { element, interval, now, period, span }: CoverageRequest,
  last: string,
): string {
  const newest = `The newest value is ${last}`;
  if (element === 'global_radiation' && span?.reportingDays !== undefined) {
    return `${newest}; DWD updates daily global radiation files once a month.`;
  }
  switch (interval) {
    case 'day':
    case 'hour': {
      const adds = `DWD adds ${interval === 'day' ? 'daily' : 'hourly'} values between about 08:45 and 10:00 UTC`;
      const coversToday =
        getClimateElement(element).layers['10min'] && period.from <= currentStep(now, interval);
      const today = coversToday
        ? ', and dwd_get_observations with interval 10min already covers today'
        : '';
      return `${newest}; ${adds}${today}.`;
    }
    case '10min':
      return `${newest}; DWD adds 10-minute values within about an hour.`;
    default:
      return `${newest}; DWD adds a ${interval} after it has ended.`;
  }
}

type Measured = Pick<CoverageBlock, 'expected' | 'gap_count' | 'gaps' | 'present'>;

function measure(record: SeriesRecord, covered: StepRange, series: ClimateSeries): Measured {
  const { steps } = sliceRecord(record, covered);
  const gaps = findGaps(record, covered, series);
  return {
    expected: countSteps(slotsIn(covered, series)),
    present: mayLackNights(series)
      ? steps.filter((step) => !isNight(step, series)).length
      : steps.length,
    gap_count: gaps.length,
    gaps: gaps
      .toSorted((a, b) => countSteps(b) - countSteps(a))
      .slice(0, MOST_GAPS)
      .sort((a, b) => a.from - b.from)
      .map((gap) => ({
        from: stepText(slotToStep(gap.from, series), series.interval),
        to: stepText(slotToStep(gap.to, series), series.interval),
        missing: countSteps(gap),
      })),
  };
}

/** The whole gap that a range without values lies in, as far as the known values show it. */
function aroundGap({ steps }: SeriesRecord, range: StepRange, series: ClimateSeries): StepRange {
  const slots = slotsIn(range, series);
  const before = steps.findLast((step) => step < range.from);
  const after = steps.find((step) => step > range.to);
  return {
    from: slotToStep(before === undefined ? slots.from : slotUpTo(before, series) + 1, series),
    to: slotToStep(after === undefined ? slots.to : slotFrom(after, series) - 1, series),
  };
}
