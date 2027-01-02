/**
 * @fileoverview `dwd_get_regional_climate`: DWD's area average of a year, season or month for Germany and its states, its
 * rank since the series began, and its difference from the usual.
 * @module mcp-server/tools/definitions/get-regional-climate.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { stagedTableOutput, stageTable } from '@/services/canvas/stage-table.js';
import type { StagedColumn, StageRequest } from '@/services/canvas/staged-tables.js';
import { RANK_ORDERS } from '@/services/climate/ranking-parts.js';
import {
  REFERENCE_PERIODS,
  type ReferencePeriod,
  yearsOf,
} from '@/services/climate/reference-periods.js';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import { type Deadline, startDeadline } from '@/services/dwd/deadline.js';
import { REGIONAL_COLUMNS } from '@/services/places/regions.js';
import {
  compareWithReference,
  ELEMENT_FACTS,
  findRegions,
  getRegionalSeries,
  getYearSoFar,
  type PublishedPeriod,
  periodCode,
  REGIONAL_ELEMENTS,
  REGIONAL_SPELLINGS,
  type RegionalAverages,
  type RegionalElement,
  type RegionalPeriod,
  type RegionalSeries,
  rankYears,
  SEASONS,
  type Season,
  valuesOf,
} from '@/services/regional/regional-series.js';
import { spellingKey } from '@/services/text/spelling-key.js';
import { monthName } from '@/services/time/calendar-date.js';
import { type Column, fact, factList, joinBlocks, renderTable } from '../render/markdown.js';
import { addNotice, noticeTrailer } from '../render/notice.js';
import { renderAttribution, renderNextOffset, renderStagedTable } from '../render/result-blocks.js';
import { attributionOutput } from '../schemas/attribution.js';
import { applyLimit, limitInput, offsetInput } from '../schemas/limit-input.js';
import { blankAsUnset, enumText } from '../schemas/text-input.js';

const NAME = 'dwd_get_regional_climate';
const MOST_ROWS = 200;

const PERIOD_KINDS = ['year', 'season', 'month', 'year_so_far'] as const;
type PeriodKind = (typeof PERIOD_KINDS)[number];
const PERIOD_SPELLINGS: ReadonlyMap<string, PeriodKind> = new Map([
  [spellingKey('year to date'), 'year_so_far'],
  [spellingKey('ytd'), 'year_so_far'],
]);

const regionResult = z
  .object({
    name: z.string().describe('Deutschland, or the state by its German name.'),
    published_as: z
      .string()
      .describe('The region DWD publishes the value for. It can join several states.'),
    value: z.number().describe('Area average, in the unit of the result.'),
    rank: z
      .number()
      .describe(
        'Rank of the year among all years of the series, in the order asked for. Equal values share a rank.',
      ),
    of: z.number().describe('Years in the series.'),
    references: z
      .array(
        z
          .object({
            period: z.enum(REFERENCE_PERIODS).describe('First and last year averaged.'),
            mean: z.number().describe('What was usual, in the unit of the result.'),
            difference: z.number().describe('Value minus mean.'),
            difference_unit: z
              .string()
              .describe('K for temperature, otherwise the unit of the result.'),
            percent_of_normal: z
              .number()
              .optional()
              .describe(
                'Value as a share of the mean: 37 means 37 % of the usual amount. Only for precipitation and sunshine.',
              ),
            method: z.string().describe('How the mean was computed.'),
          })
          .describe('Comparison with one reference period.'),
      )
      .describe('Comparisons, in the order asked for.'),
  })
  .describe('One region.');
type RegionResult = z.infer<typeof regionResult>;
type Comparison = RegionResult['references'][number];

export const getRegionalClimate = tool(NAME, {
  description:
    "Get DWD's area average for Germany, one federal state or all of them side by side, for a year, season or month since 1881 (sunshine and counts of days since 1951), with its rank and its difference from one or more reference periods. For a year without a yearly value yet it compares January to the last completed month with the same months of every year. Covers mean temperature, precipitation and sunshine, and for years the number of ice, frost, summer and hot days, tropical nights and wet days. Berlin is published together with Brandenburg, and Hamburg and Bremen with Lower Saxony.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    region: blankAsUnset(z.string().max(200).default('Germany')).describe(
      'Germany, a federal state by name or code, such as Bayern, Bavaria or BY, or all for Germany and every state in one table. States that DWD also publishes together can be joined with a slash: Brandenburg/Berlin, Niedersachsen/Hamburg/Bremen, Thüringen/Sachsen-Anhalt.',
    ),
    element: z
      .preprocess(
        enumText<string>(REGIONAL_ELEMENTS, REGIONAL_SPELLINGS),
        z.enum(REGIONAL_ELEMENTS).default('temperature'),
      )
      .describe(
        'What is averaged. temperature is the mean temperature. Counts of days exist for years only: ice_days (maximum below 0 °C), frost_days (minimum below 0 °C), summer_days (maximum 25 °C or more), hot_days (maximum 30 °C or more), tropical_nights (minimum 20 °C or more), wet_days_10mm and wet_days_20mm.',
      ),
    period: z
      .preprocess(enumText(PERIOD_KINDS, PERIOD_SPELLINGS), z.enum(PERIOD_KINDS).optional())
      .describe(
        'year, season, month or year_so_far, which is January to the last month that is over, compared with the same months of every year. Without it: season when season is sent, month when month is sent, year_so_far when only year is sent and DWD has no yearly value for it yet, otherwise year.',
      ),
    season: z
      .preprocess(enumText(SEASONS), z.enum(SEASONS).optional())
      .describe(
        'The season, for period season. Three whole months; winter is December to February.',
      ),
    month: z
      .number()
      .int()
      .min(1)
      .max(12)
      .optional()
      .describe(
        'The calendar month, 1 to 12, for period month. With year_so_far, the last month to count.',
      ),
    year: z
      .number()
      .int()
      .min(1)
      .max(9999)
      .optional()
      .describe(
        'Year, such as 2025. A winter has the year of its January. Without it the latest complete one.',
      ),
    order: z
      .preprocess(enumText(RANK_ORDERS), z.enum(RANK_ORDERS).default('highest'))
      .describe(
        'What rank 1 is: the highest value, or the lowest, such as the coldest or driest year.',
      ),
    reference_periods: z
      .array(z.preprocess(enumText(REFERENCE_PERIODS), z.enum(REFERENCE_PERIODS)))
      .default(['1991-2020'])
      .describe('Periods whose average the value is compared with. 1991-2020 when left out.'),
    limit: limitInput({
      cap: MOST_ROWS,
      defaultValue: 10,
      description: 'Most years to return in ranking.',
    }),
    offset: offsetInput(),
    stage: z
      .boolean()
      .default(false)
      .describe(
        'Also put every region and year of this element and period in a SQL table; the result says how to query it. Use it to compare several years, regions or reference periods in one query.',
      ),
  }),

  output: z.object({
    element: z.enum(REGIONAL_ELEMENTS).describe('What is averaged.'),
    unit: z.string().describe('Unit of every value and mean in the result.'),
    period: z
      .enum(PERIOD_KINDS)
      .describe('Whether values are for years, seasons, months or the first months of each year.'),
    season: z.enum(SEASONS).optional().describe('The season. Only with period season.'),
    month: z
      .number()
      .optional()
      .describe(
        'The calendar month, 1 to 12, with period month. With year_so_far the last month counted, from January on.',
      ),
    method: z
      .string()
      .optional()
      .describe(
        'How this server computed the values of a year so far. Absent when they are those DWD publishes.',
      ),
    year: z.number().describe('The year of the values in regions.'),
    order: z.enum(RANK_ORDERS).describe('Which value has rank 1: the highest or the lowest.'),
    regions: z
      .array(regionResult)
      .describe('The region asked for, or Germany and then the 16 states by name.'),
    ranking: z
      .array(
        z
          .object({
            rank: z.number().describe('Rank, 1 for the first in the order asked for.'),
            year: z.number().describe('Year. A winter has the year of its January.'),
            value: z.number().describe('Area average, in the unit of the result.'),
          })
          .describe('One year.'),
      )
      .describe('One page of all years of the region, best first. Empty for region all.'),
    first_year: z.number().describe('First year of the series.'),
    last_complete_year: z
      .number()
      .describe('Latest year for which this period is over and published.'),
    file_date: z.string().describe('Day on which DWD computed the series, YYYY-MM-DD.'),
    table: stagedTableOutput
      .optional()
      .describe('The SQL table with every region and year. Only with stage true.'),
    next_offset: z
      .number()
      .optional()
      .describe('Offset of the next page of ranking, while there is one.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z.number().optional().describe('Years in the ranking, on all pages.'),
    truncated: z.boolean().optional().describe('True when the ranking has more years than shown.'),
    shown: z.number().optional().describe('Years on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'region_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The region is neither Germany, a German state nor a combination that DWD publishes.',
      recovery:
        'Use Germany, all, or a state from dwd_list_reference with topic regions. For a town use dwd_get_station_climate.',
    },
    {
      reason: 'period_not_available',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A count of days was asked for by month or season, or season and month do not fit the period.',
      recovery:
        'Day counts exist for years only. For period season send season, for period month send month.',
    },
    {
      reason: 'year_not_available',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The year is before the first one or not complete yet.',
      recovery:
        'Choose a year between the first and last named in the message. DWD adds a year, season or month once it has ended. For temperature, precipitation and sunshine of a running year send period year_so_far, or period month and a month that is over.',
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
      when: 'The time limit ran out before DWD had answered.',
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
    const { element, offset, order } = input;
    const limit = applyLimit({ cap: MOST_ROWS, requested: input.limit, tool: NAME }, ctx);
    const regions = findRegions(input.region);
    if (!regions) {
      throw ctx.fail('region_not_found', `DWD has no averages for "${input.region}".`, {
        region: input.region,
      });
    }
    const asked = readPeriod(input);
    if ('problem' in asked) throw ctx.fail('period_not_available', asked.problem);

    const { period, series, stale } = await readAverages(input, asked.period, deadline);
    const { fileDate, firstYear, lastYear } = series;
    const year = input.year ?? lastYear;
    if (year < firstYear || year > lastYear) {
      throw ctx.fail(
        'year_not_available',
        `The ${periodWord(period)} averages of ${element} run from ${firstYear} to ${lastYear}; ${year} is not among them.${isWinter(period) ? ' A winter has the year of its January.' : ''}`,
        { first_year: firstYear, last_complete_year: lastYear },
      );
    }

    const references = [...new Set(input.reference_periods)];
    const rankings = regions.map((region) => ({
      region,
      years: rankYears(series, region.column, order),
    }));
    const [first] = rankings;
    // Side by side, 17 rankings would bury the comparison.
    const ranked = rankings.length === 1 && first ? first.years : undefined;
    const ranking = ranked?.slice(offset, offset + limit.value) ?? [];
    const nextOffset = offset + ranking.length;
    const hasMore = ranked !== undefined && ranking.length > 0 && nextOffset < ranked.length;

    const staged = input.stage
      ? await stageTable(ctx, toStageRequest(series, element, period))
      : undefined;

    const method = describeMethod(element, period);
    addNotice(ctx, [
      period.kind === 'year_so_far' && asked.period.kind === 'year'
        ? `DWD has no yearly value for ${year} yet, so the values are for ${periodWord(period)} of each year.`
        : undefined,
      ranked && limit.notice?.(ranking.length),
      ranked && offset >= ranked.length
        ? `offset ${offset} is past the end: the ranking has ${ranked.length} years.`
        : undefined,
      ...(ranked
        ? regions
            .filter(({ column, name }) => name !== column.name)
            .map(({ column, name }) => `DWD publishes ${name} only together as ${column.name}.`)
        : [
            'DWD does not publish Berlin, Hamburg or Bremen on their own: Berlin is in Brandenburg/Berlin, Hamburg and Bremen are in Niedersachsen/Hamburg/Bremen.',
          ]),
      stale
        ? `DWD could not be read again just now, so there may be a newer file than that of ${fileDate}.`
        : undefined,
      staged && !staged.isStaged ? staged.notice : undefined,
    ]);
    if (ranked) ctx.enrich.total(ranked.length);
    if (hasMore) ctx.enrich({ truncated: true, shown: ranking.length, cap: limit.value });

    return {
      element,
      unit: ELEMENT_FACTS[element].unit,
      period: period.kind,
      ...(period.kind === 'season' && { season: period.season }),
      ...('month' in period && { month: period.month }),
      ...(method !== undefined && { method }),
      year,
      order,
      regions: rankings.flatMap(({ region: { column, name }, years }) =>
        years
          .filter((ranked) => ranked.year === year)
          .map(({ rank, value }) => ({
            name,
            published_as: column.name,
            value,
            rank,
            of: years.length,
            references: references.map((reference) =>
              toComparison(
                compareWithReference(value, series, { column, element, period: reference }),
                { element, period, reference },
              ),
            ),
          })),
      ),
      ranking: ranking.map(({ rank, value, year: ofYear }) => ({ rank, year: ofYear, value })),
      first_year: firstYear,
      last_complete_year: lastYear,
      file_date: fileDate,
      ...(staged?.isStaged && { table: staged.table }),
      ...(hasMore && { next_offset: nextOffset }),
      attribution: [ATTRIBUTION.data],
    };
  },

  format(result) {
    const { method, month, next_offset, ranking, regions, season, table, unit } = result;
    const text = joinBlocks([
      '## Regional climate',
      factList([
        fact('Element', result.element),
        fact('Unit', unit),
        fact('Period', result.period),
        season === undefined ? undefined : fact('Season', season),
        month === undefined
          ? undefined
          : fact(result.period === 'month' ? 'Month' : 'Last month', month),
        fact('Year', result.year),
        fact('Rank 1', `${result.order} value`),
        fact('First year', result.first_year),
        fact('Last complete year', result.last_complete_year),
        fact('Computed by DWD on', result.file_date),
        method === undefined ? undefined : fact('Method', method),
      ]),
      '### Regions',
      renderRegions(regions, unit),
      '### Ranking',
      ranking.length > 0
        ? renderTable(ranking, [
            { heading: 'Rank', show: ({ rank }) => rank },
            { heading: 'Year', show: ({ year }) => year },
            { heading: `Value (${unit})`, show: ({ value }) => value },
          ])
        : regions.length > 1
          ? 'The ranking of all years is given for one region at a time.'
          : 'No year on this page.',
      renderNextOffset(next_offset),
      table && renderStagedTable(table),
      renderAttribution(result.attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** A period of the input. Of a year so far, the last month can be left out. */
