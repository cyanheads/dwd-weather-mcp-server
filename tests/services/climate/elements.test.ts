/**
 * @fileoverview The element table against the design's table of elements, the layers DWD's climate server lists, the
 * units of its answers, and its list of column names.
 * @module tests/services/climate/elements.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  CLIMATE_ELEMENTS,
  type ClimateInterval,
  convertValue,
  ELEMENT_SPELLINGS,
  type ElementName,
  getClimateLayer,
  getFindableClimateLayer,
  getWfsClimateLayer,
  meanOfExtremesNotice,
  SERIES_BY_PROPERTY,
} from '@/services/climate/elements.js';
import { spellingKey } from '@/services/text/spelling-key.js';

/** § Elements of the design: element, unit, and the codes by day, by month and year, by hour, by 10 minutes. */
const DESIGN: readonly (readonly [ElementName, string, ...(string | null)[]])[] = [
  ['temperature', '°C', 'T2M', 'T2M', 'T2M', 'T2M'],
  ['temperature_max', '°C', 'T2M_X', 'T2M_X', null, 'T2M_X'],
  ['temperature_min', '°C', 'T2M_N', 'T2M_N', null, 'T2M_N'],
  ['ground_temperature_min', '°C', 'T5CM_N', 'T5CM_N', null, 'T5CM_N'],
  ['precipitation', 'mm', 'RR', 'RR', 'RR', 'RR'],
  ['snow_depth', 'cm', 'SH', null, null, null],
  ['fresh_snow', 'cm', 'SH-N', 'SH-N', null, null],
  ['snow_water_equivalent', 'mm', 'WA-SH', null, null, null],
  ['sunshine', 'h', 'SD', 'SD_S', 'SD', 'SD'],
  ['global_radiation', 'Wh/m²', 'archive', null, null, 'RAD-G'],
  ['wind_speed', 'km/h', 'F', null, 'F', 'F'],
  ['wind_gust_max', 'km/h', 'F_X', null, 'archive', 'F_X'],
  ['wind_force', 'Bft', null, 'F-K', null, null],
  ['wind_direction', '°', null, null, 'D', 'D'],
  ['humidity', '%', 'RF', 'RF', 'RF', 'RF'],
  ['vapor_pressure', 'hPa', 'VP', 'VP', 'archive', null],
  ['dew_point', '°C', null, null, 'TD', 'TD'],
  ['pressure_station', 'hPa', 'P0', 'P0', 'P0', 'PP'],
  ['pressure_sea_level', 'hPa', null, null, 'P', null],
  ['cloud_cover', 'eighths', 'N', 'N', 'N', null],
  ['soil_temperature_5cm', '°C', null, null, 'TE5CM', null],
  ['soil_temperature_10cm', '°C', null, null, 'TE10CM', null],
  ['soil_temperature_20cm', '°C', null, null, 'TE20CM', null],
  ['soil_temperature_50cm', '°C', null, null, 'TE50CM', null],
  ['soil_temperature_100cm', '°C', null, null, 'TE100CM', null],
  ['soil_moisture', '% of usable field capacity', 'archive', null, null, null],
  ['soil_moisture_sand', '% of usable field capacity', 'archive', null, null, null],
  ['potential_evapotranspiration', 'mm', 'archive', null, null, null],
  ['frost_depth', 'cm', 'archive', null, null, null],
];

/** `CDC:OBS_DEU_…` layers in the capabilities of `https://cdc.dwd.de/geoserver/CDC/wfs`, 2026-12-23. */
const DWD_LAYERS: Record<string, string> = {
  P1D: 'F F_X N P0 RF RR RR-F SD SH SH-A SH-N T2M T2M_N T2M_X T5CM_N VP WA-SH WA-SH-A',
  P1M: 'F-K N P0 RF RR SD SD_S SH_S SH-N T2M T2M_N T2M_X T5CM_N VP',
  P1Y: 'F-K N P0 RF RR SD SD_S SH_S SH-N T2M T2M_N T2M_X T5CM_N VP',
  PT10M:
    'D D_X F F_MN F_MX F_X PP RAD-F RAD-G RAD-L RF RR RR-D RR-I SD T2M T2M_N T2M_X T5CM T5CM_N T5CM_X TD',
  PT1H: 'D DD F FF N P P0 RF RR RR_REC_MN260 RR-F RR-I SD T2M TD TE100CM TE10CM TE20CM TE50CM TE5CM WIND',
};

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected an error, but the call returned.');
};

