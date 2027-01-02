/**
 * @fileoverview The reference lists against the tools they explain, in both directions: each listed value goes into the
 * function or input that reads it, and each value that one accepts or returns is listed. What has to be in a list is
 * written out here from the design and from DWD's own tables.
 * @module tests/services/reference/reference-topics.test
 */

import { describe, expect, it } from 'vitest';
import { getRegionalClimate } from '@/mcp-server/tools/definitions/get-regional-climate.tool.js';
import { getWarnings } from '@/mcp-server/tools/definitions/get-warnings.tool.js';
import { rankStations } from '@/mcp-server/tools/definitions/rank-stations.tool.js';
import {
  CLIMATE_INTERVALS,
  ELEMENT_SPELLINGS,
  type ElementName,
  getClimateLayer,
} from '@/services/climate/elements.js';
import { isDoubtful, qualityFlagText, qualityLevelText } from '@/services/climate/quality.js';
import { summarizeDays } from '@/services/forecast/daily-summary.js';
import { calendarAt } from '@/services/forecast/day-calendar.js';
import { getPointForecast } from '@/services/forecast/mosmix.js';
import { forecastConditions, reportConditions } from '@/services/forecast/weather-codes.js';
import { getPlaceIndex } from '@/services/places/place-index.js';
import {
  COAST_AREAS,
  findState,
  GERMAN_STATES,
  LAKE_AREAS,
  SEA_AREAS,
} from '@/services/places/regions.js';
import { resolveArea } from '@/services/places/resolve-location.js';
import {
  getReferenceList,
  REFERENCE_TOPICS,
  type ReferenceEntry,
  type ReferenceTopic,
} from '@/services/reference/reference-topics.js';
import { findRegions, REGIONAL_SPELLINGS } from '@/services/regional/regional-series.js';
import { parseStationId } from '@/services/stations/station-ids.js';
import { hazardsOf, levelOf } from '@/services/warnings/warning-codes.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { forecastAddress, forecastAnswer } from '../../helpers/forecast-file.js';
import { publishedInput } from '../../helpers/published-schema.js';
import { startCall } from '../../helpers/test-deadline.js';

const dwd = useFakeDwd();

const now = new Date('2026-12-24T09:00:00Z');
const list = (topic: ReferenceTopic, filter?: string): ReferenceEntry[] =>
  getReferenceList(topic, { filter, now }).entries;
const codes = (topic: ReferenceTopic, filter?: string): string[] =>
  list(topic, filter).map(({ code }) => code);
const ofKind = (topic: ReferenceTopic, kind: string): ReferenceEntry[] =>
  list(topic).filter(({ details }) => (details?.kind ?? details?.table) === kind);

/** § Elements of the design, in its order. */
const MEASURED: readonly (readonly [ElementName, unit: string])[] = [
  ['temperature', '°C'],
  ['temperature_max', '°C'],
  ['temperature_min', '°C'],
  ['ground_temperature_min', '°C'],
  ['precipitation', 'mm'],
  ['snow_depth', 'cm'],
  ['fresh_snow', 'cm'],
  ['snow_water_equivalent', 'mm'],
  ['sunshine', 'h'],
  ['global_radiation', 'Wh/m²'],
  ['wind_speed', 'km/h'],
  ['wind_gust_max', 'km/h'],
  ['wind_force', 'Bft'],
  ['wind_direction', '°'],
  ['humidity', '%'],
  ['vapor_pressure', 'hPa'],
  ['dew_point', '°C'],
  ['pressure_station', 'hPa'],
  ['pressure_sea_level', 'hPa'],
  ['cloud_cover', 'eighths'],
  ['soil_temperature_5cm', '°C'],
  ['soil_temperature_10cm', '°C'],
  ['soil_temperature_20cm', '°C'],
  ['soil_temperature_50cm', '°C'],
  ['soil_temperature_100cm', '°C'],
  ['soil_moisture', '% of usable field capacity'],
  ['soil_moisture_sand', '% of usable field capacity'],
  ['potential_evapotranspiration', 'mm'],
  ['frost_depth', 'cm'],
];

/** The seven that DWD averages for the states and does not have for a station. */
const DAY_COUNTS = [
  'ice_days',
  'frost_days',
  'summer_days',
  'hot_days',
  'tropical_nights',
  'wet_days_10mm',
  'wet_days_20mm',
];

const STATE_CODES = 'BW BY BE BB HB HH HE MV NI NW RP SL SN ST SH TH'.split(' ');

