/**
 * @fileoverview One element at one station over a period, from whichever of DWD's sources has it: the climate map server,
 * the archive of hourly files for long periods, and the files of the last hours for 10-minute values.
 * @module services/climate/read-series
 */

import { type Deadline, noteFallback } from '@/services/dwd/deadline.js';
import { upstreamUnavailable } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { nextTurn } from '@/services/dwd/turns.js';
import { getInventory, isReporting, type RecordSpan } from '@/services/stations/inventory.js';
import { readDailySolar } from './daily-solar.js';
import { type ClimateInterval, type ElementName, getClimateLayer } from './elements.js';
import { readHourlyArchive } from './hourly-archive.js';
import { emptyRecord, RecordBuilder, type SeriesRecord, sliceRecord } from './series-record.js';
import { isSoilElement, readSoilDaily } from './soil-daily.js';
import { getStationPeriod, getStationRecord } from './station-record.js';
import { getNewestTenMinutes } from './ten-minute.js';
import { countSteps, currentStep, intersectSteps, type StepRange, toStep } from './time-steps.js';

/** Where values came from. `files` are those on DWD's open data server. */
export const SERIES_SOURCES = ['wfs', 'files', 'wfs_and_files'] as const;
export type SeriesSource = (typeof SERIES_SOURCES)[number];

export interface SeriesRequest {
  readonly element: ElementName;
  readonly interval: ClimateInterval;
  readonly now: Date;
  readonly period: StepRange;
  /** From the inventory. Absent when that could not be read. */
  readonly span: RecordSpan | undefined;
  readonly stationId: string;
  /** What the same call reads at the station. Elements that share a file are read together. */
  readonly together?: readonly ElementName[];
}

export interface SeriesReading {
  /** 10-minute values of the last hours were wanted, and their file could not be read. */
  readonly newestUnreadable?: boolean;
  /** Archive rows of the period that the inventory does not list, and that are not in `record`. */
  readonly outsideRecord?: number;
  /** From this step on, values come from the file of the last hours, which DWD has not checked. */
  readonly preliminaryFrom?: number;
  /** First day of `recent` when only DWD's recent soil file was read (earlier historical values may exist). */
  readonly recentOnlyFirst?: string;
  /** For days, months and years the whole record, otherwise the period. */
  readonly record: SeriesRecord;
  readonly source: SeriesSource;
  /** Authoritative span read directly from the file when the element has no dated inventory (modelled soil). */
  readonly span?: RecordSpan;
}

/** The map server takes 14 s for a year of hours. The hour more is that of a year with an odd clock change. */
const MOST_HOURS = 366 * 24 + 1;

/**
 * Reads what DWD has of a period. An empty record gives no reason: `describeCoverage` finds it.
 * @throws McpError `element_not_in_interval`, and the upstream reasons
 */
export async function readSeries(
  { element, interval, now, period, span, stationId, together = [] }: SeriesRequest,
  deadline: Deadline,
): Promise<SeriesReading> {
  const isArchiveOnly = getClimateLayer(element, interval).property === undefined;
  if (isSoilElement(element)) {
    return readSoilDaily({ element, period, stationId }, deadline);
  }
  const defaultSource: SeriesSource = isArchiveOnly ? 'files' : 'wfs';
  // Without the inventory it is not known whether the station still reports.
  const stillReports = span !== undefined && isReporting(span, interval, now);
  const reached = intersectSteps(period, {
    from: span ? toStep(span.first, interval) : -Infinity,
    // For 10-minute values the inventory is up to a day behind.
    to:
      !span || (interval === '10min' && stillReports)
        ? currentStep(now, interval)
        : toStep(span.last, interval),
  });
  if (countSteps(reached) === 0) return { record: emptyRecord(interval), source: defaultSource };

  if (interval === '10min') {
    const request = { element, now, period: reached, stationId, stillReports };
    return readTenMinutes(request, deadline);
  }
  if (element === 'global_radiation' && interval === 'day') {
    return readDailySolar(
      {
        getWfsInventory: () => ifReadable(getInventory('global_radiation', '10min', deadline)),
        period: reached,
        stationId,
      },
      deadline,
    );
  }
  if (interval !== 'hour') {
    const record = await getStationRecord({ element, interval, stationId }, deadline);
    return { record, source: 'wfs' };
  }
  if (!isArchiveOnly && countSteps(reached) <= MOST_HOURS) {
    const record = await getStationPeriod({ element, interval, stationId }, reached, deadline);
    return { record, source: 'wfs' };
  }
  if (!span) {
    throw upstreamUnavailable(
      'The inventory could not be read, and without it archive files cannot be told from withdrawn values.',
    );
  }
  const series = { element, stationId };
  const archived = await readHourlyArchive({ ...series, together }, { period, span }, deadline);
  if (!archived) {
    if (isArchiveOnly) return { record: emptyRecord(interval), source: 'files' };
    return { record: await readYearByYear(series, reached, deadline), source: 'wfs' };
  }
  const { outsideRecord, record } = archived;
  return { record, source: 'files', ...(outsideRecord > 0 && { outsideRecord }) };
}

