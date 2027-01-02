/**
 * @fileoverview `dwd_get_station_climate`: how unusual a value is at one station, by its rank in the whole record and by
 * DWD's normals, with the reasons to doubt a record.
 * @module mcp-server/tools/definitions/get-station-climate.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describeAbsentValues } from '@/services/climate/absent-values.js';
import { describeCoverage } from '@/services/climate/coverage.js';
import {
  ELEMENT_NAMES,
  type ElementName,
  getClimateElement,
  getWfsClimateLayer,
  meanOfExtremesNotice,
} from '@/services/climate/elements.js';
import { compareWithNormal, getNormals } from '@/services/climate/normals.js';
import {
  dayUnderWay,
  hasProvisional,
  type ProvisionalValue,
  readProvisional,
} from '@/services/climate/provisional.js';
import { isDoubtful } from '@/services/climate/quality.js';
import {
  findMissingYears,
  monthOf,
  pageOf,
  type RecordRanking,
  rankInMonth,
  rankOf,
  rankRecord,
} from '@/services/climate/ranking.js';
import {
  RANK_ORDERS,
  RANKING_LAYERS,
  type RankingLayer,
} from '@/services/climate/ranking-parts.js';
import { REFERENCE_PERIODS } from '@/services/climate/reference-periods.js';
import {
  type RecordValue,
  readValues,
  type SeriesRecord,
  sliceRecord,
} from '@/services/climate/series-record.js';
import { getStationRecord } from '@/services/climate/station-record.js';
import {
  datesOfSteps,
  INTERVAL_WORDS,
  stepsCovered,
  stepText,
  toStep,
} from '@/services/climate/time-steps.js';
import { type Deadline, startDeadline } from '@/services/dwd/deadline.js';
import { locationOrStationMissing, upstreamUnavailable } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { resolvePoint } from '@/services/places/resolve-location.js';
import {
  chooseClimateStation,
  describeChoice,
} from '@/services/stations/climate-station-choice.js';
import { isReporting, type RecordSpan } from '@/services/stations/inventory.js';
import {
  findRelocations,
  overlapNotice,
  summarizeRelocations,
} from '@/services/stations/relocations.js';
import { monthName } from '@/services/time/calendar-date.js';
import { parseDateInput } from '@/services/time/date-input.js';
import {
  renderCoverage,
  renderDoubtful,
  renderRelocations,
  renderStation,
} from '../render/climate-blocks.js';
import { fact, factList, inline, joinBlocks, renderTable } from '../render/markdown.js';
import { addNotice, listInWords, noticeTrailer, refreshNotices } from '../render/notice.js';
import { renderAttribution, renderNextOffset, renderResolved } from '../render/result-blocks.js';
import { attributionOutput, dataAttribution } from '../schemas/attribution.js';
import {
  coverageOutput,
  doubtfulCountOutput,
  doubtfulValueOutput,
  rankedQualityFields,
  relocationsOutput,
  stationOutput,
} from '../schemas/climate-output.js';
import { elementText } from '../schemas/element-input.js';
import { applyLimit, limitInput, offsetInput } from '../schemas/limit-input.js';
import { locationInput, readLocation, stationIdInput } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_get_station_climate';
const MOST_ROWS = 100;
const MOST_DOUBTFUL = 20;

/** From this control level on, DWD has checked a value a second time. */
const SECOND_CHECK_LEVEL = 7;

const TARGET_STATUSES = [
  'ranked',
  'doubtful',
  'gap',
  'not_published_yet',
  'before_record_start',
  'record_ended',
] as const;

