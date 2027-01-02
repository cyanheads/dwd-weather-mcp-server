/**
 * @fileoverview The hours a caller asks for, and one forecast step as a row.
 * @module services/forecast/hourly-window
 */

import { addDays } from '@/services/time/calendar-date.js';
import { type DateValue, datesCovered } from '@/services/time/date-input.js';
import type { DayCalendar } from './day-calendar.js';
import type { ForecastStep } from './mosmix.js';
import { leaveOutAbsent, toTenths, toWhole } from './row-values.js';
import { type Conditions, forecastConditions } from './weather-codes.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Field names are those of the output, so a row goes into a result unchanged. An absent field has no value for the hour. */
export interface HourForecast {
  cloud_cover_pct?: number | undefined;
  conditions?: Conditions | undefined;
  dew_point_c?: number | undefined;
  global_radiation_wh_m2?: number | undefined;
  ground_temperature_c?: number | undefined;
  precipitation_mm?: number | undefined;
  precipitation_probability_pct?: number | undefined;
  pressure_msl_hpa?: number | undefined;
  snow_mm?: number | undefined;
  sunshine_min?: number | undefined;
  temperature_c?: number | undefined;
  time: string;
  visibility_km?: number | undefined;
  wind_direction_deg?: number | undefined;
  wind_gust_kmh?: number | undefined;
  wind_speed_kmh?: number | undefined;
}

/** Both ends belong to the window. */
export interface HourWindow {
  readonly from: Date;
  readonly to: Date;
}

/**
 * The window that `start` and `end` mean. A date covers the steps that belong to its day, 01:00 to midnight, and a clock
 * time its own step too. Without `start` the window begins now. Without `end` it is 24 hours long, or ends with the month
 * or year that `start` names.
 */
export function readWindow(
  { end, start }: { end?: DateValue; start?: DateValue },
  calendar: DayCalendar,
  now: Date,
): HourWindow {
  // The step at an instant covers the hour before it, so the hour under way ends at the first step after now.
  const from = start ? firstMoment(start, calendar) : now.getTime() + 1;
  const isLong = start?.precision === 'month' || start?.precision === 'year';
  const last = end ?? (isLong ? start : undefined);
  const to = last ? lastMoment(last, calendar) : from + DAY_MS - 1;
  // All supported calendars have whole-hour offsets. Step in UTC across skipped and repeated local hours.
  return { from: new Date(Math.ceil(from / HOUR_MS) * HOUR_MS), to: new Date(to) };
}

function firstMoment(value: DateValue, calendar: DayCalendar): number {
  if (value.precision === 'instant') return value.instant.getTime();
  return calendar.dayStart(datesCovered(value).first).getTime() + HOUR_MS;
}

function lastMoment(value: DateValue, calendar: DayCalendar): number {
  if (value.precision === 'instant') return value.instant.getTime();
  return calendar.dayStart(addDays(datesCovered(value).last, 1)).getTime();
}

/** Missing hour endings, including gaps inside the run. Walk the forecast, even for a request spanning years. */
export function missingHours(
  steps: readonly ForecastStep[],
  { from, to }: HourWindow,
  calendar: DayCalendar,
): string | undefined {
  let next = from.getTime();
  const missing: string[] = [];
  const through = (last: number) => {
    if (last < next) return;
    const first = calendar.toIso(new Date(next));
    missing.push(last === next ? first : `${first} to ${calendar.toIso(new Date(last))}`);
  };
  for (const { at } of steps) {
    if (at > to) break;
    if (at < from) continue;
    through(at.getTime() - HOUR_MS);
    next = at.getTime() + HOUR_MS;
  }
  through(Math.floor(to.getTime() / HOUR_MS) * HOUR_MS);
  return missing.length ? `No forecast for the hours ending at ${missing.join(', ')}.` : undefined;
}

/** The steps of a window as rows. Empty when the forecast has none there. */
export function selectHours(
  steps: readonly ForecastStep[],
  { from, to }: HourWindow,
  calendar: DayCalendar,
): HourForecast[] {
  return steps
    .filter(({ at }) => at >= from && at <= to)
    .map((step) =>
      leaveOutAbsent<HourForecast>({
        time: calendar.toIso(step.at),
        temperature_c: toTenths(step.temperatureC),
        ground_temperature_c: toTenths(step.groundTemperatureC),
        dew_point_c: toTenths(step.dewPointC),
        precipitation_mm: toTenths(step.precipitationMm),
        snow_mm: toTenths(step.snowMm),
        precipitation_probability_pct: toWhole(step.rainChanceHourPct),
        wind_speed_kmh: toTenths(step.windSpeedKmh),
        wind_gust_kmh: toTenths(step.windGustKmh),
        wind_direction_deg: toWhole(step.windDirectionDeg),
        cloud_cover_pct: toWhole(step.cloudCoverPct),
        sunshine_min: toWhole(step.sunshineMin),
        global_radiation_wh_m2: toWhole(step.globalRadiationWhM2),
        pressure_msl_hpa: toTenths(step.pressureMslHpa),
        visibility_km: toTenths(step.visibilityKm),
        conditions:
          step.weatherCode === undefined
            ? undefined
            : forecastConditions(step.weatherCode, toWhole(step.cloudCoverPct)),
      }),
    );
}
