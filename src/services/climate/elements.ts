/**
 * @fileoverview The climate elements: names, units, spellings, and the DWD series each has per interval. Nothing else in
 * the server knows a layer name, a unit label or a conversion factor.
 *
 * Sources: layer names, unit labels and what a value means come from the titles and rows of the climate WFS
 * (`https://cdc.dwd.de/geoserver/CDC/wfs`). German names and DWD's own column names come from its list of climate
 * abbreviations, which gives the old and the new name of every column.
 * @module services/climate/elements
 */

import { elementNotInInterval } from '@/services/dwd/dwd-errors.js';
import { spellingKey } from '@/services/text/spelling-key.js';

/** The time steps DWD publishes station values in, shortest first. */
export const CLIMATE_INTERVALS = ['10min', 'hour', 'day', 'month', 'year'] as const;
export type ClimateInterval = (typeof CLIMATE_INTERVALS)[number];

export const ELEMENT_NAMES = [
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
] as const;
export type ElementName = (typeof ELEMENT_NAMES)[number];

/** One DWD series: an element in one interval. */
export interface ClimateLayer {
  /** Decimals kept after converting. Absent when the value passes through as DWD wrote it. */
  decimals?: number;
  /** The served value is DWD's value times this. */
  factor: number;
  /** What one value stands for, as returned with every series. */
  meaning: string;
  /**
   * DWD's name of the series, as in the WFS inventory. The WFS layer is `CDC:` followed by it.
   * Absent when the series exists only in files on DWD's open data server.
   */
  property?: `OBS_DEU_${string}`;
  /** The label expected in the column `EINHEIT`. Another one means that the layer has changed. */
  sourceUnit: string;
}

/** A {@link ClimateLayer} served by DWD's climate WFS. */
export interface WfsClimateLayer extends ClimateLayer {
  property: `OBS_DEU_${string}`;
}

export interface ClimateElement {
  description: string;
  label: string;
  labelDe: string;
  /** The intervals the element exists in. */
  layers: Partial<Record<ClimateInterval, ClimateLayer>>;
  name: ElementName;
  /** True when the element is served only in `dwd_get_observations` (excluded from `dwd_find_stations` as well). */
  observationsOnly?: true;
  /** True when the element is served only per station (`dwd_get_observations`), never in multi-station comparisons or rankings. */
  perStationOnly?: true;
  /** Accepted names beside `name` and the two labels, compared through {@link spellingKey}. */
  spellings: readonly string[];
  /** Unit of the served values. */
  unit: ElementUnit;
}

/** Part of a series name that stands for the interval, an ISO 8601 duration. */
const PERIOD_CODES: Record<ClimateInterval, string> = {
  '10min': 'PT10M',
  hour: 'PT1H',
  day: 'P1D',
  month: 'P1M',
  year: 'P1Y',
};

/** How DWD labels and scales the values of each unit. */
const UNITS = {
  '°C': { factor: 1, sourceUnit: '°C' },
  mm: { factor: 1, sourceUnit: 'mm' },
  cm: { factor: 1, sourceUnit: 'cm' },
  h: { factor: 1, sourceUnit: 'h' },
  'Wh/m²': { decimals: 1, factor: 10_000 / 3_600, sourceUnit: 'J/cm²' },
  'km/h': { decimals: 1, factor: 3.6, sourceUnit: 'm/s' },
  Bft: { factor: 1, sourceUnit: 'Bft' },
  '°': { factor: 1, sourceUnit: 'Grad' },
  '%': { factor: 1, sourceUnit: '%' },
  '% of usable field capacity': { factor: 1, sourceUnit: '% nFK' },
  hPa: { factor: 1, sourceUnit: 'hPa' },
  eighths: { factor: 1, sourceUnit: '1/8' },
} as const satisfies Record<string, Omit<ClimateLayer, 'meaning' | 'property'>>;
export type ElementUnit = keyof typeof UNITS;

/**
 * A series as written in the table below. `code` is the last part of DWD's WFS name; omit it for
 * series that exist only in DWD's hourly archive files. The unit's scaling can be replaced.
 */
type LayerRow = { code?: string; meaning: string } & Partial<
  Pick<ClimateLayer, 'decimals' | 'factor' | 'sourceUnit'>
>;

type ElementRow = Omit<ClimateElement, 'layers' | 'name'> & {
  layers: Partial<Record<ClimateInterval, LayerRow>>;
};

