/**
 * @fileoverview The reference lists: what the inputs and codes of the tools mean. Every entry is read from the table the
 * tools themselves use, so a list cannot say anything else than they do.
 * @module services/reference/reference-topics
 */

import { CLIMATE_ELEMENTS, CLIMATE_INTERVALS } from '@/services/climate/elements.js';
import {
  DOUBTFUL_FLAGS,
  QUALITY_FLAGS,
  QUALITY_LEVELS,
  TEN_MINUTE_FLAGS_NOTICE,
  UNEXPLAINED_CODE,
} from '@/services/climate/quality.js';
import { WITHDRAWALS } from '@/services/climate/withdrawals.js';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import {
  FORECAST_CODES,
  forecastConditions,
  REPORT_CODES,
  reportConditions,
} from '@/services/forecast/weather-codes.js';
import {
  COAST_AREAS,
  findState,
  GERMAN_STATES,
  GERMANY,
  isGermany,
  LAKE_AREAS,
  REGIONAL_COLUMNS,
  SEA_AREAS,
  type StateCode,
  type WaterArea,
} from '@/services/places/regions.js';
import {
  ELEMENT_FACTS,
  findRegions,
  REGIONAL_ELEMENTS,
  REGIONAL_SPELLINGS,
} from '@/services/regional/regional-series.js';
import { climateStationId, forecastPointId, stationCode } from '@/services/stations/station-ids.js';
import {
  WARNING_EVENTS,
  WARNING_LEVELS,
  type WarningIssuer,
} from '@/services/warnings/warning-codes.js';
import { matchesFilter } from './filter-entries.js';
import { listSourceEntries } from './source-entries.js';

export const REFERENCE_TOPICS = [
  'elements',
  'weather_codes',
  'quality',
  'warning_levels',
  'warning_events',
  'regions',
  'identifiers',
  'data_status',
  'attribution',
] as const;
export type ReferenceTopic = (typeof REFERENCE_TOPICS)[number];

/** Field names are those of the output, so an entry goes into a result unchanged. */
export interface ReferenceEntry {
  code: string;
  description: string;
  details?: Record<string, string>;
  name: string;
  name_de?: string;
}

/** An entry with other names it is found by, which the entry does not show. */
interface Row {
  /** Whether an input that takes these entries reads the text as this one, for texts that are more than a name. */
  readonly accepts?: (text: string) => boolean;
  readonly entry: ReferenceEntry;
  readonly spellings?: readonly string[];
}

interface Topic {
  readonly list: (now: Date) => readonly Row[];
  readonly summary: string;
  readonly title: string;
}

export interface ReferenceList {
  readonly entries: ReferenceEntry[];
  readonly summary: string;
  readonly title: string;
}

/** Details without the ones that have no value; no `details` at all when none has. */
function withDetails(values: Record<string, string | undefined>): Pick<ReferenceEntry, 'details'> {
  const details = Object.fromEntries(
    Object.entries(values).filter((pair): pair is [string, string] => pair[1] !== undefined),
  );
  return Object.keys(details).length > 0 ? { details } : {};
}

// ---- Elements

function listElements(): Row[] {
  const regional = new Map(
    REGIONAL_ELEMENTS.map((name): [string, string] => [
      name,
      ELEMENT_FACTS[name].yearOnly ? 'year' : 'year, season, month, year_so_far',
    ]),
  );
  const measured = CLIMATE_ELEMENTS.map(
    ({
      description,
      label,
      labelDe,
      layers,
      name,
      observationsOnly,
      perStationOnly,
      spellings,
      unit,
    }): Row => ({
      entry: {
        code: name,
        name: label,
        name_de: labelDe,
        description,
        ...withDetails({
          unit,
          ...Object.fromEntries(
            CLIMATE_INTERVALS.map((interval) => [interval, layers[interval]?.meaning]),
          ),
          regional_average: regional.get(name),
          hourly_archive:
            layers.hour && !layers.hour.property
              ? 'Hourly values are in per-station archive files. Use dwd_get_observations. dwd_compare_stations cannot compare these hours.'
              : undefined,
          per_station_only: observationsOnly
            ? 'Only in dwd_get_observations (interval day): not available in dwd_find_stations, dwd_compare_stations, dwd_rank_stations or dwd_get_station_climate.'
            : perStationOnly
              ? 'Per station only: use dwd_get_observations and dwd_find_stations. Not available in dwd_compare_stations, dwd_rank_stations or dwd_get_station_climate.'
              : undefined,
        }),
      },
      spellings,
    }),
  );
  const measuredNames = new Set<string>(CLIMATE_ELEMENTS.map(({ name }) => name));
  const regionalOnly = REGIONAL_ELEMENTS.filter((name) => !measuredNames.has(name)).map(
    (name): Row => ({
      entry: {
        code: name,
        name: ELEMENT_FACTS[name].label,
        name_de: ELEMENT_FACTS[name].labelDe,
        description: `${ELEMENT_FACTS[name].meaning}. Only for element in dwd_get_regional_climate.`,
        ...withDetails({ unit: ELEMENT_FACTS[name].unit, regional_average: regional.get(name) }),
      },
      spellings: [...REGIONAL_SPELLINGS].filter(([, meant]) => meant === name).map(([key]) => key),
    }),
  );
  return [...measured, ...regionalOnly];
}