const targetOutput = z
  .object({
    date: z.string().describe('The day, month or year asked for.'),
    status: z
      .enum(TARGET_STATUSES)
      .describe(
        'ranked; doubtful: DWD objected to the value, so it has no rank; gap: no value, though the record runs before and after it; not_published_yet; before_record_start; record_ended.',
      ),
    value: z.number().optional().describe('Its value. Only when ranked or doubtful.'),
    rank: z
      .number()
      .optional()
      .describe('Its rank. Equal values share one: 1, 2, 2, 4. Only when ranked.'),
    of: z.number().optional().describe('Number of values ranked. Only when ranked.'),
    rank_in_month: z
      .number()
      .optional()
      .describe(
        'Its rank among the values of the same calendar month in every year: a July day among all July days, a July among all Julys. Only for a ranked day or month.',
      ),
    of_in_month: z
      .number()
      .optional()
      .describe('Number of values ranked in that calendar month. Only with rank_in_month.'),
    difference_to_top: z
      .number()
      .optional()
      .describe('Its value less the one at rank 1, in the unit of the result. Only when ranked.'),
  })
  .describe('What target is in the record.');
type Target = z.infer<typeof targetOutput>;

const normalsOutput = z
  .array(
    z
      .object({
        measure: z.string().describe('What the numbers are.'),
        reference_period: z.enum(REFERENCE_PERIODS).describe('The 30 years averaged.'),
        unit: z.string().describe('Unit of months and year.'),
        months: z
          .array(z.number().describe('Normal of one month.'))
          .describe('The 12 months, January first.'),
        year: z.number().describe('Normal of the year.'),
        basis_code: z.number().describe("DWD's number for how the normals were calculated."),
        basis: z.string().describe('The meaning of basis_code.'),
      })
      .describe('The normals of one measure.'),
  )
  .describe(
    "DWD's normals that go with the element: for temperature_max summer, hot and ice days, for temperature_min frost days. Empty when it publishes none for the station and period.",
  );