/** The same series by month and by year. */
function monthAndYear(code: string, meaning: (period: 'month' | 'year') => string) {
  return {
    month: { code, meaning: meaning('month') },
    year: { code, meaning: meaning('year') },
  };
}

function soilTemperature(depthCm: number, moreSpellings: readonly string[] = []): ElementRow {
  return {
    label: `Soil temperature, ${depthCm} cm deep`,
    labelDe: `Erdbodentemperatur in ${depthCm} cm Tiefe`,
    description: `Temperature of the soil ${depthCm} cm below the surface.`,
    unit: '°C',
    layers: {
      hour: {
        code: `TE${depthCm}CM`,
        meaning: `soil temperature ${depthCm} cm below the surface at the time given`,
      },
    },
    spellings: [
      `soil temp ${depthCm} cm`,
      `soil temperature ${depthCm}`,
      `soil temperature at ${depthCm} cm`,
      `Erdbodentemperatur ${depthCm} cm`,
      `Erdbodentemperatur in ${depthCm} cm Tiefe`,
      `Bodentemperatur ${depthCm} cm`,
      `Bodentemperatur in ${depthCm} cm Tiefe`,
      `TE${depthCm}CM`,
      `V_TE${String(depthCm).padStart(3, '0')}`,
      ...moreSpellings,
    ],
  };
}

/**
 * Names that people or DWD use for more than one element are left out: `wind`, `snow`, `pressure`, `SD`, `SH`, `PP` and
 * single letters.
 */
