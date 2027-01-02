/**
 * @fileoverview `dwd_find_stations`: climate stations near a place, by name or in a state, with what they measure and
 * since when.
 * @module mcp-server/tools/definitions/find-stations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  CLIMATE_INTERVALS,
  type ClimateInterval,
  ELEMENT_NAMES,
  type ElementName,
  getClimateElement,
  getClimateLayer,
  getFindableClimateLayer,
} from '@/services/climate/elements.js';
import { type Deadline, startDeadline } from '@/services/dwd/deadline.js';
import { stateConflict } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { placeKey } from '@/services/places/normalize-name.js';
import { findState, type GermanState, isGermany } from '@/services/places/regions.js';
import { resolvePointOrState } from '@/services/places/resolve-location.js';
import { roundKm } from '@/services/stations/choose-station.js';
import { findClimateStation, pairedPoint } from '@/services/stations/find-station.js';
import { getForecastPoints, getReportPointIds } from '@/services/stations/forecast-points.js';
import {
  fetchStationInventories,
  getInventory,
  type SeriesSpan,
} from '@/services/stations/inventory.js';
import {
  type DroppableFilter,
  findNearMiss,
  isNamed,
  MAX_RADIUS_KM,
  type SearchedElement,
  type StationSearch,
  searchStations,
} from '@/services/stations/search-stations.js';
import { getStateLookup, STATE_UNREAD } from '@/services/stations/state-outlines.js';
import {
  type ClimateStation,
  fetchSiteDescriptions,
  getClimateStations,
} from '@/services/stations/station-index.js';
import { getSynopticStations } from '@/services/stations/synoptic-stations.js';
import { datesCovered, parseDateInput } from '@/services/time/date-input.js';
import { codeBlock, joinBlocks, renderTable } from '../render/markdown.js';
import { addNotice, listInWords, noticeTrailer, refreshNotices } from '../render/notice.js';
import { renderAttribution, renderNextOffset, renderResolved } from '../render/result-blocks.js';
import { attributionOutput, dataAttribution } from '../schemas/attribution.js';
import { elevation, latitude, longitude } from '../schemas/climate-output.js';
import { optionalElementInput } from '../schemas/element-input.js';
import { applyLimit, checkLimit, offsetInput, optionalLimitInput } from '../schemas/limit-input.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { readState } from '../schemas/state-input.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_find_stations';
const DEFAULT_LIMIT = 10;
const MOST_STATIONS = 200;
/** The most stations whose inventory and history one call reads. */
const MOST_WITH_DETAILS = 5;

/** What is searched when no element is named. */
const DEFAULT_ELEMENTS: readonly ElementName[] = ['temperature', 'precipitation'];

const DETAILS = ['inventory', 'history'] as const;

const spanOutput = {
  element: z.enum(ELEMENT_NAMES).describe('Climate element.'),
  interval: z.enum(CLIMATE_INTERVALS).describe('Time step of the values.'),
  first: z.string().describe('Date or time (UTC) of the first value.'),
  last: z.string().describe('Date or time (UTC) of the last value.'),
};