/**
 * Hours of a long period from the map server, for the ten or so series without archive files. Each part is kept, so a call
 * that runs out of time gets further when it is repeated.
 */
async function readYearByYear(
  series: { element: ElementName; stationId: string },
  { from, to }: StepRange,
  deadline: Deadline,
): Promise<SeriesRecord> {
  const years = Array.from({ length: Math.ceil((to - from + 1) / MOST_HOURS) }, (_, index) => {
    const start = from + index * MOST_HOURS;
    return { from: start, to: Math.min(start + MOST_HOURS - 1, to) };
  });
  const parts: SeriesRecord[] = [];
  // Two at a time, so that other calls need not wait for all of them.
  const readEverySecond = async (first: number) => {
    for (const [index, year] of years.entries()) {
      if (index % 2 !== first) continue;
      parts[index] = await getStationPeriod({ ...series, interval: 'hour' }, year, deadline);
    }
  };
  await Promise.all([readEverySecond(0), readEverySecond(1)]);
  const record = new RecordBuilder('hour');
  for (const part of parts) {
    await nextTurn(deadline);
    record.addAll(part);
  }
  return record.build();
}

const TEN_MINUTES_PER_DAY = 144;

async function readTenMinutes(
  {
    element,
    now,
    period,
    stationId,
    stillReports,
  }: Pick<SeriesRequest, 'element' | 'now' | 'period' | 'stationId'> & { stillReports: boolean },
  deadline: Deadline,
): Promise<SeriesReading> {
  // The files begin at 00:00 UTC of today or yesterday.
  const wantsNewest =
    stillReports && period.to >= currentStep(now, '10min') - 2 * TEN_MINUTES_PER_DAY;
  const [checked, newest] = await Promise.all([
    getStationPeriod({ element, interval: '10min', stationId }, period, deadline),
    wantsNewest ? ifReadable(getNewestTenMinutes({ element, stationId }, deadline)) : undefined,
  ]);
  if (!newest) {
    return { record: checked, source: 'wfs', ...(wantsNewest && { newestUnreadable: true }) };
  }
  const lastChecked = checked.steps.at(-1) ?? -Infinity;
  const later = sliceRecord(newest, {
    from: Math.max(period.from, lastChecked + 1),
    to: period.to,
  });
  const preliminaryFrom = later.steps.at(0);
  if (preliminaryFrom === undefined) return { record: checked, source: 'wfs' };
  if (newest.fallbackReadAt) noteFallback(deadline, 'recent_measurements', newest.fallbackReadAt);

  const record = new RecordBuilder('10min');
  record.addAll(checked);
  record.addAll(later);
  return {
    preliminaryFrom,
    record: record.build(),
    source: checked.steps.length > 0 ? 'wfs_and_files' : 'files',
  };
}

/** The step of the newest value of a series. For 10 minutes the file of the last hours counts too. */
export async function findNewestStep(
  {
    element,
    interval,
    now,
    span,
    stationId,
  }: Omit<SeriesRequest, 'period' | 'span'> & { span: RecordSpan },
  deadline: Deadline,
): Promise<number> {
  const last = toStep(span.last, interval);
  if (interval !== '10min' || !isReporting(span, interval, now)) return last;
  const newest = await ifReadable(getNewestTenMinutes({ element, stationId }, deadline));
  const latest = newest?.steps.at(-1) ?? last;
  if (newest?.fallbackReadAt && latest > last) {
    noteFallback(deadline, 'recent_measurements', newest.fallbackReadAt);
  }
  return Math.max(last, latest);
}
