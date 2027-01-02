/**
 * @fileoverview `dwd_compare_stations`: one measured element at every station of an area over the same period, with the
 * values that are missing and how long each station was silent.
 * @module mcp-server/tools/definitions/compare-stations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { stagedTableOutput, stageTable } from '@/services/canvas/stage-table.js';
import type { StagedColumn, StagedValue, StageRequest } from '@/services/canvas/staged-tables.js';
import { hasRemarkOn, REMARK_HEADING } from '@/services/climate/data-remarks.js';
import { SOLAR_TIME_UNREAD } from '@/services/climate/day-definitions.js';
import {
  ELEMENT_NAMES,
  type ElementName,
  getClimateElement,
  getWfsClimateLayer,
  isSummed,
  meanOfExtremesNotice,
} from '@/services/climate/elements.js';
import { isDoubtful, TEN_MINUTE_FLAGS_NOTICE } from '@/services/climate/quality.js';
import {
  emptyRecord,
  readValues,
  type SeriesRecord,
  sliceRecord,
} from '@/services/climate/series-record.js';
import {
  findSolarTimeStations,
  getSharedDayDefinitions,
  type SharedDayDefinition,
} from '@/services/climate/shared-definitions.js';
import { findGaps, isNight, mayLackNights } from '@/services/climate/slots.js';
import { describeGaps, SEARCH_DAYS, type StationGap } from '@/services/climate/station-gaps.js';
import {
  type ListedStation,
  readStationSet,
  SET_INTERVALS,
  type SelectedStation,
  type SetInterval,
  type SetSeries,
  type StationSelection,
  selectStations,
} from '@/services/climate/station-set.js';
import { roundTotal } from '@/services/climate/summarize-record.js';
import {
  countSteps,
  currentStep,
  datesOfSteps,
  INTERVAL_WORDS,
  isClockTime,
  noValueBetween,
  type StepRange,
  stepInstant,
  stepsCovered,
  stepText,
  toStep,
} from '@/services/climate/time-steps.js';
import { findStationWithdrawals } from '@/services/climate/withdrawals.js';
import { startDeadline } from '@/services/dwd/deadline.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { resolvePoint } from '@/services/places/resolve-location.js';
import { roundKm } from '@/services/stations/choose-station.js';
import { findClimateStations } from '@/services/stations/find-station.js';
import { getInventory, type Inventory } from '@/services/stations/inventory.js';
import {
  findRelocations,
  overlapNotice,
  summarizeRelocations,
} from '@/services/stations/relocations.js';
import { getStateLookup, STATE_UNREAD } from '@/services/stations/state-outlines.js';
import { getClimateStations } from '@/services/stations/station-index.js';
import { describeUnplaced } from '@/services/stations/unplaced-stations.js';
import { addDays } from '@/services/time/calendar-date.js';
import { parseDateInput, parseDateRange } from '@/services/time/date-input.js';
import {
  renderDayDefinitions,
  renderQualityLegend,
  renderRelocations,
} from '../render/climate-blocks.js';
import {
  type Column,
  fact,
  factList,
  inline,
  joinBlocks,
  renderTable,
} from '../render/markdown.js';
import { addNotice, listInWords, noticeTrailer, refreshNotices } from '../render/notice.js';
import {
  renderAttribution,
  renderNextOffset,
  renderResolved,
  renderStagedTable,
} from '../render/result-blocks.js';
import { attributionOutput, dataAttribution } from '../schemas/attribution.js';
import {
  dayDefinitionsOutput,
  qualityLegendOutput,
  qualityOutput,
  relocationsOutput,
} from '../schemas/climate-output.js';
import { elementInput } from '../schemas/element-input.js';
import { applyLimit, limitInput, offsetInput } from '../schemas/limit-input.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { QUALITY_CHOICES, qualityLegend, shownQuality } from '../schemas/quality.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { readState } from '../schemas/state-input.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_compare_stations';
const MOST_STATIONS = 100;
const MOST_KM = 150;

/** The longest period by interval. Seven days and 24 hours have an hour more when clocks go back in October. */
const LONGEST: Record<SetInterval, { readonly steps: number; readonly words: string }> = {
  '10min': { steps: 25 * 6, words: '24 hours' },
  day: { steps: 92, words: '92 days' },
  hour: { steps: 7 * 24 + 1, words: '7 days' },
  month: { steps: 120, words: '120 months' },
  year: { steps: 150, words: '150 years' },
};

/** 10-minute periods ending within 48 hours of `now` can still hold unchecked values and lag behind `now` files. */
const RECENT_TEN_MINUTE_STEPS = 48 * 6;