describe('the element table', () => {
  it('has the elements, units and series of the design', () => {
    const expected = DESIGN.map(([name, unit, day, monthAndYear, hour, tenMinutes]) => {
      const codes: [ClimateInterval, string, string | null | undefined][] = [
        ['10min', 'PT10M', tenMinutes],
        ['hour', 'PT1H', hour],
        ['day', 'P1D', day],
        ['month', 'P1M', monthAndYear],
        ['year', 'P1Y', monthAndYear],
      ];
      const series = codes
        .filter(([, , code]) => code)
        .map(([interval, period, code]) =>
          code === 'archive' ? `${interval} archive` : `${interval} OBS_DEU_${period}_${code}`,
        );
      return [name, unit, series];
    });
    const actual = CLIMATE_ELEMENTS.map(({ layers, name, unit }) => {
      const series = Object.entries(layers).map(
        ([key, { property }]) => `${key} ${property ?? 'archive'}`,
      );
      return [name, unit, series];
    });
    expect(actual).toEqual(expected);
  });

  it('names only series that DWD serves', () => {
    const served = new Set(
      Object.entries(DWD_LAYERS).flatMap(([period, codes]) =>
        codes.split(' ').map((code) => `OBS_DEU_${period}_${code}`),
      ),
    );
    expect([...SERIES_BY_PROPERTY.keys()].filter((property) => !served.has(property))).toEqual([]);
  });

  it.each([
    // The column EINHEIT of one row of each layer.
    ['temperature', 'day', '°C'],
    ['precipitation', 'year', 'mm'],
    ['snow_depth', 'day', 'cm'],
    ['fresh_snow', 'month', 'cm'],
    ['snow_water_equivalent', 'day', 'mm'],
    ['sunshine', '10min', 'h'],
    ['sunshine', 'hour', 'min'],
    ['sunshine', 'day', 'h'],
    ['sunshine', 'month', 'h'],
    ['sunshine', 'year', 'h'],
    ['global_radiation', '10min', 'J/cm²'],
    ['global_radiation', 'day', 'J/cm²'],
    ['wind_speed', '10min', 'm/s'],
    ['wind_speed', 'hour', 'm/s'],
    ['wind_speed', 'day', 'm/s'],
    ['wind_gust_max', '10min', 'm/s'],
    ['wind_gust_max', 'hour', 'm/s'],
    ['wind_gust_max', 'day', 'm/s'],
    ['wind_force', 'month', 'Bft'],
    ['wind_force', 'year', 'Bft'],
    ['wind_direction', '10min', 'm/s'],
    ['wind_direction', 'hour', 'Grad'],
    ['humidity', 'hour', '%'],
    ['vapor_pressure', 'hour', 'hPa'],
    ['vapor_pressure', 'day', 'hPa'],
    ['dew_point', '10min', '°C'],
    ['pressure_station', '10min', 'hPa'],
    ['pressure_station', 'day', 'hPa'],
    ['pressure_sea_level', 'hour', 'hPa'],
    ['cloud_cover', 'hour', '1/8'],
    ['cloud_cover', 'year', '1/8'],
    ['soil_temperature_100cm', 'hour', '°C'],
    ['soil_moisture', 'day', '% nFK'],
    ['soil_moisture_sand', 'day', '% nFK'],
    ['potential_evapotranspiration', 'day', 'mm'],
    ['frost_depth', 'day', 'cm'],
  ] as const)('expects %s by %s in the unit DWD writes, %s', (name, interval, unit) => {
    expect(getClimateLayer(name, interval).sourceUnit).toBe(unit);
  });

  it.each([
    ['temperature_max', 'day', 'highest air temperature of the day, 2 m above ground'],
    ['temperature_max', 'month', 'mean of the daily maximum temperatures of the month'],
    ['temperature_max', 'year', 'mean of the daily maximum temperatures of the year'],
    ['temperature_min', 'year', 'mean of the daily minimum temperatures of the year'],
    ['fresh_snow', 'month', 'sum of the daily fresh snow depths of the month'],
    ['sunshine', 'year', 'total sunshine duration of the year'],
    [
      'cloud_cover',
      'hour',
      'share of the sky covered by cloud, one observation an hour; -1, and rarely 9, is a code and no amount, mostly for fog, though automatic stations often give it without fog',
    ],
    [
      'wind_direction',
      'hour',
      'mean direction the wind came from in the hour before the time given, in degrees from north; 990 is a code for a light wind of changing direction, and 0 stands for calm',
    ],
  ] as const)('says what one value of %s by %s stands for', (name, interval, meaning) => {
    expect(getClimateLayer(name, interval).meaning).toBe(meaning);
  });

  it('gives every series a meaning of its own within its element', () => {
    for (const { layers, name } of CLIMATE_ELEMENTS) {
      const meanings = Object.values(layers).map(({ meaning }) => meaning);
      expect(new Set(meanings).size, name).toBe(meanings.length);
      expect(meanings, name).not.toContain('');
    }
  });
});