type AskedPeriod =
  PublishedPeriod | { readonly kind: 'year_so_far'; readonly month?: number | undefined };

/**
 * The averages of the period asked for. When DWD has no yearly value for the year yet and only the year was sent, its
 * published months so far answer for it.
 */
async function readAverages(
  {
    element,
    period: sent,
    year,
  }: { element: RegionalElement; period?: PeriodKind | undefined; year?: number | undefined },
  period: AskedPeriod,
  deadline: Deadline,
): Promise<RegionalAverages & { readonly period: RegionalPeriod }> {
  if (period.kind === 'year_so_far') return getYearSoFar(element, period.month, deadline);
  const published = { ...(await getRegionalSeries(element, period, deadline)), period };
  const isNextYear = period.kind === 'year' && year === published.series.lastYear + 1;
  if (!isNextYear || sent !== undefined || ELEMENT_FACTS[element].yearOnly) return published;
  const soFar = await getYearSoFar(element, undefined, deadline);
  return year === soFar.series.lastYear ? soFar : published;
}

/** The period asked for, or what is wrong with it. `month: 6` alone means June. */
function readPeriod({
  element,
  month,
  period,
  season,
}: {
  element: RegionalElement;
  month?: number | undefined;
  period?: PeriodKind | undefined;
  season?: Season | undefined;
}): { period: AskedPeriod } | { problem: string } {
  if (season !== undefined && month !== undefined) {
    return { problem: 'season and month were both sent, and a period is one of them.' };
  }
  const kind = period ?? (season !== undefined ? 'season' : month !== undefined ? 'month' : 'year');
  if (kind !== 'year' && ELEMENT_FACTS[element].yearOnly) {
    return { problem: `DWD counts ${element} by the year only, not by ${kind}.` };
  }
  if (kind === 'season' && season !== undefined) return { period: { kind, season } };
  if (kind === 'month' && month !== undefined) return { period: { kind, month } };
  if (kind === 'year' && season === undefined && month === undefined) return { period: { kind } };
  if (kind === 'year_so_far' && season === undefined) return { period: { kind, month } };
  return {
    problem:
      kind === 'season' || kind === 'month'
        ? `period ${kind} was sent without ${kind}.`
        : `${season === undefined ? 'month' : 'season'} was sent with period ${kind}.`,
  };
}