/**
 * The codes the design names, by level. Code 79 has none. The levels are those of the server's own table, of which
 * `warning-codes.test.ts` checks a part against DWD: here they show that the list and its filter lose none.
 */
const EVENTS_BY_LEVEL = {
  1: '11 14 22 31 51 57 59 70 84 90 246 247',
  2: '12 15 33 34 36 38 52 53 58 61 63 71 74 82 87 88 91',
  3: '13 16 40 42 44 46 48 54 55 62 64 72 75 85 89 92 248',
  4: '41 45 49 56 65 66 73 76 86 93 95 96',
} as const;

describe('every list', () => {
  it('is one of the nine topics of the design', () => {
    expect(REFERENCE_TOPICS).toEqual([
      'elements',
      'weather_codes',
      'quality',
      'warning_levels',
      'warning_events',
      'regions',
      'identifiers',
      'data_status',
      'attribution',
    ]);
  });

  it.each(REFERENCE_TOPICS)('has a title, a summary and full entries: %s', (topic) => {
    const { entries, summary, title } = getReferenceList(topic, { now });
    expect(title).toMatch(/\S/);
    expect(summary).toMatch(/\.$/);
    expect(entries).not.toEqual([]);
    for (const { code, description, details = {}, name, name_de } of entries) {
      const texts = [code, name, description, ...Object.entries(details).flat(), name_de ?? 'none'];
      for (const text of texts) {
        expect(text).toBe(text.trim());
        expect(text).toMatch(/\S/);
        expect(text).not.toMatch(/undefined|null|NaN|\[object/);
      }
      expect(description).toMatch(/[.)]$/);
      expect(name_de).not.toBe(code);
      expect(details).not.toBe(null);
    }
  });

  it.each(REFERENCE_TOPICS)('tells its entries apart by code, table and kind: %s', (topic) => {
    const keys = list(topic).map(({ code, details }) =>
      [code, details?.table, details?.kind].join(' / '),
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('leaves out details and a German name where there are none', () => {
    expect(list('attribution')[0]).toEqual({
      code: 'data',
      description:
        'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.',
      name: 'Measurements, forecasts and everything computed from them',
    });
  });
});

describe('elements', () => {
  const published = ({ input }: typeof rankStations | typeof getRegionalClimate) =>
    publishedInput(input).properties.element?.enum;
  const withAverages = () => list('elements').filter(({ details }) => details?.regional_average);

  it('are the 29 station ones with their units, then the seven day counts', () => {
    const units = list('elements').map(({ code, details }) => [code, details?.unit]);
    expect(units).toEqual([...MEASURED, ...DAY_COUNTS.map((name) => [name, 'days'])]);
  });

  it('are those the station tools accept, and no more', () => {
    const measured = codes('elements').filter((code) => !DAY_COUNTS.includes(code));
    expect(published(rankStations)).toEqual(measured);
    const { element } = rankStations.input.shape;
    for (const code of measured) expect(element.parse(code)).toBe(code);
    for (const code of DAY_COUNTS) expect(element.safeParse(code).success, code).toBe(false);
  });

  it('with a regional average are those the regional tool accepts, and no more', () => {
    const averaged = withAverages().map(({ code }) => code);
    expect(averaged).toEqual(['temperature', 'precipitation', 'sunshine', ...DAY_COUNTS]);
    expect(published(getRegionalClimate)).toEqual(averaged);
    const { element } = getRegionalClimate.input.shape;
    for (const code of averaged) expect(element.parse(code)).toBe(code);
    expect(element.safeParse('snow_depth').success).toBe(false);
  });

  it('name the periods of their regional average by the values of the input period', () => {
    const periods = withAverages().map(({ code, details }) => [code, details?.regional_average]);
    expect(periods).toEqual([
      ['temperature', 'year, season, month, year_so_far'],
      ['precipitation', 'year, season, month, year_so_far'],
      ['sunshine', 'year, season, month, year_so_far'],
      ...DAY_COUNTS.map((name) => [name, 'year']),
    ]);
    const { period } = getRegionalClimate.input.shape;
    for (const name of ['year', 'season', 'month', 'year_so_far']) {
      expect(period.parse(name)).toBe(name);
    }
  });

  it.each(MEASURED)('%s has what a value means in each interval DWD has, and no other', (name) => {
    const details = list('elements').find(({ code }) => code === name)?.details ?? {};
    for (const interval of CLIMATE_INTERVALS) {
      if (details[interval] === undefined) {
        expect(() => getClimateLayer(name, interval)).toThrow(
          `This server has no ${interval} values`,
        );
      } else {
        expect(getClimateLayer(name, interval).meaning).toBe(details[interval]);
      }
    }
    const others = [
      'unit',
      'regional_average',
      'hourly_archive',
      'per_station_only',
      ...CLIMATE_INTERVALS,
    ];
    expect(Object.keys(details).filter((key) => !others.includes(key as never))).toEqual([]);
  });

  it('say of a month’s temperature_max that it is a mean', () => {
    const [highest] = list('elements', 'temperature_max');
    expect(highest).toMatchObject({
      code: 'temperature_max',
      details: {
        month: 'mean of the daily maximum temperatures of the month',
        unit: '°C',
      },
      name: 'Highest temperature',
      name_de: 'Höchsttemperatur',
    });
  });
  it('lists hourly intervals for wind_gust_max and vapor_pressure and finds them by FX_911 and VP_STD', () => {
    const gust = list('elements').find(({ code }) => code === 'wind_gust_max');
    const vapor = list('elements').find(({ code }) => code === 'vapor_pressure');
    expect(gust?.details?.hour).toBe(
      'strongest gust in the hour before the time given, about 10 m above ground',
    );
    expect(vapor?.details?.hour).toBe('vapour pressure, one reading an hour');
    for (const entry of [gust, vapor]) {
      expect(entry?.details?.hourly_archive).toContain('dwd_get_observations');
      expect(entry?.details?.hourly_archive).toContain('dwd_compare_stations');
    }
    expect(list('elements').filter(({ details }) => details?.hourly_archive)).toHaveLength(2);
    expect(codes('elements', 'FX_911')).toEqual(['wind_gust_max']);
    expect(codes('elements', 'VP_STD')).toEqual(['vapor_pressure']);
  });

  it('lists global_radiation with 10min and day intervals and finds it by solar radiation, RAD-G, GS_10 and FG_STRAHL', () => {
    const radiation = list('elements').find(({ code }) => code === 'global_radiation');
    expect(radiation).toMatchObject({
      code: 'global_radiation',
      details: {
        '10min': 'global radiation in the 10 minutes before the time given',
        day: 'global radiation of the UTC day',
        per_station_only: expect.stringContaining('dwd_get_observations'),
        unit: 'Wh/m²',
      },
      name: 'Global radiation',
      name_de: 'Globalstrahlung',
    });
    for (const filter of ['solar radiation', 'Globalstrahlung', 'RAD-G', 'GS_10', 'FG_STRAHL']) {
      expect(codes('elements', filter), filter).toEqual(['global_radiation']);
    }
  });

  it('lists the four daily modelled soil elements as observations-only and finds them by German names and AMBETI columns', () => {
    for (const [code, unit, filters] of [
      ['soil_moisture', '% of usable field capacity', ['BFGL_AG', 'Bodenfeuchte', 'nFK']],
      ['soil_moisture_sand', '% of usable field capacity', ['BFGS_AG', 'Bodenfeuchte Sand']],
      ['potential_evapotranspiration', 'mm', ['VPGFAO', 'Verdunstung', 'PET']],
      ['frost_depth', 'cm', ['ZFUMI', 'Frosttiefe']],
    ] as const) {
      const entry = list('elements').find((row) => row.code === code);
      expect(entry).toMatchObject({
        code,
        details: {
          day: expect.stringContaining('modelled'),
          per_station_only:
            'Only in dwd_get_observations (interval day): not available in dwd_find_stations, dwd_compare_stations, dwd_rank_stations or dwd_get_station_climate.',
          unit,
        },
      });
      for (const filter of filters) {
        expect(codes('elements', filter), `${code}: ${filter}`).toContain(code);
      }
    }
  });
});

describe('weather codes', () => {
  it('of the forecast have the text a forecast has', () => {
    const forecast = ofKind('weather_codes', 'forecast');
    expect(forecast.map(({ code }) => Number(code))).toEqual([
      0, 1, 2, 3, 45, 49, 51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 68, 69, 71, 73, 75, 80, 81, 82,
      83, 84, 85, 86, 95,
    ]);
    for (const { code, name } of forecast.slice(4)) {
      expect(forecastConditions(Number(code), undefined).text).toBe(name);
      expect(name).not.toBe('not explained by DWD');
    }
  });

  it.each(['0', '1', '2', '3'])('say for %s which cloud cover each text stands for', (code) => {
    const entry = ofKind('weather_codes', 'forecast').find((row) => row.code === code);
    expect(entry?.name).toBe('clear, partly cloudy, mostly cloudy, overcast');
    // Below 12.5 % clear, to 50 % partly cloudy, to 87.5 % mostly cloudy, else overcast.
    expect(entry?.details).toEqual({
      clear: 'cloud cover 0 to 12 %',
      'mostly cloudy': 'cloud cover 51 to 87 %',
      overcast: 'cloud cover 88 to 100 %',
      'partly cloudy': 'cloud cover 13 to 50 %',
      table: 'forecast',
    });
    for (const [cover, text] of [
      [0, 'clear'],
      [12, 'clear'],
      [13, 'partly cloudy'],
      [50, 'partly cloudy'],
      [51, 'mostly cloudy'],
      [87, 'mostly cloudy'],
      [88, 'overcast'],
      [100, 'overcast'],
    ] as const) {
      expect(forecastConditions(Number(code), cover).text).toBe(text);
    }
  });

  /** Whether the list gives the text of a forecast day for the mean cloud cover shown beside it. */
  async function agreesWithDay(code: string, covers: readonly number[]) {
    const steps = covers.map((Neff, index) => ({ Neff, at: `2026-12-24T1${index}`, ww: 2 }));
    dwd.answer(forecastAddress(code), forecastAnswer({ code, steps }));
    const forecast = await getPointForecast(`mosmix:${code}`, startCall().deadline);
    if (!forecast) throw new Error('There is no forecast');
    const [day] = summarizeDays(forecast.steps, calendarAt(forecast.point.longitude));
    const { cloud_cover_mean_pct: cover = Number.NaN, conditions } = day ?? {};
    const listed = ofKind('weather_codes', 'forecast').find((row) => row.code === '2')?.details;
    const [, from, to] =
      /^cloud cover (\d+) to (\d+) %$/.exec(listed?.[conditions?.text ?? ''] ?? '') ?? [];
    return { agrees: Number(from) <= cover && cover <= Number(to), cover, text: conditions?.text };
  }

  it.each([
    ['10801', [12, 13, 12, 13], { cover: 13, text: 'partly cloudy' }],
    ['10802', [50, 50, 50, 50], { cover: 50, text: 'partly cloudy' }],
    ['10803', [50, 51, 51, 51], { cover: 51, text: 'mostly cloudy' }],
  ])('say the same of the clouds as the days of point %s', async (code, covers, day) => {
    expect(await agreesWithDay(code, covers)).toEqual({ agrees: true, ...day });
  });

  // The text comes from 50.25 %, the cover shown is rounded to 50 %, which the list calls partly cloudy.
  it('say the same of the clouds as a day whose mean is just over 50 %', async () => {
    expect(await agreesWithDay('10805', [50, 50, 50, 51])).toMatchObject({ agrees: true });
  });

  it('of the reports are 1 to 31, with the text a report has', () => {
    const report = ofKind('weather_codes', 'report');
    expect(report.map(({ code }) => Number(code))).toEqual(
      Array.from({ length: 31 }, (_, index) => index + 1),
    );
    for (const { code, name } of report) expect(reportConditions(Number(code)).text).toBe(name);
  });

  it('are all that either table explains', () => {
    const explained = (textOf: (code: number) => { text: string }) =>
      Array.from({ length: 512 }, (_, code) => code).filter(
        (code) => textOf(code).text !== 'not explained by DWD',
      );
    const listed = (table: string) =>
      ofKind('weather_codes', table).map(({ code }) => Number(code));
    expect(explained((code) => forecastConditions(code, 100))).toEqual(listed('forecast'));
    expect(explained(reportConditions)).toEqual(listed('report'));
    expect(list('weather_codes')).toHaveLength(29 + 31);
  });
});

describe('quality', () => {
  const listed = (kind: string) => ofKind('quality', kind).map(({ code }) => Number(code));

  it('has the flags 0 to 7 with the text a value carries, 5 and 7 as doubtful', () => {
    expect(listed('flag')).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    for (const { code, details, name } of ofKind('quality', 'flag')) {
      expect(qualityFlagText(Number(code))).toBe(name);
      expect(isDoubtful(Number(code))).toBe(details?.doubtful === 'yes');
      expect(details?.doubtful).toBe(code === '5' || code === '7' ? 'yes' : 'no');
    }
  });

  it('has the levels of DWD with the text a value carries', () => {
    expect(listed('level')).toEqual([1, 2, 3, 5, 7, 8, 9, 10]);
    for (const { code, name } of ofKind('quality', 'level')) {
      expect(qualityLevelText(Number(code))).toBe(name);
    }
  });

  it('has every code that is explained', () => {
    const explained = (textOf: (code: number) => string) =>
      Array.from({ length: 256 }, (_, code) => code).filter(
        (code) => textOf(code) !== 'not explained by DWD',
      );
    expect(explained(qualityFlagText)).toEqual(listed('flag'));
    expect(explained(qualityLevelText)).toEqual(listed('level'));
  });

  it('has the withdrawn value of Lingen as the design tells it', () => {
    expect(ofKind('quality', 'withdrawn value')).toEqual([
      {
        code: 'cdc:3023',
        description:
          'Parallel measurements showed that the site read too high in some weather, because vegetation east of it had grown and blocked the air flow.',
        details: {
          announced: '2020-12-17',
          element: 'temperature_max',
          kind: 'withdrawn value',
          removed_from: '2017-01-01',
          replaced_by: '41.2 °C at Duisburg-Baerl and Tönisvorst on the same day',
          still_found_in:
            'DWD’s 10-minute archive: 10minutenwerte_extrema_temp_03023_20100101_20191231_hist.zip (42.6 °C at 15:00 UTC) and 10minutenwerte_TU_03023_20100101_20191231_hist.zip (42.0 °C at 14:50 UTC)',
          url: 'https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html',
          value: '42.6 °C',
          value_date: '2019-07-25',
        },
        name: '42.6 °C at Lingen on 2019-07-25, withdrawn',
      },
    ]);
  });
});

describe('warning levels', () => {
  it('are the four of DWD, by which warnings are filtered and marked', () => {
    const shown = list('warning_levels').map(({ code, details, name, name_de }) => [
      code,
      details?.severity,
      name,
      name_de,
    ]);
    expect(shown).toEqual([
      ['1', 'Minor', 'weather warning', 'Wetterwarnung'],
      ['2', 'Moderate', 'marked weather warning', 'Markante Wetterwarnung'],
      ['3', 'Severe', 'severe weather warning', 'Unwetterwarnung'],
      ['4', 'Extreme', 'extreme weather warning', 'Extreme Unwetterwarnung'],
    ]);
    const { min_level } = getWarnings.input.shape;
    for (const { code, details } of list('warning_levels')) {
      expect(min_level.parse(Number(code))).toBe(Number(code));
      expect(levelOf(details?.severity ?? '')).toBe(Number(code));
    }
    for (const level of [0, 5]) expect(min_level.safeParse(level).success).toBe(false);
  });

  it.each(Object.entries(EVENTS_BY_LEVEL))(
    'lead to the events of level %s by the filter they name',
    (level, events) => {
      const entry = list('warning_levels').find(({ code }) => code === level);
      const [, topic, filter] =
        /^Topic (\w+) with filter "([^"]+)" lists what DWD warns of at this level\.$/.exec(
          entry?.description ?? '',
        ) ?? [];
      expect([topic, filter]).toEqual(['warning_events', `level ${level}`]);
      expect(codes(topic as ReferenceTopic, filter)).toEqual(events.split(' '));
    },
  );
});