const ROWS: Record<ElementName, ElementRow> = {
  temperature: {
    label: 'Air temperature',
    labelDe: 'Lufttemperatur',
    description:
      'Air temperature 2 m above ground: the mean of a day, month or year, or a reading.',
    unit: '°C',
    layers: {
      '10min': {
        code: 'T2M',
        meaning: 'air temperature 2 m above ground, mean of the minute before the time given',
      },
      hour: { code: 'T2M', meaning: 'air temperature 2 m above ground, one reading an hour' },
      day: { code: 'T2M', meaning: 'mean air temperature of the day, 2 m above ground' },
      ...monthAndYear('T2M', (p) => `mean air temperature of the ${p}, 2 m above ground`),
    },
    spellings: [
      'temp',
      'air temp',
      'mean temp',
      'avg temp',
      'average temp',
      'air temperature',
      'mean temperature',
      'temperature mean',
      'average temperature',
      'avg temperature',
      'temperature avg',
      'daily mean temperature',
      'tmean',
      'tavg',
      'Temperatur',
      'Lufttemperatur',
      'Mitteltemperatur',
      'mittlere Temperatur',
      'Durchschnittstemperatur',
      'Tagesmitteltemperatur',
      'T2M',
      'TM',
      'TMK',
      'TT',
      'TT_10',
      'TT_TU',
      'MO_TT',
      'JA_TT',
    ],
  },
  temperature_max: {
    label: 'Highest temperature',
    labelDe: 'Höchsttemperatur',
    description:
      'Highest air temperature of a day, 2 m above ground. For a month or year DWD gives the mean of the daily maxima, not the highest one.',
    unit: '°C',
    layers: {
      '10min': {
        code: 'T2M_X',
        meaning:
          'highest air temperature in the 10 minutes before the time given, 2 m above ground',
      },
      day: { code: 'T2M_X', meaning: 'highest air temperature of the day, 2 m above ground' },
      ...monthAndYear('T2M_X', (p) => `mean of the daily maximum temperatures of the ${p}`),
    },
    spellings: [
      'tmax',
      'max temperature',
      'maximum temperature',
      'temperature maximum',
      'max temp',
      'maximum temp',
      'highest temp',
      'high temp',
      'temp max',
      'highest temperature',
      'high temperature',
      'daily maximum temperature',
      'daily max temperature',
      'Höchsttemperatur',
      'Tageshöchsttemperatur',
      'Maximumtemperatur',
      'Maximaltemperatur',
      'maximale Temperatur',
      'Temperaturmaximum',
      'Lufttemperatur Maximum',
      'T2M_X',
      'TX',
      'TXK',
      'TX_10',
      'MO_TX',
      'JA_TX',
    ],
  },
  temperature_min: {
    label: 'Lowest temperature',
    labelDe: 'Tiefsttemperatur',
    description:
      'Lowest air temperature of a day, 2 m above ground. For a month or year DWD gives the mean of the daily minima, not the lowest one.',
    unit: '°C',
    layers: {
      '10min': {
        code: 'T2M_N',
        meaning: 'lowest air temperature in the 10 minutes before the time given, 2 m above ground',
      },
      day: { code: 'T2M_N', meaning: 'lowest air temperature of the day, 2 m above ground' },
      ...monthAndYear('T2M_N', (p) => `mean of the daily minimum temperatures of the ${p}`),
    },
    spellings: [
      'tmin',
      'min temperature',
      'minimum temperature',
      'temperature minimum',
      'min temp',
      'minimum temp',
      'lowest temp',
      'low temp',
      'temp min',
      'lowest temperature',
      'low temperature',
      'daily minimum temperature',
      'daily min temperature',
      'Tiefsttemperatur',
      'Tagestiefsttemperatur',
      'Minimumtemperatur',
      'Minimaltemperatur',
      'minimale Temperatur',
      'Temperaturminimum',
      'Lufttemperatur Minimum',
      'T2M_N',
      'TN',
      'TNK',
      'TN_10',
      'MO_TN',
      'JA_TN',
    ],
  },
  ground_temperature_min: {
    label: 'Lowest temperature near the ground',
    labelDe: 'Minimum der Lufttemperatur am Erdboden',
    description:
      'Lowest air temperature 5 cm above ground, which shows ground frost. For a month or year it is the mean of the daily minima.',
    unit: '°C',
    layers: {
      '10min': {
        code: 'T5CM_N',
        meaning:
          'lowest air temperature in the 10 minutes before the time given, 5 cm above ground',
      },
      day: { code: 'T5CM_N', meaning: 'lowest air temperature of the day, 5 cm above ground' },
      ...monthAndYear(
        'T5CM_N',
        (p) => `mean of the daily minimum temperatures 5 cm above ground of the ${p}`,
      ),
    },
    spellings: [
      'ground minimum temperature',
      'ground min temperature',
      'minimum ground temperature',
      'min ground temperature',
      'grass minimum temperature',
      'grass minimum',
      'minimum temperature 5 cm',
      'Erdbodenminimum',
      'Minimum am Erdboden',
      'Bodenminimum',
      'Temperaturminimum am Erdboden',
      'Tiefsttemperatur am Erdboden',
      'Tiefsttemperatur in 5 cm Höhe',
      'T5CM_N',
      'TGK',
      'TN5_10',
    ],
  },
  precipitation: {
    label: 'Precipitation',
    labelDe: 'Niederschlagshöhe',
    description: 'Rain, snow and hail as the depth of water, 1 mm being 1 litre per square metre.',
    unit: 'mm',
    layers: {
      '10min': { code: 'RR', meaning: 'precipitation in the 10 minutes before the time given' },
      hour: {
        code: 'RR',
        meaning:
          'precipitation in the hour before the time given; a value stamped 10:00 fell from 08:50 to 09:50',
      },
      day: { code: 'RR', meaning: 'precipitation total of the day' },
      ...monthAndYear('RR', (p) => `precipitation total of the ${p}`),
    },
    spellings: [
      'precip',
      'precipitation amount',
      'precipitation total',
      'precipitation sum',
      'total precipitation',
      'rain',
      'rainfall',
      'rain amount',
      'Niederschlag',
      'Niederschlagshöhe',
      'Niederschlagsmenge',
      'Niederschlagssumme',
      'Regen',
      'Regenmenge',
      'RR',
      'RS',
      'RSK',
      'R1',
      'RWS_10',
      'MO_RR',
      'JA_RR',
    ],
  },
  snow_depth: {
    label: 'Snow depth',
    labelDe: 'Schneehöhe',
    description: 'Depth of the snow lying on the ground, old and new, measured once a day.',
    unit: 'cm',
    layers: {
      day: { code: 'SH', meaning: 'depth of the snow on the ground, measured once a day' },
    },
    spellings: [
      'snow height',
      'depth of snow',
      'snow cover depth',
      'total snow depth',
      'Schneehöhe',
      'Gesamtschneehöhe',
      'Schneedecke',
      'SHK',
      'SHK_TAG',
      'SH_TAG',
    ],
  },
  fresh_snow: {
    label: 'Fresh snow',
    labelDe: 'Neuschneehöhe',
    description: 'Depth of the snow that fell since the measurement the day before.',
    unit: 'cm',
    layers: {
      day: { code: 'SH-N', meaning: 'depth of the snow that fell in one day' },
      ...monthAndYear('SH-N', (p) => `sum of the daily fresh snow depths of the ${p}`),
    },
    spellings: [
      'fresh snow depth',
      'new snow',
      'new snow depth',
      'snowfall',
      'Neuschnee',
      'Neuschneehöhe',
      'SH-N',
      'NSH',
      'NSH_TAG',
      'MO_NSH',
      'JA_NSH',
    ],
  },
  snow_water_equivalent: {
    label: 'Water in the snow cover',
    labelDe: 'Wasseräquivalent der Gesamtschneedecke',
    description:
      'Depth of water the whole snow cover would leave if it melted; 1 mm weighs 1 kg/m².',
    unit: 'mm',
    layers: { day: { code: 'WA-SH', meaning: 'water held in the whole snow cover' } },
    spellings: [
      'swe',
      'snow water',
      'water equivalent of snow',
      'Wasseräquivalent',
      'Schneewasseräquivalent',
      'Wasseräquivalent der Schneedecke',
      'Wasseräquivalent der Gesamtschneedecke',
      'WA-SH',
      'WASH_6',
    ],
  },
  sunshine: {
    label: 'Sunshine duration',
    labelDe: 'Sonnenscheindauer',
    description: 'Time with direct sunshine.',
    unit: 'h',
    layers: {
      '10min': { code: 'SD', meaning: 'sunshine in the 10 minutes before the time given' },
      hour: {
        code: 'SD',
        // 2 decimals of an hour still tell every whole minute apart.
        decimals: 2,
        factor: 1 / 60,
        meaning:
          'sunshine in the hour before the time given; nights have no value before October 2026',
        sourceUnit: 'min',
      },
      day: { code: 'SD', meaning: 'sunshine duration of the day' },
      ...monthAndYear('SD_S', (p) => `total sunshine duration of the ${p}`),
    },
    spellings: [
      'sun',
      'sunshine duration',
      'sunshine hours',
      'sun hours',
      'hours of sunshine',
      'Sonne',
      'Sonnenschein',
      'Sonnenscheindauer',
      'Sonnenstunden',
      'SD_S',
      'SDK',
      'SD_SO',
      'SD_10',
      'MO_SD_S',
      'JA_SD_S',
    ],
  },
  global_radiation: {
    label: 'Global radiation',
    labelDe: 'Globalstrahlung',
    description: 'Solar radiation reaching a horizontal surface, direct and diffuse together.',
    unit: 'Wh/m²',
    perStationOnly: true,
    layers: {
      '10min': {
        code: 'RAD-G',
        meaning: 'global radiation in the 10 minutes before the time given',
      },
      day: {
        meaning: 'global radiation of the UTC day',
      },
    },
    spellings: [
      'solar radiation',
      'global solar radiation',
      'solar irradiance',
      'irradiance',
      'shortwave radiation',
      'insolation',
      'solar energy',
      'Sonnenstrahlung',
      'Sonneneinstrahlung',
      'Einstrahlung',
      'kurzwellige Strahlung',
      'RAD-G',
      'GS_10',
      'FG_STRAHL',
    ],
  },
  wind_speed: {
    label: 'Mean wind speed',
    labelDe: 'Mittlere Windgeschwindigkeit',
    description: 'Mean wind speed about 10 m above ground. Gusts are wind_gust_max.',
    unit: 'km/h',
    layers: {
      '10min': {
        code: 'F',
        meaning: 'mean wind speed of the 10 minutes before the time given, about 10 m above ground',
      },
      hour: {
        code: 'F',
        meaning: 'mean wind speed of the hour before the time given, about 10 m above ground',
      },
      day: { code: 'F', meaning: 'mean wind speed of the day, about 10 m above ground' },
    },
    spellings: [
      'mean wind speed',
      'average wind speed',
      'avg wind speed',
      'wind speed mean',
      'wind velocity',
      'Windgeschwindigkeit',
      'mittlere Windgeschwindigkeit',
      'FF',
      'FF_10',
      'FM',
    ],
  },
  wind_gust_max: {
    label: 'Strongest gust',
    labelDe: 'Maximale Windspitze',
    description: 'Strongest gust about 10 m above ground.',
    unit: 'km/h',
    layers: {
      '10min': {
        code: 'F_X',
        meaning: 'strongest gust in the 10 minutes before the time given, about 10 m above ground',
      },
      hour: {
        meaning: 'strongest gust in the hour before the time given, about 10 m above ground',
      },
      day: { code: 'F_X', meaning: 'strongest gust of the day, about 10 m above ground' },
    },
    spellings: [
      'gust',
      'gusts',
      'max gust',
      'gust max',
      'maximum gust',
      'peak gust',
      'strongest gust',
      'gust speed',
      'wind gust',
      'wind gusts',
      'wind gust speed',
      'max wind gust',
      'maximum wind gust',
      'Bö',
      'Böe',
      'Böen',
      'Windbö',
      'Windböe',
      'Windböen',
      'Spitzenböe',
      'Windspitze',
      'maximale Windspitze',
      'Windspitze Maximum',
      'F_X',
      'FXK',
      'FX_10',
      'FX_911',
    ],
  },
  wind_force: {
    label: 'Mean wind force',
    labelDe: 'Mittlere Windstärke',
    description:
      'Mean wind force on the Beaufort scale. DWD publishes monthly and yearly wind in this form only.',
    unit: 'Bft',
    layers: monthAndYear('F-K', (p) => `mean wind force of the ${p} on the Beaufort scale`),
    spellings: [
      'beaufort',
      'bft',
      'beaufort force',
      'mean wind force',
      'Windstärke',
      'mittlere Windstärke',
      'F-K',
      'FMK',
      'MO_FK',
      'JA_FK',
    ],
  },
  wind_direction: {
    label: 'Wind direction',
    labelDe: 'Windrichtung',
    description:
      'Direction the wind comes from, in degrees clockwise from north: 90 is an east wind.',
    unit: '°',
    layers: {
      '10min': {
        code: 'D',
        meaning:
          'mean direction the wind came from in the 10 minutes before the time given, in degrees from north',
        // DWD's label on this layer. The values are degrees.
        sourceUnit: 'm/s',
      },
      hour: {
        code: 'D',
        meaning:
          'mean direction the wind came from in the hour before the time given, in degrees from north; 990 is a code for a light wind of changing direction, and 0 stands for calm',
      },
    },
    spellings: ['wind dir', 'direction of wind', 'Windrichtung', 'DD', 'DD_10'],
  },
  humidity: {
    label: 'Relative humidity',
    labelDe: 'Relative Feuchte',
    description: 'Relative humidity of the air 2 m above ground.',
    unit: '%',
    layers: {
      '10min': {
        code: 'RF',
        meaning: 'relative humidity 2 m above ground for the 10 minutes before the time given',
      },
      hour: { code: 'RF', meaning: 'relative humidity, one reading an hour' },
      day: { code: 'RF', meaning: 'mean relative humidity of the day, 2 m above ground' },
      ...monthAndYear('RF', (p) => `mean relative humidity of the ${p}, 2 m above ground`),
    },
    spellings: [
      'relative humidity',
      'rel humidity',
      'air humidity',
      'rh',
      'Feuchte',
      'relative Feuchte',
      'Luftfeuchte',
      'Luftfeuchtigkeit',
      'relative Luftfeuchte',
      'relative Luftfeuchtigkeit',
      'RF',
      'RF_10',
      'RF_TU',
      'UPM',
      'UP_10',
      'JA_RF',
    ],
  },
  vapor_pressure: {
    label: 'Vapour pressure',
    labelDe: 'Dampfdruck',
    description: 'Partial pressure of water vapour in the air, a measure of absolute humidity.',
    unit: 'hPa',
    layers: {
      hour: { meaning: 'vapour pressure, one reading an hour' },
      day: { code: 'VP', meaning: 'mean vapour pressure of the day' },
      ...monthAndYear('VP', (p) => `mean vapour pressure of the ${p}`),
    },
    spellings: [
      'vapour pressure',
      'water vapor pressure',
      'water vapour pressure',
      'Dampfdruck',
      'Wasserdampfdruck',
      'VP',
      'VPM',
      'JA_VPM',
      'VP_STD',
    ],
  },
  dew_point: {
    label: 'Dew point',
    labelDe: 'Taupunkttemperatur',
    description: 'Temperature to which the air must cool for dew to form, 2 m above ground.',
    unit: '°C',
    layers: {
      '10min': { code: 'TD', meaning: 'dew point 2 m above ground at the time given' },
      hour: { code: 'TD', meaning: 'dew point 2 m above ground, one reading an hour' },
    },
    spellings: [
      'dew point temperature',
      'dew temperature',
      'Taupunkt',
      'Taupunkttemperatur',
      'TD',
      'TD_10',
    ],
  },
  pressure_station: {
    label: 'Air pressure at the station',
    labelDe: 'Luftdruck auf Stationshöhe',
    description:
      'Air pressure at the height of the station. It falls with height, so stations compare only through pressure_sea_level.',
    unit: 'hPa',
    layers: {
      '10min': {
        code: 'PP',
        meaning: 'air pressure at station height for the 10 minutes before the time given',
      },
      hour: { code: 'P0', meaning: 'air pressure at station height, one reading an hour' },
      day: { code: 'P0', meaning: 'mean air pressure of the day at station height' },
      ...monthAndYear('P0', (p) => `mean air pressure of the ${p} at station height`),
    },
    spellings: [
      'station pressure',
      'station level pressure',
      'pressure at station level',
      'qfe',
      'Stationsdruck',
      'Stationsluftdruck',
      'Luftdruck auf Stationshöhe',
      'Luftdruck in Stationshöhe',
      'Luftdruck Stationshöhe',
      'P0',
      'PM',
      'PP_10',
      'PP_TER',
      'JA_P0',
    ],
  },
  pressure_sea_level: {
    label: 'Air pressure at sea level',
    labelDe: 'Luftdruck auf Meereshöhe',
    description: 'Air pressure reduced to sea level, as on weather maps.',
    unit: 'hPa',
    layers: {
      hour: { code: 'P', meaning: 'air pressure reduced to sea level, one reading an hour' },
    },
    spellings: [
      'sea level pressure',
      'mean sea level pressure',
      'pressure msl',
      'pressure at sea level',
      'mslp',
      'slp',
      'qff',
      'Luftdruck auf Meereshöhe',
      'Luftdruck in Meereshöhe',
      'Luftdruck Meereshöhe',
      'Luftdruck reduziert',
      'Luftdruck NN',
    ],
  },
  cloud_cover: {
    label: 'Cloud cover',
    labelDe: 'Bedeckungsgrad',
    description: 'Share of the sky covered by cloud in eighths: 0 is clear, 8 is overcast.',
    unit: 'eighths',
    layers: {
      hour: {
        code: 'N',
        meaning:
          'share of the sky covered by cloud, one observation an hour; -1, and rarely 9, is a code and no amount, mostly for fog, though automatic stations often give it without fog',
      },
      day: { code: 'N', meaning: 'mean cloud cover of the day' },
      ...monthAndYear('N', (p) => `mean cloud cover of the ${p}`),
    },
    spellings: [
      'clouds',
      'cloudiness',
      'cloud amount',
      'total cloud cover',
      'Bewölkung',
      'Bewölkungsgrad',
      'Bedeckung',
      'Bedeckungsgrad',
      'Gesamtbedeckungsgrad',
      'NM',
      'MO_N',
      'JA_N',
    ],
  },
  soil_temperature_5cm: soilTemperature(5),
  soil_temperature_10cm: soilTemperature(10),
  soil_temperature_20cm: soilTemperature(20),
  soil_temperature_50cm: soilTemperature(50),
  soil_temperature_100cm: soilTemperature(100, [
    'soil temperature 1 m',
    'Erdbodentemperatur 1 m',
    'Erdbodentemperatur in 1 m Tiefe',
    'Bodentemperatur 1 m',
  ]),
  soil_moisture: {
    label: 'Soil moisture',
    labelDe: 'Bodenfeuchte',
    description:
      'Modelled soil moisture under grass (0–60 cm) in standard loamy silt, not measured. Computed daily by DWD (AMBETI); values above 100 % are possible.',
    unit: '% of usable field capacity',
    observationsOnly: true,
    perStationOnly: true,
    layers: {
      day: {
        meaning:
          'modelled soil moisture in standard loamy silt under grass (0–60 cm), computed by DWD (AMBETI) rather than measured; values above 100 % are possible',
      },
    },
    spellings: [
      'loamy soil moisture',
      'soil moisture loam',
      'soil moisture loamy silt',
      'soil water',
      'usable field capacity',
      'nFK',
      'Bodenfeuchte Lehm',
      'Bodenfeuchte schluffiger Lehm',
      'Bodenfeuchtigkeit',
      'nutzbare Feldkapazität',
      'BFGL_AG',
      'BFGL',
    ],
  },
  soil_moisture_sand: {
    label: 'Soil moisture, sandy soil',
    labelDe: 'Bodenfeuchte, Sandboden',
    description:
      'Modelled soil moisture under grass (0–60 cm) in standard sandy soil, not measured. Computed daily by DWD (AMBETI); values above 100 % are possible.',
    unit: '% of usable field capacity',
    observationsOnly: true,
    perStationOnly: true,
    layers: {
      day: {
        meaning:
          'modelled soil moisture in standard sandy soil under grass (0–60 cm), computed by DWD (AMBETI) rather than measured; values above 100 % are possible',
      },
    },
    spellings: [
      'sandy soil moisture',
      'soil moisture sandy',
      'soil moisture in sand',
      'Bodenfeuchte Sand',
      'Bodenfeuchtigkeit Sand',
      'BFGS_AG',
      'BFGS',
    ],
  },
  potential_evapotranspiration: {
    label: 'Potential evapotranspiration',
    labelDe: 'Potenzielle Evapotranspiration',
    description:
      'Modelled daily potential evapotranspiration over FAO reference grass (AMBETI), not measured.',
    unit: 'mm',
    observationsOnly: true,
    perStationOnly: true,
    layers: {
      day: {
        meaning:
          'modelled daily potential evapotranspiration over FAO reference grass, computed by DWD (AMBETI) rather than measured',
      },
    },
    spellings: [
      'evapotranspiration',
      'pet',
      'et0',
      'etp',
      'fao evapotranspiration',
      'reference evapotranspiration',
      'grass reference evapotranspiration',
      'Verdunstung',
      'potenzielle Verdunstung',
      'potentielle Verdunstung',
      'potentielle Evapotranspiration',
      'Grasreferenzverdunstung',
      'VPGFAO',
    ],
  },
  frost_depth: {
    label: 'Frost depth',
    labelDe: 'Frosttiefe',
    description: 'Modelled frost depth in bare soil at noon (AMBETI), not measured.',
    unit: 'cm',
    observationsOnly: true,
    perStationOnly: true,
    layers: {
      day: {
        meaning:
          'modelled frost depth in bare soil at noon, computed by DWD (AMBETI) rather than measured',
      },
    },
    spellings: [
      'soil frost depth',
      'ground frost depth',
      'soil frost',
      'Bodenfrosttiefe',
      'Eindringtiefe Frost',
      'ZFUMI',
    ],
  },
};