function isWinter(period: RegionalPeriod): boolean {
  return period.kind === 'season' && period.season === 'winter';
}

/** `yearly`, `summer`, `June` or `January to June`, to put before a noun. */
function periodWord(period: RegionalPeriod): string {
  switch (period.kind) {
    case 'month':
      return monthName(period.month);
    case 'season':
      return period.season;
    case 'year':
      return 'yearly';
    case 'year_so_far':
      return period.month === 1 ? monthName(1) : `${monthName(1)} to ${monthName(period.month)}`;
  }
}

/** What this server did to get values that DWD has no file for. The yearly values of DWD follow from its months alike. */
function describeMethod(element: RegionalElement, period: RegionalPeriod): string | undefined {
  if (period.kind !== 'year_so_far') return;
  const { month } = period;
  const months = month === 1 ? 'the one monthly value' : `the ${month} monthly values`;
  return `DWD publishes no value for a year so far. This server computed those for ${periodWord(period)} of every year, each the ${ELEMENT_FACTS[element].isAmount ? 'sum' : 'plain mean'} of ${months} that DWD publishes, as DWD's own yearly values follow from all twelve.`;
}

function toComparison(
  { difference, mean, percent }: ReturnType<typeof compareWithReference>,
  {
    element,
    period,
    reference,
  }: { element: RegionalElement; period: RegionalPeriod; reference: ReferencePeriod },
): Comparison {
  const { isAmount, unit } = ELEMENT_FACTS[element];
  const { from, to } = yearsOf(reference);
  return {
    period: reference,
    mean,
    difference,
    difference_unit: element === 'temperature' ? 'K' : unit,
    ...(isAmount && { percent_of_normal: percent }),
    method: `Plain average of ${period.kind === 'year_so_far' ? 'the' : "DWD's"} ${to - from + 1} ${periodWord(period)} values from ${from} to ${to}; ${isAmount ? 'difference and percentage were' : 'the difference was'} computed before rounding.`,
  };
}