describe('SERIES_BY_PROPERTY', () => {
  it.each([
    ['OBS_DEU_P1D_T2M_X', { element: 'temperature_max', interval: 'day' }],
    ['OBS_DEU_P1D_SH', { element: 'snow_depth', interval: 'day' }],
    ['OBS_DEU_P1D_SH-N', { element: 'fresh_snow', interval: 'day' }],
    ['OBS_DEU_P1M_SD_S', { element: 'sunshine', interval: 'month' }],
    ['OBS_DEU_PT10M_RAD-G', { element: 'global_radiation', interval: '10min' }],
    ['OBS_DEU_PT10M_PP', { element: 'pressure_station', interval: '10min' }],
    ['OBS_DEU_PT1H_P', { element: 'pressure_sea_level', interval: 'hour' }],
    ['OBS_DEU_PT1H_P0', { element: 'pressure_station', interval: 'hour' }],
    // Series of the inventory that no element stands for.
    ['OBS_DEU_P1D_RR-F', undefined],
    ['OBS_DEU_PT10M_D_X', undefined],
    ['OBS_DEU_PT10M_RAD-F', undefined],
    ['OBS_DEU_PT10M_RAD-L', undefined],
    ['OBS_DEU_P1M_SD', undefined],
    ['OBS_DEU_P1Y_SH_S', undefined],
    ['OBS_DEU_PT1H_FF', undefined],
  ])('reads %s', (property, series) => {
    expect(SERIES_BY_PROPERTY.get(property)).toEqual(series);
  });
});

describe('getClimateLayer', () => {
  it.each([
    ['temperature_max', 'hour', ['10min', 'day', 'month', 'year']],
    ['wind_force', 'day', ['month', 'year']],
    ['wind_speed', 'month', ['10min', 'hour', 'day']],
    ['snow_depth', 'year', ['day']],
    ['global_radiation', 'hour', ['10min', 'day']],
    ['global_radiation', 'month', ['10min', 'day']],
    ['global_radiation', 'year', ['10min', 'day']],
    ['soil_moisture', '10min', ['day']],
    ['soil_moisture', 'hour', ['day']],
    ['soil_moisture', 'month', ['day']],
    ['soil_moisture', 'year', ['day']],
    ['soil_moisture_sand', 'hour', ['day']],
    ['potential_evapotranspiration', 'month', ['day']],
    ['frost_depth', 'year', ['day']],
  ] as const)('refuses %s by %s and names the intervals it has', (name, interval, available) => {
    expect(thrownBy(() => getClimateLayer(name, interval))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        available,
        element: name,
        interval,
        reason: 'element_not_in_interval',
        recovery: {
          hint: 'Choose an interval or period that DWD has for this element. dwd_get_observations serves all of them, and dwd_list_reference with topic elements lists them.',
        },
      },
      message: `This server has no ${interval} values of ${name}. Intervals it has: ${available.join(', ')}.`,
    });
  });
  it.each([
    ['wind_gust_max', ['10min', 'day']],
    ['vapor_pressure', ['day', 'month', 'year']],
  ] as const)('getWfsClimateLayer refuses archive-only hourly %s', (name, available) => {
    expect(thrownBy(() => getWfsClimateLayer(name, 'hour'))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        available,
        element: name,
        interval: 'hour',
        reason: 'element_not_in_interval',
      },
      message: expect.stringContaining('archive files'),
    });
  });

  it('getWfsClimateLayer returns WFS layers with their OBS_DEU_ property', () => {
    expect(getWfsClimateLayer('wind_gust_max', 'day').property).toBe('OBS_DEU_P1D_F_X');
    expect(getWfsClimateLayer('vapor_pressure', 'day').property).toBe('OBS_DEU_P1D_VP');
    expect(getWfsClimateLayer('global_radiation', '10min').property).toBe('OBS_DEU_PT10M_RAD-G');
  });

  it('getFindableClimateLayer refuses observations-only soil elements at every interval', () => {
    for (const element of [
      'soil_moisture',
      'soil_moisture_sand',
      'potential_evapotranspiration',
      'frost_depth',
    ] as const) {
      for (const interval of ['day', 'hour'] as const) {
        expect(thrownBy(() => getFindableClimateLayer(element, interval))).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: {
            available: [],
            element,
            interval,
            reason: 'element_not_in_interval',
            recovery: { hint: 'Use dwd_get_observations for one station.' },
          },
        });
      }
    }
    expect(getFindableClimateLayer('global_radiation', 'day').sourceUnit).toBe('J/cm²');
  });

  it('getWfsClimateLayer refuses per-station-only global_radiation and soil elements for multi-station and ranking tools', () => {
    for (const input of [
      { intervals: ['10min', 'hour', 'day', 'month', 'year'] as const, field: 'interval' as const },
      { intervals: ['day', 'month', 'year'] as const, field: 'date' as const },
      { intervals: ['day', 'month', 'year'] as const, field: 'period' as const },
    ]) {
      for (const element of [
        'global_radiation',
        'soil_moisture',
        'soil_moisture_sand',
        'potential_evapotranspiration',
        'frost_depth',
      ] as const) {
        for (const interval of ['10min', 'day'] as const) {
          expect(thrownBy(() => getWfsClimateLayer(element, interval, input))).toMatchObject({
            code: JsonRpcErrorCode.ValidationError,
            data: {
              available: [],
              element,
              interval,
              reason: 'element_not_in_interval',
              recovery: { hint: 'Use dwd_get_observations for one station.' },
            },
          });
        }
      }
    }
  });
});