const stationRow = z
  .object({
    id: z.string().describe('Climate station id, such as cdc:1443, for the other station tools.'),
    forecast_id: z
      .string()
      .optional()
      .describe('Id of the forecast point at this station, for dwd_get_weather. Absent when none.'),
    name: z.string().describe('Station name as DWD writes it.'),
    state: z
      .string()
      .optional()
      .describe('Federal state, in German. Absent for stations at sea or abroad.'),
    latitude,
    longitude,
    elevation_m: elevation,
    distance_km: z
      .number()
      .optional()
      .describe('Distance from the place or coordinates sent, in kilometres.'),
    active: z.boolean().describe('Whether a series in coverage still gets new values.'),
    has_current_report: z
      .boolean()
      .optional()
      .describe('Whether dwd_get_weather can read a current report from here.'),
    has_forecast: z.boolean().optional().describe('Whether DWD makes a forecast for this station.'),
    measures: z
      .array(z.string().describe('Climate element.'))
      .describe('The elements searched for that the station has in this interval.'),
    coverage: z
      .array(z.object(spanOutput).describe('One series.'))
      .describe('First and last value of each element in measures. Gaps between them do not show.'),
    inventory: z
      .array(
        z
          .object({
            ...spanOutput,
            meaning: z.string().describe('What one value stands for.'),
          })
          .describe('One series.'),
      )
      .optional()
      .describe('Every series the station has. Only with include inventory.'),
    history: z
      .array(
        z
          .object({
            from: z.string().describe('First day at this site.'),
            to: z
              .string()
              .describe('Last day at this site. For the present site, the end of this year.'),
            latitude,
            longitude,
            elevation_m: elevation,
            site_description: z
              .string()
              .optional()
              .describe('Surroundings of the site, in German as DWD gives them.'),
          })
          .describe('One site of the station.'),
      )
      .optional()
      .describe('Every site of the station, oldest first. Only with include history.'),
  })
  .describe('One climate station.');

type StationRow = z.infer<typeof stationRow>;

