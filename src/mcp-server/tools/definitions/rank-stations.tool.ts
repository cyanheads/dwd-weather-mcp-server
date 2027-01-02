/**
 * @fileoverview `dwd_rank_stations`: the highest or lowest values across all stations of Germany or one state, on a
 * date, over a range of days or in the whole record.
 * @module mcp-server/tools/definitions/rank-stations.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  type ClimateLayer,
  convertValue,
  type ElementName,
  getClimateElement,
  getWfsClimateLayer,
  meanOfExtremesNotice,
  wfsChoices,
} from '@/services/climate/elements.js';
import { findMissingRecords } from '@/services/climate/missing-records.js';
import {
  hasRecordRanking,
  type NationalRanking,
  type RankingPeriod,
  type RankingRequest,
  rankNationally,
  rankProvisional,
  spanOfAll,
} from '@/services/climate/national-ranking.js';
import { dayUnderWay, hasProvisional } from '@/services/climate/provisional.js';
import { TEN_MINUTE_FLAGS_NOTICE } from '@/services/climate/quality.js';
import {
  RANK_ORDERS,
  RANKING_LAYERS,
  type RankingLayer,
  type StationValue,
} from '@/services/climate/ranking-parts.js';
import { dateToStep } from '@/services/climate/time-steps.js';
import { findRankingWithdrawals } from '@/services/climate/withdrawals.js';
import { startDeadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import type { GermanState } from '@/services/places/regions.js';
import { getInventory } from '@/services/stations/inventory.js';
import { getStateLookup, STATE_UNREAD } from '@/services/stations/state-outlines.js';
import { getClimateStations } from '@/services/stations/station-index.js';
import { describeUnplaced } from '@/services/stations/unplaced-stations.js';
import { berlinDate, toBerlinIso } from '@/services/time/berlin-time.js';
import { addDays, daysBetween } from '@/services/time/calendar-date.js';
import { datesCovered, parseDateInput, parseDateRange } from '@/services/time/date-input.js';
import { renderDoubtful } from '../render/climate-blocks.js';
import { type Column, fact, factList, joinBlocks, renderTable } from '../render/markdown.js';
import { addNotice, noticeTrailer, refreshNotices } from '../render/notice.js';
import { renderAttribution, renderNextOffset } from '../render/result-blocks.js';
import { attributionOutput, dataAttribution } from '../schemas/attribution.js';
import {
  doubtfulCountOutput,
  doubtfulValueOutput,
  rankedQualityFields,
} from '../schemas/climate-output.js';
import { elementInput } from '../schemas/element-input.js';
import { applyLimit, limitInput, offsetInput } from '../schemas/limit-input.js';
import { readState } from '../schemas/state-input.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_rank_stations';
const MOST_ROWS = 100;
const MOST_DAYS = 366;
const MOST_DOUBTFUL = 20;
const DATE_INPUT = { intervals: RANKING_LAYERS, field: 'date' } as const;

/** A period that ends within this many days of today may reach past the newest values. */
const DAYS_UNTIL_PUBLISHED = 3;

const DATE_LENGTHS: Record<RankingLayer, number> = { day: 10, month: 7, year: 4 };

const rankedStation = z
  .object({
    id: z.string().describe('Station id with its prefix, such as cdc:1443.'),
    name: z.string().describe('Station name as DWD writes it.'),
    state: z
      .string()
      .optional()
      .describe(
        'Federal state, in German. Absent for stations at sea or abroad, and for the few that DWD gives no location for.',
      ),
    elevation_m: z
      .number()
      .optional()
      .describe('Height of its present site above sea level in metres.'),
  })
  .describe('The station the value was measured at.');
type RankedStation = z.infer<typeof rankedStation>;

const doubtfulRow = doubtfulValueOutput
  .extend({ station: rankedStation })
  .describe('A value left out of the ranking because DWD objected to it.');

const STATION_COLUMNS: readonly Column<{ station: RankedStation }>[] = [
  { heading: 'Station', show: ({ station }) => station.name },
  { heading: 'Id', show: ({ station }) => station.id },
  { heading: 'State', show: ({ station }) => station.state },
  { heading: 'Elevation (m)', show: ({ station }) => station.elevation_m },
];