describe('warning events', () => {
  it('are 11 to 16, 22 to 96 and 246 to 248, each with its level', () => {
    const levels = list('warning_events').map(({ code, details }) => [code, details?.level]);
    const expected = Object.entries(EVENTS_BY_LEVEL)
      .flatMap(([level, events]) => events.split(' ').map((code) => [code, level]))
      .concat([['79', undefined as never]])
      .sort(([a], [b]) => Number(a) - Number(b));
    expect(levels).toEqual(expected);
  });

  it('have the hazards a warning with that code has, by the values of the input hazard', () => {
    const { hazard } = getWarnings.input.shape;
    const seen = new Set<string>();
    for (const { code, details } of list('warning_events')) {
      const hazards = details?.hazards?.split(', ') ?? [];
      expect(hazardsOf({ eventCode: code, groups: [] })).toEqual(hazards);
      for (const name of hazards) {
        expect(hazard.parse(name)).toBe(name);
        seen.add(name);
      }
    }
    // DWD has no event for a tornado: it names one only beside a thunderstorm.
    const inputs = publishedInput(getWarnings.input).properties.hazard?.enum as string[];
    expect(inputs.filter((name) => !seen.has(name))).toEqual(['tornado']);
  });

  it('for the sea send the caller to the tool that has them', () => {
    const atSea = list('warning_events', 'open sea');
    expect(atSea.map(({ code }) => code)).toEqual(['14', '15', '16']);
    for (const { description } of atSea) {
      expect(description).toBe(
        'Warning for the open sea. dwd_get_warnings does not have these; call dwd_get_outlook with scope sea_warnings.',
      );
    }
  });
});