/** An element with its series. */
export function getClimateElement(name: ElementName): ClimateElement {
  const { layers: rows, ...element } = ROWS[name];
  const layers: ClimateElement['layers'] = {};
  for (const interval of CLIMATE_INTERVALS) {
    const row = rows[interval];
    if (!row) continue;
    const { code, ...layer } = row;
    layers[interval] = {
      ...UNITS[element.unit],
      ...layer,
      ...(code !== undefined && { property: `OBS_DEU_${PERIOD_CODES[interval]}_${code}` }),
    };
  }
  return { ...element, layers, name };
}

/** Every element, in the order in which lists show them. */
export const CLIMATE_ELEMENTS: readonly ClimateElement[] = ELEMENT_NAMES.map(getClimateElement);

/** Accepted spellings by {@link spellingKey}, for the `element` inputs. */
export const ELEMENT_SPELLINGS: ReadonlyMap<string, ElementName> = new Map(
  ELEMENT_NAMES.flatMap((name) => {
    const { label, labelDe, spellings } = ROWS[name];
    return [label, labelDe, ...spellings].map((spelling): [string, ElementName] => [
      spellingKey(spelling),
      name,
    ]);
  }),
);

/** An element in one interval. */
export interface ClimateSeries {
  element: ElementName;
  interval: ClimateInterval;
}

