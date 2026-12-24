/**
 * @fileoverview Rain at one point from DWD's radar, in 5-minute steps: around now, with DWD's forecast for the next two
 * hours, or around a past moment. Also what the steps come to: when rain starts and stops, its peak and its sum.
 * @module services/radar/rain-radar
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged, upstreamUnavailable } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { fetchRadarSteps, type RadarStep } from '@/services/dwd/wfs.js';
import type { GeoPoint } from '@/services/places/geo-point.js';

/** From this rate on a step counts as rain. */
export const RAIN_THRESHOLD_MM_PER_H = 0.1;

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const STEP_MS = 5 * MINUTE_MS;
const STEPS_PER_HOUR = HOUR_MS / STEP_MS;

/** Reach of the forecast that DWD makes from each measurement. */
const FORECAST_MS = 2 * HOUR_MS;
const FORECAST_STEPS = FORECAST_MS / STEP_MS;

/** Age at which DWD has usually published a measurement and the forecast made from it. It varies between 3 and 5 minutes. */
const PUBLISHED_AFTER_MS = 4 * MINUTE_MS;

/** What the layer holds where no radar reaches. */
const NO_COVERAGE = -999;

export interface RainStep {
  readonly at: Date;
  readonly kind: 'forecast' | 'measured';
  /** Negative before the last measurement. */
  readonly minutesFromRadarTime: number;
  /** To three decimals. DWD gives the rain of each step to 0.001 mm, which is a rate of 0.012 mm per hour. */
  readonly rateMmPerH: number;
}

export interface RainSeries {
  /** Time of the last measurement, also for a past moment. Absent outside the radar grid. */
  readonly radarTime?: Date;
  /**
   * `rain` when any step reaches the threshold. `no_radar_coverage` when no measured step has a value. The two answers
   * for places without data come without steps and say that nothing is known, never that it is dry.
   */
  readonly status: 'dry' | 'no_radar_coverage' | 'outside_radar_area' | 'rain';
  /** In order of time. */
  readonly steps: readonly RainStep[];
  /** Steps of the period for which DWD has no value. */
  readonly stepsMissing: number;
}

/** From the first step to the last. */
interface Period {
  readonly from: Date;
  readonly to: Date;
}

interface Reading {
  readonly asked: Period;
  /** The measurement that should be the last one. */
  readonly radarTimeDue: Date;
  /** The part of `asked` that belongs to a measurement, which is known only from the answer. */
  returned(radarTime: Date): Period;
}

const NOW = 'now';

/**
 * By `latitude longitude moment`, with coordinates to 0.001°, about 100 m: a tenth of a radar cell.
 * `undefined` stands for a moment the layer has no measurements of.
 */
const radarAtPoint = new SharedLoad<RainSeries | undefined>({
  freshUntil: freshFor(4 * MINUTE_MS),
  keepOldForMs: 4 * MINUTE_MS,
  load: async (key, deadline) => {
    const [latitude, longitude, moment] = key.split(' ') as [string, string, string];
    const reading = moment === NOW ? readingAroundNow() : readingAround(new Date(moment));
    const series = await fetchRadarSteps(
      { ...reading.asked, latitude: Number(latitude), longitude: Number(longitude) },
      (steps) => readSeries(steps, reading),
      deadline,
    );
    if (!series && moment === NOW) {
      throw upstreamUnavailable('Rain radar: DWD has no measurements of the last hour.', {
        source: 'radar',
      });
    }
    return series;
  },
  maxEntries: 500,
  refresh: 'wait',
  source: 'radar',
});

/**
 * Rain at a point: without `moment` the last hour and DWD's forecast for the next two, else the hour before and after
 * it. Takes 6 to 22 s, at times more than 40 s, unless someone has just asked for the same point.
 * @returns `undefined` when the radar layer has no measurements around the moment
 */
export async function getRainSeries(
  { latitude, longitude }: GeoPoint,
  moment: Date | undefined,
  deadline: Deadline,
): Promise<RainSeries | undefined> {
  const time = moment ? nearestStep(moment).toISOString() : NOW;
  const key = `${latitude.toFixed(3)} ${longitude.toFixed(3)} ${time}`;
  return (await radarAtPoint.get(key, deadline)).value;
}

const stepBefore = (ms: number): number => Math.floor(ms / STEP_MS) * STEP_MS;

const nearestStep = (moment: Date): Date =>
  new Date(Math.round(moment.getTime() / STEP_MS) * STEP_MS);

const periodAround = (moment: Date, beforeMs: number, afterMs: number): Period => ({
  from: new Date(moment.getTime() - beforeMs),
  to: new Date(moment.getTime() + afterMs),
});

/**
 * The hour before the last measurement and the two hours after it. DWD is asked for one step more, for the case that it
 * has published the next measurement already.
 */
function readingAroundNow(): Reading {
  const radarTimeDue = new Date(stepBefore(Date.now() - PUBLISHED_AFTER_MS));
  const asked = periodAround(radarTimeDue, HOUR_MS, FORECAST_MS + STEP_MS);
  return {
    asked,
    radarTimeDue,
    returned: (radarTime) => {
      const { from, to } = periodAround(radarTime, HOUR_MS, FORECAST_MS);
      return {
        from: new Date(Math.max(from.getTime(), asked.from.getTime())),
        to: new Date(Math.min(to.getTime(), asked.to.getTime())),
      };
    },
  };
}

