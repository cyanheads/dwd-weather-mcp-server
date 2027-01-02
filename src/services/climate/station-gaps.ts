/**
 * @fileoverview What the stations of a set lack in a period: each run of missing values, with its first and last time also
 * where these lie outside the period.
 * @module services/climate/station-gaps
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { allOf, type WfsFilter } from '@/services/dwd/wfs.js';
import { isReporting, type RecordSpan } from '@/services/stations/inventory.js';
import { addDays } from '@/services/time/calendar-date.js';
import { hourOfDay, isNight, type Slot, slotsIn, slotToStep, slotUpTo } from './slots.js';
import {
  atClockSteps,
  atHours,
  atStations,
  fetchStationValues,
  type SetInterval,
  type SetSeries,
  timesIn,
} from './station-set.js';
import {
  countSteps,
  currentStep,
  datesOfSteps,
  dateToStep,
  type StepRange,
  stepText,
  toStep,
} from './time-steps.js';

/** One run of missing values, in the field names of results. */
export interface StationGap {
  /** First missing time. Absent when no earlier value was found. */
  from?: string;
  /** Those inside the period. */
  missing: number;
  /** No value follows: within the days searched, or in the record. */
  open: boolean;
  /** Last missing time. Absent when `open`, and when the search for the next value failed. */
  to?: string;
}

/** Days searched for a value to either side of the period. */
export const SEARCH_DAYS = 400;

const HOURS = 24;

export interface StationWithGaps {
  /** From `findGaps` for the same period. */
  readonly gaps: readonly StepRange[];
  readonly id: string;
  readonly span: RecordSpan;
}

export interface GapReport {
  /** By station id. A station without gaps has an empty list. */
  readonly gapsOf: ReadonlyMap<string, StationGap[]>;
  /** Values outside the period were needed for some gaps, and DWD did not give them. */
  readonly isSearchFailed: boolean;
}

export interface GapOptions {
  /**
   * Upper bound step already known to end published data (when a reporting 10-minute set was already read past it up to
   * `now`), avoiding redundant after-period probes.
   */
  readonly latest?: number;
  readonly now?: Date;
}

/**
 * Gives the gaps of some stations their times. One that touches an end of the period is followed beyond it, unless the
 * inventory already tells that the record begins or ends there.
 */
export async function describeGaps(
  stations: readonly StationWithGaps[],
  period: StepRange,
  series: SetSeries,
  deadline: Deadline,
  options: GapOptions = {},
): Promise<GapReport> {
  const now = options.now ?? new Date();
  const range = slotsIn(period, series);
  const toSlot = (time: string) => slotUpTo(toStep(time, series.interval), series);
  const nowStep = series.interval === '10min' ? currentStep(now, '10min') : undefined;
  const lives = stations.map(({ gaps, id, span }) => {
    const first = toSlot(span.first);
    const last = toSlot(span.last);
    // 10-minute inventory can lag by more than a day, so ignore stale `span.last` for stations still reporting.
    const ignoreLast = series.interval === '10min' && isReporting(span, '10min', now);
    const end = ignoreLast ? Math.max(last, options.latest ?? nowStep ?? last) : last;
    return {
      first,
      gaps,
      id,
      ignoreLast,
      last,
      needsAfter: gaps.at(-1)?.to === range.to && end > range.to,
      needsBefore:
        gaps[0]?.from === range.from && first < range.from && (ignoreLast || last >= range.from),
      span,
    };
  });
  const search = (side: Side, wanted: readonly SearchedStation[]) =>
    ifReadable(findNeighbours(side, wanted, period, series, deadline));
  const [before, after] = await Promise.all([
    search(
      'before',
      lives.filter(({ needsBefore }) => needsBefore),
    ),
    search(
      'after',
      lives.filter(({ needsAfter }) => needsAfter),
    ),
  ]);

  const toText = (slot: Slot) => stepText(slotToStep(slot, series), series.interval);
  const gapsOf = new Map(
    lives.map(({ first, gaps, id, ignoreLast, last, needsAfter }) => {
      // The inventory tells the last value of a record that ended before the period (unless lagging 10-minute inventory).
      const previous = !ignoreLast && last < range.from ? last : before?.get(id);
      const next = after?.get(id);
      const toGap = (gap: StepRange): StationGap => {
        const isAtStart = gap.from === range.from;
        const isAtEnd = gap.to === range.to;
        const isStartKnown = !isAtStart || (first < range.from && previous !== undefined);
        const isEndKnown = !isAtEnd || next !== undefined;
        return {
          ...(isStartKnown && {
            from: toText(isAtStart && previous !== undefined ? previous + 1 : gap.from),
          }),
          ...(isEndKnown && { to: toText(isAtEnd && next !== undefined ? next - 1 : gap.to) }),
          missing: countSteps(gap),
          open: !isEndKnown && !(needsAfter && !after),
        };
      };
      return [id, gaps.map(toGap)];
    }),
  );
  return { gapsOf, isSearchFailed: !before || !after };
}

