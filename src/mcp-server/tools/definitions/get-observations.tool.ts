/**
 * @fileoverview `dwd_get_observations`: what one station measured over a period, how complete that is, and why values are
 * missing.
 * @module mcp-server/tools/definitions/get-observations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { stagedTableOutput, stageTable } from '@/services/canvas/stage-table.js';
import { describeAbsentValues } from '@/services/climate/absent-values.js';
import { SERIES_STATUSES } from '@/services/climate/coverage.js';
import { hasRemarkOn, REMARK_HEADING } from '@/services/climate/data-remarks.js';
import {
  findSolarTimeEnd,
  hasDayChanged,
  SOLAR_TIME_UNREAD,
} from '@/services/climate/day-definitions.js';
import {
  CLIMATE_INTERVALS,
  type ClimateInterval,
  ELEMENT_NAMES,
  type ElementName,
  getClimateElement,
  getClimateLayer,
  meanOfExtremesNotice,
} from '@/services/climate/elements.js';
import {
  type JoinedRow,
  joinRecords,
  toSqlTable,
  unionOfSteps,
} from '@/services/climate/join-records.js';
import {
  describeMissing,
  describeUnread,
  type ElementObservation,
  findNewestOf,
  observeStation,
} from '@/services/climate/observe-station.js';
import { TEN_MINUTE_FLAGS_NOTICE } from '@/services/climate/quality.js';
import { SERIES_SOURCES } from '@/services/climate/read-series.js';
import { sliceRecord } from '@/services/climate/series-record.js';
import { describeCodes, summarizeRecord } from '@/services/climate/summarize-record.js';
import {
  countSteps,
  currentStep,
  datesOfSteps,
  INTERVAL_WORDS,
  isClockTime,
  noValueBetween,
  type StepRange,
  stepsCovered,
  stepText,
} from '@/services/climate/time-steps.js';
import { startDeadline } from '@/services/dwd/deadline.js';
import { locationOrStationMissing } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { nextTurn } from '@/services/dwd/turns.js';
import { resolvePoint } from '@/services/places/resolve-location.js';
import {
  type ChosenClimateStation,
  chooseClimateStation,
  describeObservationChoice,
} from '@/services/stations/climate-station-choice.js';
import { lastDay, newestSpan } from '@/services/stations/inventory.js';
import {
  findRelocations,
  overlapNotice,
  summarizeRelocations,
} from '@/services/stations/relocations.js';
import { type DateValue, datesCovered, parseDateRange } from '@/services/time/date-input.js';
import {
  renderCoverage,
  renderDayDefinitions,
  renderQualityLegend,
  renderRelocations,
  renderStation,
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
  coverageOutput,
  dayDefinitionsOutput,
  observationStationOutput,
  qualityLegendOutput,
  qualityOutput,
  relocationsOutput,
} from '../schemas/climate-output.js';
import { optionalElementInput } from '../schemas/element-input.js';
import { applyLimit, limitInput, offsetInput } from '../schemas/limit-input.js';
import { locationInput, readLocation, stationIdInput } from '../schemas/location-input.js';
import { QUALITY_CHOICES, qualityLegend, shownQuality } from '../schemas/quality.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_get_observations';
const MOST_ROWS = 1000;
const MOST_ELEMENTS = 6;

/** Length of the period when the caller sends no start, in steps. */
const DEFAULT_STEPS: Record<ClimateInterval, number> = {
  '10min': 36,
  hour: 48,
  day: 31,
  month: 24,
  year: 30,
};

/** 31 days of 10-minute values. The hour more is that of the day in October when clocks go back. */
const MOST_TEN_MINUTES = (31 * 24 + 1) * 6;

const ORDERS = ['oldest_first', 'newest_first'] as const;

/** `not_checked` stands for a record without its inventory, which alone tells why values are missing. */
const STATUSES = [...SERIES_STATUSES, 'not_checked'] as const;