export const getStationClimate = tool(NAME, {
  description:
    "Tell how unusual a value is at one DWD station: its rank in the whole record, the highest or lowest values ever published there, and DWD's normals for the reference period. Ask for a date, a month or a year, or test a value of your own. Doubtful values are listed apart and never ranked, and the years with gaps and station moves are shown, because a record holds only for the years covered. For the highest or lowest value anywhere in Germany or a state use dwd_rank_stations, for their averages dwd_get_regional_climate.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    station_id: stationIdInput,
    element: z
      .preprocess(elementText, z.enum(ELEMENT_NAMES).default('temperature_max'))
      .describe(
        'Climate element. It needs values for the period; dwd_list_reference with topic elements lists them. For how far a month or year was from normal send temperature (the mean), precipitation or sunshine.',
      ),
    period: z
      .preprocess(enumText(RANKING_LAYERS), z.enum(RANKING_LAYERS).default('day'))
      .describe(
        "Rank days, months or years. Months and years are DWD's own monthly and yearly values, such as the precipitation total or the mean of the daily maxima.",
      ),
    month: z
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe(
        'Rank only this calendar month of every year, 1 to 12. For period day or month. A target, if sent, must lie in that month.',
      ),
    target: optionalText.describe(
      'The date to rank: YYYY-MM-DD or yesterday for period day, YYYY-MM for month, YYYY for year. Without it the result is the top of the list.',
    ),
    value: z
      .number()
      .optional()
      .describe(
        'A value of your own, in the unit of the element, such as °C, mm, h or km/h. The result says which rank it would have.',
      ),
    order: z
      .preprocess(enumText(RANK_ORDERS), z.enum(RANK_ORDERS).default('highest'))
      .describe('Whether the highest or the lowest value has rank 1.'),
    reference_period: z
      .preprocess(enumText(REFERENCE_PERIODS), z.enum(REFERENCE_PERIODS).default('1991-2020'))
      .describe('The 30 years of the normals.'),
    limit: limitInput({
      cap: MOST_ROWS,
      defaultValue: 10,
      description: 'Most rows of the ranking to return.',
    }),
    offset: offsetInput(),
  }),

  output: z.object({
    resolved: resolvedOutput.optional().describe('What the place or coordinates were taken to be.'),
    station: stationOutput,
    element: z.enum(ELEMENT_NAMES).describe('Climate element.'),
    unit: z.string().describe('Unit of every value in the result, apart from the normals.'),
    meaning: z.string().describe('What one value stands for.'),
    order: z.enum(RANK_ORDERS).describe('Which value has rank 1: the highest or the lowest.'),
    ranking: z
      .array(
        z
          .object({
            rank: z.number().describe('Equal values share a rank: 1, 2, 2, 4.'),
            date: z.string().describe('Day, month or year of the value.'),
            value: z.number().describe('The value.'),
            ...rankedQualityFields,
          })
          .describe('One value in the ranking.'),
      )
      .describe('One page of the ranking, best first. Equal values are in order of date.'),
    target: targetOutput.optional().describe('What target is in the record. Only with target.'),
    value_test: z
      .object({
        value: z.number().describe('The value sent.'),
        would_rank: z.number().describe('The rank it would have.'),
        of: z.number().describe('Number of values ranked, without this one.'),
      })
      .optional()
      .describe('Where the value sent would stand. Only with value.'),
    provisional: z
      .object({
        date: z.string().describe('The day.'),
        value: z.number().describe('Highest, lowest or total value of the day so far.'),
        as_of: z.string().describe('End of the newest 10 minutes in it, ISO 8601 in UTC.'),
        day_complete: z
          .boolean()
          .describe('False while the day still runs or some of its 10-minute values are missing.'),
        would_rank: z.number().describe('The rank it would have.'),
        of: z.number().describe('Number of values ranked, without this one.'),
      })
      .optional()
      .describe(
        'A day DWD has not published yet, from unchecked 10-minute values: today, or target. A day runs from 00:00 UTC, for precipitation from 06:00 UTC. Only for daily temperature_max, temperature_min, wind_gust_max and precipitation.',
      ),
    coverage: coverageOutput
      .extend({
        years_without_data: z
          .array(z.number().describe('Year.'))
          .describe('Years between first and last without any value, in month when that was sent.'),
        years_incomplete_count: z
          .number()
          .describe(
            'Number of years between first and last with some values missing, in month when that was sent.',
          ),
      })
      .describe('How complete the whole record is, doubtful values included.'),
    doubtful: z
      .array(doubtfulValueOutput)
      .describe('Values DWD objected to that would otherwise rank on this page, best first.'),
    doubtful_count: doubtfulCountOutput,
    relocations: relocationsOutput.describe(
      'Locations of the station over the whole record, empty when it did not move.',
    ),
    normals: normalsOutput,
    anomaly: z
      .object({
        difference: z.number().describe('The value of target less the normal.'),
        unit: z.string().describe('Unit of the difference.'),
        percent_of_normal: z
          .number()
          .optional()
          .describe('Share of the normal amount: 37 means 37 % of it. Only for totals.'),
        against: z.string().describe('The normal it was compared with.'),
      })
      .optional()
      .describe(
        'How target differs from its normal. Only for a ranked month or year of the elements temperature, precipitation and sunshine.',
      ),
    next_offset: z.number().optional().describe('Offset of the next page, while there is one.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z.number().optional().describe('Values ranked, on all pages.'),
    truncated: z.boolean().optional().describe('True when the ranking has more rows than shown.'),
    shown: z.number().optional().describe('Rows on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'element_not_measured',
      code: JsonRpcErrorCode.NotFound,
      when: 'The station asked for never measured the element.',
      recovery:
        'Use the station named in the message, or call dwd_find_stations with this element and place.',
    },
    {
      reason: 'target_period_mismatch',
      code: JsonRpcErrorCode.ValidationError,
      when: 'target is a month while period is day, and the like.',
      recovery: 'Match target to period: YYYY-MM-DD for day, YYYY-MM for month, YYYY for year.',
    },
    {
      reason: 'month_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'month was sent with period year, or target lies in another month.',
      recovery: 'Leave out month, or use period day or month with a target in that month.',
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
      when: 'DWD has no values of the element for the period.',
      recovery:
        'Choose a listed period and match target to it. If none is listed, use dwd_get_observations.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'target does not exist or cannot be read.',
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
    const { element, month, offset, order, period, reference_period, station_id, value } = input;
    const limit = applyLimit({ cap: MOST_ROWS, requested: input.limit, tool: NAME }, ctx);
    const { meaning } = getWfsClimateLayer(element, period, {
      intervals: RANKING_LAYERS,
      field: 'period',
    });

    const date =
      input.target === undefined
        ? undefined
        : parseDateInput(input.target, { field: 'target', now });
    if (date && date.precision !== period) {
      const kind = date.precision === 'instant' ? 'time' : date.precision;
      throw ctx.fail(
        'target_period_mismatch',
        `target "${input.target}" is a ${kind}, but period is ${period}.`,
      );
    }
    const targetStep = date && stepsCovered(date, period).from;
    if (month !== undefined) {
      if (period === 'year') {
        throw ctx.fail('month_conflict', 'month was sent with period year.');
      }
      if (targetStep !== undefined && monthOf(targetStep, period) !== month) {
        throw ctx.fail(
          'month_conflict',
          `target ${stepText(targetStep, period)} is not in ${monthName(month)}, the only month ranked.`,
        );
      }
    }
    const location = readLocation(input);
    if (!location && station_id === undefined) throw locationOrStationMissing();

    const place = location && (await resolvePoint(location, deadline));
    const chosen = await chooseClimateStation(
      {
        allowEndedOwn: true,
        elements: [element],
        interval: period,
        place,
        stationId: station_id,
        target:
          targetStep === undefined
            ? undefined
            : datesOfSteps({ from: targetStep, to: targetStep }, period).first,
      },
      deadline,
    );
    const { station } = chosen.choice;
    const inventory = chosen.inventories.get(element);
    const listed = inventory?.get(station.id);
    if (inventory && !listed) {
      const other = chosen.choice.alternatives[0]?.station;
      const span = other && inventory.get(other.id);
      const instead =
        other && span
          ? `${other.name} (${other.id}) has them from ${span.first} to ${span.last}.`
          : 'No station within 100 km still reports them.';
      throw ctx.fail(
        'element_not_measured',
        `${station.name} (${station.id}) has no ${INTERVAL_WORDS[period]} values of ${element}. ${instead}`,
        { element, station_id: station.id, ...(other && { nearest_station_id: other.id }) },
      );
    }

    const reading = getStationRecord(
      { element, interval: period, stationId: station.id },
      deadline,
    );
    const [record, { block: stationBlock, notices: lost }, normals, unpublished] =
      await Promise.all([
        reading,
        describeChoice(chosen, element, deadline),
        ifReadable(
          getNormals(
            { element, referencePeriod: reference_period, stationId: station.id },
            deadline,
          ),
        ),
        readUnpublishedDay(
          // Without the inventory, the record itself tells which day is its last.
          async () => listed ?? spanOf(await reading),
          { element, month, now, period, stationId: station.id, targetStep },
          deadline,
        ),
      ]);

    const series = { element, interval: period, now, record, span: listed ?? spanOf(record) };
    const { coverage } = describeCoverage({
      ...series,
      period: { from: Number.NEGATIVE_INFINITY, to: Number.POSITIVE_INFINITY },
    });
    if (!coverage) {
      throw upstreamUnavailable(
        `DWD has no values of ${element} at ${station.name}, and its inventory, which tells the reason, could not be read.`,
      );
    }
    const life = { from: toStep(coverage.first, period), to: toStep(coverage.last, period) };
    const years = findMissingYears(record, life, month);

    const ranking = rankRecord(record, { month, order });
    const of = ranking.ranked.length;
    const page = pageOf(ranking, { limit: limit.value, offset });
    const found =
      targetStep === undefined ? undefined : findTarget(targetStep, { month, ranking, series });
    // The inventory can be older than the record, which may have the target by now.
    const isUnpublished = !found || found.target.status === 'not_published_yet';
    const provisional = isUnpublished ? unpublished?.value : undefined;
    const anomaly =
      found?.target.status === 'ranked' && found.target.value !== undefined && period !== 'day'
        ? compareWithNormal(
            {
              element,
              month: period === 'month' ? monthOf(found.step, period) : undefined,
              value: found.target.value,
            },
            normals ?? [],
          )
        : undefined;

    const recordDates = datesOfSteps(life, period);
    const relocations = findRelocations(station, recordDates);
    const { overlaps } = summarizeRelocations(relocations, recordDates);
    addNotice(ctx, [
      ...refreshNotices(deadline),
      overlapNotice(overlaps, station.name),
      ...(place?.notices ?? []),
      limit.notice?.(page.rows.length),
      offset > 0 && offset >= of
        ? `offset ${offset} is past the end: the ranking has ${of} rows.`
        : undefined,
      page.rows.length > 0
        ? `Ranks cover the ${month === undefined ? '' : `${monthName(month)} `}values DWD published for ${station.name} from ${coverage.first} to ${coverage.last}${years.withoutData.length > 0 ? `, without ${listYears(years.withoutData)}` : ''}.`
        : undefined,
      of === 0 ? `${station.name} has no value to rank for this request.` : undefined,
      // The notice on a provisional value says more than the one on the missing day.
      ...(provisional ? [provisionalNotice(provisional)] : (found?.notices ?? [])),
      isUnpublished && unpublished && !unpublished.value
        ? `The 10-minute values of ${unpublished.date} could not be read from DWD, so there is no provisional value.`
        : undefined,
      element === 'precipitation' && period === 'day' && order === 'lowest'
        ? 'Most days have 0 mm, so a lowest ranking says little.'
        : undefined,
      isUnchecked(valueAt(record, life.to)) && isReporting(coverage, period, now)
        ? 'The newest values are not fully checked yet.'
        : undefined,
      meanOfExtremesNotice(element, period),
      normals?.length === 0
        ? `DWD publishes no ${element} normals for this station and period.`
        : undefined,
      normals
        ? undefined
        : "DWD's normals could not be read, so normals is empty and there is no anomaly.",
      ...lost,
      ...describeAbsentValues({
        elements: [element],
        first: '0000-01-01',
        interval: period,
        last: now.toISOString().slice(0, 10),
        month,
        order,
        place,
        stationId: station.id,
      }),
    ]);
    ctx.enrich.total(of);
    if (page.hasMore) {
      ctx.enrich({ truncated: true, shown: page.rows.length, cap: limit.value });
    }

    const usesBoundaries = place !== undefined || stationBlock.state !== undefined;
    return {
      ...(place && { resolved: place.resolved }),
      station: stationBlock,
      element,
      unit: getClimateElement(element).unit,
      meaning,
      order,
      ranking: page.rows.map((row) => ({ rank: row.rank, ...toRow(row, period) })),
      ...(found && { target: found.target }),
      ...(value !== undefined && {
        value_test: { value, would_rank: rankOf(ranking, value), of },
      }),
      ...(provisional && {
        provisional: {
          date: provisional.date,
          value: provisional.value,
          as_of: provisional.asOf,
          day_complete: provisional.isDayOver && provisional.missing === 0,
          would_rank: rankOf(ranking, provisional.value),
          of,
        },
      }),
      coverage: {
        ...coverage,
        years_without_data: [...years.withoutData],
        years_incomplete_count: years.incompleteCount,
      },
      doubtful: page.doubtful
        .slice(0, MOST_DOUBTFUL)
        .map((row) => ({ ...toRow(row, period), quality_flag: row.flag })),
      doubtful_count: page.doubtful.length,
      relocations,
      normals: normals ?? [],
      ...(anomaly && { anomaly }),
      ...(page.hasMore && { next_offset: offset + page.rows.length }),
      attribution: dataAttribution({ place, usesBoundaries }),
    };
  },

  format(result) {
    const { anomaly, coverage, provisional, ranking, target, unit, value_test } = result;
    const text = joinBlocks([
      '## Climate at a station',
      factList([
        fact('Element', result.element),
        fact('Unit', unit),
        fact('Meaning', result.meaning),
        fact('Rank 1', `${result.order} value`),
      ]),
      result.resolved && renderResolved(result.resolved),
      renderStation(result.station),
      target &&
        joinBlocks([
          `### Target ${inline(target.date)}`,
          factList([
            fact('Status', target.status),
            fact('Value', target.value, unit),
            fact('Rank', target.rank),
            fact('Values ranked', target.of),
            target.rank_in_month === undefined
              ? undefined
              : fact('Rank in its calendar month', target.rank_in_month),
            target.of_in_month === undefined
              ? undefined
              : fact('Values ranked in that calendar month', target.of_in_month),
            fact('Difference to rank 1', target.difference_to_top, unit),
          ]),
        ]),
      value_test &&
        joinBlocks([
          '### Value sent',
          factList([
            fact('Value', value_test.value, unit),
            fact('Would rank', value_test.would_rank),
            fact('Values ranked', value_test.of),
          ]),
        ]),
      provisional &&
        joinBlocks([
          `### Provisional value of ${inline(provisional.date)}`,
          factList([
            fact('Value', provisional.value, unit),
            fact('As of', provisional.as_of),
            fact('Day complete', provisional.day_complete),
            fact('Would rank', provisional.would_rank),
            fact('Values ranked', provisional.of),
          ]),
        ]),
      '### Ranking',
      ranking.length === 0
        ? 'No value on this page.'
        : renderTable(ranking, [
            { heading: 'Rank', show: ({ rank }) => rank },
            { heading: 'Date', show: ({ date }) => date },
            { heading: `Value (${unit})`, show: ({ value }) => value },
            { heading: 'Quality flag', show: ({ quality_flag }) => quality_flag },
            { heading: 'Quality level', show: ({ quality_level }) => quality_level },
          ]),
      renderNextOffset(result.next_offset),
      renderDoubtful(result.doubtful, { count: result.doubtful_count, unit }),
      renderCoverage(coverage, {
        facts: [
          fact('Years without data', listYears(coverage.years_without_data) || 'none'),
          fact('Incomplete years', coverage.years_incomplete_count),
        ],
        title: 'Coverage of the whole record',
      }),
      renderRelocations(result.relocations),
      anomaly &&
        joinBlocks([
          '### Difference from normal',
          factList([
            fact('Difference', anomaly.difference, anomaly.unit),
            anomaly.percent_of_normal === undefined
              ? undefined
              : fact('Percent of normal', anomaly.percent_of_normal),
            fact('Against', anomaly.against),
          ]),
        ]),
      '### Normals',
      result.normals.length === 0 ? 'None.' : renderNormals(result.normals),
      renderAttribution(result.attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/**
 * Reads the 10-minute values that stand in for a daily value: those of the target when DWD has not published it, or of
 * today without one.
 * @param findSpan first and last date of the record, asked for only when the answer depends on it
 * @returns `undefined` for a day that has not begun, for a published one, for one outside the month ranked, and for one
 * without values. `value` is absent when DWD could not be read.
 */
async function readUnpublishedDay(
  findSpan: () => Promise<RecordSpan | undefined>,
  {
    element,
    month,
    now,
    period,
    stationId,
    targetStep,
  }: {
    element: ElementName;
    month: number | undefined;
    now: Date;
    period: RankingLayer;
    stationId: string;
    targetStep: number | undefined;
  },
  deadline: Deadline,
): Promise<{ date: string; value?: ProvisionalValue } | undefined> {
  if (period !== 'day' || !hasProvisional(element)) return;
  const today = dayUnderWay(element, now);
  const day = targetStep ?? today;
  if (day > today || (month !== undefined && monthOf(day, 'day') !== month)) return;
  const span = await findSpan();
  if (!span || day <= toStep(span.last, 'day') || !isReporting(span, period, now)) return;

  const date = stepText(day, 'day');
  const value = await ifReadable(readProvisional({ date, element, now, stationId }, deadline));
  return value === 'no_values' ? undefined : { date, ...(value && { value }) };
}

function toRow({ flag, level, step, value }: RecordValue, period: RankingLayer) {
  return {
    date: stepText(step, period),
    value,
    ...(flag !== undefined && { quality_flag: flag }),
    ...(level !== undefined && { quality_level: level }),
  };
}

function provisionalNotice(value: ProvisionalValue): string {
  const { asOf, date, isDayOver, missing, newestUnreadable } = value;
  const lack = [
    isDayOver ? undefined : 'the day is not over',
    missing > 0 ? `values missing${isDayOver ? '' : ' so far'}: ${missing}` : undefined,
  ].filter((part) => part !== undefined);
  const cut = newestUnreadable
    ? ` The file with the last hours could not be read from DWD, so it ends at ${asOf}.`
    : '';
  return `The value for ${date} comes from unchecked 10-minute data${lack.length > 0 ? ` (${lack.join('; ')})` : ''}; DWD publishes the daily value the next morning.${cut}`;
}

/** First and last value of a record, for when the inventory cannot be read. */
function spanOf({ interval, steps }: SeriesRecord): RecordSpan | undefined {
  const first = steps.at(0);
  const last = steps.at(-1);
  if (first === undefined || last === undefined) return;
  return { first: stepText(first, interval), last: stepText(last, interval) };
}

function valueAt(record: SeriesRecord, step: number): RecordValue | undefined {
  const [value] = readValues(sliceRecord(record, { from: step, to: step }));
  return value;
}

/** Whether DWD has yet to check a value a second time. A value without a level does not say. */
function isUnchecked(value: RecordValue | undefined): boolean {
  return value?.level !== undefined && value.level < SECOND_CHECK_LEVEL;
}

/** Ranks the target, or finds out why it has no rank. */
function findTarget(
  step: number,
  {
    month,
    ranking,
    series,
  }: {
    month: number | undefined;
    ranking: RecordRanking;
    series: Omit<Parameters<typeof describeCoverage>[0], 'period'>;
  },
): { notices: readonly string[]; step: number; target: Target } {
  const { interval, record } = series;
  const date = stepText(step, interval);
  const found = valueAt(record, step);
  if (!found) {
    const { notices, status } = describeCoverage({ ...series, period: { from: step, to: step } });
    if (status === 'complete' || status === 'has_gaps' || status === 'not_measured') {
      throw new Error(`${date} has no value, and yet its status is ${status}.`);
    }
    return { notices, step, target: { date, status } };
  }

  const { flag, value } = found;
  if (isDoubtful(flag)) {
    return {
      notices: [`DWD objected to the value of ${date} (quality flag ${flag}), so it has no rank.`],
      step,
      target: { date, status: 'doubtful', value },
    };
  }
  const { order, ranked } = ranking;
  const rank = rankOf(ranking, value);
  const top = ranked[0]?.value ?? value;
  const isWithinYear = interval !== 'year';
  /** Without it, a month would only be ranked among those of all seasons. */
  const inMonth =
    isWithinYear && month === undefined
      ? rankInMonth(record, { month: monthOf(step, interval), order, value })
      : { of: ranked.length, rank };
  return {
    notices: [],
    step,
    target: {
      date,
      status: 'ranked',
      value,
      rank,
      of: ranked.length,
      ...(isWithinYear && { rank_in_month: inMonth.rank, of_in_month: inMonth.of }),
      difference_to_top: Number((value - top).toFixed(2)),
    },
  };
}

/** `1914, 1922 to 1948 and 1960`, and nothing for no years. */
function listYears(years: readonly number[]): string {
  const runs: { from: number; to: number }[] = [];
  for (const year of years) {
    const run = runs.at(-1);
    if (run && run.to === year - 1) run.to = year;
    else runs.push({ from: year, to: year });
  }
  return listInWords(runs.map(({ from, to }) => (from === to ? String(from) : `${from} to ${to}`)));
}

const SHORT_MONTHS = Array.from({ length: 12 }, (_, index) => monthName(index + 1).slice(0, 3));

function renderNormals(normals: z.infer<typeof normalsOutput>): string {
  return renderTable(normals, [
    { heading: 'Measure', show: ({ measure }) => measure },
    { heading: 'Period', show: ({ reference_period }) => reference_period },
    { heading: 'Unit', show: ({ unit }) => unit },
    ...SHORT_MONTHS.map((heading, index) => ({
      heading,
      show: ({ months }: (typeof normals)[number]) => months[index],
    })),
    { heading: 'Year', show: ({ year }) => year },
    { heading: 'Basis code', show: ({ basis_code }) => basis_code },
    { heading: 'Basis', show: ({ basis }) => basis },
  ]);
}