/** Which way a search goes from the period. */
type Side = 'after' | 'before';

type SearchedStation = Pick<StationWithGaps, 'id' | 'span'>;

/** By station id, the slot of the value nearest to the period. A station without one is not in the map. */
async function findNeighbours(
  side: Side,
  stations: readonly SearchedStation[],
  period: StepRange,
  series: SetSeries,
  deadline: Deadline,
): Promise<ReadonlyMap<string, Slot>> {
  if (stations.length === 0) return new Map();
  const { interval } = series;
  const stationIds = stations.map(({ id }) => id);
  const readNearest = async (
    times: WfsFilter,
    ids: readonly string[] = stationIds,
  ): Promise<ReadonlyMap<string, number>> => {
    const filter = allOf(atStations(ids), times);
    const values = await fetchStationValues(series, filter, deadline);
    return new Map(
      Array.from(values).flatMap(([id, { steps }]): [string, number][] => {
        const step = steps.at(side === 'after' ? 0 : -1);
        return step === undefined ? [] : [[id, step]];
      }),
    );
  };
  const nearest =
    interval === 'hour'
      ? await findNearestHours(side, stations, period, series, readNearest)
      : interval === '10min'
        ? await findNearestTenMinutes(side, stations, period, readNearest)
        : await readNearest(timesIn(rangeBeyond(side, period, interval), interval));
  return new Map(Array.from(nearest, ([id, step]) => [id, slotUpTo(step, series)]));
}

function rangeBeyond(
  side: Side,
  period: StepRange,
  interval: Exclude<SetInterval, '10min' | 'hour'>,
): StepRange {
  const { first, last } = datesOfSteps(period, interval);
  return side === 'after'
    ? { from: period.to + 1, to: dateToStep(addDays(last, SEARCH_DAYS), interval) }
    : { from: dateToStep(addDays(first, -SEARCH_DAYS), interval), to: period.from - 1 };
}

/** Hours from the period in which every sixth hour is asked for. Farther out it is 12 UTC of each day. */
const NEAR_HOURS = 10 * HOURS;
const NEAR_PROBE = 6;
const FAR_PROBE = 12;

/**
 * Reading 400 days of hours takes DWD some 3 s for each station, so they are searched in two rounds: a sparse one, then
 * the hours between the value it found and the one asked for before it. Stations that report a few times a day do so at
 * 06, 12 and 18 UTC. The first and the last value of each record are asked for as well: a station can be back since the
 * last noon. Values that lie farther out and between two noons can be passed over.
 */
async function findNearestHours(
  side: Side,
  stations: readonly SearchedStation[],
  period: StepRange,
  series: SetSeries,
  readNearest: (times: WfsFilter) => Promise<ReadonlyMap<string, number>>,
): Promise<ReadonlyMap<string, number>> {
  const [edge, onward] = side === 'after' ? [period.to, 1] : [period.from, -1];
  const ends = new Set(
    stations.map(({ span }) => toStep(side === 'after' ? span.last : span.first, 'hour')),
  );
  const probes: number[] = [];
  for (let distance = 1; distance <= SEARCH_DAYS * HOURS; distance++) {
    const step = edge + onward * distance;
    const hour = hourOfDay(step);
    const isProbe = distance <= NEAR_HOURS ? hour % NEAR_PROBE === 0 : hour === FAR_PROBE;
    if ((isProbe || ends.has(step)) && !isNight(step, series)) probes.push(step);
  }
  const found = await readNearest(atHours(probes));

  const between = new Set<number>();
  for (const step of new Set(found.values())) {
    const nearer = probes[probes.indexOf(step) - 1] ?? edge;
    for (let hour = step - onward; hour !== nearer; hour -= onward) {
      if (!isNight(hour, series)) between.add(hour);
    }
  }
  if (between.size === 0) return found;
  const closer = await readNearest(atHours([...between]));
  const pick = side === 'after' ? Math.min : Math.max;
  return new Map(Array.from(found, ([id, step]) => [id, pick(step, closer.get(id) ?? step)]));
}

const TEN_MIN_PER_HOUR = 6;
const TEN_MIN_PER_DAY = HOURS * TEN_MIN_PER_HOUR;
const TEN_MIN_NEAR_STEPS = TEN_MIN_PER_HOUR;
const TEN_MIN_HOURLY_STEPS = 48 * TEN_MIN_PER_HOUR;
const TEN_MIN_SIX_HOURLY_STEPS = 10 * TEN_MIN_PER_DAY;
const TEN_MIN_SIX_HOURS = NEAR_PROBE * TEN_MIN_PER_HOUR;
const TEN_MIN_NOON = FAR_PROBE * TEN_MIN_PER_HOUR;

const mod = (value: number, period: number): number => ((value % period) + period) % period;