/** The element and interval behind a series name of DWD's inventory, such as `OBS_DEU_P1D_T2M_X`. */
export const SERIES_BY_PROPERTY: ReadonlyMap<string, ClimateSeries> = new Map(
  CLIMATE_ELEMENTS.flatMap(({ layers, name }) =>
    CLIMATE_INTERVALS.flatMap((interval): [string, ClimateSeries][] => {
      const layer = layers[interval];
      return layer?.property ? [[layer.property, { element: name, interval }]] : [];
    }),
  ),
);

/**
 * The series of an element in an interval for station-search tools (`dwd_find_stations` and dated
 * inventory lookups). Refuses `observationsOnly` elements whose station lists carry no dates.
 * @throws ValidationError `element_not_in_interval`
 */
export function getFindableClimateLayer(
  name: ElementName,
  interval: ClimateInterval,
): ClimateLayer {
  if (getClimateElement(name).observationsOnly) {
    throw elementNotInInterval(
      `This tool has no values of ${name}.`,
      { available: [], element: name, interval },
      'Use dwd_get_observations for one station.',
    );
  }
  return getClimateLayer(name, interval);
}

/**
 * The series of an element in an interval.
 * @throws ValidationError `element_not_in_interval` when this server has none.
 */
export function getClimateLayer(name: ElementName, interval: ClimateInterval): ClimateLayer {
  const { layers } = getClimateElement(name);
  const layer = layers[interval];
  if (layer) return layer;
  const available = CLIMATE_INTERVALS.filter((other) => layers[other]);
  throw elementNotInInterval(
    `This server has no ${interval} values of ${name}. Intervals it has: ${available.join(', ')}.`,
    { available, element: name, interval },
  );
}