await getPlaceIndex();

describe('regions', () => {
  const regionOf = (text: string) => {
    const found = findRegions(text);
    expect(found, text).toHaveLength(1);
    return found?.[0];
  };

  it('are Germany, 16 states, 3 joined areas, 8 coasts, 23 lakes and 20 seas', () => {
    const kinds = list('regions').map(({ details }) => details?.kind);
    expect(kinds).toEqual([
      'country',
      ...Array(16).fill('state'),
      ...Array(3).fill('joined states'),
      ...Array(8).fill('coast'),
      ...Array(23).fill('lake'),
      ...Array(20).fill('sea'),
    ]);
    expect(ofKind('regions', 'state').map(({ code }) => code)).toEqual(STATE_CODES);
    expect(ofKind('regions', 'joined states').map(({ code }) => code)).toEqual([
      'Brandenburg/Berlin',
      'Niedersachsen/Hamburg/Bremen',
      'Thüringen/Sachsen-Anhalt',
    ]);
  });

  it('that are states are found by code and by either name', () => {
    for (const { code, name, name_de } of ofKind('regions', 'state')) {
      for (const text of [code, name, name_de ?? '']) expect(findState(text)?.code).toBe(code);
    }
  });

  it('with an average are what the regional tool returns under the name published_as', () => {
    const averaged = list('regions').filter(({ details }) => details?.published_as);
    expect(averaged).toHaveLength(1 + 16 + 3);
    for (const { code, details, name, name_de } of averaged) {
      for (const text of [code, name, name_de ?? code]) {
        expect(regionOf(text)?.column.name, text).toBe(details?.published_as);
      }
    }
    expect(
      averaged
        .filter(({ details, name_de }) => name_de && details?.published_as !== name_de)
        .map(({ code, details }) => [code, details?.published_as]),
    ).toEqual([
      ['BE', 'Brandenburg/Berlin'],
      ['HB', 'Niedersachsen/Hamburg/Bremen'],
      ['HH', 'Niedersachsen/Hamburg/Bremen'],
    ]);
  });

  it('are all that the regional tool returns for all', () => {
    const names = list('regions').map(({ name_de }) => name_de);
    const all = findRegions('all') ?? [];
    expect(all).toHaveLength(17);
    expect(all.filter(({ name }) => !names.includes(name))).toEqual([]);
  });

  it.each([
    ['German', ({ code }: ReferenceEntry) => code],
    ['English', ({ name }: ReferenceEntry) => name],
  ])('on the water are found by their %s name, each as one cell', async (_, textOf) => {
    const waters = ['coast', 'lake', 'sea'].flatMap((kind) => ofKind('regions', kind));
    const cells: string[] = [];
    for (const entry of waters) {
      const area = await resolveArea(
        { by: 'place', place: textOf(entry) },
        startCall().deadline,
      ).catch((error: unknown) => ({ cells: [{ id: `${textOf(entry)}: ${String(error)}` }] }));
      // A town of the same name has a cell of its own, whose number begins with 7 or 8.
      const own = area.cells?.map(({ id }) => id).filter((id) => !/^[78]/.test(id)) ?? [];
      cells.push(own.join(' '));
    }
    const numbered = (first: number, count: number) =>
      Array.from({ length: count }, (__, index) => String(first + index));
    expect(cells.slice(0, 8)).toEqual(numbered(501_000_001, 8));
    expect(cells.slice(8, 31).filter((cell) => !/^2\d{8}$/.test(cell))).toEqual([]);
    expect(cells.slice(31)).toEqual(numbered(401_000_001, 20));
    expect(new Set(cells).size).toBe(51);
    expect(dwd.sent).toEqual([]);
  });

  it('that are lakes say in which state, by its code', () => {
    const located = ofKind('regions', 'lake').map(({ code, details }) => [
      code,
      details?.located_in,
    ]);
    expect(located.filter(([, state]) => !STATE_CODES.includes(state ?? ''))).toEqual([]);
    expect(Object.fromEntries(located)).toMatchObject({
      Alster: 'HH',
      'Bodensee - Ost': 'BW',
      Chiemsee: 'BY',
      Müritz: 'MV',
      'Ostholsteinische Seen': 'SH',
      'Steinhuder Meer': 'NI',
    });
    for (const { details } of [...ofKind('regions', 'coast'), ...ofKind('regions', 'sea')]) {
      expect(details).not.toHaveProperty('located_in');
    }
  });
});