describe('convertValue', () => {
  it.each([
    // 3.6 km/h to the m/s, to 0.1.
    ['wind_gust_max', 'hour', 11.7, 42.1],
    ['wind_gust_max', 'day', 11.9, 42.8],
    ['wind_gust_max', 'day', 7.6, 27.4],
    ['wind_speed', 'hour', 5.4, 19.4],
    ['wind_speed', '10min', 2.3, 8.3],
    ['wind_speed', 'day', 10, 36],
    ['wind_speed', 'day', 0, 0],
    // Minutes to hours. A whole hour, one minute, and one short of the hour.
    ['sunshine', 'hour', 60, 1],
    ['sunshine', 'hour', 30, 0.5],
    ['sunshine', 'hour', 1, 0.02],
    ['sunshine', 'hour', 59, 0.98],
    ['sunshine', 'hour', 0, 0],
    // J/cm² to Wh/m² via exact 10000 / 3600 (25 / 9), to 0.1.
    ['global_radiation', 'day', 1595, 4430.6],
    ['global_radiation', 'day', 1729, 4802.8],
    ['global_radiation', 'day', 2815, 7819.4],
    ['global_radiation', '10min', 18.7, 51.9],
    ['global_radiation', '10min', 0, 0],
    // Everything else as DWD wrote it.
    ['sunshine', 'day', 1.267, 1.267],
    ['sunshine', '10min', 0.017, 0.017],
    ['wind_direction', '10min', 250, 250],
    ['wind_direction', 'hour', 60, 60],
    ['wind_force', 'month', 3.19, 3.19],
    ['temperature', 'hour', -12.3, -12.3],
    ['pressure_station', 'day', 986.56, 986.56],
    ['vapor_pressure', 'hour', 12.3, 12.3],
    ['cloud_cover', 'day', 7.1, 7.1],
  ] as const)('serves %s by %s: %d becomes %d', (name, interval, value, served) => {
    expect(convertValue(value, getClimateLayer(name, interval))).toBe(served);
  });

  it('keeps the 61 whole minutes of an hour of sunshine apart', () => {
    const layer = getClimateLayer('sunshine', 'hour');
    const hours = Array.from({ length: 61 }, (_, minutes) => convertValue(minutes, layer));
    expect(new Set(hours).size).toBe(61);
    expect(hours.map((value) => Math.round(value * 60))).toEqual(
      Array.from({ length: 61 }, (_, minutes) => minutes),
    );
  });
});