type WfsInput =
  | { intervals: readonly ClimateInterval[]; field: 'interval' }
  | { intervals: readonly ('day' | 'month' | 'year')[]; field: 'period' | 'date' };

/** Choices that work for the element on the calling tool, including alternatives to a daily ranking. */
export function wfsChoices({ layers, perStationOnly }: ClimateElement, input?: WfsInput) {
  if (perStationOnly) {
    return {
      available: [] as ClimateInterval[],
      hint: 'Use dwd_get_observations for one station.',
    };
  }
  const intervals: readonly ClimateInterval[] = input?.intervals ?? CLIMATE_INTERVALS;
  const available = CLIMATE_INTERVALS.filter(
    (other) => layers[other]?.property !== undefined && intervals.includes(other),
  );
  if (!available.length) {
    const hint = layers.hour?.property
      ? 'Use interval "hour" with dwd_get_observations for one station or dwd_compare_stations for several.'
      : 'Use dwd_get_observations for one station.';
    return { available, hint };
  }
  if (!input || input.field === 'interval') {
    return { available, hint: `Set interval to ${available.join(', ')}.` };
  }
  const formats = available
    .map((choice) => (choice === 'day' ? 'YYYY-MM-DD' : choice === 'month' ? 'YYYY-MM' : 'YYYY'))
    .join(' or ');
  const hint =
    input.field === 'date'
      ? `Send date as ${formats} without start, end, all_time or month.`
      : `Set period to ${available.join(' or ')}. If you send target, use ${formats} to match.`;
  return { available, hint };
}