const gapOutput = z
  .object({
    from: z
      .string()
      .optional()
      .describe(
        `First missing time, also when it lies before the period. Absent when no earlier value is known: the record begins later, there is none in the ${SEARCH_DAYS} days before the period, or notice says that they could not be read.`,
      ),
    to: z
      .string()
      .optional()
      .describe(
        'Last missing time, also when it lies after the period. Absent when open is true, or when notice says that it could not be read.',
      ),
    missing: z.number().describe('Values missing inside the period.'),
    open: z
      .boolean()
      .describe(
        `True when no value follows within ${SEARCH_DAYS} days after the period, or when the gap runs to the end of the record.`,
      ),
  })
  .describe('One run of missing values.');

const comparedStation = z
  .object({
    id: z.string().describe('Station id with its prefix, such as cdc:1443.'),
    name: z.string().describe('Station name as DWD writes it.'),
    state: z
      .string()
      .optional()
      .describe('Federal state of the displayed site, in German. Absent at sea or abroad.'),
    latitude: z
      .number()
      .describe('Latitude of the last site in the selection during the period, decimal degrees.'),
    longitude: z.number().describe('Longitude of that site, decimal degrees.'),
    elevation_m: z.number().describe('Height of that site above sea level in metres.'),
    distance_km: z
      .number()
      .optional()
      .describe('Distance to that site from the place or coordinates sent, in kilometres.'),
    relocations: relocationsOutput
      .optional()
      .describe(
        'All locations DWD lists for this period, oldest first. Present for multiple locations, including overlapping records.',
      ),
    values: z
      .array(z.number().nullable().describe('The value, or null when it is missing.'))
      .describe(
        'One value for each entry of times, in the same order. null is a missing value, never zero. Hourly sunshine can also be null at night, which is not counted as missing.',
      ),
    total: z
      .number()
      .optional()
      .describe(
        'Sum of the values, for precipitation, sunshine and fresh_snow, doubtful ones included. Absent when a value is missing.',
      ),
    missing: z.number().describe('Number of missing values.'),
    gaps: z.array(gapOutput).describe('All runs of missing values, oldest first.'),
    quality: z
      .array(
        qualityOutput
          .extend({ time: z.string().describe('Which of times the value belongs to.') })
          .describe('How DWD rates one value.'),
      )
      .describe('Quality of single values. Doubtful ones only, unless quality is all.'),
  })
  .describe('One station.');
type ComparedStation = z.infer<typeof comparedStation>;

const sharedDefinitionsOutput = z
  .array(
    dayDefinitionsOutput.element
      .extend({
        from: z.string().describe('First day of the period on which it holds.'),
        to: z.string().describe('Last day of the period on which it holds.'),
        station_ids: z
          .array(z.string().describe('Station id.'))
          .describe('Stations of this page it holds for.'),
      })
      .describe('One definition of a day.'),
  )
  .describe(
    "Which hours a daily value covers at the stations of this page, with DWD's remarks on their values. Empty for other intervals.",
  );