const extremeOutput = z.object({
  value: z.number().describe('The value.'),
  time: z.string().describe('The first time it was reached, as in rows.'),
});

const summaryOutput = z
  .object({
    values_used: z.number().describe('Number of values behind every figure here.'),
    values_expected: z
      .number()
      .describe(
        'Number of values the whole period should have. When values_used is lower, the figures are partial: values are missing, doubtful, codes or not published yet, so a total or a count of days can be too low. Of hourly sunshine only the hours that end at 03:00 to 20:00 UTC count.',
      ),
    values_doubtful: z
      .number()
      .describe('Number of values left out of every figure because DWD objected to them.'),
    values_coded: z
      .number()
      .optional()
      .describe(
        'Number of hours left out of every figure because their value is a code, -1 or rarely 9, and no amount of cloud. Only for hourly cloud_cover, when there are any.',
      ),
    total: z
      .number()
      .optional()
      .describe(
        'Sum of the values. Only for precipitation, sunshine, fresh_snow, global_radiation and potential_evapotranspiration.',
      ),
    mean: z.number().describe('Mean of the values.'),
    highest: extremeOutput.describe('The highest value.'),
    lowest: extremeOutput.describe('The lowest value.'),
    day_counts: z
      .array(
        z
          .object({
            measure: z.string().describe('Which days are counted.'),
            days: z.number().describe('How many there are.'),
          })
          .describe('One count of days.'),
      )
      .optional()
      .describe(
        'Hot days, frost days, days with rain and the like. Only for interval day of temperature_max, temperature_min and precipitation.',
      ),
  })
  .describe('The values of the whole period in a few figures, in the unit of the element.');
type Summary = z.infer<typeof summaryOutput>;

const elementResult = z
  .object({
    element: z.enum(ELEMENT_NAMES).describe('Climate element.'),
    unit: z.string().describe('Unit of the values.'),
    meaning: z.string().describe('What one value stands for.'),
    status: z
      .enum(STATUSES)
      .describe(
        'complete; has_gaps: some values are missing; gap: none in the period, though the record runs before and after it; not_measured: never measured here at this interval; before_record_start; record_ended; not_published_yet; not_checked: what is missing could not be determined. For a period that reaches beyond the record, the part inside it is judged.',
      ),
    source: z
      .enum(SERIES_SOURCES)
      .describe(
        'wfs: DWD climate map server. files: files on its open data server. wfs_and_files: both.',
      ),
    coverage: coverageOutput
      .extend({
        first: z.string().describe('First value of the whole record, also outside the period.'),
        last: z.string().describe('Last value of the whole record, also outside the period.'),
      })
      .optional()
      .describe(
        'How complete the record is over the period asked for, not over this page. Absent when never measured or not checked.',
      ),
    summary: summaryOutput
      .optional()
      .describe(
        'Total, mean, highest and lowest value and counts of days over the whole period, not over this page. Absent when the period has no usable value, and for wind_direction.',
      ),
    rows_outside_record: z
      .number()
      .optional()
      .describe(
        "Values left out because they are in DWD's archive files but not in its inventory. Absent when none.",
      ),
    nearest_station_with_element: z
      .object({
        id: z.string().describe('Station id to pass as station_id.'),
        name: z.string().describe('Station name as DWD writes it.'),
        distance_km: z.number().describe('Distance from the station used, in kilometres.'),
        elevation_m: z.number().describe('Height above sea level in metres.'),
        first: z
          .string()
          .optional()
          .describe('First value of its record. Absent when DWD lists stations without dates.'),
        last: z
          .string()
          .optional()
          .describe('Last value of its record. Absent when DWD lists stations without dates.'),
      })
      .optional()
      .describe('The nearest station with a record in this period. Only when never measured here.'),
    day_definitions: dayDefinitionsOutput
      .optional()
      .describe('Which hours a daily value covers, by period. Only for interval day.'),
  })
  .describe('One element.');