/**
 * 400 days of 10-minute values is 57,600 rows per station, so gaps are probed sparsely in up to three rounds:
 * 1. Every 10-minute step for 1 hour, every full hour for 48 hours, every sixth hour up to 10 days, then 12:00 UTC up
 *    to 400 days (plus record endpoints).
 * 2. Refine hits >1 hour from their closer probe to full hours (and hits ≤1 hour directly to exact 10-minute steps).
 * 3. Refine any remaining hour-level hits to exact 10-minute steps (at most 5 steps per hit).
 */
async function findNearestTenMinutes(
  side: Side,
  stations: readonly SearchedStation[],
  period: StepRange,
  readNearest: (times: WfsFilter, ids?: readonly string[]) => Promise<ReadonlyMap<string, number>>,
): Promise<ReadonlyMap<string, number>> {
  const [edge, onward] = side === 'after' ? [period.to, 1] : [period.from, -1];
  const maxDistance = SEARCH_DAYS * TEN_MIN_PER_DAY;
  const distanceOf = (step: number) => onward * (step - edge);
  const pick = side === 'after' ? Math.min : Math.max;

  const probeSet = new Set<number>();
  for (let distance = 1; distance <= TEN_MIN_NEAR_STEPS; distance++) {
    probeSet.add(edge + onward * distance);
  }
  const addAligned = (minDist: number, maxDist: number, stride: number, phase = 0) => {
    const start = edge + onward * (minDist + 1);
    const remainder = mod(start - phase, stride);
    const shift = remainder === 0 ? 0 : onward > 0 ? stride - remainder : remainder;
    let step = start + onward * shift;
    while (distanceOf(step) <= maxDist) {
      probeSet.add(step);
      step += onward * stride;
    }
  };
  addAligned(TEN_MIN_NEAR_STEPS, TEN_MIN_HOURLY_STEPS, TEN_MIN_PER_HOUR);
  addAligned(TEN_MIN_HOURLY_STEPS, TEN_MIN_SIX_HOURLY_STEPS, TEN_MIN_SIX_HOURS);
  addAligned(TEN_MIN_SIX_HOURLY_STEPS, maxDistance, TEN_MIN_PER_DAY, TEN_MIN_NOON);
  for (const { span } of stations) {
    const candidates =
      side === 'after'
        ? [toStep(span.last, '10min')]
        : [toStep(span.first, '10min'), toStep(span.last, '10min')];
    for (const end of candidates) {
      const dist = distanceOf(end);
      if (dist >= 1 && dist <= maxDistance) probeSet.add(end);
    }
  }

  const round1Probes = [...probeSet].sort((a, b) => distanceOf(a) - distanceOf(b));
  const best = new Map(await readNearest(atClockSteps(round1Probes, '10min')));
  if (best.size === 0) return best;

  const closerBound = (step: number, asked: readonly number[]): number => {
    const dist = distanceOf(step);
    let lo = 0;
    let hi = asked.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const candidate = asked[mid];
      if (candidate !== undefined && distanceOf(candidate) < dist) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? (asked[lo - 1] ?? edge) : edge;
  };

  const round2Set = new Set<number>();
  const round2Ids: string[] = [];
  for (const [id, step] of best) {
    const bound = closerBound(step, round1Probes);
    const gap = Math.abs(step - bound);
    if (gap <= 1) continue;
    round2Ids.push(id);
    if (gap > TEN_MIN_PER_HOUR) {
      for (let s = bound + onward; s !== step; s += onward) {
        if (mod(s, TEN_MIN_PER_HOUR) === 0) round2Set.add(s);
      }
    } else {
      for (let s = bound + onward; s !== step; s += onward) round2Set.add(s);
    }
  }
  if (round2Set.size === 0) return best;

  const closer = await readNearest(atClockSteps([...round2Set], '10min'), round2Ids);
  for (const id of round2Ids) {
    const hit = closer.get(id);
    const current = best.get(id);
    if (hit !== undefined && current !== undefined) best.set(id, pick(current, hit));
  }

  const askedAll = [...new Set([...round1Probes, ...round2Set])].sort(
    (a, b) => distanceOf(a) - distanceOf(b),
  );
  const round3Set = new Set<number>();
  const round3Ids: string[] = [];
  for (const id of round2Ids) {
    const step = best.get(id);
    if (step === undefined) continue;
    const bound = closerBound(step, askedAll);
    if (Math.abs(step - bound) <= 1) continue;
    round3Ids.push(id);
    for (let s = bound + onward; s !== step; s += onward) round3Set.add(s);
  }
  if (round3Set.size === 0) return best;

  const finest = await readNearest(atClockSteps([...round3Set], '10min'), round3Ids);
  for (const id of round3Ids) {
    const hit = finest.get(id);
    const current = best.get(id);
    if (hit !== undefined && current !== undefined) best.set(id, pick(current, hit));
  }
  return best;
}
