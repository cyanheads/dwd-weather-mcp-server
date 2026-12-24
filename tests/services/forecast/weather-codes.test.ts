/**
 * @fileoverview DWD's two tables of weather codes in words. The same number means different weather in each, so every
 * code is checked against the meaning DWD gives it: WMO table 4677 for the forecast, a list of 31 for the reports.
 * @module tests/services/forecast/weather-codes.test
 */

import { describe, expect, it } from 'vitest';
import {
  FORECAST_CODES,
  forecastConditions,
  mostImportantCode,
  REPORT_CODES,
  reportConditions,
} from '@/services/forecast/weather-codes.js';

/** Code, what it is, and how strong, by WMO table 4677. */
const FORECAST = [
  [51, 'drizzle', 'light'],
  [53, 'drizzle', 'moderate'],
  [55, 'drizzle', 'heavy'],
  [56, 'freezing drizzle', 'light'],
  [57, 'freezing drizzle', 'moderate or heavy'],
  [61, 'rain', 'light'],
  [63, 'rain', 'moderate'],
  [65, 'rain', 'heavy'],
  [66, 'freezing rain', 'light'],
  [67, 'freezing rain', 'moderate or heavy'],
  [68, 'rain and snow', 'light'],
  [69, 'rain and snow', 'moderate or heavy'],
  [71, 'snowfall', 'light'],
  [73, 'snowfall', 'moderate'],
  [75, 'snowfall', 'heavy'],
  [80, 'rain showers', 'light'],
  [81, 'rain showers', 'moderate or heavy'],
  [82, 'rain showers', 'extremely heavy'],
  [83, 'showers of rain and snow', 'light'],
  [84, 'showers of rain and snow', 'moderate or heavy'],
  [85, 'snow showers', 'light'],
  [86, 'snow showers', 'moderate or heavy'],
] as const;

/** DWD's `present_weather`, in German and in English. */
const REPORT = [
  [1, 'wolkenlos', 'clear'],
  [2, 'leicht bewölkt', 'mostly clear'],
  [3, 'bewölkt', 'cloudy'],
  [4, 'bedeckt', 'overcast'],
  [5, 'Nebel', 'fog'],
  [6, 'gefrierender Nebel', 'freezing fog'],
  [7, 'leichter Regen', 'light rain'],
  [8, 'Regen', 'rain'],
  [9, 'kräftiger Regen', 'heavy rain'],
  [10, 'gefrierender Regen', 'freezing rain'],
  [11, 'kräftiger gefrierender Regen', 'heavy freezing rain'],
  [12, 'Schneeregen', 'rain and snow'],
  [13, 'kräftiger Schneeregen', 'heavy rain and snow'],
  [14, 'leichter Schneefall', 'light snow'],
  [15, 'Schneefall', 'snow'],
  [16, 'kräftiger Schneefall', 'heavy snow'],
  [17, 'Eiskörner', 'ice pellets'],
  [18, 'Regenschauer', 'rain shower'],
  [19, 'kräftiger Regenschauer', 'heavy rain shower'],
  [20, 'Schneeregenschauer', 'shower of rain and snow'],
  [21, 'kräftiger Schneeregenschauer', 'heavy shower of rain and snow'],
  [22, 'Schneeschauer', 'snow shower'],
  [23, 'kräftiger Schneeschauer', 'heavy snow shower'],
  [24, 'Graupelschauer', 'graupel shower'],
  [25, 'kräftiger Graupelschauer', 'heavy graupel shower'],
  [26, 'Gewitter ohne Niederschlag', 'thunderstorm without rain or snow'],
  [27, 'Gewitter', 'thunderstorm'],
  [28, 'kräftiges Gewitter', 'heavy thunderstorm'],
  [29, 'Gewitter mit Hagel', 'thunderstorm with hail'],
  [30, 'kräftiges Gewitter mit Hagel', 'heavy thunderstorm with hail'],
  [31, 'Böen', 'gusts'],
] as const;

describe('a code of the forecast', () => {
  it.each(FORECAST)('%i is %s, %s', (code, kind, strength) => {
    expect(forecastConditions(code, 100)).toEqual({ code, text: `${strength} ${kind}` });
  });

  it.each([
    [45, 'fog, sky not visible'],
    [49, 'fog with rime, sky not visible'],
    [95, 'thunderstorm with rain or snow'],
  ])('%i is %s', (code, text) => {
    expect(forecastConditions(code, 100)).toEqual({ code, text });
  });

  it('keeps its number and says so when DWD does not explain it', () => {
    expect(forecastConditions(17, 100)).toEqual({ code: 17, text: 'not explained by DWD' });
  });

  it('is one of 29 that are listed', () => {
    expect(FORECAST_CODES).toEqual([0, 1, 2, 3, 45, 49, ...FORECAST.map(([code]) => code), 95]);
  });

  it('that DWD does not explain shows in the weather of a day, whatever else there is', () => {
    expect(mostImportantCode([95, 17, 0])).toBe(17);
  });

  it('is absent for a day without any', () => {
    expect(mostImportantCode([])).toBeUndefined();
  });
});

describe('a code of a report', () => {
  it.each(REPORT)('%i, %s, is %s', (code, _, text) => {
    expect(reportConditions(code)).toEqual({ code, text });
  });

  it('is one of 31 that are listed', () => {
    expect(REPORT_CODES).toEqual(REPORT.map(([code]) => code));
  });

  it.each([0, 32, 95])('%i keeps its number and is not looked up in the other table', (code) => {
    expect(reportConditions(code)).toEqual({ code, text: 'not explained by DWD' });
  });
});