/** Every region and year of the file, the combinations of states included. */
function toStageRequest(
  series: RegionalSeries,
  element: RegionalElement,
  period: RegionalPeriod,
): StageRequest {
  const { firstYear, lastYear } = series;
  const { meaning, unit } = ELEMENT_FACTS[element];
  const columns: StagedColumn[] = [
    {
      name: 'region',
      type: 'VARCHAR',
      description:
        'Region as DWD publishes it, in German: Deutschland, a state such as Bayern, or states joined by a slash.',
    },
    {
      name: 'combined',
      type: 'BOOLEAN',
      description:
        'True for a region that joins several states and so overlaps the others. Leave these out to count no state twice; only they hold Berlin, Hamburg and Bremen.',
    },
    {
      name: 'year',
      type: 'INTEGER',
      description: isWinter(period) ? 'The year of the January of the winter.' : 'The year.',
    },
    { name: 'value', type: 'DOUBLE', unit, description: `${meaning}.` },
    { name: 'element', type: 'VARCHAR', description: 'What value is, the same in every row.' },
    {
      name: 'period',
      type: 'VARCHAR',
      description:
        'year, a season such as summer, a month from 01 to 12, or 01-06 for January to June. The same in every row.',
    },
  ];
  const code = periodCode(period);
  function* rows() {
    for (const column of REGIONAL_COLUMNS) {
      const { combined, name: region } = column;
      for (const [index, value] of valuesOf(series, column).entries()) {
        yield { region, combined, year: firstYear + index, value, element, period: code };
      }
    }
  }
  return {
    columns,
    rowCount: REGIONAL_COLUMNS.length * (lastYear - firstYear + 1),
    rows: rows(),
    title: `${capitalized(periodWord(period))} averages of ${element} by region, ${firstYear} to ${lastYear}`,
    tool: NAME,
  };
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** One table, so that states can be compared line by line, and below it how the means were computed. */
function renderRegions(regions: readonly RegionResult[], unit: string): string {
  const compared = new Map(
    regions.flatMap(({ references }) => references.map(({ method, period }) => [period, method])),
  );
  const hasPercent = regions.some(({ references }) =>
    references.some(({ percent_of_normal }) => percent_of_normal !== undefined),
  );
  const columns = [...compared.keys()].flatMap((period): Column<RegionResult>[] => {
    const comparison = ({ references }: RegionResult) =>
      references.find((reference) => reference.period === period);
    return [
      { heading: `Mean ${period} (${unit})`, show: (region) => comparison(region)?.mean },
      {
        heading: `Difference from ${period}`,
        show: (region) => {
          const found = comparison(region);
          return found && `${found.difference} ${found.difference_unit}`;
        },
      },
      ...(hasPercent
        ? [
            {
              heading: `Percent of ${period}`,
              show: (region: RegionResult) => comparison(region)?.percent_of_normal,
            },
          ]
        : []),
    ];
  });
  return joinBlocks([
    renderTable(regions, [
      { heading: 'Region', show: ({ name }) => name },
      { heading: 'Published as', show: ({ published_as }) => published_as },
      { heading: `Value (${unit})`, show: ({ value }) => value },
      { heading: 'Rank', show: ({ rank }) => rank },
      { heading: 'Of', show: ({ of }) => of },
      ...columns,
    ]),
    factList(Array.from(compared, ([period, method]) => fact(`Mean ${period}`, method))),
  ]);
}
