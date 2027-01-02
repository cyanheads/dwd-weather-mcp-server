/**
 * @fileoverview Hourly forecast steps summed up by calendar day.
 * @module services/forecast/daily-summary
 */

import { addDays } from '@/services/time/calendar-date.js';
import type { DayCalendar } from './day-calendar.js';
import type { ForecastStep } from './mosmix.js';
import { leaveOutAbsent, toTenths, toWhole } from './row-values.js';
import { type Conditions, forecastConditions, mostImportantCode } from './weather-codes.js';

/** Field names are those of the output, so a row goes into a result unchanged. An absent field has no value for the day. */
export interface DayForecast {
  cloud_cover_mean_pct?: number | undefined;
  conditions?: Conditions | undefined;
  date: string;
  global_radiation_wh_m2?: number | undefined;
  ground_temperature_min_c?: number | undefined;
  hours_covered: number;
  hours_in_day: number;
  precipitation_mm?: number | undefined;
  precipitation_probability_pct?: number | undefined;
  snow_mm?: number | undefined;
  sunshine_hours?: number | undefined;
  temperature_max_c?: number | undefined;
  temperature_min_c?: number | undefined;
  wind_gust_max_kmh?: number | undefined;
  wind_speed_max_kmh?: number | undefined;
}

/** What `precipitation_probability_pct` of a day means. */
export const RAIN_CHANCE_WINDOW = '06:00 UTC to 06:00 UTC the next day, more than 0.2 mm';

/** One row for each day that has a step, in order. */
export function summarizeDays(
  steps: readonly ForecastStep[],
  calendar: DayCalendar,
): DayForecast[] {
  const days = new Map<string, ForecastStep[]>();
  for (const step of steps) {
    const date = calendar.dayOfStep(step.at);
    const day = days.get(date);
    if (day) day.push(step);
    else days.set(date, [step]);
  }

  const byTime = new Map(steps.map((step) => [step.at.getTime(), step]));
  const stepAt = (date: string, hour: '06' | '18') => byTime.get(Date.parse(`${date}T${hour}:00Z`));
  const highOf = (date: string) => stepAt(date, '18')?.highC;
  const lowOf = (date: string) => stepAt(date, '06')?.lowC;
  // DWD gives the high of 06 to 18 UTC and the low of 18 to 06 UTC in and around Germany. Farther away the 12 hours end
  // at other times or do not fit the day.
  const dates = [...days.keys()];
  const hasExtremes =
    calendar.isGerman &&
    dates.some((date) => highOf(date) !== undefined) &&
    dates.some((date) => lowOf(date) !== undefined);

  return Array.from(days, ([date, day]): DayForecast => {
    const temperatures = hasExtremes ? undefined : allValues(day, 'temperatureC');
    // Rounded first, so that the words fit the number beside them.
    const cloudCover = toWhole(mean(allValues(day, 'cloudCoverPct')));
    const sunshineMin = sum(allValues(day, 'sunshineMin'));
    const code = mostImportantCode(
      day.flatMap(({ weatherCode }) => (weatherCode === undefined ? [] : [weatherCode])),
    );
    return leaveOutAbsent<DayForecast>({
      date,
      hours_covered: day.length,
      hours_in_day: calendar.hoursInDay(date),
      temperature_max_c: toTenths(hasExtremes ? highOf(date) : largest(temperatures)),
      temperature_min_c: toTenths(hasExtremes ? lowOf(date) : smallest(temperatures)),
      ground_temperature_min_c: toTenths(smallest(allValues(day, 'groundTemperatureC'))),
      precipitation_mm: toTenths(sum(allValues(day, 'precipitationMm'))),
      snow_mm: toTenths(sum(allValues(day, 'snowMm'))),
      precipitation_probability_pct: toWhole(stepAt(addDays(date, 1), '06')?.rainChanceDayPct),
      wind_speed_max_kmh: toTenths(largest(allValues(day, 'windSpeedKmh'))),
      wind_gust_max_kmh: toTenths(largest(allValues(day, 'windGustKmh'))),
      sunshine_hours: toTenths(sunshineMin === undefined ? undefined : sunshineMin / 60),
      global_radiation_wh_m2: toWhole(sum(allValues(day, 'globalRadiationWhM2'))),
      cloud_cover_mean_pct: cloudCover,
      conditions: code === undefined ? undefined : forecastConditions(code, cloudCover),
    });
  });
}

type NumberField = Exclude<keyof ForecastStep, 'at'>;

/** The values of a day's steps, or `undefined` when one is missing: a sum or peak without it would be too low. */
function allValues(day: readonly ForecastStep[], field: NumberField): number[] | undefined {
  const values = day.map((step) => step[field]).filter((value) => value !== undefined);
  return values.length === day.length ? values : undefined;
}

const largest = (values: readonly number[] | undefined) => values && Math.max(...values);
const smallest = (values: readonly number[] | undefined) => values && Math.min(...values);

const sum = (values: readonly number[] | undefined) =>
  values?.reduce((total, value) => total + value, 0);

function mean(values: readonly number[] | undefined): number | undefined {
  const total = sum(values);
  return values && total !== undefined ? total / values.length : undefined;
}
