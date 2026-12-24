/**
 * @fileoverview DWD's two tables of weather codes, in English. The forecast files use codes of WMO table 4677, the
 * current reports a list of DWD's own, and the same number means different weather in each.
 * @module services/forecast/weather-codes
 */

/** Field names are those of the output, so the object goes into a result unchanged. */
export interface Conditions {
  code: number;
  text: string;
}

/** Weather of the forecast in DWD's order of priority, highest first. The code that stands for a day is the first of them. */
const FORECAST_WEATHER: ReadonlyMap<number, string> = new Map([
  [95, 'thunderstorm with rain or snow'],
  [57, 'moderate or heavy freezing drizzle'],
  [56, 'light freezing drizzle'],
  [67, 'moderate or heavy freezing rain'],
  [66, 'light freezing rain'],
  [86, 'moderate or heavy snow showers'],
  [85, 'light snow showers'],
  [84, 'moderate or heavy showers of rain and snow'],
  [83, 'light showers of rain and snow'],
  [82, 'extremely heavy rain showers'],
  [81, 'moderate or heavy rain showers'],
  [80, 'light rain showers'],
  [75, 'heavy snowfall'],
  [73, 'moderate snowfall'],
  [71, 'light snowfall'],
  [69, 'moderate or heavy rain and snow'],
  [68, 'light rain and snow'],
  [55, 'heavy drizzle'],
  [53, 'moderate drizzle'],
  [51, 'light drizzle'],
  [65, 'heavy rain'],
  [63, 'moderate rain'],
  [61, 'light rain'],
  [49, 'fog with rime, sky not visible'],
  [45, 'fog, sky not visible'],
]);

/** These say only whether clouds grow or dissolve, in order of priority. */
const CLOUD_CHANGES = [3, 2, 1, 0];

const FORECAST_PRIORITY = [...FORECAST_WEATHER.keys(), ...CLOUD_CHANGES];

/** Every code of the forecast table, ascending. */
export const FORECAST_CODES: readonly number[] = [...FORECAST_PRIORITY].sort((a, b) => a - b);

const REPORT_WEATHER: ReadonlyMap<number, string> = new Map([
  [1, 'clear'],
  [2, 'mostly clear'],
  [3, 'cloudy'],
  [4, 'overcast'],
  [5, 'fog'],
  [6, 'freezing fog'],
  [7, 'light rain'],
  [8, 'rain'],
  [9, 'heavy rain'],
  [10, 'freezing rain'],
  [11, 'heavy freezing rain'],
  [12, 'rain and snow'],
  [13, 'heavy rain and snow'],
  [14, 'light snow'],
  [15, 'snow'],
  [16, 'heavy snow'],
  [17, 'ice pellets'],
  [18, 'rain shower'],
  [19, 'heavy rain shower'],
  [20, 'shower of rain and snow'],
  [21, 'heavy shower of rain and snow'],
  [22, 'snow shower'],
  [23, 'heavy snow shower'],
  [24, 'graupel shower'],
  [25, 'heavy graupel shower'],
  [26, 'thunderstorm without rain or snow'],
  [27, 'thunderstorm'],
  [28, 'heavy thunderstorm'],
  [29, 'thunderstorm with hail'],
  [30, 'heavy thunderstorm with hail'],
  [31, 'gusts'],
]);

/** Every code of the report table, ascending. */
export const REPORT_CODES: readonly number[] = [...REPORT_WEATHER.keys()];

const UNEXPLAINED = 'not explained by DWD';

function describeClouds(coverPct: number | undefined): string {
  if (coverPct === undefined) return 'no rain, snow, fog or thunderstorm';
  if (coverPct < 12.5) return 'clear';
  if (coverPct <= 50) return 'partly cloudy';
  return coverPct <= 87.5 ? 'mostly cloudy' : 'overcast';
}

/**
 * The weather of a forecast step or day.
 * @param cloudCoverPct cloud cover of the same step or day, which describes codes 0 to 3
 */
export function forecastConditions(code: number, cloudCoverPct: number | undefined): Conditions {
  const text = CLOUD_CHANGES.includes(code)
    ? describeClouds(cloudCoverPct)
    : (FORECAST_WEATHER.get(code) ?? UNEXPLAINED);
  return { code, text };
}

/** The code with the highest priority. A code missing from DWD's table comes first, so that it is seen. */
export function mostImportantCode(codes: readonly number[]): number | undefined {
  return [...codes].sort((a, b) => FORECAST_PRIORITY.indexOf(a) - FORECAST_PRIORITY.indexOf(b))[0];
}

/** The weather of a current report, from its column `present_weather`. */
export function reportConditions(code: number): Conditions {
  return { code, text: REPORT_WEATHER.get(code) ?? UNEXPLAINED };
}
