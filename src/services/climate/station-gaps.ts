/**
 * @fileoverview What the stations of a set lack in a period: each run of missing values, with its first and last time also
 * where these lie outside the period.
 * @module services/climate/station-gaps
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { allOf, type WfsFilter } from '@/services/dwd/wfs.js';
import { ifReadable } from '@/services/stations/if-readable.js';
import type { RecordSpan } from '@/services/stations/inventory.js';
import { addDays } from '@/services/time/calendar-date.js';
import { hourOfDay, isNight, type Slot, slotsIn, slotToStep, slotUpTo } from './slots.js';
import {
  atHours,
  atStations,
  fetchStationValues,
  type SetInterval,
  type SetSeries,
  timesIn,
} from './station-set.js';
import {
  countSteps,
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

/**
 * Gives the gaps of some stations their times. One that touches an end of the period is followed beyond it, unless the
 * inventory already tells that the record begins or ends there.
 */
export async function describeGaps(
  stations: readonly StationWithGaps[],
  period: StepRange,
  series: SetSeries,
  deadline: Deadline,
): Promise<GapReport> {
  const range = slotsIn(period, series);
  const toSlot = (time: string) => slotUpTo(toStep(time, series.interval), series);
  const lives = stations.map(({ gaps, id, span }) => {
    const first = toSlot(span.first);
    const last = toSlot(span.last);
    return {
      first,
      gaps,
      id,
      last,
      needsAfter: gaps.at(-1)?.to === range.to && last > range.to,
      needsBefore: gaps[0]?.from === range.from && first < range.from && last >= range.from,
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
    lives.map(({ first, gaps, id, last, needsAfter }) => {
      // The inventory tells the last value of a record that ended before the period.
      const previous = last < range.from ? last : before?.get(id);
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
  const readNearest = async (times: WfsFilter): Promise<ReadonlyMap<string, number>> => {
    const filter = allOf(atStations(stationIds), times);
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
      : await readNearest(timesIn(rangeBeyond(side, period, interval), interval));
  return new Map(Array.from(nearest, ([id, step]) => [id, slotUpTo(step, series)]));
}

function rangeBeyond(
  side: Side,
  period: StepRange,
  interval: Exclude<SetInterval, 'hour'>,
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