// ---- Weather codes

/** The texts of a forecast code, each with the cloud cover it stands for. All but the codes for clouds have one text. */
function textsByCover(code: number): [text: string, cover: string][] {
  const covers = new Map<string, number[]>();
  for (let cover = 0; cover <= 100; cover++) {
    const { text } = forecastConditions(code, cover);
    covers.set(text, [...(covers.get(text) ?? []), cover]);
  }
  return [...covers].map(([text, found]) => [text, `cloud cover ${found[0]} to ${found.at(-1)} %`]);
}

function toForecastRow(code: number): Row {
  const texts = textsByCover(code);
  const isCloudCode = texts.length > 1;
  return {
    entry: {
      code: String(code),
      name: texts.map(([text]) => text).join(', '),
      description: isCloudCode
        ? 'Dry weather. The code says only how the clouds change, so the text comes from the cloud cover.'
        : 'Weather expected in an hour or on a day.',
      ...withDetails({ table: 'forecast', ...(isCloudCode && Object.fromEntries(texts)) }),
    },
  };
}

function listWeatherCodes(): Row[] {
  const report = REPORT_CODES.map(
    (code): Row => ({
      entry: {
        code: String(code),
        name: reportConditions(code).text,
        description: 'Weather at the time of the report.',
        ...withDetails({ table: 'report' }),
      },
    }),
  );
  return [...FORECAST_CODES.map(toForecastRow), ...report];
}

// ---- Quality

function listQuality(): Row[] {
  const flags = QUALITY_FLAGS.map(
    ({ code, doubtful, text }): Row => ({
      entry: {
        code: String(code),
        name: text,
        description: doubtful
          ? 'The value is doubtful: it is never ranked and is listed apart.'
          : 'The value counts and is ranked.',
        ...withDetails({ kind: 'flag', doubtful: doubtful ? 'yes' : 'no' }),
      },
    }),
  );
  const levels = QUALITY_LEVELS.map(
    ({ code, text }): Row => ({
      entry: {
        code: String(code),
        name: text,
        description: 'How far DWD had checked the value.',
        ...withDetails({ kind: 'level' }),
      },
    }),
  );
  const withdrawals = WITHDRAWALS.map(
    (row): Row => ({
      entry: {
        code: row.stationId,
        name: `${row.value} ${row.unit} at ${row.stationName} on ${row.valueDate}, withdrawn`,
        description: row.reason,
        ...withDetails({
          kind: 'withdrawn value',
          element: row.element,
          value: `${row.value} ${row.unit}`,
          value_date: row.valueDate,
          announced: row.announced,
          removed_from: row.removedFrom,
          replaced_by: row.replacedBy,
          still_found_in: row.stillFoundIn,
          url: row.url,
        }),
      },
    }),
  );
  return [...flags, ...levels, ...withdrawals];
}

// ---- Warnings

function listWarningLevels(): Row[] {
  return WARNING_LEVELS.map(({ english, german, level, severity }) => ({
    entry: {
      code: String(level),
      name: english,
      name_de: german,
      description: `Topic warning_events with filter "level ${level}" lists what DWD warns of at this level.`,
      ...withDetails({ severity }),
    },
  }));
}

const ISSUED_FOR: Record<WarningIssuer, string> = {
  coast: 'Warning for the coast.',
  health: 'Health warning.',
  lake: 'Warning for lakes.',
  sea: 'Warning for the open sea. dwd_get_warnings does not have these; call dwd_get_outlook with scope sea_warnings.',
  weather: 'Weather warning.',
};