/**
 * The WFS series of an element in an interval.
 * @throws ValidationError `element_not_in_interval` when this server has no WFS series for the pair
 * (including archive-only or per-station-only series, which are served only per station).
 */
export function getWfsClimateLayer(
  name: ElementName,
  interval: ClimateInterval,
  input?: WfsInput,
): WfsClimateLayer {
  const element = getClimateElement(name);
  const layer = element.layers[interval];
  if (layer?.property !== undefined && !(input && element.perStationOnly)) {
    return { ...layer, property: layer.property };
  }
  const { available, hint } = wfsChoices(element, input);
  const data = { available, element: name, interval };
  if (!available.length) {
    throw elementNotInInterval(`This tool has no values of ${name}.`, data, hint);
  }
  const choices = available.join(', ');
  const message = layer
    ? `DWD publishes ${name} at interval ${interval} only in per-station archive files. Available intervals here: ${choices}.`
    : `This tool has no ${interval} values of ${name}. Available intervals: ${choices}.`;
  const archive = layer ? ` For interval ${interval} use dwd_get_observations per station.` : '';
  throw elementNotInInterval(message, data, `${hint}${archive}`);
}

/** DWD's value in the unit the server returns. */
export function convertValue(value: number, { decimals, factor }: ClimateLayer): number {
  return decimals === undefined ? value : Number((value * factor).toFixed(decimals));
}