describe('meanOfExtremesNotice', () => {
  it.each(['month', 'year'] as const)('says by %s what a mean of extremes is not', (interval) => {
    expect(meanOfExtremesNotice('temperature_max', interval)).toBe(
      'Values are means of the daily maxima, not the highest temperature.',
    );
    expect(meanOfExtremesNotice('temperature_min', interval)).toBe(
      'Values are means of the daily minima, not the lowest temperature.',
    );
  });

  it('is absent for daily extremes and for other elements', () => {
    expect(meanOfExtremesNotice('temperature_max', 'day')).toBeUndefined();
    expect(meanOfExtremesNotice('temperature_min', '10min')).toBeUndefined();
    expect(meanOfExtremesNotice('temperature', 'month')).toBeUndefined();
    expect(meanOfExtremesNotice('precipitation', 'year')).toBeUndefined();
  });
});

describe('the spellings', () => {
  const find = (text: string) => ELEMENT_SPELLINGS.get(spellingKey(text));

  it.each<[ElementName, string]>([
    // DWD's column names, from its list of abbreviations: daily, hourly, 10-minute, monthly, yearly.
    ['temperature', 'TMK TT_TU TT_10 MO_TT JA_TT'],
    ['temperature_max', 'TXK TX_10 MO_TX JA_TX'],
    ['temperature_min', 'TNK TN_10 MO_TN JA_TN'],
    ['ground_temperature_min', 'TGK TN5_10'],
    ['precipitation', 'RSK RS R1 RWS_10 MO_RR JA_RR'],
    ['snow_depth', 'SHK_TAG SH_TAG'],
    ['fresh_snow', 'MO_NSH JA_NSH'],
    ['snow_water_equivalent', 'WASH_6'],
    ['sunshine', 'SDK SD_SO SD_10 MO_SD_S JA_SD_S'],
    ['global_radiation', 'RAD-G GS_10 FG_STRAHL'],
    ['wind_speed', 'FM FF_10'],
    ['wind_gust_max', 'FXK FX FX_10 FX_911'],
    ['wind_force', 'FMK MO_FK JA_FK'],
    ['wind_direction', 'DD DD_10'],
    ['humidity', 'UPM RF_TU RF_10 UP_10 JA_RF'],
    ['vapor_pressure', 'VPM JA_VPM VP_STD'],
    ['dew_point', 'TD_10'],
    ['pressure_station', 'PM P0 PP_TER PP_10 JA_P0'],
    ['cloud_cover', 'NM MO_N JA_N'],
    ['soil_temperature_5cm', 'V_TE005'],
    ['soil_temperature_10cm', 'V_TE010'],
    ['soil_temperature_20cm', 'V_TE020'],
    ['soil_temperature_50cm', 'V_TE050'],
    ['soil_temperature_100cm', 'V_TE100'],
    ['soil_moisture', 'BFGL_AG BFGL Bodenfeuchte nFK'],
    ['soil_moisture_sand', 'BFGS_AG BFGS'],
    ['potential_evapotranspiration', 'VPGFAO PET ET0 Verdunstung'],
    ['frost_depth', 'ZFUMI Frosttiefe'],
  ])('read DWD’s columns of %s', (element, columns) => {
    const found = columns.split(' ').map((column) => [column, find(column)]);
    expect(found).toEqual(columns.split(' ').map((column) => [column, element]));
  });

  it.each([
    // Columns for something no element serves: absolute extremes of a month or year, 5 cm maxima, cut snow, sight.
    'MX_TX',
    'MX_TN',
    'MX_FX',
    'MX_RS',
    'JA_MX_TX',
    'JA_MX_RR',
    'JA_TSCHW',
    'TX5_10',
    'TM5_10',
    'DX_10',
    'FMX_10',
    'FNX_10',
    'ASH_6',
    'WAAS_6',
    'RS_IND',
    'RSF',
    'V_TE002',
    'V_VV',
  ])('leave out the column %s', (column) => {
    expect(find(column)).toBeUndefined();
  });

  it('mean one element each, and never the name of another', () => {
    const owners = new Map<string, Set<ElementName>>();
    for (const { name, spellings } of CLIMATE_ELEMENTS) {
      for (const spelling of [name, ...spellings]) {
        const key = spellingKey(spelling);
        owners.set(key, (owners.get(key) ?? new Set()).add(name));
      }
    }
    const shared = [...owners].filter(([, names]) => names.size > 1);
    expect(shared.map(([key, names]) => [key, ...names])).toEqual([]);
    expect(owners.has('')).toBe(false);
  });
});