function listWarningEvents(): Row[] {
  return WARNING_EVENTS.map(({ code, english, german, hazards, issuer, level }) => ({
    entry: {
      code,
      name: english,
      name_de: german,
      description: `${ISSUED_FOR[issuer]}${level === undefined ? ' DWD gives it no level.' : ''}`,
      ...withDetails({
        level: level === undefined ? undefined : String(level),
        hazards: hazards.length > 0 ? hazards.join(', ') : undefined,
      }),
    },
  }));
}

// ---- Regions

const COLUMN_NAMES = new Map(REGIONAL_COLUMNS.map(({ header, name }) => [header, name]));

const WATER_DESCRIPTIONS: Record<WaterArea['kind'], string> = {
  coast: 'Coast with warnings of its own.',
  lake: 'Lake with warnings of its own.',
  sea: 'Area of the open sea.',
};

function listRegions(): Row[] {
  const states = GERMAN_STATES.map(
    ({ code, name, nameEn, regionalColumn, spellings }): Row => ({
      accepts: (text) => findState(text)?.code === code,
      entry: {
        code,
        name: nameEn,
        name_de: name,
        description: 'Federal state.',
        ...withDetails({ kind: 'state', published_as: COLUMN_NAMES.get(regionalColumn) }),
      },
      spellings,
    }),
  );
  const joined = REGIONAL_COLUMNS.filter(({ combined }) => combined).map(
    ({ name }): Row => ({
      accepts: (text) => findRegions(text)?.some((region) => region.name === name) ?? false,
      entry: {
        code: name,
        name,
        description: 'States averaged together. Only for region in dwd_get_regional_climate.',
        ...withDetails({ kind: 'joined states', published_as: name }),
      },
    }),
  );
  const waters = [...COAST_AREAS, ...LAKE_AREAS, ...SEA_AREAS].map(
    ({ kind, name, nameEn, spellings, state }): Row => ({
      entry: {
        code: name,
        name: nameEn,
        description: WATER_DESCRIPTIONS[kind],
        ...withDetails({ kind, located_in: state }),
      },
      spellings: [...spellings, ...namesOfState(state)],
    }),
  );
  return [
    {
      accepts: isGermany,
      entry: {
        code: 'DE',
        name: GERMANY.nameEn,
        name_de: GERMANY.name,
        description: 'The whole country.',
        ...withDetails({
          kind: 'country',
          published_as: COLUMN_NAMES.get(GERMANY.regionalColumn),
        }),
      },
    },
    ...states,
    ...joined,
    ...waters,
  ];
}

function namesOfState(code: StateCode | undefined): string[] {
  const state = code && findState(code);
  return state ? [state.name, state.nameEn] : [];
}

// ---- Identifiers

const CLIMATE_EXAMPLE = climateStationId(1443);
const FORECAST_EXAMPLE = forecastPointId('10803');

function listIdentifiers(): Row[] {
  return [
    {
      entry: {
        code: 'cdc',
        name: 'Climate station',
        name_de: 'Klimastation',
        description:
          'A station of the climate archive, which has measurements and records. The number has up to five digits, with or without zeros in front.',
        details: { example: CLIMATE_EXAMPLE, found_with: 'dwd_find_stations, field id' },
      },
    },
    {
      entry: {
        code: 'mosmix',
        name: 'Forecast and report point',
        name_de: 'Vorhersagepunkt',
        description:
          'A point with a forecast, a current report or both. The id has up to five digits or letters.',
        details: {
          example: `${FORECAST_EXAMPLE}, ${forecastPointId('E897')}`,
          found_with: 'dwd_find_stations, field forecast_id; dwd_get_weather',
        },
      },
    },
    {
      entry: {
        code: 'no prefix',
        name: 'Number alone',
        name_de: 'Nummer allein',
        description:
          'Accepted, and looked up in both systems. When it means two different stations, the call fails and asks for the prefix.',
        details: { example: stationCode(CLIMATE_EXAMPLE) },
      },
    },
  ];
}

// ---- Credit lines

function listAttribution(): Row[] {
  return [
    {
      entry: {
        code: 'data',
        name: 'Measurements, forecasts and everything computed from them',
        description: ATTRIBUTION.data,
      },
    },
    {
      entry: { code: 'texts', name: 'Warnings and outlooks', description: ATTRIBUTION.texts },
    },
    {
      entry: {
        code: 'places',
        name: 'Results for a place or a warning area',
        description: ATTRIBUTION.places,
      },
    },
    {
      entry: {
        code: 'quarters',
        name: 'Results that name a city quarter',
        description:
          'One more line, which differs by city, because the boundaries of quarters come from city sources and OpenStreetMap. The result has it in attribution.',
      },
    },
  ];
}