/** The hour before a moment and the hour after it. */
function readingAround(moment: Date): Reading {
  const asked = periodAround(moment, HOUR_MS, HOUR_MS);
  return { asked, radarTimeDue: moment, returned: () => asked };
}

const countSteps = ({ from, to }: Period): number => (to.getTime() - from.getTime()) / STEP_MS + 1;

const propertiesSchema = z.object({
  REFERENCE_TIME: z.iso.datetime(),
  RV_ANALYSIS: z.number(),
  TIME: z.iso.datetime(),
});

/** @returns `undefined` when no measurement falls in the period, which leaves open whether a radar covers the point */
function readSeries(
  features: readonly RadarStep[],
  { asked, radarTimeDue, returned }: Reading,
): RainSeries | undefined {
  if (features.length === 0) {
    const stepsMissing = countSteps(returned(radarTimeDue));
    return { status: 'outside_radar_area', steps: [], stepsMissing };
  }
  const rows = features.map(({ properties }) => propertiesSchema.parse(properties));
  // Every row names the newest measurement, also the rows of a past day.
  const radarTime = new Date(Math.max(...rows.map((row) => Date.parse(row.REFERENCE_TIME))));
  const period = returned(radarTime);
  const steps: RainStep[] = [];
  const seen = new Set<number>();
  let hasMeasurement = false;
  for (const { REFERENCE_TIME, RV_ANALYSIS: value, TIME } of rows) {
    const at = new Date(TIME);
    if (at < asked.from || at > asked.to) {
      throw upstreamChanged(`a step is for ${TIME}, outside the period.`);
    }
    if (at.getTime() % STEP_MS !== 0) {
      throw upstreamChanged(`a step is for ${TIME}, which is not a full 5 minutes.`);
    }
    if (seen.has(at.getTime())) throw upstreamChanged(`there are two steps for ${TIME}.`);
    seen.add(at.getTime());
    if (at < period.from || at > period.to) continue;
    const minutesFromRadarTime = (at.getTime() - radarTime.getTime()) / MINUTE_MS;
    const kind = at.getTime() <= Date.parse(REFERENCE_TIME) ? 'measured' : 'forecast';
    hasMeasurement ||= kind === 'measured';
    if (value === NO_COVERAGE) continue;
    if (value <= -1) throw upstreamChanged(`a step has the rain rate ${value}.`);
    // The value is the rain of the 5 minutes in mm, as in DWD's RV files (quantity ACRR), although the layer's legend
    // says mm/h. It is a little less than 0 where the radar sees no rain.
    const rateMmPerH = Math.max(0, round(value * STEPS_PER_HOUR, 3));
    steps.push({ at, kind, minutesFromRadarTime, rateMmPerH });
  }
  if (!hasMeasurement) return;
  const expected = countSteps(period);
  // The forecast moves the measured picture on, so it reaches places that no radar covers.
  if (!steps.some(({ kind }) => kind === 'measured')) {
    return { radarTime, status: 'no_radar_coverage', steps: [], stepsMissing: expected };
  }
  return {
    radarTime,
    status: steps.some(isRain) ? 'rain' : 'dry',
    steps: steps.sort((a, b) => a.at.getTime() - b.at.getTime()),
    stepsMissing: expected - steps.length,
  };
}

const isRain = ({ rateMmPerH }: RainStep): boolean => rateMmPerH >= RAIN_THRESHOLD_MM_PER_H;

/** The next change of each kind after now. Rain that is falling stops before it starts again. */
export interface RainChanges {
  /** Absent when DWD has no value for the current step. */
  readonly rainingNow?: boolean;
  /** Absent when no rain begins within the steps. */
  readonly startsAt?: Date;
  /** Absent when no rain ends within the steps. */
  readonly stopsAt?: Date;
}

/** `steps` in order of time. The step at or just before `now` stands for now. */
export function findChanges(steps: readonly RainStep[], now: Date): RainChanges {
  const currentMs = stepBefore(now.getTime());
  const [first, ...later] = steps.filter(({ at }) => at.getTime() >= currentMs);
  if (!first) return {};
  let startsAt: Date | undefined;
  let stopsAt: Date | undefined;
  let wasRain = isRain(first);
  for (const step of later) {
    const rains = isRain(step);
    if (rains && !wasRain) startsAt ??= step.at;
    if (!rains && wasRain) stopsAt ??= step.at;
    wasRain = rains;
  }
  return {
    ...(first.at.getTime() === currentMs && { rainingNow: isRain(first) }),
    ...(startsAt && { startsAt }),
    ...(stopsAt && { stopsAt }),
  };
}

/** The highest rate in mm per hour. */
export const peakRate = (steps: readonly RainStep[]): number =>
  Math.max(...steps.map(({ rateMmPerH }) => rateMmPerH));

/** The rain of DWD's forecast in mm. `undefined` unless every step of the two hours has a value. */
export function forecastMm(steps: readonly RainStep[]): number | undefined {
  const forecast = steps.filter(({ kind }) => kind === 'forecast');
  return forecast.length === FORECAST_STEPS ? totalMm(forecast) : undefined;
}

/** The rain that falls in the steps, in mm to two decimals. Each step stands for 5 minutes. */
export const totalMm = (steps: readonly RainStep[]): number =>
  round(steps.reduce((sum, { rateMmPerH }) => sum + rateMmPerH, 0) / STEPS_PER_HOUR, 2);

const round = (value: number, decimals: number): number => Number(value.toFixed(decimals));