type ElementResult = z.infer<typeof elementResult>;

const observationRow = z
  .object({
    time: z
      .string()
      .describe(
        'YYYY-MM-DD, YYYY-MM or YYYY. For hours and 10 minutes the end of the interval, ISO 8601 in UTC.',
      ),
    values: z
      .partialRecord(
        z.enum(ELEMENT_NAMES).describe('Climate element.'),
        z.number().describe('Value, in the unit given in elements.'),
      )
      .describe('Values by element. An element without a value at this time has no entry.'),
    quality: z
      .partialRecord(z.enum(ELEMENT_NAMES).describe('Climate element.'), qualityOutput)
      .optional()
      .describe('Quality by element: doubtful values only, or every value with quality all.'),
    preliminary: z
      .boolean()
      .optional()
      .describe('True when a value here comes from the last hours and DWD has not checked it.'),
  })
  .describe('The values of one time.');
type ObservationRow = z.infer<typeof observationRow>;

export const getObservations = tool(NAME, {
  description:
    'Get measured values and modelled daily soil values at one DWD station: 10-minute, hourly, daily, monthly or yearly, as far back as the record goes. Give a place or a station_id; the station used is named with the reason. For each element the result sums up the whole period, with its total, mean, highest and lowest value and counts such as hot days and days with rain, so neither needs adding up. It reports gaps, station moves and doubtful values, and tells apart a gap, an element the station never measured and data not published yet. Daily data ends yesterday or the day before; interval 10min reaches today. For a long period set stage to true and analyse it with SQL. For several stations side by side use dwd_compare_stations, for records and normals of one station dwd_get_station_climate.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    station_id: stationIdInput,
    elements: z
      .array(optionalElementInput)
      .min(1)
      .max(100)
      .refine(
        (values) => values.some((value) => value !== undefined),
        'Send at least one nonblank element.',
      )
      .describe(
        `What was measured, such as temperature_max or precipitation. Reads the first ${MOST_ELEMENTS} distinct elements in order, skipping blanks. The notice names any others.`,
      ),
    interval: z
      .preprocess(enumText(CLIMATE_INTERVALS), z.enum(CLIMATE_INTERVALS).default('day'))
      .describe('Time step of the values. 10min covers at most 31 days per call.'),
    start: optionalText.describe(
      'First date of the period: YYYY-MM-DD, YYYY-MM, YYYY, yesterday, or a date with a time for hours and 10 minutes, in German time unless it has an offset. Without it the period is 31 days, 48 hours, 6 hours of 10-minute values, 24 months or 30 years long.',
    ),
    end: optionalText.describe(
      'Last date of the period, in the same forms. Without it the period ends at the newest value.',
    ),
    order: z
      .preprocess(enumText(ORDERS), z.enum(ORDERS).default('oldest_first'))
      .describe('Order of the rows.'),
    quality: z
      .preprocess(enumText(QUALITY_CHOICES), z.enum(QUALITY_CHOICES).default('doubtful'))
      .describe(
        'doubtful: give the quality flag and level only for values DWD objected to. all: for every value.',
      ),
    limit: limitInput({
      cap: MOST_ROWS,
      defaultValue: 50,
      description: 'Most rows to return, one row for each time.',
    }),
    offset: offsetInput(),
    stage: z
      .boolean()
      .default(false)
      .describe(
        'Also put all rows of the period in a SQL table with every available flag and control level regardless of quality. For 10min, preliminary marks rows with unchecked values. The result says how to query the table. Use it for long periods.',
      ),
  }),

  output: z.object({
    resolved: resolvedOutput.optional().describe('What the place or coordinates were taken to be.'),
    station: observationStationOutput,
    period: z
      .object({
        interval: z.enum(CLIMATE_INTERVALS).describe('Time step of the values.'),
        start: z.string().describe('First time of the period, as in rows.'),
        end: z.string().describe('Last time of the period, as in rows.'),
        timezone: z
          .enum(['UTC', 'date'])
          .describe('UTC for hours and 10 minutes. date: times are dates, not instants.'),
      })
      .describe('The period the result covers.'),
    elements: z.array(elementResult).describe('The elements read, in the order asked for.'),
    rows: z
      .array(observationRow)
      .describe('One page of values. Times at which no element has a value are left out.'),
    quality_legend: qualityLegendOutput,
    elements_not_read: z
      .array(z.enum(ELEMENT_NAMES).describe('Climate element.'))
      .describe('Elements DWD did not deliver in time or at all. Empty when all were read.'),
    relocations: relocationsOutput,
    table: stagedTableOutput
      .optional()
      .describe('The SQL table with all rows. Only with stage true.'),
    next_offset: z.number().optional().describe('Offset of the next page, while there is one.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z.number().optional().describe('Rows in the period, on all pages.'),
    truncated: z.boolean().optional().describe('True when the period has more rows than shown.'),
    shown: z.number().optional().describe('Rows on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'period_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than 31 days of 10-minute values, or more than 31 WFS-aggregated days of daily global_radiation, were asked for.',
      recovery:
        'Ask for at most 31 days of 10-minute values per call, or use interval hour or day for a longer period.',
    },
    {
      reason: 'location_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'No place, coordinates or station was sent.',
      recovery:
        'Repeat the call with place (a German town or city quarter), with both latitude and longitude, or with station_id.',
      thrownBy: 'service',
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
      reason: 'no_station_nearby',
      code: JsonRpcErrorCode.NotFound,
      when: 'No station within the allowed distance has the element.',
      recovery:
        'Call dwd_find_stations with the element and a larger radius_km to see which stations measure it.',
      thrownBy: 'service',
    },
    {
      reason: 'element_not_in_interval',
      code: JsonRpcErrorCode.ValidationError,
      when: 'DWD has no values of an element for the interval.',
      recovery:
        'Choose an interval or period that DWD has for this element. dwd_get_observations serves all of them, and dwd_list_reference with topic elements lists them.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start or end is no date that exists, start is after end, or no value ends between them.',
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
      when: 'The time limit ran out before any element was read.',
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
    const { interval, offset, order, station_id } = input;
    const limit = applyLimit({ cap: MOST_ROWS, requested: input.limit, tool: NAME }, ctx);
    const elements = toDistinct(input.elements);
    const remaining = elements.splice(MOST_ELEMENTS);
    for (const element of elements) getClimateLayer(element, interval);
    const range = parseDateRange(input, now);
    const asked = toAskedPeriod(range, interval, now);
    const checkLength = (steps: StepRange) => {
      if (interval !== '10min' || countSteps(steps) <= MOST_TEN_MINUTES) return;
      throw ctx.fail(
        'period_too_long',
        `${stepText(steps.from, interval)} to ${stepText(steps.to, interval)} is longer than 31 days.`,
      );
    };
    if (asked && range.end) checkLength(asked);
    const location = readLocation(input);
    if (!location && station_id === undefined) throw locationOrStationMissing();

    const place = location && (await resolvePoint(location, deadline));
    const chosen = await chooseClimateStation(
      {
        elements,
        interval,
        place,
        stationId: station_id,
        // Without dates too the nearest station with the values counts, however short its record.
        period: toChoicePeriod(
          range,
          asked ?? usualPeriod(currentStep(now, interval), interval),
          interval,
        ),
      },
      deadline,
    );
    const { station } = chosen.choice;
    const request = { chosen, elements, interval, now };
    const period =
      asked && range.end
        ? asked
        : endAtNewest(asked, await findNewestOf(request, deadline), interval);
    checkLength(period);
    const dates = datesOfSteps(period, interval);
    const [{ block: stationBlock, notices: lost }, observations, solarTimeEnd] = await Promise.all([
      describeObservationChoice(chosen, elements[0], deadline),
      observeStation({ ...request, period }, deadline),
      interval === 'hour' && elements.includes('sunshine')
        ? ifReadable(findSolarTimeEnd(station.id, dates, deadline))
        : null,
    ]);

    const { failed, observed } = observations;
    const records = observed.map(({ element, reading }) => ({
      element,
      preliminaryFrom: reading.preliminaryFrom,
      record: sliceRecord(reading.record, period),
    }));
    if (interval === 'hour') await nextTurn();
    const steps = unionOfSteps(records);
    const pageSteps =
      order === 'oldest_first'
        ? steps.subarray(offset, offset + limit.value)
        : steps.subarray(
            Math.max(0, steps.length - offset - limit.value),
            Math.max(0, steps.length - offset),
          );
    const rows = Array.from(joinRecords(records, pageSteps), (row) =>
      toRow(row, interval, input.quality),
    );
    if (order === 'newest_first') rows.reverse();
    const legend = qualityLegend(
      rows.values().flatMap(({ quality }) => Object.values(quality ?? {})),
    );

    const start = stepText(period.from, interval);
    const end = stepText(period.to, interval);
    const staged = input.stage
      ? await stageTable(ctx, {
          tool: NAME,
          title: `${INTERVAL_WORDS[interval]} values at ${station.name} (${station.id}), ${start} to ${end}`,
          ...toSqlTable(records, steps, { interval, stationId: station.id }),
        })
      : undefined;
    const relocations = findRelocations(station, dates);
    const relocationSummary = summarizeRelocations(relocations, dates);
    const nextOffset = offset + rows.length;
    const hasMore = rows.length > 0 && nextOffset < steps.length;

    addNotice(ctx, [
      ...refreshNotices(deadline),
      ...(place?.notices ?? []),
      remaining.length > 0
        ? `Only the first ${MOST_ELEMENTS} distinct elements were requested from DWD. Ask separately for ${listInWords(remaining)}.`
        : undefined,
      limit.notice?.(rows.length),
      offset > 0 && offset >= steps.length
        ? `offset ${offset} is past the end: the period has ${steps.length} rows.`
        : undefined,
      ...describeMissing(observed, { interval, stationName: station.name }),
      relocationSummary.moves > 0 ? movedNotice(relocationSummary.moves) : undefined,
      overlapNotice(relocationSummary.overlaps, station.name),
      observed.some(({ dayDefinitions }) => dayDefinitions && hasDayChanged(dayDefinitions))
        ? 'What counts as a day changed within this period; see day_definitions.'
        : undefined,
      ...observed.map(({ dayDefinitions = [], element }) =>
        dayDefinitions.some((definition) => hasRemarkOn(definition, dates))
          ? `DWD has a remark on the ${element} of this station that may concern this period; it follows "${REMARK_HEADING}" in day_definitions.`
          : undefined,
      ),
      ...observed.map(({ element }) => meanOfExtremesNotice(element, interval)),
      ...records.map(({ element, record }) => describeCodes(record, { element, interval })),
      interval === '10min' ? TEN_MINUTE_FLAGS_NOTICE : undefined,
      hourlyArchiveNotice(observed, interval),
      soilRecentOnlyNotice(observed),
      solarTimeEnd === undefined ? SOLAR_TIME_UNREAD : undefined,
      solarTimeEnd == null
        ? undefined
        : `Hours of sunshine up to ${solarTimeEnd} are stamped in true solar time, 25 to 60 minutes ahead of UTC.`,
      ...describeUnread(observations, interval),
      ...lost,
      ...(place && station_id === undefined && !range.end
        ? observed.map((item) => describeLate(chosen, item, interval))
        : []),
      staged && !staged.isStaged ? staged.notice : undefined,
      ...describeAbsentValues({ ...dates, elements, interval, place, stationId: station.id }),
    ]);
    ctx.enrich.total(steps.length);
    if (hasMore) ctx.enrich({ truncated: true, shown: rows.length, cap: limit.value });

    const usesBoundaries = place !== undefined || stationBlock.state !== undefined;
    return {
      ...(place && { resolved: place.resolved }),
      station: stationBlock,
      period: {
        interval,
        start,
        end,
        timezone: isClockTime(interval) ? ('UTC' as const) : ('date' as const),
      },
      elements: observed.map((one, index) => {
        const inPeriod = records[index]?.record;
        const summary =
          inPeriod && summarizeRecord(inPeriod, { element: one.element, interval }, period);
        return toElementResult(one, interval, summary);
      }),
      rows,
      ...(legend && { quality_legend: legend }),
      elements_not_read: [...failed.keys()],
      relocations,
      ...(staged?.isStaged && { table: staged.table }),
      ...(hasMore && { next_offset: nextOffset }),
      attribution: dataAttribution({ place, usesBoundaries }),
    };
  },

  format(result) {
    const { elements, elements_not_read, next_offset, period, resolved, table } = result;
    const text = joinBlocks([
      '## Measurements',
      factList([
        fact('Interval', period.interval),
        fact('Start', period.start),
        fact('End', period.end),
        fact('Times are', period.timezone),
        `**Elements not read:** ${elements_not_read.join(', ') || 'none'}`,
      ]),
      resolved && renderResolved(resolved),
      renderStation(result.station),
      ...elements.map(renderElement),
      '### Values',
      result.rows.length === 0 ? 'No value on this page.' : renderRows(result.rows, elements),
      renderNextOffset(next_offset),
      renderQualityLegend(result.quality_legend),
      renderRelocations(result.relocations),
      table && renderStagedTable(table),
      renderAttribution(result.attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** The elements without repetitions. The schema asks for at least one. */
function toDistinct(elements: readonly (ElementName | undefined)[]) {
  const named = elements.filter((value) => value !== undefined);
  return [...new Set(named)] as [ElementName, ...ElementName[]];
}

/** What a caller asked for, up to now when no end was sent. `undefined` when neither end was. */
function toAskedPeriod(
  { end, start }: { end?: DateValue; start?: DateValue },
  interval: ClimateInterval,
  now: Date,
): StepRange | undefined {
  if (!start && !end) return;
  const from = start && stepsCovered(start, interval).from;
  const to = end
    ? stepsCovered(end, interval).to
    : Math.max(currentStep(now, interval), from ?? -Infinity);
  const period = from === undefined ? usualPeriod(to, interval) : { from, to };
  if (countSteps(period) === 0 && isClockTime(interval)) throw noValueBetween(interval);
  return period;
}

/** The period of the usual length that ends with a step. */
function usualPeriod(to: number, interval: ClimateInterval): StepRange {
  return { from: to - DEFAULT_STEPS[interval] + 1, to };
}

/**
 * The dates a station should have values for: those the caller sent, not the UTC dates of the steps. Without an end there
 * is no `to`, because the period then ends at the newest value of the station chosen.
 */
function toChoicePeriod(
  { end, start }: { end?: DateValue; start?: DateValue },
  asked: StepRange,
  interval: ClimateInterval,
): { from: string; to?: string } {
  return {
    from: start ? datesCovered(start).first : datesOfSteps(asked, interval).first,
    ...(end && { to: datesCovered(end).last }),
  };
}

/** A period without an end ends at the newest value, or at its start when that is later. */
function endAtNewest(
  asked: StepRange | undefined,
  newest: number,
  interval: ClimateInterval,
): StepRange {
  if (!asked) return usualPeriod(newest, interval);
  return { from: asked.from, to: Math.max(asked.from, newest) };
}

/** Tells that other stations have newer values of an element than the one chosen. */
function describeLate(
  { choice, inventories }: ChosenClimateStation,
  observed: ElementObservation,
  interval: ClimateInterval,
): string | undefined {
  const own = observed.covered?.coverage;
  const inventory = inventories.get(observed.element);
  const newest = inventory && newestSpan(inventory);
  if (!own || !newest || lastDay(own) >= lastDay(newest)) return;
  // Of 10-minute values the inventory is up to a day behind the files, so it can't tell how far the others go.
  const others = interval === '10min' ? 'have newer values' : `up to ${newest.last}`;
  return `${choice.station.name} has ${INTERVAL_WORDS[interval]} ${observed.element} up to ${own.last}, other stations ${others}.`;
}

function toElementResult(
  { covered, dayDefinitions, element, nearest, reading }: ElementObservation,
  interval: ClimateInterval,
  summary: Summary | undefined,
): ElementResult {
  return {
    element,
    unit: getClimateElement(element).unit,
    meaning: getClimateLayer(element, interval).meaning,
    status: covered?.status ?? 'not_checked',
    source: reading.source,
    ...(covered?.coverage && { coverage: covered.coverage }),
    ...(summary && { summary }),
    ...(reading.outsideRecord !== undefined && { rows_outside_record: reading.outsideRecord }),
    ...(nearest && { nearest_station_with_element: nearest }),
    ...(dayDefinitions && { day_definitions: dayDefinitions }),
  };
}

function toRow(
  { isPreliminary, step, values }: JoinedRow,
  interval: ClimateInterval,
  shown: (typeof QUALITY_CHOICES)[number],
): ObservationRow {
  const quality: NonNullable<ObservationRow['quality']> = {};
  for (const [element, value] of values) {
    const rating = shownQuality(value, shown);
    if (rating) quality[element] = rating;
  }
  return {
    time: stepText(step, interval),
    values: Object.fromEntries(Array.from(values, ([element, { value }]) => [element, value])),
    ...(Object.keys(quality).length > 0 && { quality }),
    ...(isPreliminary && { preliminary: true }),
  };
}

function movedNotice(times: number): string {
  return `The station moved ${times === 1 ? 'once' : `${times} times`} in this period.`;
}

function hourlyArchiveNotice(
  observed: readonly ElementObservation[],
  interval: ClimateInterval,
): string | undefined {
  if (interval !== 'hour') return;
  const fromFiles = observed.filter(
    ({ covered, reading }) =>
      reading.source === 'files' &&
      covered?.status !== 'not_measured' &&
      reading.record.steps.length > 0,
  );
  if (fromFiles.length === 0) return;
  const fromLongPeriod = fromFiles.some(
    ({ element }) => getClimateLayer(element, 'hour').property !== undefined,
  );
  if (fromLongPeriod) {
    return 'Hours of a period longer than 366 days come from archive files, which have no quality flags, so doubtful values are not marked.';
  }
  const names = listInWords(fromFiles.map(({ element }) => element));
  return `Hourly values of ${names} come from archive files, which have no quality flags, so doubtful values are not marked.`;
}

function soilRecentOnlyNotice(observed: readonly ElementObservation[]): string | undefined {
  const recentOnly = observed.filter(({ reading }) => reading.recentOnlyFirst !== undefined);
  if (recentOnly.length === 0) return;
  const first = recentOnly[0]?.reading.recentOnlyFirst;
  const forElements =
    recentOnly.length === observed.length
      ? ''
      : ` for ${listInWords(recentOnly.map(({ element }) => element))}`;
  return `Only DWD's recent soil file (from ${first}) was read${forElements}; earlier historical soil data may exist. Send an earlier start to read it.`;
}

function renderElement(result: ElementResult): string {
  const { coverage, day_definitions, element, nearest_station_with_element: nearest } = result;
  return joinBlocks([
    `### Element ${inline(element)}`,
    factList([
      fact('Unit', result.unit),
      fact('Meaning', result.meaning),
      fact('Status', result.status),
      fact('Source', result.source),
      result.rows_outside_record === undefined
        ? undefined
        : fact('Rows outside the record, left out', result.rows_outside_record),
    ]),
    nearest &&
      joinBlocks([
        '**Nearest station with the element:**',
        factList([
          fact('Id', nearest.id),
          fact('Name', nearest.name),
          fact('Distance', nearest.distance_km, 'km'),
          fact('Elevation', nearest.elevation_m, 'm'),
          nearest.first === undefined ? undefined : fact('First', nearest.first),
          nearest.last === undefined ? undefined : fact('Last', nearest.last),
        ]),
      ]),
    result.summary && renderSummary(result.summary, result),
    coverage && renderCoverage(coverage, { title: `Coverage of ${inline(element)}` }),
    day_definitions && renderDayDefinitions(day_definitions),
  ]);
}

function renderSummary(
  { day_counts, highest, lowest, mean, total, ...values }: Summary,
  { element, unit }: Pick<ElementResult, 'element' | 'unit'>,
): string {
  const {
    values_coded: coded,
    values_doubtful: doubtful,
    values_expected: expected,
    values_used: used,
  } = values;
  return joinBlocks([
    `### Summary of ${inline(element)} over the whole period`,
    used < expected
      ? `These figures are partial: they rest on ${used} of the ${expected} values the period should have.`
      : undefined,
    factList([
      total === undefined ? undefined : fact('Total', total, unit),
      fact('Mean', mean, unit),
      fact('Highest', highest.value, unit),
      fact('Highest at', highest.time),
      fact('Lowest', lowest.value, unit),
      fact('Lowest at', lowest.time),
      fact('Values used', used),
      fact('Values a complete period has', expected),
      fact('Doubtful values left out', doubtful),
      coded === undefined ? undefined : fact('Hours with a code left out', coded),
    ]),
    day_counts &&
      renderTable(day_counts, [
        { heading: 'Days counted', show: ({ measure }) => measure },
        { heading: 'Number', show: ({ days }) => days },
      ]),
  ]);
}

function renderRows(rows: readonly ObservationRow[], elements: readonly ElementResult[]): string {
  const cells = rows.map(({ preliminary, quality, time, values }) => ({
    preliminary,
    quality: new Map(Object.entries(quality ?? {})),
    time,
    values: new Map(Object.entries(values)),
  }));
  type Cells = (typeof cells)[number];
  const units = new Map<string, string>(elements.map(({ element, unit }) => [element, unit]));
  // Every element of a row gets its column, so none is lost beside the list of elements.
  const names = new Set([...units.keys(), ...cells.flatMap(({ values }) => [...values.keys()])]);
  const rated = new Set(cells.flatMap(({ quality }) => [...quality.keys()]));
  const columns = [...names.union(rated)].flatMap((name): Column<Cells>[] => [
    { heading: `${name} (${units.get(name)})`, show: ({ values }) => values.get(name) },
    ...(rated.has(name)
      ? [
          {
            heading: `Quality of ${name}`,
            show: ({ quality }: Cells) => describeQuality(quality.get(name)),
          },
        ]
      : []),
  ]);
  return renderTable(cells, [
    { heading: 'Time', show: ({ time }) => time },
    ...columns,
    ...(cells.some(({ preliminary }) => preliminary !== undefined)
      ? [{ heading: 'Preliminary', show: ({ preliminary }: Cells) => preliminary ?? '' }]
      : []),
  ]);
}

/** Keep the two kinds distinct when only one code is present. */
function describeQuality(quality: z.infer<typeof qualityOutput> | undefined): string {
  if (!quality) return '';
  const { flag, level } = quality;
  return [
    ...(flag === undefined ? [] : [`flag ${flag}`]),
    ...(level === undefined ? [] : [`level ${level}`]),
  ].join('; ');
}