const TOPICS: Record<ReferenceTopic, Topic> = {
  elements: {
    title: 'Climate elements',
    summary: `Each element with its unit and what one value means in every interval DWD has for it: ${CLIMATE_INTERVALS.join(', ')}. An interval that is not listed does not exist for that element. Inputs for an element, and filter, also take German names, common spellings such as tmax, and DWD's own column names such as TXK. regional_average names the periods for which dwd_get_regional_climate has an average of Germany and its states.`,
    list: listElements,
  },
  weather_codes: {
    title: 'Weather codes',
    summary:
      "The number in conditions.code of dwd_get_weather. Forecasts (WMO table 4677) and current reports (a table of DWD's own) use the same numbers for different weather, so look at table. A forecast day has the code that comes first in DWD's order of priority: thunderstorm, freezing rain, showers, steady snow and rain, fog.",
    list: listWeatherCodes,
  },
  quality: {
    title: 'Quality codes and withdrawn values',
    summary: `The flag says whether DWD objected to a value, the level how far it had checked it. Flags ${DOUBTFUL_FLAGS.join(' and ')} mark a doubtful value. Values up to 1980 reach level 5 at best, later ones level 10. A code that is not listed is ${UNEXPLAINED_CODE} and is returned as its number. ${TEN_MINUTE_FLAGS_NOTICE} Values that DWD published and later withdrew come last.`,
    list: listQuality,
  },
  warning_levels: {
    title: 'Warning levels',
    summary:
      "DWD's levels from the lowest to the highest. dwd_get_warnings returns the number as level and the English word of the warning files as severity.",
    list: listWarningLevels,
  },
  warning_events: {
    title: 'Warning events',
    summary:
      'The event_code of a warning in dwd_get_warnings with its German and English name. level is the one DWD lists for this kind of warning, and hazards are values of the input hazard.',
    list: listWarningEvents,
  },
  regions: {
    title: 'States, coasts, lakes and seas',
    summary:
      'Name a state by its code or by its German or English name, and a coast, lake or sea by its German name, which is its code here, or its English one. dwd_get_warnings covers coasts and lakes; for the open sea call dwd_get_outlook with scope sea or sea_warnings. published_as is the area whose average dwd_get_regional_climate returns. Towns, city quarters and districts are places too, but are not listed here.',
    list: listRegions,
  },
  identifiers: {
    title: 'Station ids',
    summary:
      'DWD numbers its climate stations and its forecast points separately, and the numbers overlap. Every id in a result therefore starts with its system, and station_id takes it back in that form, in upper or lower case.',
    list: listIdentifiers,
  },
  data_status: {
    title: 'DWD sources and when they were last read',
    summary:
      'What this server has seen of each source since it started; nothing was requested from DWD for this list. A source is read when a call needs it, and is failing when the last attempt to read it failed. Times are UTC.',
    list: (now) => listSourceEntries(now).map((entry) => ({ entry })),
  },
  attribution: {
    title: 'Credit lines',
    summary:
      "DWD's open data may be used freely when its source is named and changes are stated (CC BY 4.0). Each result has the lines it needs in attribution. Keep them when you pass the data on.",
    list: listAttribution,
  },
};

/**
 * The entries of a topic, or with a filter those that have all its words.
 * @param now what the ages in `data_status` are counted to
 */
export function getReferenceList(
  topic: ReferenceTopic,
  { filter, now }: { filter?: string | undefined; now: Date },
): ReferenceList {
  const { list, summary, title } = TOPICS[topic];
  const kept = list(now).filter(
    (row) =>
      filter === undefined ||
      row.accepts?.(filter) ||
      matchesFilter(toSearchable(row, topic), filter),
  );
  return { entries: kept.map(({ entry }) => entry), summary, title };
}

/** The topic counts as a word of every row, so that `code 61` and `warning event 51` find their row. */
function toSearchable({ entry, spellings = [] }: Row, topic: ReferenceTopic) {
  const { code, description, details = {}, name, name_de } = entry;
  return {
    names: [code, name, ...(name_de === undefined ? [] : [name_de]), ...spellings],
    texts: [topic, description, ...Object.entries(details).flat()],
  };
}