export const compareStations = tool(NAME, {
  description:
    "Compare one measured element across several DWD stations over the same period (10-minute, hourly, daily, monthly or yearly): all stations within a radius of a place, all in a state, or the ones you list. Returns a table of station by time with coordinates and elevation, marks doubtful values, and names every station with missing values and how long it was silent, so a failed gauge is never read as a dry one. For one station's long series or the newest 10-minute readings use dwd_get_observations; for the highest values in Germany use dwd_rank_stations.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    radius_km: z
      .number()
      .min(1)
      .max(MOST_KM)
      .default(30)
      .describe(
        'Radius around the place or coordinates in kilometres. Any site inside during the period includes the station and all its values.',
      ),
    state: optionalText.describe(
      'All stations with a site in this federal state at any time in the period. Send a name or code, such as Bayern, Bavaria or BY.',
    ),
    station_ids: z
      .array(z.string().max(200).describe('Station id, such as cdc:1443.'))
      .max(1000)
      .optional()
      .describe(
        `Ids from dwd_find_stations instead of a circle or state. Reads the first ${MOST_STATIONS} distinct stations in order, skipping blanks. The notice lists any unchecked ids.`,
      ),
    element: elementInput,
    interval: z
      .preprocess(enumText(SET_INTERVALS), z.enum(SET_INTERVALS).default('day'))
      .describe(
        'Length of the step between two values: 10min (up to 24 hours), hour (up to 7 days), day (up to 92 days), month or year. For hourly wind_gust_max and vapor_pressure, global_radiation, or modelled daily soil elements, use dwd_get_observations per station.',
      ),
    start: z
      .string()
      .max(200)
      .describe(
        'First day, month or year: YYYY-MM-DD, yesterday, YYYY-MM or YYYY, for hours and 10 minutes also a time. With end it may span at most 24 hours of 10-minute values, 7 days of hours, 92 days, 120 months or 150 years.',
      ),
    end: z.string().max(200).describe('Last day, month or year, in the same forms as start.'),
    quality: z
      .preprocess(enumText(QUALITY_CHOICES), z.enum(QUALITY_CHOICES).default('doubtful'))
      .describe('Give the quality of doubtful values only, or of all.'),
    limit: limitInput({
      cap: MOST_STATIONS,
      defaultValue: 25,
      description: 'Most stations to return.',
    }),
    offset: offsetInput(),
    stage: z
      .boolean()
      .default(false)
      .describe(
        'Also put all stations and times, missing values included, in a SQL table. Site fields refer to each date and are NULL where absent or conflicting. The result says how to query it.',
      ),
  }),

  output: z.object({
    resolved: resolvedOutput
      .optional()
      .describe('What the place or coordinates were taken to mean. Absent for other selections.'),
    element: z.enum(ELEMENT_NAMES).describe('Climate element.'),
    unit: z.string().describe('Unit of the values.'),
    meaning: z.string().describe('What one value stands for.'),
    interval: z.enum(SET_INTERVALS).describe('Length of the step between two values.'),
    day_definitions: sharedDefinitionsOutput,
    times: z
      .array(
        z
          .string()
          .describe('A day, month or year, or the end of an hour or 10-minute interval in UTC.'),
      )
      .describe(
        'The times compared, oldest first. They end at the newest value published when the period reaches beyond it.',
      ),
    stations: z
      .array(comparedStation)
      .describe(
        'One page of stations: nearest first, by name for a state, as sent for station_ids. One that sent nothing is in the list too.',
      ),
    quality_legend: qualityLegendOutput,
    stations_total: z.number().describe('Stations on all pages.'),
    stations_with_missing: z.number().describe('How many of them, on all pages, miss a value.'),
    stations_outside_record: z
      .number()
      .describe(
        'Stations of the selection left out because their record of the element does not reach the period.',
      ),
    table: stagedTableOutput
      .optional()
      .describe('The SQL table with all stations. Only with stage true.'),
    next_offset: z.number().optional().describe('Offset of the next page, while there is one.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z.number().optional().describe('Stations on all pages.'),
    truncated: z.boolean().optional().describe('True when there are more stations than shown.'),
    shown: z.number().optional().describe('Stations on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'station_selection',
      code: JsonRpcErrorCode.ValidationError,
      when: 'None or more than one of place or coordinates, state, and station_ids was sent.',
      recovery:
        'Send one of these: a place or coordinates with radius_km, a state, or station_ids from dwd_find_stations.',
    },
    {
      reason: 'period_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The period is longer than the interval allows.',
      recovery:
        'Shorten the period to the length named in the message, or use dwd_get_observations for one station over a long period.',
    },
    {
      reason: 'location_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Place and coordinates were sent together, or one coordinate alone.',
      recovery: 'Repeat the call with either place alone or latitude and longitude together.',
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
      when: 'The place is a district or state, where a point is needed.',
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
      when: 'No climate station has one of the ids.',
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
      when: 'DWD does not have the element in this interval, or serves it only in per-station archive files.',
      recovery:
        'Choose an interval listed for comparison. For hourly wind_gust_max and vapor_pressure, global_radiation, or modelled daily soil elements use dwd_get_observations per station.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A date does not exist or cannot be read, or start is after end.',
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
    const now = new Date();
    const { element, interval, offset } = input;
    const series: SetSeries = { element, interval };
    const limit = applyLimit({ cap: MOST_STATIONS, requested: input.limit, tool: NAME }, ctx);
    const { meaning } = getWfsClimateLayer(element, interval, {
      intervals: SET_INTERVALS,
      field: 'interval',
    });
    const asked = readPeriod(input, interval, now);
    const longest = LONGEST[interval];
    if (countSteps(asked) > longest.steps) {
      throw ctx.fail(
        'period_too_long',
        `${stepText(asked.from, interval)} to ${stepText(asked.to, interval)} is longer than ${longest.words}, the most for ${INTERVAL_WORDS[interval]} values.`,
      );
    }
    const location = readLocation(input);
    const stationIds = (input.station_ids ?? []).filter((id) => id.trim() !== '');
    const sent = [location, input.state, stationIds[0]].filter((one) => one !== undefined);
    if (sent.length !== 1) {
      throw ctx.fail(
        'station_selection',
        sent.length === 0
          ? 'No place, coordinates, state or station_ids were sent.'
          : 'More than one of place or coordinates, state, and station_ids was sent.',
      );
    }
    const state = input.state === undefined ? undefined : readState(input.state);

    const [place, listed, stations, inventory, stateOf] = await Promise.all([
      location && resolvePoint(location, deadline),
      findClimateStations(stationIds, MOST_STATIONS, deadline),
      getClimateStations(deadline),
      getInventory(element, interval, deadline),
      state ? getStateLookup(deadline) : ifReadable(getStateLookup(deadline)),
    ]);
    const selection: StationSelection = place
      ? { by: 'circle', point: place.point, radiusKm: input.radius_km }
      : state && stateOf
        ? { by: 'state', state, stateOf }
        : { by: 'list', stations: listed.stations };
    const selected = selectStations(selection, { inventory, stations }, asked, interval);

    const page = selected.listed.slice(offset, offset + limit.value);
    const pageIds = page.map(({ station }) => station.id);
    const dates = datesOfSteps(asked, interval);
    const [records, definitions, solarTime] = await Promise.all([
      readStationSet(
        series,
        selected.listed.map(({ station }) => station.id),
        asked,
        deadline,
      ),
      interval === 'day' && page.length > 0
        ? ifReadable(getSharedDayDefinitions(element, pageIds, dates, deadline))
        : [],
      mayLackNights(series) && page.length > 0
        ? ifReadable(findSolarTimeStations(pageIds, dates, deadline))
        : null,
    ]);

    // A time that DWD has not published for any station is not missing at one of them.
    const newest = findNewest(inventory, records, interval);
    const period = { from: asked.from, to: Math.min(asked.to, newest) };
    const isPublished = countSteps(period) > 0;
    const compared = (isPublished ? selected.listed : []).map((one) => {
      const record = sliceRecord(records.get(one.station.id) ?? emptyRecord(interval), period);
      return { ...one, gaps: findGaps(record, period, series), record };
    });
    const pageStations = compared.slice(offset, offset + limit.value);
    const { gapsOf, isSearchFailed } = await describeGaps(
      pageStations.map(({ gaps, span, station }) => ({ gaps, id: station.id, span })),
      period,
      series,
      deadline,
      {
        now,
        ...(asked.to > newest && asked.to >= currentStep(now, interval) && { latest: newest }),
      },
    );
    const rows = pageStations.map((one) => {
      const stateName = stateOf?.(one.site)?.name;
      return toComparedStation(one, {
        dates,
        gaps: gapsOf.get(one.station.id) ?? [],
        period,
        series,
        shown: input.quality,
        ...(stateName !== undefined && { state: stateName }),
      });
    });

    const { unit } = getClimateElement(element);
    const staged =
      input.stage && compared.length > 0
        ? await stageTable(ctx, toStageRequest(compared, period, { ...series, meaning, unit }))
        : undefined;
    // DWD's own values of the night, where it has them, are shown like any others.
    const hasNullNights = rows.some((row) =>
      row.values.some((value, at) => value === null && isNight(period.from + at, series)),
    );
    const withMissing = compared.filter(({ gaps }) => gaps.length > 0).length;
    const nextOffset = offset + rows.length;
    const hasMore = rows.length > 0 && nextOffset < compared.length;
    const remarked = new Set(
      definitions?.flatMap((one) => (hasRemarkOn(one, dates) ? one.station_ids : [])),
    );
    const doubtfulTotals = pageStations.filter(
      ({ record }, at) =>
        rows[at]?.total !== undefined && readValues(record).some(({ flag }) => isDoubtful(flag)),
    );

    const newestReturned =
      interval === '10min'
        ? compared.reduce(
            (latest, { record }) => Math.max(latest, record.steps.at(-1) ?? -Infinity),
            -Infinity,
          )
        : -Infinity;
    const isRecentTenMinutes =
      interval === '10min' &&
      isPublished &&
      compared.length > 0 &&
      period.to >= currentStep(now, '10min') - RECENT_TEN_MINUTE_STEPS;

    addNotice(ctx, [
      ...refreshNotices(deadline),
      ...(place?.notices ?? []),
      listed.unchecked.length > 0
        ? `After ${MOST_STATIONS} distinct stations these ids were left unchecked: ${JSON.stringify(listed.unchecked)}. Send them in a separate call.`
        : undefined,
      limit.notice?.(rows.length),
      offset > 0 && offset >= compared.length
        ? `offset ${offset} is past the end: the selection has ${compared.length} stations.`
        : undefined,
      asked.to > newest
        ? describeUnpublished(stepText(newest, interval), interval, isPublished)
        : isRecentTenMinutes
          ? describeRecentTenMinutes(
              newestReturned > -Infinity ? stepText(newestReturned, '10min') : undefined,
            )
          : undefined,
      isPublished && selected.listed.length === 0
        ? describeNone(selection, selected.nearest, element)
        : undefined,
      selection.by === 'list' ? describeLeftOut(selected.outsideRecord, element) : undefined,
      isPublished ? describeUnplaced(selected.unplaced ?? []) : undefined,
      ...rows.flatMap((row, index) => {
        if (!row.relocations) return [];
        const { moves, overlaps } = summarizeRelocations(row.relocations, dates);
        const stationLabel = ofStation(row);
        const parts = [
          moves > 0 ? `${stationLabel} moved during this period.` : undefined,
          overlapNotice(overlaps, stationLabel),
        ].filter((part) => part !== undefined);
        const outside = pageStations[index]?.outside;
        if (outside) {
          const when = listInWords(
            outside.map(({ from, to }) => (from === to ? from : `${from} to ${to}`)),
          );
          parts.push(
            `It stood outside the selected area on these dates (${when}). All values are included.`,
          );
        }
        return parts.length > 0 ? [parts.join(' ')] : [];
      }),
      withMissing > 0
        ? `${withMissing} of ${compared.length} stations ${withMissing === 1 ? 'has' : 'have'} missing values in this period; missing is not zero.`
        : undefined,
      doubtfulTotals.length > 0
        ? `The total of ${listStations(doubtfulTotals)} includes values DWD objected to; quality marks them.`
        : undefined,
      remarked.size > 0
        ? `DWD has a remark on ${element} at ${listStations(page.filter(({ station }) => remarked.has(station.id)))} that may concern this period; it follows "${REMARK_HEADING}" in day_definitions.`
        : undefined,
      isSearchFailed
        ? 'DWD did not give the values before and after the period, so gaps that reach beyond it lack their from or to.'
        : undefined,
      hasNullNights
        ? 'DWD has sunshine for the hours that end at 21:00 to 02:00 UTC only since October 2026; such an hour without a value is null here and not counted as missing.'
        : undefined,
      solarTime === undefined ? SOLAR_TIME_UNREAD : undefined,
      solarTime
        ? `At ${solarTime.stationIds.length} of the stations shown, hours of sunshine up to ${solarTime.last} are stamped in true solar time, 25 to 60 minutes ahead of UTC.`
        : undefined,
      element === 'precipitation' && definitions && hasRainDayFromSix(definitions)
        ? rainDayNotice(stepText(period.from, interval))
        : undefined,
      definitions
        ? undefined
        : "day_definitions is empty, because DWD's definitions could not be read.",
      interval === '10min' && element === 'precipitation'
        ? 'Gauges read once a day (daily-only) have no 10-minute values and are not included.'
        : undefined,
      interval === '10min' ? TEN_MINUTE_FLAGS_NOTICE : undefined,
      meanOfExtremesNotice(element, interval),
      stateOf ? undefined : STATE_UNREAD,
      staged && !staged.isStaged ? staged.notice : undefined,
      // Last, because the text ends in a link.
      ...[...selected.listed, ...selected.outsideRecord].flatMap(({ station }) =>
        findStationWithdrawals(station.id, dates.last).map(({ notice }) => notice),
      ),
    ]);
    ctx.enrich.total(compared.length);
    if (hasMore) ctx.enrich({ truncated: true, shown: rows.length, cap: limit.value });

    const usesBoundaries = place !== undefined || rows.some((row) => row.state !== undefined);
    const legend = qualityLegend(rows.values().flatMap(({ quality }) => quality));
    return {
      ...(place && { resolved: place.resolved }),
      element,
      unit,
      meaning,
      interval,
      day_definitions: rows.length > 0 ? (definitions ?? []) : [],
      times: listTimes(period, interval),
      stations: rows,
      ...(legend && { quality_legend: legend }),
      stations_total: compared.length,
      stations_with_missing: withMissing,
      stations_outside_record:
        selected.outsideRecord.length + (isPublished ? 0 : selected.listed.length),
      ...(staged?.isStaged && { table: staged.table }),
      ...(hasMore && { next_offset: nextOffset }),
      attribution: dataAttribution({ place, usesBoundaries }),
    };
  },

  format(result) {
    const { element, interval, next_offset, resolved, stations, table, times, unit } = result;
    const text = joinBlocks([
      '## Stations compared',
      factList([
        fact('Element', element),
        fact('Unit', unit),
        fact('Meaning', result.meaning),
        fact('Interval', interval),
        fact('First time', times.at(0)),
        fact('Last time', times.at(-1)),
        fact('Stations', result.stations_total),
        fact('Stations with missing values', result.stations_with_missing),
        fact('Stations outside their record, left out', result.stations_outside_record),
      ]),
      resolved && renderResolved(resolved),
      '### Stations',
      stations.length === 0 ? 'No station on this page.' : renderStations(stations, unit),
      ...stations.map(
        (station) =>
          station.relocations && renderRelocations(station.relocations, inline(ofStation(station))),
      ),
      `### Values (${inline(unit)})`,
      stations.length === 0
        ? `**Times:** ${times.join(', ') || 'none'}`
        : renderValues(stations, times, { element, interval }),
      '### Gaps',
      renderGaps(stations),
      '### Quality of single values',
      renderQuality(stations),
      renderNextOffset(next_offset),
      renderQualityLegend(result.quality_legend),
      renderDayDefinitions(result.day_definitions, {
        columns: [{ heading: 'Stations', show: ({ station_ids }) => station_ids.join(', ') }],
        empty: 'No definition is given.',
      }),
      table && renderStagedTable(table),
      renderAttribution(result.attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** The steps from the start of `start` to the end of `end`. */
function readPeriod(
  { end, start }: { end: string; start: string },
  interval: SetInterval,
  now: Date,
): StepRange {
  parseDateRange({ end, start }, now);
  const period = {
    from: stepsCovered(parseDateInput(start, { field: 'start', now }), interval).from,
    to: stepsCovered(parseDateInput(end, { field: 'end', now }), interval).to,
  };
  if (countSteps(period) === 0 && isClockTime(interval)) throw noValueBetween(interval);
  return period;
}

/** The newest step any station of Germany has. The inventory can be some hours older than the values. */
function findNewest(
  inventory: Inventory,
  records: ReadonlyMap<string, SeriesRecord>,
  interval: SetInterval,
): number {
  let newest = -Infinity;
  for (const { last } of inventory.values()) newest = Math.max(newest, toStep(last, interval));
  for (const { steps } of records.values()) newest = Math.max(newest, steps.at(-1) ?? newest);
  return newest;
}

function listTimes({ from, to }: StepRange, interval: SetInterval): string[] {
  return Array.from({ length: countSteps({ from, to }) }, (_, at) => stepText(from + at, interval));
}

/** A station with its values in the period and the steps it lacks. */
type StationRow = ListedStation & {
  readonly gaps: readonly StepRange[];
  readonly record: SeriesRecord;
};

function toComparedStation(
  { distanceKm, gaps: missing, record, site, station }: StationRow,
  {
    dates,
    gaps,
    period,
    series: { element, interval },
    shown,
    state,
  }: {
    dates: ReturnType<typeof datesOfSteps>;
    gaps: StationGap[];
    period: StepRange;
    series: SetSeries;
    shown: (typeof QUALITY_CHOICES)[number];
    state?: string;
  },
): ComparedStation {
  const values = new Array<number | null>(countSteps(period)).fill(null);
  const relocations = findRelocations(station, dates);
  const quality: ComparedStation['quality'] = [];
  const hasTotal = isSummed(element) && missing.length === 0 && record.steps.length > 0;
  let sum = 0;
  for (const { flag, level, step, value } of readValues(record)) {
    values[step - period.from] = value;
    sum += value;
    const rating = shownQuality({ flag, level }, shown);
    if (rating) quality.push({ time: stepText(step, interval), ...rating });
  }
  return {
    id: station.id,
    name: station.name,
    ...(state !== undefined && { state }),
    ...site.point,
    elevation_m: site.elevationM,
    ...(relocations.length > 0 && { relocations }),
    ...(distanceKm !== undefined && { distance_km: roundKm(distanceKm) }),
    values,
    ...(hasTotal && { total: roundTotal(sum) }),
    missing: missing.reduce((count, gap) => count + countSteps(gap), 0),
    gaps,
    quality,
  };
}

/** One row for each station and time, those without a value included. */
function toStageRequest(
  stations: readonly StationRow[],
  period: StepRange,
  { element, interval, meaning, unit }: SetSeries & { meaning: string; unit: string },
): StageRequest {
  const times = listTimes(period, interval);
  const count = stations.length;
  return {
    tool: NAME,
    title: `${INTERVAL_WORDS[interval]} ${element} at ${count} station${count === 1 ? '' : 's'}, ${times.at(0)} to ${times.at(-1)}`,
    columns: [
      ...STATION_COLUMNS,
      isClockTime(interval)
        ? {
            name: 'time',
            type: 'TIMESTAMP',
            description:
              interval === '10min'
                ? 'End of the 10-minute interval, in UTC.'
                : 'End of the hour, in UTC.',
          }
        : {
            name: 'time',
            type: 'DATE',
            description: interval === 'day' ? 'The day.' : `First day of the ${interval}.`,
          },
      {
        name: 'value',
        type: 'DOUBLE',
        unit,
        description: `${meaning}. NULL when missing, which is not zero.`,
      },
      {
        name: 'flag',
        type: 'INTEGER',
        description: 'DWD quality flag. 5 and 7 mark doubtful values. NULL when DWD gave none.',
      },
      {
        name: 'level',
        type: 'INTEGER',
        description: 'DWD control level, 1 to 10. NULL when DWD gave none.',
      },
    ],
    rowCount: count * times.length,
    rows: toSqlRows(stations, period, interval),
  };
}

const STATION_COLUMNS: readonly StagedColumn[] = [
  { name: 'station_id', type: 'VARCHAR', description: 'Station id with its prefix.' },
  { name: 'station_name', type: 'VARCHAR', description: 'Station name as DWD writes it.' },
  {
    name: 'latitude',
    type: 'DOUBLE',
    unit: '°',
    description:
      'Latitude on the row date, using the start of an hour or 10-minute interval in UTC. NULL if unknown.',
  },
  {
    name: 'longitude',
    type: 'DOUBLE',
    unit: '°',
    description:
      'Longitude on the row date, using the start of an hour or 10-minute interval in UTC. NULL if unknown.',
  },
  {
    name: 'elevation_m',
    type: 'DOUBLE',
    unit: 'm',
    description: 'Height of that site above sea level. NULL if unknown.',
  },
];

function* toSqlRows(
  stations: readonly StationRow[],
  period: StepRange,
  interval: SetInterval,
): Generator<Record<string, StagedValue>> {
  const dates = Array.from({ length: countSteps(period) }, (_, at) => {
    const step = period.from + at;
    return datesOfSteps({ from: step, to: step }, interval).first;
  });
  for (const { locations, record, station } of stations) {
    const values = new Map(Array.from(readValues(record), (one) => [one.step, one]));
    const positions = locations.map(({ from, to, sites }) => {
      const point = sites[0]?.point;
      const height = sites[0]?.elevationM;
      return {
        from,
        to,
        latitude: sites.every((s) => s.point.latitude === point?.latitude) ? point?.latitude : null,
        longitude: sites.every((s) => s.point.longitude === point?.longitude)
          ? point?.longitude
          : null,
        elevation: sites.every((s) => s.elevationM === height) ? height : null,
      };
    });
    for (const [at, date] of dates.entries()) {
      const step = period.from + at;
      const site = positions.find(({ from, to }) => from <= date && date <= to);
      const { flag, level, value } = values.get(step) ?? {};
      yield {
        station_id: station.id,
        station_name: station.name,
        latitude: site?.latitude ?? null,
        longitude: site?.longitude ?? null,
        elevation_m: site?.elevation ?? null,
        time: isClockTime(interval) ? stepInstant(step, interval) : date,
        value: value ?? null,
        flag: flag ?? null,
        level: level ?? null,
      };
    }
  }
}

/** @param isPublished whether part of the period has values. If not, `newest` comes from the inventory alone. */
function describeUnpublished(newest: string, interval: SetInterval, isPublished: boolean): string {
  if (interval === '10min') {
    return isPublished
      ? `The newest 10-minute value on DWD's map server is ${newest}, and later times are left out; the newest values are unchecked and lag behind real time, and dwd_get_observations with interval 10min has newer values for a single station.`
      : `No 10-minute value is published on DWD's map server for this period yet; DWD's inventory, which can be more than a day old, ends at ${newest}. For a single station, dwd_get_observations with interval 10min has newer unchecked values.`;
  }
  const adds =
    interval === 'day' || interval === 'hour'
      ? `DWD adds ${INTERVAL_WORDS[interval]} values between about 08:45 and 10:00 UTC`
      : `DWD adds a ${interval} after it has ended`;
  return isPublished
    ? `The newest value is ${newest}, and later times are left out; ${adds}.`
    : `No value is published for this period yet; DWD's inventory, which can be some hours old, ends at ${newest}. ${adds}.`;
}

function describeRecentTenMinutes(latestReturned: string | undefined): string {
  const reach = latestReturned ? ` (values here reach ${latestReturned})` : '';
  return `The newest 10-minute values are unchecked${reach} and DWD's map server lags behind real time; dwd_get_observations with interval 10min has newer values for a single station.`;
}

/** Why the list is empty. `undefined` for listed stations, which are named one by one. */
function describeNone(
  selection: StationSelection,
  nearest: ListedStation | undefined,
  element: ElementName,
): string | undefined {
  switch (selection.by) {
    case 'circle': {
      const none = `No station within ${selection.radiusKm} km measured ${element} in this period`;
      if (nearest?.distanceKm === undefined) return `${none}.`;
      const { distanceKm, station } = nearest;
      return `${none}; the nearest is ${station.name} (${station.id}), ${roundKm(distanceKm)} km away.`;
    }
    case 'state':
      return `No station in ${selection.state.name} measured ${element} in this period.`;
    case 'list':
      return;
    default:
      return selection satisfies never;
  }
}

/** The most stations a notice names. */
const MOST_NAMED = 5;

/** `Kail (cdc:723) and Berus (cdc:460)`, and a count for those beyond the first five. */
function listStations(stations: readonly SelectedStation[]): string {
  const names = stations
    .slice(0, MOST_NAMED)
    .map(({ station }) => `${station.name} (${station.id})`);
  const others = stations.length - names.length;
  return listInWords([...names, ...(others > 0 ? [`${others} more`] : [])]);
}

function describeLeftOut(
  stations: readonly SelectedStation[],
  element: ElementName,
): string | undefined {
  if (stations.length === 0) return;
  const names = stations.map(({ closure, span, station }) => {
    const record = span ? `record ${span.first} to ${span.last}` : 'never measured it';
    const why = span && closure ? `closed ${closure.from} to ${closure.to}` : record;
    return `${station.name} (${station.id}, ${why})`;
  });
  return `Left out, because their record of ${element} does not reach this period: ${names.join('; ')}.`;
}

/** Whether a day of rain runs from 06:00 UTC at all stations, as it does since April 2001. */
function hasRainDayFromSix(definitions: readonly SharedDayDefinition[]): boolean {
  return (
    definitions.length > 0 &&
    definitions.every(({ covers }) => covers?.includes('UTC on the day after') === true)
  );
}

const ordinalForms = new Intl.PluralRules('en', { type: 'ordinal' });
const ORDINAL_ENDINGS: Partial<Record<Intl.LDMLPluralRule, string>> = {
  few: 'rd',
  one: 'st',
  two: 'nd',
};

/** `14th` for `2021-07-14`. */
function dayOrdinal(date: string): string {
  const day = Number(date.slice(8));
  return `${day}${ORDINAL_ENDINGS[ordinalForms.select(day)] ?? 'th'}`;
}

function rainDayNotice(date: string): string {
  const day = dayOrdinal(date);
  return `A rain day dated the ${day} runs from 06:00 UTC on the ${day} to 06:00 UTC on the ${dayOrdinal(addDays(date, 1))}.`;
}

const ofStation = ({ id, name }: ComparedStation): string => `${name} (${id})`;

function renderStations(stations: readonly ComparedStation[], unit: string): string {
  return renderTable(stations, [
    { heading: 'Station', show: ({ name }) => name },
    { heading: 'Id', show: ({ id }) => id },
    { heading: 'State', show: ({ state }) => state },
    { heading: 'Latitude', show: ({ latitude }) => latitude },
    { heading: 'Longitude', show: ({ longitude }) => longitude },
    { heading: 'Elevation (m)', show: ({ elevation_m }) => elevation_m },
    { heading: 'Distance (km)', show: ({ distance_km }) => distance_km },
    { heading: `Total (${unit})`, show: ({ total }) => total },
    { heading: 'Missing', show: ({ missing }) => missing },
  ]);
}

/** Stations go down and times across, or the other way round when there are more times than stations. */
function renderValues(
  stations: readonly ComparedStation[],
  times: readonly string[],
  series: SetSeries,
): string {
  const show = (station: ComparedStation, at: number): number | string => {
    const value = station.values[at];
    const time = times[at];
    if (value !== null && value !== undefined) return value;
    return time !== undefined && isNight(toStep(time, series.interval), series)
      ? 'night'
      : 'missing';
  };
  if (times.length > stations.length) {
    return renderTable(
      times.map((time, at) => ({ at, time })),
      [
        { heading: 'Time', show: ({ time }) => time },
        ...stations.map(
          (station): Column<{ at: number }> => ({
            heading: ofStation(station),
            show: ({ at }) => show(station, at),
          }),
        ),
      ],
    );
  }
  return renderTable(stations, [
    { heading: 'Station', show: ofStation },
    ...times.map(
      (time, at): Column<ComparedStation> => ({
        heading: time,
        show: (station) => show(station, at),
      }),
    ),
  ]);
}

function renderGaps(stations: readonly ComparedStation[]): string {
  const gaps = stations.flatMap((station) => station.gaps.map((gap) => ({ gap, station })));
  if (gaps.length === 0) return 'No value is missing at the stations of this page.';
  return renderTable(gaps, [
    { heading: 'Station', show: ({ station }) => ofStation(station) },
    { heading: 'From', show: ({ gap }) => gap.from },
    { heading: 'To', show: ({ gap }) => gap.to },
    { heading: 'Values missing', show: ({ gap }) => gap.missing },
    { heading: 'Open', show: ({ gap }) => gap.open },
  ]);
}

function renderQuality(stations: readonly ComparedStation[]): string {
  const rated = stations.flatMap((station) =>
    station.quality.map((quality) => ({ quality, station })),
  );
  if (rated.length === 0) return 'None to show.';
  return renderTable(rated, [
    { heading: 'Station', show: ({ station }) => ofStation(station) },
    { heading: 'Time', show: ({ quality }) => quality.time },
    { heading: 'Flag', show: ({ quality }) => quality.flag },
    { heading: 'Level', show: ({ quality }) => quality.level },
  ]);
}
