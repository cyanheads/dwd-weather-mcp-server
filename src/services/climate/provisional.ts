/**
 * @fileoverview The value of a day that DWD has not published yet, put together from 10-minute values that nobody has
 * checked. It can belong to a day that is not over.
 * @module services/climate/provisional
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamUnavailable } from '@/services/dwd/dwd-errors.js';
import { getInventory } from '@/services/stations/inventory.js';
import type { ElementName } from './elements.js';
import { isDoubtful } from './quality.js';
import { readSeries } from './read-series.js';
import { readValues } from './series-record.js';
import { currentStep, dateToStep, stepText } from './time-steps.js';

type ProvisionalElement = 'precipitation' | 'temperature_max' | 'temperature_min' | 'wind_gust_max';

interface DayRule {
  /** The time stamped on the first 10 minutes of the day, counted in 10 minutes from 00:00 UTC. */
  readonly firstStep: number;
  readonly summarize: (values: readonly number[]) => number;
}

/**
 * A day at DWD runs from 23:51 to 23:50 UTC, for precipitation from 05:51 to 05:50 UTC on the day after. Its values are
 * therefore those stamped 00:00 to 23:50, and 06:00 to 05:50.
 */
const DAY_RULES: Record<ProvisionalElement, DayRule> = {
  precipitation: { firstStep: 36, summarize: addMillimetres },
  temperature_max: { firstStep: 0, summarize: (values) => Math.max(...values) },
  temperature_min: { firstStep: 0, summarize: (values) => Math.min(...values) },
  wind_gust_max: { firstStep: 0, summarize: (values) => Math.max(...values) },
};
const STEPS_PER_DAY = 144;

/** To 0.1 mm, as daily values are given. 10-minute values have hundredths, which are added as whole numbers. */
function addMillimetres(values: readonly number[]): number {
  const hundredths = values.reduce((sum, value) => sum + Math.round(value * 100), 0);
  return Math.round(hundredths / 10) / 10;
}

export function hasProvisional(element: ElementName): element is ProvisionalElement {
  return Object.hasOwn(DAY_RULES, element);
}

/** The step of the climate day that is under way. For precipitation that is the day before until 06:00 UTC. */
export function dayUnderWay(element: ProvisionalElement, now: Date): number {
  return Math.floor((currentStep(now, '10min') - DAY_RULES[element].firstStep) / STEPS_PER_DAY);
}

export interface ProvisionalValue {
  /** End of the newest 10 minutes in it, ISO 8601 in UTC. */
  readonly asOf: string;
  /** The day, `YYYY-MM-DD`. */
  readonly date: string;
  readonly isDayOver: boolean;
  /** Number of 10-minute values the day lacks: in all once it is over, before `asOf` while it runs. */
  readonly missing: number;
  /** The file with the last hours could not be read, so newer values may exist. */
  readonly newestUnreadable: boolean;
  readonly value: number;
}

/**
 * The highest, lowest or total value of a day so far.
 * @param date `YYYY-MM-DD`, a day of a station that still reports
 * @returns `no_values` when the station has no 10-minute values of that day
 */
export async function readProvisional(
  {
    date,
    element,
    now,
    stationId,
  }: { date: string; element: ProvisionalElement; now: Date; stationId: string },
  deadline: Deadline,
): Promise<ProvisionalValue | 'no_values'> {
  const interval = '10min';
  const span = (await getInventory(element, interval, deadline)).get(stationId);
  if (!span) return 'no_values';

  const { firstStep, summarize } = DAY_RULES[element];
  const from = dateToStep(date, 'day') * STEPS_PER_DAY + firstStep;
  const period = { from, to: from + STEPS_PER_DAY - 1 };
  const { newestUnreadable = false, record } = await readSeries(
    { element, interval, now, period, span, stationId },
    deadline,
  );
  const usable = [...readValues(record)].filter(({ flag }) => !isDoubtful(flag));
  const last = usable.at(-1);
  if (!last) {
    if (newestUnreadable) {
      throw upstreamUnavailable('The file with the last hours could not be read.');
    }
    return 'no_values';
  }
  const isDayOver = currentStep(now, interval) >= period.to;
  const expected = isDayOver ? STEPS_PER_DAY : last.step - period.from + 1;
  return {
    asOf: stepText(last.step, interval),
    date,
    isDayOver,
    missing: expected - usable.length,
    newestUnreadable,
    value: summarize(usable.map(({ value }) => value)),
  };
}