describe('identifiers', () => {
  it('have examples that are read as what they stand for', () => {
    const read = list('identifiers').map(({ code, details }) => [
      code,
      ...(details?.example ?? '').split(', ').map(parseStationId),
    ]);
    expect(read).toEqual([
      ['cdc', { code: '1443', system: 'cdc' }],
      ['mosmix', { code: '10803', system: 'mosmix' }, { code: 'E897', system: 'mosmix' }],
      ['no prefix', { code: '1443' }],
    ]);
  });
});

describe('attribution', () => {
  it('has the lines of the design, and says where the line for a quarter comes from', () => {
    expect(list('attribution').map(({ code, description }) => [code, description])).toEqual([
      [
        'data',
        'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.',
      ],
      ['texts', 'Source: Deutscher Wetterdienst (CC BY 4.0)'],
      ['places', 'Places and warning areas: © GeoBasis-DE / BKG (data modified)'],
      ['quarters', expect.stringContaining('OpenStreetMap')],
    ]);
  });
});

describe('a filter', () => {
  it.each<[ReferenceTopic, string, string[]]>([
    ['weather_codes', 'code 6', ['6']],
    ['weather_codes', 'code 61', ['61']],
    ['weather_codes', 'forecast 3', ['3']],
    ['weather_codes', 'graupel', ['24', '25']],
    ['weather_codes', 'freezing rain heavy', ['67', '11']],
    ['elements', 'TXK', ['temperature_max']],
    ['elements', 'tmax', ['temperature_max']],
    ['elements', 'max temp', ['temperature_max']],
    ['elements', 'windspeed', ['wind_speed']],
    ['elements', 'ice', ['ice_days']],
    ['elements', 'Bft', ['wind_force']],
    ['elements', 'soil 5 cm', ['soil_temperature_5cm']],
    ['elements', 'heiße Tage', ['hot_days']],
    ['elements', 'HEISSE TAGE', ['hot_days']],
    ['quality', 'flag 5', ['5']],
    ['quality', 'level 5', ['5']],
    ['quality', '42.6', ['cdc:3023']],
    ['quality', 'withdrawn', ['cdc:3023']],
    ['warning_levels', 'severe', ['3']],
    ['warning_events', 'level 3 wind', ['13', '16', '40', '44', '48', '54', '55', '75']],
    ['warning_events', 'wind, level 3', ['13', '16', '40', '44', '48', '54', '55', '75']],
    ['warning_events', 'warning event 51', ['51']],
    ['warning_events', 'Glatteis', ['85', '86']],
    ['warning_events', 'glaette', ['84', '87']],
    ['warning_events', 'hitze', ['247', '248']],
    ['warning_events', 'lakes', ['57', '58']],
    ['regions', 'NRW', ['NW']],
    // With the lakes in it.
    [
      'regions',
      'Baden\u2013Wuerttemberg',
      ['BW', 'Bodensee - Mitte', 'Bodensee - West', 'Bodensee - Ost'],
    ],
    ['regions', 'Bodensee', ['Bodensee - Mitte', 'Bodensee - West', 'Bodensee - Ost']],
    ['regions', 'Rugen', ['Östlich Fehmarn bis Rügen', 'Östlich Rügen']],
    [
      'regions',
      'lake NI',
      ['Northeimer Seenplatte', 'Dümmer See', 'Steinhuder Meer', 'Zwischenahner Meer'],
    ],
    [
      'regions',
      'joined',
      ['Brandenburg/Berlin', 'Niedersachsen/Hamburg/Bremen', 'Thüringen/Sachsen-Anhalt'],
    ],
    ['identifiers', 'cdc:1443', ['cdc']],
    ['identifiers', 'mosmix:E897', ['mosmix']],
    ['data_status', 'radar', ['radar']],
    ['data_status', 'maps.dwd.de pollen', ['pollen_areas']],
    ['attribution', 'BKG', ['places']],
    ['attribution', 'tornado', []],
  ])('of %s by %j keeps %j', (topic, filter, expected) => {
    expect(codes(topic, filter)).toEqual(expected);
  });

  it.each(REFERENCE_TOPICS)('that is only the name of its topic keeps every entry: %s', (topic) => {
    for (const filter of [topic, topic.replaceAll('_', ' '), topic.toUpperCase()]) {
      expect(codes(topic, filter)).toEqual(codes(topic));
    }
  });

  it.each([
    ['10min', '10min'],
    ['hour', 'hour'],
  ])('by the interval %s keeps the elements that have it', (filter, interval) => {
    const having = list('elements').filter(({ details }) => details?.[interval]);
    expect(having.length).toBeGreaterThan(5);
    expect(codes('elements', filter)).toEqual(having.map(({ code }) => code));
  });

  // `interval` accepts these for `10min`.
  it.each(['10 min', '10-minute', '10 Minuten', '10 minutes'])(
    'by the interval written %s keeps all that have it',
    (filter) => {
      const having = list('elements').filter(({ details }) => details?.['10min']);
      expect(codes('elements', filter)).toEqual(having.map(({ code }) => code));
    },
  );

  it.each(REFERENCE_TOPICS)('finds each entry by its code and its names: %s', (topic) => {
    const missed = list(topic).flatMap(({ code, name, name_de }) =>
      [code, name, name_de ?? code].filter((text) => !codes(topic, text).includes(code)),
    );
    expect(missed).toEqual([]);
  });

  it.each([
    ['with combining marks', (text: string) => text.normalize('NFD')],
    ['with the bare vowels', (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '')],
    ['with ae, oe and ue', (text: string) => writeOut(text)],
    ['in capitals', (text: string) => text.toUpperCase()],
  ])('finds each name with an umlaut or sharp s typed %s', (_, typed) => {
    const missed: string[] = [];
    for (const topic of ['elements', 'regions', 'warning_events'] as const) {
      const names = list(topic).flatMap(({ code, name, name_de }) =>
        [...new Set([code, name, name_de ?? code])].map((text) => ({ code, text })),
      );
      const special = names.filter(({ text }) => /[äöüß]/i.test(text));
      expect(special.length).toBeGreaterThan(8);
      for (const { code, text } of special) {
        if (!codes(topic, typed(text)).includes(code)) missed.push(typed(text));
      }
    }
    expect(missed).toEqual([]);
  });

  // Hitzetage is accepted by dwd_get_regional_climate alone and tested below.
  const spellings = [...REGIONAL_SPELLINGS].filter(([spelling]) => spelling !== 'hitzetage');
  it('covers the regional spellings as well as the station spellings', () => {
    expect(spellings.length).toBeGreaterThan(ELEMENT_SPELLINGS.size);
  });

  it.each(spellings)('resolves the spelling %s to %s', (spelling, name) => {
    expect(codes('elements', spelling)).toContain(name);
  });

  // The rows of the seven day counts are made without the spellings of the regional tool.
  it('finds hot_days by Hitzetage, which dwd_get_regional_climate accepts', () => {
    expect(getRegionalClimate.input.shape.element.parse('Hitzetage')).toBe('hot_days');
    expect(codes('elements', 'Hitzetage')).toEqual(['hot_days']);
  });

  it('finds a state, coast, lake or sea by every other name it has', () => {
    const others = [
      ...GERMAN_STATES.map(({ code, spellings }) => ({ code, spellings })),
      ...[...COAST_AREAS, ...LAKE_AREAS, ...SEA_AREAS].map(({ name, spellings }) => ({
        code: name,
        spellings,
      })),
    ];
    const missed = others.flatMap(({ code, spellings }) =>
      spellings.filter((spelling) => !codes('regions', spelling).includes(code)),
    );
    expect(missed).toEqual([]);
  });

  // The inputs state and region accept these too.
  it.each(['DE-BY', 'Land Bayern', 'Bavaria, Germany'])(
    'finds a state by %s, which the state inputs accept',
    (text) => {
      expect(findState(text)?.code).toBe('BY');
      expect(codes('regions', text)).toContain('BY');
    },
  );
  it.each(['Berlin und Brandenburg', 'Berlin-Brandenburg'])(
    'finds the states DWD averages together by %s, which the input region accepts',
    (text) => {
      expect(codes('regions', text)).toContain('Brandenburg/Berlin');
    },
  );
  it('finds Germany by the names that the inputs accept', () => {
    expect(codes('regions', 'Bundesrepublik Deutschland')).toEqual(['DE']);
  });

  it('leaves the title and summary as they are, whatever it keeps', () => {
    const { entries: _all, ...whole } = getReferenceList('regions', { now });
    const { entries, ...filtered } = getReferenceList('regions', { filter: 'tornado', now });
    expect(entries).toEqual([]);
    expect(filtered).toEqual(whole);
  });
});

/** Umlauts and sharp s in letters every keyboard has. */
function writeOut(text: string): string {
  const LETTERS = { Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss', ä: 'ae', ö: 'oe', ü: 'ue' };
  return text.replace(/[ÄÖÜßäöü]/g, (letter) => LETTERS[letter as keyof typeof LETTERS]);
}