export const rankStations = tool(NAME, {
  description:
    'List the highest or lowest values across all DWD stations in Germany or one state: the hottest, coldest, wettest or windiest place on a day, in a month or year, over a period of up to 366 days, or in the whole record, also for one calendar month such as every January. Unpublished recent days such as today rank provisionally from 10-minute values for temperature_max, temperature_min, wind_gust_max and precipitation. Each station appears once, with its best value, unless repeat_stations is set. Use it for where questions; for how unusual a value is at one station use dwd_get_station_climate.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    element: elementInput,
    date: optionalText.describe(
      'One day, month or year: YYYY-MM-DD, YYYY-MM or YYYY (or today/yesterday). An explicit unpublished day ranks provisionally from unchecked 10-minute values for temperature_max, temperature_min, wind_gust_max and precipitation. A month or year ranks its monthly or yearly values, so precipitation is the total and temperature_max the mean of the daily maxima. Default: the latest day with values.',
    ),
    start: optionalText.describe(
      `First day of a period of up to ${MOST_DAYS} days, ranked by daily values: YYYY-MM-DD, or a month or year for its first day. Needs end.`,
    ),
    end: optionalText.describe(
      'Last day of the period: YYYY-MM-DD, or a month or year for its last day. Needs start.',
    ),
    all_time: z
      .boolean()
      .default(false)
      .describe(
        'Rank the daily values of the whole record. For temperature, temperature_max and temperature_min, and for the highest precipitation, wind_gust_max and snow_depth. Can take up to 50 seconds the first time.',
      ),
    month: z
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe('Only with all_time: rank only this calendar month of every year, 1 to 12.'),
    state: optionalText.describe(
      'Only stations in this federal state: a name or code, such as Bayern, Bavaria or BY.',
    ),
    order: z
      .preprocess(enumText(RANK_ORDERS), z.enum(RANK_ORDERS).default('highest'))
      .describe('Whether the highest or the lowest values come first.'),
    repeat_stations: z
      .boolean()
      .default(false)
      .describe(
        'False: one row per station, with its best value. True: one row per station and date, so that one mountain can fill the list.',
      ),
    limit: limitInput({
      cap: MOST_ROWS,
      defaultValue: 10,
      description: 'Most rows to return.',
    }),
    offset: offsetInput(),
  }),

  output: z.object({
    period: z
      .object({
        start: z
          .string()
          .optional()
          .describe(
            'First day, month or year ranked. With all_time the first day any station has a value for, absent when that could not be read.',
          ),
        end: z
          .string()
          .optional()
          .describe(
            'Last day, month or year ranked. With all_time the last day any station has a value for, absent when that could not be read.',
          ),
        interval: z
          .enum(RANKING_LAYERS)
          .describe('Whether daily, monthly or yearly values are ranked.'),
        month: z
          .number()
          .optional()
          .describe('The only calendar month ranked, 1 to 12. Absent when all are.'),
      })
      .describe('What was ranked.'),
    element: z.string().describe('Climate element.'),
    unit: z.string().describe('Unit of every value in the result.'),
    meaning: z.string().describe('What one value stands for.'),
    order: z.enum(RANK_ORDERS).describe('Which value has rank 1: the highest or the lowest.'),
    ranking: z
      .array(
        z
          .object({
            rank: z.number().describe('Equal values share a rank: 1, 2, 2, 4.'),
            station: rankedStation,
            date: z.string().describe('Day, month or year of the value.'),
            value: z.number().describe('The value.'),
            missing: z
              .number()
              .int()
              .positive()
              .optional()
              .describe(
                'Number of 10-minute values missing for this station relative to provisional.as_of (or 144 once the day is over). Only on provisional rankings when positive.',
              ),
            ...rankedQualityFields,
          })
          .describe('One value in the ranking.'),
      )
      .describe('Best first. When it is empty, notice says why.'),
    provisional: z
      .object({
        as_of: z
          .string()
          .describe(
            'End of the newest 10-minute value included across active reporting stations, ISO 8601 in UTC.',
          ),
        is_day_over: z
          .boolean()
          .describe(
            'True once the last 10-minute step of the climate day has ended (23:50 UTC, or 05:50 UTC the next day for precipitation).',
          ),
      })
      .optional()
      .describe(
        'Present when an unpublished day is ranked from unchecked 10-minute values. Absent for published rankings.',
      ),
    stations_reporting: z
      .number()
      .optional()
      .describe('Stations with a value on the date. Only for a single day, month or year.'),
    doubtful: z
      .array(doubtfulRow)
      .describe('Values DWD objected to that would otherwise rank on this page, best first.'),
    doubtful_count: doubtfulCountOutput,
    computed_at: z
      .string()
      .describe(
        'When the oldest part of the list was read from DWD. Values published later are not in it.',
      ),
    complete_down_to: z
      .number()
      .optional()
      .describe(
        'Every published value better than this one is in the list, and so is every equal one unless notice says otherwise. DWD may have more values beyond it. Absent when all values were read.',
      ),
    next_offset: z.number().optional().describe('Offset of the next page, while there is one.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z
      .number()
      .optional()
      .describe('Rows on all pages, as far down as complete_down_to when that is given.'),
    truncated: z.boolean().optional().describe('True when the list has more rows than are shown.'),
    shown: z.number().optional().describe('Rows on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'period_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'More than one kind of period was sent, start or end alone, or month without all_time.',
      recovery:
        'Send one of date, start with end, or all_time. Add month only to all_time; for one month of one year send date as YYYY-MM.',
    },
    {
      reason: 'period_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start and end are more than 366 days apart.',
      recovery: 'Ask for at most 366 days, or set all_time to true for the whole record.',
    },
    {
      reason: 'all_time_not_available',
      code: JsonRpcErrorCode.ValidationError,
      when: 'all_time was sent with an element or order that has no such ranking.',
      recovery:
        'All-time rankings exist for temperature, temperature_max and temperature_min in both orders, and for the highest precipitation, wind_gust_max and snow_depth. For others use start and end, or dwd_get_station_climate for one station.',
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
      when: 'There is no ranking of the element at the requested date precision.',
      recovery: 'Send date at a listed precision. If none is listed, use dwd_get_observations.',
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
    const { all_time, element, month, offset, order } = input;
    const limit = applyLimit({ cap: MOST_ROWS, requested: input.limit, tool: NAME }, ctx);
    const state = input.state === undefined ? undefined : readState(input.state);

    const hasStart = input.start !== undefined;
    const hasEnd = input.end !== undefined;
    if ([input.date !== undefined, hasStart || hasEnd, all_time].filter(Boolean).length > 1) {
      throw ctx.fail(
        'period_conflict',
        'More than one of date, start with end, and all_time was sent.',
      );
    }
    if (hasStart !== hasEnd) {
      throw ctx.fail(
        'period_conflict',
        hasStart ? 'start was sent without end.' : 'end was sent without start.',
      );
    }
    if (month !== undefined && !all_time) {
      throw ctx.fail('period_conflict', 'month was sent without all_time.');
    }
    const climate = getClimateElement(element);
    if (all_time && !hasRecordRanking(element, order)) {
      throw ctx.fail(
        'all_time_not_available',
        `There is no ranking of the ${order} ${element} in the whole record.`,
        {
          element,
          order,
          ...(!climate.layers.day?.property && {
            recovery: { hint: wfsChoices(climate, DATE_INPUT).hint },
          }),
        },
      );
    }

    const date =
      input.date === undefined ? undefined : parseDateInput(input.date, { field: 'date', now });
    const range = readRange(input, now);
    const layer: RankingLayer =
      date?.precision === 'month' || date?.precision === 'year' ? date.precision : 'day';
    const { unit } = climate;
    const series = getWfsClimateLayer(element, layer, DATE_INPUT);

    let period: RankingPeriod;
    if (all_time) {
      period = { kind: 'all_time', ...(month !== undefined && { month }) };
    } else if (range) {
      const days = daysBetween(range.from, range.to) + 1;
      if (days > MOST_DAYS) {
        throw ctx.fail('period_too_long', `${range.from} to ${range.to} is ${days} days.`, {
          days,
        });
      }
      period = { ...range, kind: 'range' };
    } else if (date) {
      const { first, last } = datesCovered(date);
      period = { from: first, kind: 'date', layer, to: last };
    } else {
      const latest = spanOfAll((await getInventory(element, layer, deadline)).values())?.last;
      if (!latest) throw upstreamChanged(`the inventory has no dates for ${element}.`);
      period = { from: latest, kind: 'date', layer, to: latest };
    }

    const readInventory = () => ifReadable(getInventory(element, layer, deadline));
    const needsSpan =
      period.kind === 'all_time' || period.to >= addDays(berlinDate(now), -DAYS_UNTIL_PUBLISHED);

    const provisionalCandidate =
      date !== undefined &&
      period.kind === 'date' &&
      layer === 'day' &&
      needsSpan &&
      hasProvisional(element)
        ? { date: period.from, element }
        : undefined;

    let inventoryChecked = false;
    let preInventory: Awaited<ReturnType<typeof readInventory>>;
    if (provisionalCandidate) {
      preInventory = await readInventory();
      inventoryChecked = true;
    }
    const preLatest = preInventory && spanOfAll(preInventory.values())?.last;
    const provisionalTarget =
      provisionalCandidate &&
      preInventory &&
      preLatest !== undefined &&
      provisionalCandidate.date > preLatest
        ? { ...provisionalCandidate, inventory: preInventory }
        : undefined;
    const isUnstartedDay =
      provisionalTarget !== undefined &&
      dateToStep(provisionalTarget.date, 'day') > dayUnderWay(provisionalTarget.element, now);

    let ranking: NationalRanking;
    let stations: Awaited<ReturnType<typeof getClimateStations>> | undefined;
    let stateOf: Awaited<ReturnType<typeof getStateLookup>> | undefined;
    let knownInventory = preInventory;
    let metadataSkipped = false;

    if (isUnstartedDay) {
      ranking = {
        computedAt: now,
        doubtful: [],
        hasMore: false,
        page: [],
        stationsReporting: 0,
        total: 0,
      };
      metadataSkipped = true;
    } else if (provisionalTarget) {
      // Required provisional SharedLoad goes first so optional metadata cannot claim both host slots.
      [ranking, stations, stateOf] = await Promise.all([
        rankProvisional(
          {
            date: provisionalTarget.date,
            element: provisionalTarget.element,
            inventory: provisionalTarget.inventory,
            limit: limit.value,
            now,
            offset,
            order,
            repeatStations: input.repeat_stations,
            state,
          },
          deadline,
        ),
        ifReadable(getClimateStations(deadline)),
        ifReadable(getStateLookup(deadline)),
      ]);
    } else {
      let loadedInventory: Awaited<ReturnType<typeof readInventory>>;
      [ranking, stations, stateOf, loadedInventory] = await Promise.all([
        rankNationally(
          {
            element,
            limit: limit.value,
            offset,
            order,
            period,
            repeatStations: input.repeat_stations,
            state,
          },
          deadline,
        ),
        ifReadable(getClimateStations(deadline)),
        ifReadable(getStateLookup(deadline)),
        needsSpan && !inventoryChecked ? readInventory() : undefined,
      ]);
      if (needsSpan && !inventoryChecked) {
        knownInventory = loadedInventory;
        inventoryChecked = true;
      }
    }
    const { end, hasMore, page } = ranking;
    const inventory =
      knownInventory ??
      (!inventoryChecked && page.length === 0 ? await readInventory() : undefined);

    const stateOfStation = (id: string): GermanState | undefined => {
      const station = stations?.get(id);
      return station && stateOf?.(station);
    };
    const toStation = ({ stationId, stationName }: StationValue): RankedStation => {
      const elevation = stations?.get(stationId)?.elevationM;
      const itsState = stateOfStation(stationId)?.name;
      return {
        id: stationId,
        name: stationName,
        ...(itsState !== undefined && { state: itsState }),
        ...(elevation !== undefined && { elevation_m: elevation }),
      };
    };
    const toRow = (row: StationValue) => ({
      station: toStation(row),
      date: row.date,
      value: convertValue(row.value, series),
      ...(row.level !== undefined && { quality_level: row.level }),
    });
    const rows = page.map((row) => ({
      rank: row.rank,
      ...toRow(row),
      ...(row.missing !== undefined && { missing: row.missing }),
      ...(row.flag !== undefined && { quality_flag: row.flag }),
    }));
    const doubtful = ranking.doubtful
      .slice(0, MOST_DOUBTFUL)
      .map((row) => ({ ...toRow(row), quality_flag: row.flag }));

    const latest = inventory && spanOfAll(inventory.values())?.last;
    const span =
      period.kind === 'all_time'
        ? inventory &&
          spanOfAll(
            [...inventory].flatMap(([id, series]) =>
              state && stateOfStation(id) !== state ? [] : [series],
            ),
          )
        : {
            first: period.from.slice(0, DATE_LENGTHS[layer]),
            last: period.to.slice(0, DATE_LENGTHS[layer]),
          };
    const isUnpublished =
      period.kind !== 'all_time' &&
      latest !== undefined &&
      span !== undefined &&
      span.last > latest;
    const provisional = ranking.provisional;
    addNotice(ctx, [
      ...refreshNotices(deadline),
      limit.notice?.(rows.length),
      ...publicationNotices({
        element,
        isProvisionalDay: provisionalTarget !== undefined,
        isUnpublished,
        isUnstartedDay,
        latest,
        layer,
        provisional,
        spanLast: span?.last,
      }),
      page.length === 0 && offset === 0 && !end && (!isUnpublished || provisional !== undefined)
        ? 'No station has a value to rank for this request.'
        : undefined,
      ...listNotices(ranking, { offset, order, repeats: input.repeat_stations, series, unit }),
      describeUnplaced(ranking.unplaced ?? []),
      rows.length > 0 && stations && (element === 'wind_gust_max' || element === 'temperature_min')
        ? 'Mountain stations are included; elevation_m shows them.'
        : undefined,
      meanOfExtremesNotice(element, layer),
      metadataSkipped || stations
        ? undefined
        : "state and elevation_m are missing, because DWD's list of stations could not be read.",
      !metadataSkipped && stations && !stateOf ? STATE_UNREAD : undefined,
      span
        ? undefined
        : "The start and end of the record are missing, because DWD's inventory could not be read.",
      // Last, because the text ends in a link.
      ...[
        ...(order === 'highest' ? findWithdrawals(element, period) : []),
        ...(layer === 'day' ? findMissingRecords(element, order) : []).filter(({ valueDate }) =>
          coversDate(period, valueDate),
        ),
      ]
        .filter(({ stationId }) => !state || stateOfStation(stationId) === state)
        .map(({ notice }) => notice),
    ]);
    if (ranking.total !== undefined) ctx.enrich.total(ranking.total);
    if (hasMore) ctx.enrich({ truncated: true, shown: rows.length, cap: limit.value });

    const usesBoundaries =
      state !== undefined ||
      [...rows, ...doubtful].some(({ station }) => station.state !== undefined);
    return {
      period: {
        ...(span && { start: span.first, end: span.last }),
        interval: layer,
        ...(month !== undefined && { month }),
      },
      element,
      unit,
      meaning: series.meaning,
      order,
      ranking: rows,
      ...(provisional && {
        provisional: { as_of: provisional.asOf, is_day_over: provisional.isDayOver },
      }),
      ...(ranking.stationsReporting !== undefined && {
        stations_reporting: ranking.stationsReporting,
      }),
      doubtful,
      doubtful_count: ranking.doubtful.length,
      computed_at: toBerlinIso(ranking.computedAt),
      ...(end && { complete_down_to: convertValue(end.value, series) }),
      ...(hasMore && { next_offset: offset + rows.length }),
      attribution: dataAttribution({ usesBoundaries }),
    };
  },

  format(result) {
    const { complete_down_to, doubtful, period, provisional, ranking, stations_reporting, unit } =
      result;
    const text = joinBlocks([
      '## Ranking of stations',
      factList([
        fact('Element', result.element),
        fact('Unit', unit),
        fact('Meaning', result.meaning),
        fact('Rank 1', `${result.order} value`),
        fact('Start', period.start),
        fact('End', period.end),
        fact('Interval', period.interval),
        period.month === undefined ? undefined : fact('Only calendar month', period.month),
        stations_reporting === undefined
          ? undefined
          : fact('Stations reporting', stations_reporting),
        complete_down_to === undefined
          ? undefined
          : fact('Complete down to', complete_down_to, unit),
        fact('Computed at', result.computed_at),
        ...(provisional
          ? [
              fact('Provisional as of', provisional.as_of),
              fact('Day over', provisional.is_day_over),
            ]
          : []),
      ]),
      ranking.length === 0
        ? 'No value on this page.'
        : renderTable(ranking, [
            { heading: 'Rank', show: ({ rank }) => rank },
            ...STATION_COLUMNS,
            { heading: 'Date', show: ({ date }) => date },
            { heading: `Value (${unit})`, show: ({ value }) => value },
            ...(ranking.some(({ missing }) => missing !== undefined)
              ? [
                  {
                    heading: 'Missing',
                    show: ({ missing }: (typeof ranking)[number]) => missing ?? '',
                  },
                ]
              : []),
            ...(!provisional ||
            ranking.some(
              ({ quality_flag, quality_level }) =>
                quality_flag !== undefined || quality_level !== undefined,
            )
              ? [
                  {
                    heading: 'Quality flag',
                    show: ({ quality_flag }: (typeof ranking)[number]) => quality_flag,
                  },
                  {
                    heading: 'Quality level',
                    show: ({ quality_level }: (typeof ranking)[number]) => quality_level,
                  },
                ]
              : []),
          ]),
      renderDoubtful(doubtful, { columns: STATION_COLUMNS, count: result.doubtful_count, unit }),
      renderNextOffset(result.next_offset),
      renderAttribution(result.attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

function publicationNotices({
  element,
  isProvisionalDay,
  isUnpublished,
  isUnstartedDay,
  latest,
  layer,
  provisional,
  spanLast,
}: {
  element: ElementName;
  isProvisionalDay: boolean;
  isUnpublished: boolean;
  isUnstartedDay: boolean;
  latest: string | undefined;
  layer: RankingLayer;
  provisional: NationalRanking['provisional'];
  spanLast: string | undefined;
}): (string | undefined)[] {
  if (provisional && spanLast !== undefined) {
    const status = provisional.isDayOver
      ? `up to ${provisional.asOf}`
      : `the day is not over; values up to ${provisional.asOf}`;
    return [
      `Values for ${spanLast} come from unchecked 10-minute data (${status}); DWD publishes daily values the next morning.`,
      element === 'precipitation'
        ? 'For precipitation, a day runs from 06:00 to 06:00 UTC, and daily-only manual gauges are not included.'
        : undefined,
      TEN_MINUTE_FLAGS_NOTICE,
    ];
  }
  if (!isUnpublished || spanLast === undefined || latest === undefined) return [];
  const base = `Values for ${spanLast} are not published yet; the latest ${layer} is ${latest}.`;
  if (isUnstartedDay) {
    const reason =
      element === 'precipitation'
        ? `A precipitation day runs from 06:00 to 06:00 UTC, so ${spanLast} has not begun yet.`
        : `${spanLast} has not begun in UTC yet.`;
    return [base, reason];
  }
  if (isProvisionalDay) {
    return [base, `DWD has no 10-minute values for ${spanLast} yet.`];
  }
  return [base];
}

/** The days from the start of `start` to the end of `end`, when both were sent. */
function readRange(
  input: { end?: string | undefined; start?: string | undefined },
  now: Date,
): { from: string; to: string } | undefined {
  const { end, start } = parseDateRange({ end: input.end, start: input.start }, now);
  return start && end && { from: datesCovered(start).first, to: datesCovered(end).last };
}

/** Says where the list ends and what fills it. */
function listNotices(
  { doubtful, end, hasMore, isCutShort, page, total }: NationalRanking,
  {
    offset,
    order,
    repeats,
    series,
    unit,
  }: {
    offset: number;
    order: RankingRequest['order'];
    repeats: boolean;
    series: ClimateLayer;
    unit: string;
  },
): string[] {
  const notices: string[] = [];
  if (isCutShort) {
    notices.push('DWD stopped answering before this page was full; repeat the call to go further.');
  } else if (page.length === 0 && offset > 0) {
    notices.push(
      `offset ${offset} is past the end${total === undefined ? '' : `: the list has ${total} rows`}.`,
    );
  }
  if (end) {
    const value = `${convertValue(end.value, series)} ${unit}`;
    if (page.length === 0 && offset === 0 && doubtful.length === 0) {
      const better = order === 'highest' ? 'higher' : 'lower';
      const ending = isCutShort ? '' : ', and the list ends there';
      notices.push(`No station has a value of ${value} or ${better}${ending}.`);
    } else if (end.tiesMissing) notices.push(`The list may lack other stations with ${value}.`);
    else if (!hasMore) {
      const ending = isCutShort ? '' : ' and ends there';
      notices.push(`The list is complete down to ${value}${ending}.`);
    }
  }
  if (repeats) {
    for (const [first, ...others] of Map.groupBy(page, ({ stationId }) => stationId).values()) {
      const count = others.length + 1;
      if (first && count > 1 && count > page.length / 2) {
        notices.push(
          `${first.stationName} holds ${count} of these ${page.length} rows; leave out repeat_stations to see each station once.`,
        );
      }
    }
  }
  return notices;
}

/** Withdrawn values that the ranking would have held. */
function findWithdrawals(element: ElementName, period: RankingPeriod) {
  if (period.kind !== 'all_time') {
    return findRankingWithdrawals(element, { first: period.from, last: period.to });
  }
  return findRankingWithdrawals(element, { first: '0000-01-01', last: '9999-12-31' }).filter(
    ({ valueDate }) => coversDate(period, valueDate),
  );
}

/** @param date `YYYY-MM-DD` */
function coversDate(period: RankingPeriod, date: string): boolean {
  if (period.kind !== 'all_time') return period.from <= date && date <= period.to;
  return period.month === undefined || Number(date.slice(5, 7)) === period.month;
}
