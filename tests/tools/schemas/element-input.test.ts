/**
 * @fileoverview The climate element as people type it.
 * @module tests/tools/schemas/element-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { elementInput, elementText } from '@/mcp-server/tools/schemas/element-input.js';
import { ELEMENT_NAMES, type ElementName } from '@/services/climate/elements.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';
import { publishedInput } from '../../helpers/published-schema.js';

/** The 29 station climate elements. */
const NAMES = [
  'temperature',
  'temperature_max',
  'temperature_min',
  'ground_temperature_min',
  'precipitation',
  'snow_depth',
  'fresh_snow',
  'snow_water_equivalent',
  'sunshine',
  'global_radiation',
  'wind_speed',
  'wind_gust_max',
  'wind_force',
  'wind_direction',
  'humidity',
  'vapor_pressure',
  'dew_point',
  'pressure_station',
  'pressure_sea_level',
  'cloud_cover',
  'soil_temperature_5cm',
  'soil_temperature_10cm',
  'soil_temperature_20cm',
  'soil_temperature_50cm',
  'soil_temperature_100cm',
  'soil_moisture',
  'soil_moisture_sand',
  'potential_evapotranspiration',
  'frost_depth',
];

describe('elementInput', () => {
  it('takes every name of the design as it is', () => {
    expect(NAMES.map((name) => elementInput.parse(name))).toEqual(NAMES);
    expect([...ELEMENT_NAMES]).toEqual(NAMES);
  });

  it.each(['TEMPERATURE_MAX', 'temperature-max', 'temperature max', 'temperatureMax'])(
    'takes a name written as %s',
    (text) => {
      expect(elementInput.parse(text)).toBe('temperature_max');
    },
  );

  it.each<[ElementName, string[]]>([
    ['temperature', ['temp', 'mean temperature', 'average_temperature', 'tmean']],
    ['temperature', ['Temperatur', 'Lufttemperatur', 'mittlere Temperatur']],
    ['temperature_max', ['tmax', 'T_max', 'max_temperature', 'maximum temperature', 'max temp']],
    ['temperature_max', ['Höchsttemperatur', 'Ho\u0308chsttemperatur', 'Hoechsttemperatur']],
    ['temperature_max', ['HÖCHSTTEMPERATUR', 'Tageshöchsttemperatur', 'maximale Temperatur']],
    ['temperature_min', ['tmin', 'min_temperature', 'lowest temperature']],
    ['temperature_min', ['Tiefsttemperatur', 'minimale Temperatur']],
    ['ground_temperature_min', ['grass minimum', 'Bodenminimum', 'Minimum am Erdboden']],
    ['ground_temperature_min', ['Tiefsttemperatur in 5 cm Höhe']],
    ['precipitation', ['rain', 'rainfall', 'precip', 'Regen', 'Niederschlag']],
    ['precipitation', ['Niederschlagshöhe', 'Niederschlagsho\u0308he', 'NIEDERSCHLAGSHOEHE']],
    ['snow_depth', ['snow height', 'Schneehöhe', 'Schneehoehe', 'schneedecke']],
    ['fresh_snow', ['new snow', 'snowfall', 'Neuschnee', 'Neuschneehöhe']],
    ['snow_water_equivalent', ['SWE', 'Wasseräquivalent', 'Wasseraequivalent']],
    ['sunshine', ['sunshine duration', 'sun hours', 'Sonnenscheindauer', 'Sonnenstunden', 'Sonne']],
    [
      'global_radiation',
      ['solar radiation', 'Globalstrahlung', 'RAD-G', 'GS_10', 'FG_STRAHL', 'Sonnenstrahlung'],
    ],
    ['wind_speed', ['mean wind speed', 'Windgeschwindigkeit', 'mittlere Windgeschwindigkeit']],
    ['wind_gust_max', ['gust', 'gusts', 'max gust', 'wind gusts']],
    ['wind_gust_max', ['Böe', 'Bo\u0308en', 'Boeen', 'Windböen', 'Windspitze']],
    ['wind_force', ['beaufort', 'Bft', 'Windstärke', 'Windstaerke']],
    ['wind_direction', ['wind dir', 'Windrichtung']],
    ['humidity', ['relative humidity', 'rh', 'Luftfeuchtigkeit', 'relative Luftfeuchte']],
    ['vapor_pressure', ['vapour pressure', 'Dampfdruck']],
    ['dew_point', ['dewpoint', 'dew point temperature', 'Taupunkt']],
    ['pressure_station', ['station pressure', 'QFE', 'Luftdruck auf Stationshöhe']],
    ['pressure_sea_level', ['sea level pressure', 'mslp', 'QFF', 'Luftdruck auf Meereshöhe']],
    ['cloud_cover', ['cloudiness', 'clouds', 'Bewölkung', 'Bedeckungsgrad']],
    ['soil_temperature_5cm', ['soil temperature 5 cm', 'Bodentemperatur in 5 cm Tiefe', 'TE5CM']],
    ['soil_temperature_50cm', ['Erdbodentemperatur 50 cm', 'soil temperature at 50 cm']],
    ['soil_temperature_100cm', ['soil temperature 1 m', 'Erdbodentemperatur in 1 m Tiefe']],
    [
      'soil_moisture',
      ['Bodenfeuchte', 'Bodenfeuchtigkeit', 'BFGL_AG', 'nFK', 'usable field capacity'],
    ],
    ['soil_moisture_sand', ['Bodenfeuchte Sand', 'sandy soil moisture', 'BFGS_AG']],
    [
      'potential_evapotranspiration',
      ['evapotranspiration', 'PET', 'ET0', 'Verdunstung', 'potenzielle Verdunstung', 'VPGFAO'],
    ],
    ['frost_depth', ['Frosttiefe', 'soil frost depth', 'Bodenfrosttiefe', 'ZFUMI']],
  ])('reads %s from %j', (element, texts) => {
    const read = texts.map((text) => [text, elementInput.safeParse(text).data]);
    expect(read).toEqual(texts.map((text) => [text, element]));
  });

  it.each([
    // One word for several elements, in English, in German and in DWD's own abbreviations.
    'wind',
    'snow',
    'pressure',
    'air pressure',
    'soil temperature',
    'Schnee',
    'Luftdruck',
    'Bodentemperatur',
    'SD',
    'SH',
    'PP',
    'P',
    'F',
    'N',
    'D',
    // Values of a month that no element stands for.
    'MX_TX',
    'absolute maximum temperature',
    // No element at all.
    'weather',
    '-',
    'constructor',
  ])('refuses %j with every name to choose from', (text) => {
    const result = elementInput.safeParse(text);
    expect(result.error?.issues).toHaveLength(1);
    expect(result.error?.issues[0]).toMatchObject({ code: 'invalid_value', values: NAMES });
    const message = result.error?.issues[0]?.message ?? '';
    expect(NAMES.filter((name) => !message.includes(`"${name}"`))).toEqual([]);
  });

  it('is required where it stands alone, and fails when blank', () => {
    expect(elementInput.safeParse('').success).toBe(false);
    expect(elementInput.safeParse(undefined).success).toBe(false);
    expect(publishedInput(z.object({ element: elementInput })).required).toEqual(['element']);
  });

  it('can be left out where the enum inside is optional, or has a default that is published', () => {
    const optional = z.preprocess(elementText, z.enum(ELEMENT_NAMES).optional());
    const withDefault = z.preprocess(elementText, z.enum(ELEMENT_NAMES).default('temperature_max'));
    expect(optional.parse(' ')).toBeUndefined();
    expect(withDefault.parse('')).toBe('temperature_max');
    expect(withDefault.parse('Regen')).toBe('precipitation');
    const { properties, required } = publishedInput(z.object({ optional, withDefault }));
    expect(required).toBeUndefined();
    expect(properties.withDefault).toMatchObject({ default: 'temperature_max', enum: NAMES });
  });

  it('reads each item of a list', () => {
    const elements = z.array(elementInput).max(6);
    expect(elements.parse(['tmax', 'Regen', 'Böen'])).toEqual([
      'temperature_max',
      'precipitation',
      'wind_gust_max',
    ]);
    expect(elements.safeParse(['tmax', 'wind']).error?.issues[0]?.path).toEqual([1]);
  });

  it.each<[string, (size: number) => string]>([
    ['text 1', (size) => 'a'.repeat(size)],
    ['text 2', (size) => `${' '.repeat(size)}a`],
    ['text 3', (size) => 'ö'.repeat(size)],
  ])('takes work in step with the length of the text for %s', (_, build) => {
    expect(cpuGrowth((text) => elementInput.safeParse(text), build)).toBeLessThan(IN_STEP);
  });
});