const SUMMED: ReadonlySet<ElementName> = new Set([
  'precipitation',
  'sunshine',
  'fresh_snow',
  'global_radiation',
  'potential_evapotranspiration',
]);

/** Whether the values of an element add up over time. */
export const isSummed = (name: ElementName): boolean => SUMMED.has(name);

/** The whole sky, in eighths. */
const OVERCAST = 8;

/**
 * Whether a value is a code that a mean has to leave out. Only hourly cloud cover has such codes, and DWD's description
 * of the files names neither: `-1`, mostly for fog, and at two stations 15 times `9`. The 990 of hourly wind directions
 * needs no such care, because no mean is taken of a direction.
 */
export const isCode = (value: number, { element, interval }: ClimateSeries): boolean =>
  element === 'cloud_cover' && interval === 'hour' && (value < 0 || value > OVERCAST);

/** The notice for monthly and yearly temperature extremes, `undefined` for every other series. */
export function meanOfExtremesNotice(
  name: ElementName,
  interval: ClimateInterval,
): string | undefined {
  if (interval !== 'month' && interval !== 'year') return;
  if (name === 'temperature_max')
    return 'Values are means of the daily maxima, not the highest temperature.';
  if (name === 'temperature_min')
    return 'Values are means of the daily minima, not the lowest temperature.';
  return;
}