export const findStations = tool(NAME, {
  description:
    'Find DWD climate stations near a place, by name, or in a state, with what they measure and since when. Filter by element, by record dates and by whether they still report. Use it to choose stations for dwd_get_observations, dwd_compare_stations or dwd_get_station_climate, which otherwise choose for themselves. First and last date do not reveal gaps; those tools report them.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    place: locationInput.place.describe(
      'German town, village or city quarter to search around, such as Freiburg im Breisgau, Köln-Porz or Warnemünde, or a state to search in. When several places share the name, add the district or state after a comma: Neuenkirchen, Steinfurt. Leave out when sending coordinates.',
    ),
    query: optionalText.describe(
      'Words of the station name, in any order: Freiburg Herdern. Every word must be in the name.',
    ),
    station_id: optionalText.describe(
      'One station by its id, such as cdc:1443. A point supplies distance only, even with element. Without element, everything it measures in the interval is listed.',
    ),
    state: optionalText.describe(
      'Only stations in this federal state: a name or code, such as Bayern, Bavaria or BY.',
    ),
    radius_km: z
      .number()
      .min(1)
      .max(MAX_RADIUS_KM)
      .default(30)
      .describe(
        'Largest distance from the place or coordinates, in kilometres. With station_id the point gives distance only and this limit does not apply.',
      ),
    element: optionalElementInput.describe(
      'Only stations that measure this. Without it, stations with temperature or precipitation are searched. Modelled daily soil elements have no dated station list; pass a place or coordinates to dwd_get_observations instead. dwd_list_reference with topic elements lists units and intervals.',
    ),
    interval: z
      .preprocess(enumText(CLIMATE_INTERVALS), z.enum(CLIMATE_INTERVALS).default('day'))
      .describe('Time step of the values to look for.'),
    data_before: optionalText.describe(
      'Only stations whose first value is on or before this date: YYYY-MM-DD, YYYY-MM or YYYY.',
    ),
    data_after: optionalText.describe(
      'Only stations whose last value is on or after this date: YYYY-MM-DD, YYYY-MM or YYYY.',
    ),
    active_only: z
      .boolean()
      .default(false)
      .describe('Only stations that still get new values of what is searched.'),
    include: z
      .array(
        z
          .preprocess(enumText(DETAILS), z.enum(DETAILS))
          .describe(
            'inventory: every series of the station. history: every site it stood at, with a description in German.',
          ),
      )
      .default([])
      .describe(
        `More about each station. With multiple matches the default and maximum page size are both ${MOST_WITH_DETAILS}. Default: neither detail.`,
      ),
    limit: optionalLimitInput({
      cap: MOST_STATIONS,
      capText: `${MOST_STATIONS} (${MOST_WITH_DETAILS} with details and multiple matches)`,
      description: `Most stations to return. Defaults to ${MOST_WITH_DETAILS} with details and multiple matches, otherwise ${DEFAULT_LIMIT}.`,
    }),
    offset: offsetInput(),
  }),

  output: z.object({
    resolved: resolvedOutput.optional().describe('What the place or coordinates were taken to be.'),
    stations: z
      .array(stationRow)
      .describe(
        'Nearest first. Without a place, stations that still report come first, then by name.',
      ),
    next_offset: z.number().optional().describe('Offset of the next page, while there is one.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z.number().optional().describe('Stations that match, on all pages.'),
    truncated: z.boolean().optional().describe('True when more stations match than are shown.'),
    shown: z.number().optional().describe('Stations on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'search_too_open',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No place, coordinates, name, station id or state was sent.',
      recovery:
        'Repeat the call with a place, coordinates, a station name in query, a state, or a station_id.',
    },
    {
      reason: 'query_without_words',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The nonblank query has no station name words after state and country qualifiers.',
      recovery:
        'Send a station name such as Freiburg in query, or use state alone for a federal state.',
    },
    {
      reason: 'location_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Place and coordinates were sent together, one coordinate alone, or two states.',
      recovery:
        'Repeat the call with either place alone or latitude and longitude together, and with the same state wherever state, place or query names one.',
      thrownBy: 'service',
    },
    {
      reason: 'place_ambiguous',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Several places have the name.',
      recovery:
        'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
      thrownBy: 'service',
    },
    {
      reason: 'place_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Nothing has the name, or a qualifier fits nothing.',
      recovery:
        'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
      thrownBy: 'service',
    },
    {
      reason: 'place_too_broad',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The place is a district.',
      recovery:
        'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
      thrownBy: 'service',
    },
    {
      reason: 'outside_germany',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The coordinates are in no German municipality.',
      recovery:
        'No German municipality lies at these coordinates. Send a point on land in Germany or name a town. For a forecast at the same coordinates call dwd_get_weather, which uses DWD forecast points worldwide.',
      thrownBy: 'service',
    },
    {
      reason: 'station_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No climate station has the id.',
      recovery:
        'Find the station with dwd_find_stations and pass its id exactly as returned, for example cdc:1443.',
      thrownBy: 'service',
    },
    {
      reason: 'station_id_ambiguous',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A number without prefix is a climate station and another forecast point.',
      recovery:
        'Repeat the call with cdc: in front for the climate station or mosmix: for the forecast point.',
      thrownBy: 'service',
    },
    {
      reason: 'state_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'state names no German state.',
      recovery: 'Use a state name or code from dwd_list_reference with topic regions.',
      thrownBy: 'service',
    },
    {
      reason: 'element_not_in_interval',
      code: JsonRpcErrorCode.ValidationError,
      when: 'DWD has no such values for the interval, or the element is a modelled daily soil element without a dated station list.',
      recovery:
        'Choose an interval or period that DWD has for this element. dwd_get_observations serves all of them, and dwd_list_reference with topic elements lists them.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'data_before or data_after is no date that exists.',
      recovery:
        'Correct the date as the message says. Dates are YYYY-MM-DD, YYYY-MM or YYYY; a time such as 2026-07-01T17:00 is German time, and 2026-07-01T15:00Z is UTC.',
      thrownBy: 'service',
    },
    {
      reason: 'limit_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'limit is above the maximum while clamping is off.',
      recovery: 'Repeat the call with a value at or below the maximum named in the message.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'DWD could not be reached or gave no usable answer.',
      recovery:
        "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The time limit of the call ran out.',
      recovery:
        'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_changed',
      code: JsonRpcErrorCode.SerializationError,
      when: "DWD's answer had another layout than expected.",
      recovery:
        "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'server_busy',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Too many calls are waiting for DWD.',
      recovery:
        'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const deadline = startDeadline(NAME, ctx);
    const { element, interval, offset, station_id } = input;
    const include = new Set(input.include);
    const { query, state: stateInQuery } = readQuery(input.query);
    if (input.limit !== undefined) checkLimit(input.limit, MOST_STATIONS);
    if (query !== undefined && !placeKey(query)) {
      throw ctx.fail(
        'query_without_words',
        'query needs at least one letter or digit before any state or country qualifier.',
      );
    }
    const location = readLocation(input);
    const namedState = input.state === undefined ? undefined : readState(input.state);
    const dataBefore = readDate('data_before', input.data_before)?.last;
    const dataAfter = readDate('data_after', input.data_after)?.first;
    if (!location && !query && !station_id && !namedState) {
      throw ctx.fail('search_too_open', 'Nothing says which stations to look for.');
    }
    if (element) getFindableClimateLayer(element, interval);

    const [place, stations, requested, elements, outlines, forecasts, reports] = await Promise.all([
      location && resolvePointOrState(location, deadline),
      getClimateStations(deadline),
      station_id === undefined ? undefined : findClimateStation(station_id, deadline),
      station_id === undefined || element
        ? readElements(element ? [element] : DEFAULT_ELEMENTS, interval, deadline)
        : undefined,
      ifReadable(getStateLookup(deadline)),
      ifReadable(Promise.all([getForecastPoints(deadline), getSynopticStations(deadline)])),
      ifReadable(getReportPointIds(deadline)),
    ]);
    const stateAsPlace = place?.kind === 'state' ? place.state : undefined;
    const state = oneState([
      ['state', namedState],
      ['place', stateAsPlace],
      ['The state in query', stateInQuery],
    ]);
    // As a filter the outlines are needed: this reads them once more and otherwise fails the call.
    const stateOf = outlines ?? (state && (await getStateLookup(deadline)));

    // A single station without an element is searched for everything it has.
    const own =
      requested && !element
        ? await fetchStationInventories([requested.id], deadline, {
            archiveIntervals: include.has('inventory') ? undefined : [interval],
          })
        : undefined;
    const searched = requested ? [requested] : [...stations.values()];
    const search: StationSearch = {
      activeOnly: input.active_only,
      dataAfter,
      dataBefore,
      elements: elements ?? toElements(own?.stations, interval),
      interval,
      near:
        place?.kind === 'point'
          ? { point: place.point, radiusKm: requested ? undefined : input.radius_km }
          : undefined,
      query,
      state,
      withoutElements: own !== undefined,
    };
    const hits = searchStations(searched, search, stateOf);
    const details = include.size > 0 && hits.length > 1;
    const limit = applyLimit(
      {
        cap: details ? MOST_WITH_DETAILS : MOST_STATIONS,
        requested: input.limit ?? (details ? MOST_WITH_DETAILS : DEFAULT_LIMIT),
        tool: NAME,
      },
      ctx,
    );
    const page = hits.slice(offset, offset + limit.value);
    const ids = page.map(({ station }) => station.id);
    const [inventories, descriptions] = await Promise.all([
      include.has('inventory') && ids.length > 0
        ? (own ?? ifReadable(fetchStationInventories(ids, deadline)))
        : undefined,
      include.has('history') && ids.length > 0
        ? ifReadable(fetchSiteDescriptions(ids, deadline))
        : undefined,
    ]);

    const rows = page.map(({ active, coverage, distanceKm, station }): StationRow => {
      const forecastPoint = forecasts && pairedPoint(station.id, forecasts[1], forecasts[0]);
      const stateName = stateOf?.(station)?.name;
      const inventory = inventories?.stations.get(station.id);
      return {
        id: station.id,
        ...(forecastPoint && { forecast_id: forecastPoint.id }),
        name: station.name,
        ...(stateName !== undefined && { state: stateName }),
        ...station.point,
        elevation_m: station.elevationM,
        ...(distanceKm !== undefined && { distance_km: roundKm(distanceKm) }),
        active,
        ...(forecasts &&
          reports && {
            has_current_report: forecastPoint !== undefined && reports.has(forecastPoint.id),
          }),
        ...(forecasts && { has_forecast: forecastPoint !== undefined }),
        measures: coverage.map((span) => span.element),
        coverage: coverage.map(({ element: name, first, interval: step, last }) => ({
          element: name,
          interval: step,
          first,
          last,
        })),
        ...(inventory && { inventory: inventory.map(withMeaning) }),
        ...(include.has('history') && {
          history: toHistory(station, descriptions?.get(station.id)),
        }),
      };
    });

    const unavailable = (own ?? inventories)?.unavailable ?? [];
    const incomplete =
      own !== undefined &&
      unavailable.some((name) => {
        const layer = getClimateElement(name).layers[interval];
        return layer !== undefined && layer.property === undefined;
      });
    const noValues = `DWD lists no values of this server's elements for the interval ${interval} at this station.`;
    const explainNoMatch = async (): Promise<string> => {
      if (query !== undefined && !isNamed(searched, query)) {
        return requested
          ? `The station ${requested.name} (${requested.id}) does not have all the words of query in its name.`
          : 'No station has all the words of query in its name.';
      }
      if (
        own &&
        requested &&
        search.elements.length === 0 &&
        (!state || stateOf?.(requested) === state)
      ) {
        return incomplete ? '' : noValues;
      }
      const nearMiss = await findNearMiss(
        searched,
        search,
        stateOf,
        element && (() => readElements(DEFAULT_ELEMENTS, interval, deadline)),
      );
      if (!nearMiss) return '';
      const { filters, hit } = nearMiss;
      const { id, name } = hit.station;
      const stateName = filters.includes('state') ? stateOf?.(hit.station)?.name : undefined;
      const station = `${name} (${stateName === undefined ? id : `${id}, ${stateName}`})`;
      const away = hit.distanceKm === undefined ? '' : `, ${roundKm(hit.distanceKm)} km away`;
      if (filters.length === 0) {
        const lacking = element ?? DEFAULT_ELEMENTS.join(' or ');
        return `${station}${away} meets the other filters, but has no values of ${lacking} for the interval ${interval}.`;
      }
      const inputs: Partial<Record<DroppableFilter, string>> = {
        ...(stateAsPlace && { state: 'place' }),
        ...(input.place === undefined && { place: 'latitude and longitude' }),
      };
      const names = `${filters.map((filter) => inputs[filter] ?? filter).join(' and ')} filter${filters.length > 1 ? 's' : ''}`;
      return `${away ? 'The nearest one' : 'One'} without the ${names} is ${station}${away}.`;
    };
    const nextOffset = offset + rows.length;
    const hasMore = rows.length > 0 && nextOffset < hits.length;
    const distance = requested && page[0]?.distanceKm;
    const noMatch = hits.length === 0 ? await explainNoMatch() : undefined;
    addNotice(ctx, [
      ...refreshNotices(deadline),
      ...(place?.notices ?? []),
      details && input.limit === undefined
        ? `With inventory or history and multiple matches, the page size defaults to ${MOST_WITH_DETAILS} stations.`
        : undefined,
      limit.notice?.(rows.length),
      noMatch !== undefined
        ? `${incomplete ? 'No matching coverage could be confirmed.' : 'No station matches.'} ${noMatch}`.trimEnd()
        : undefined,
      distance !== undefined && distance > input.radius_km
        ? `The station is ${roundKm(distance)} km away. Its unrounded distance exceeds radius_km ${input.radius_km}. The point gives distance only because station_id takes precedence.`
        : undefined,
      hits.length > 0 && rows.length === 0
        ? `offset ${offset} is past the end: ${hits.length} stations match.`
        : undefined,
      requested && !incomplete && hits[0]?.coverage.length === 0 ? noValues : undefined,
      unavailableArchiveNotice(unavailable),
      stateOf ? undefined : STATE_UNREAD,
      forecasts
        ? undefined
        : "forecast_id, has_forecast and has_current_report are missing, because DWD's lists of forecast points could not be read.",
      forecasts && !reports
        ? "has_current_report is missing, because DWD's list of reporting stations could not be read."
        : undefined,
      include.has('inventory') && ids.length > 0 && !inventories
        ? 'inventory is missing, because DWD could not be read.'
        : undefined,
      include.has('history') && ids.length > 0 && !descriptions
        ? 'site_description is missing, because DWD could not be read.'
        : undefined,
    ]);
    ctx.enrich.total(hits.length);
    if (hasMore) ctx.enrich({ truncated: true, shown: rows.length, cap: limit.value });

    const usesBoundaries = place !== undefined || rows.some((row) => row.state !== undefined);
    return {
      ...(place && { resolved: place.resolved }),
      stations: rows,
      ...(hasMore && { next_offset: nextOffset }),
      attribution: dataAttribution({ place, usesBoundaries }),
    };
  },

  format({ attribution, next_offset, resolved, stations }) {
    const text = joinBlocks([
      '## Climate stations',
      resolved && renderResolved(resolved),
      ...(stations.length === 0 ? ['No station on this page.'] : renderStations(stations)),
      renderNextOffset(next_offset),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** The words of a name, and the state behind a comma. No station has a name that ends with one. */
function readQuery(text: string | undefined): {
  readonly query?: string;
  readonly state?: GermanState | undefined;
} {
  if (text === undefined) return {};
  const parts = text.split(',');
  if (parts.length > 1 && isGermany(parts.at(-1) ?? '')) parts.pop();
  const state = parts.length > 1 ? findState(parts.at(-1) ?? '') : undefined;
  if (state) parts.pop();
  return { query: parts.join(','), state };
}

/** The state that all inputs with a state mean. */
function oneState(
  sent: readonly (readonly [input: string, GermanState | undefined])[],
): GermanState | undefined {
  const [first, ...others] = sent.filter(([, state]) => state !== undefined);
  const other = others.find(([, state]) => state !== first?.[1]);
  if (first && other) {
    throw stateConflict(`${other[0]} is ${other[1]?.name}, but ${first[0]} is ${first[1]?.name}.`);
  }
  return first?.[1];
}

/** A month or year means its last day in "on or before" and its first in "on or after". */
function readDate(field: string, text: string | undefined) {
  return text === undefined
    ? undefined
    : datesCovered(parseDateInput(text, { field, now: new Date() }));
}

function readElements(
  elements: readonly ElementName[],
  interval: ClimateInterval,
  deadline: Deadline,
): Promise<SearchedElement[]> {
  return Promise.all(
    elements.map(
      async (element): Promise<SearchedElement> => [
        element,
        await getInventory(element, interval, deadline),
      ],
    ),
  );
}

/** What one station measures in an interval, as elements to search. */
function toElements(
  own: ReadonlyMap<string, readonly SeriesSpan[]> | undefined,
  interval: ClimateInterval,
): SearchedElement[] {
  return [...(own ?? [])].flatMap(([id, series]) =>
    series
      .filter((span) => span.interval === interval)
      .map(
        ({ element, first, last, reportingDays }): SearchedElement => [
          element,
          new Map([[id, { first, last, ...(reportingDays !== undefined && { reportingDays }) }]]),
        ],
      ),
  );
}

function unavailableArchiveNotice(unavailable: readonly ElementName[]): string | undefined {
  if (unavailable.length === 0) return;
  const hasHourly = unavailable.some((name) => {
    const layer = getClimateElement(name).layers.hour;
    return layer !== undefined && layer.property === undefined;
  });
  const hasDaily = unavailable.some((name) => {
    const layer = getClimateElement(name).layers.day;
    return layer !== undefined && layer.property === undefined;
  });
  if (hasHourly && !hasDaily) {
    return `Hourly coverage is incomplete because DWD's archives could not be checked for ${listInWords(unavailable)}.`;
  }
  if (hasDaily && !hasHourly) {
    return `Daily coverage is incomplete because DWD's files could not be checked for ${listInWords(unavailable)}.`;
  }
  return `Coverage is incomplete because DWD's files could not be checked for ${listInWords(unavailable)}.`;
}

function withMeaning({ element, first, interval, last }: SeriesSpan) {
  return { element, interval, first, last, meaning: getClimateLayer(element, interval).meaning };
}

function toHistory({ sites }: ClimateStation, descriptions?: ReadonlyMap<string, string>) {
  return sites.map(({ elevationM, from, point, to }) => {
    const description = descriptions?.get(from);
    return {
      from,
      to,
      ...point,
      elevation_m: elevationM,
      ...(description !== undefined && { site_description: description }),
    };
  });
}

function renderStations(stations: readonly StationRow[]): (string | undefined)[] {
  return [
    renderTable(stations, [
      { heading: 'Id', show: ({ id }) => id },
      { heading: 'Name', show: ({ name }) => name },
      { heading: 'State', show: ({ state }) => state },
      { heading: 'Latitude', show: (station) => station.latitude },
      { heading: 'Longitude', show: (station) => station.longitude },
      { heading: 'Elevation (m)', show: ({ elevation_m }) => elevation_m },
      { heading: 'Distance (km)', show: ({ distance_km }) => distance_km },
      { heading: 'Active', show: ({ active }) => active },
      { heading: 'Measures', show: ({ measures }) => measures.join(', ') || 'none of these' },
      { heading: 'Forecast id', show: ({ forecast_id }) => forecast_id },
      { heading: 'Has forecast', show: ({ has_forecast }) => has_forecast },
      { heading: 'Has current report', show: ({ has_current_report }) => has_current_report },
    ]),
    stations.some(({ coverage }) => coverage.length > 0)
      ? joinBlocks([
          '### Coverage',
          renderTable(
            stations.flatMap(({ coverage, id }) => coverage.map((span) => ({ ...span, id }))),
            [{ heading: 'Id', show: ({ id }) => id }, ...SPAN_COLUMNS],
          ),
        ])
      : undefined,
    ...stations.map(renderInventory),
    ...stations.map(renderHistory),
  ];
}

const SPAN_COLUMNS = [
  { heading: 'Element', show: ({ element }: SeriesSpan) => element },
  { heading: 'Interval', show: ({ interval }: SeriesSpan) => interval },
  { heading: 'First', show: ({ first }: SeriesSpan) => first },
  { heading: 'Last', show: ({ last }: SeriesSpan) => last },
];

function renderInventory({ id, inventory }: StationRow): string | undefined {
  if (!inventory) return;
  return joinBlocks([
    `### Inventory of ${id}`,
    inventory.length === 0
      ? 'No series.'
      : renderTable(inventory, [
          ...SPAN_COLUMNS,
          { heading: 'Meaning', show: ({ meaning }) => meaning },
        ]),
  ]);
}

function renderHistory({ history, id }: StationRow): string | undefined {
  if (!history) return;
  return joinBlocks([
    `### Sites of ${id}`,
    renderTable(history, [
      { heading: 'From', show: ({ from }) => from },
      { heading: 'To', show: ({ to }) => to },
      { heading: 'Latitude', show: (site) => site.latitude },
      { heading: 'Longitude', show: (site) => site.longitude },
      { heading: 'Elevation (m)', show: ({ elevation_m }) => elevation_m },
    ]),
    ...history.map(({ from, site_description }) =>
      site_description === undefined
        ? undefined
        : joinBlocks([`Site from ${from}, as DWD describes it:`, codeBlock(site_description)]),
    ),
  ]);
}
