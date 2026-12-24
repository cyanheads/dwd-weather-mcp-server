/**
 * @fileoverview `dwd_get_health_forecast`: pollen, UV index, heat or cold stress and bioweather for a place in Germany,
 * each with the region or town it is made for and the dates its values are for.
 * @module mcp-server/tools/definitions/get-health-forecast.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { startDeadline } from '@/services/dwd/deadline.js';
import { hasReason, isUpstreamFailure, locationMissing } from '@/services/dwd/dwd-errors.js';
import {
  findBioweather,
  findPollen,
  findStress,
  findUv,
  type NearestTown,
} from '@/services/health/health-areas.js';
import { type Issue, POLLEN_LEVELS, STRESS_LEVELS } from '@/services/health/health-files.js';
import { resolvePoint } from '@/services/places/resolve-location.js';
import { roundKm } from '@/services/stations/choose-station.js';
import { berlinDate, toBerlinIso } from '@/services/time/berlin-time.js';
import {
  type Column,
  fact,
  factList,
  inline,
  joinBlocks,
  NOT_AVAILABLE,
  renderTable,
} from '../render/markdown.js';
import { renderAttribution, renderResolved } from '../render/result-blocks.js';
import { ATTRIBUTION, attributionOutput } from '../schemas/attribution.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { enumText } from '../schemas/text-input.js';

const NAME = 'dwd_get_health_forecast';

const PRODUCTS = ['pollen', 'uv', 'thermal_stress', 'bioweather'] as const;
type Product = (typeof PRODUCTS)[number];
const DEFAULT_PRODUCTS: readonly Product[] = ['pollen', 'uv'];

/** What a product is called in a sentence. */
const PRODUCT_NAMES: Record<Product, string> = {
  bioweather: 'bioweather',
  pollen: 'pollen',
  thermal_stress: 'thermal stress',
  uv: 'UV index',
};

/** A town farther away than this, or this much higher or lower than the place, gets a notice. */
const NOTABLE_KM = 50;
const NOTABLE_METRES = 400;

const date = z.string().describe('The day the value is for, YYYY-MM-DD.');

const issueOutput = {
  issued_at: z.string().describe('When DWD issued the forecast, ISO 8601.'),
  next_update: z.string().describe('When DWD means to replace it, ISO 8601.'),
  out_of_date: z
    .boolean()
    .describe('Whether next_update has passed without a newer forecast from DWD.'),
};

const townOutput = {
  town: z.string().describe('The town the forecast is made for.'),
  town_elevation_m: z.number().describe('Height of the town above sea level in metres.'),
  distance_km: z.number().describe('Distance of the town from the place in kilometres.'),
  ...issueOutput,
};

const pollenOutput = z
  .object({
    region: z.string().describe('The region the forecast is for, as DWD names it.'),
    ...issueOutput,
    plants: z
      .array(
        z
          .object({
            name: z.string().describe('The plant in English.'),
            name_de: z.string().describe('The plant in German.'),
            days: z
              .array(
                z
                  .object({
                    date,
                    level: z
                      .enum(POLLEN_LEVELS)
                      .optional()
                      .describe("DWD's level, from 0 to 3. Absent when DWD gives no value."),
                    text: z
                      .string()
                      .optional()
                      .describe('The level in words. Absent when level is absent.'),
                  })
                  .describe('One day.'),
              )
              .describe('The day of issue and the two days after it.'),
          })
          .describe('One plant.'),
      )
      .describe('Pollen load by plant.'),
  })
  .optional()
  .describe('Pollen forecast. Absent when not asked for or not available.');

const uvOutput = z
  .object({
    ...townOutput,
    days: z
      .array(
        z
          .object({
            date,
            index: z
              .number()
              .optional()
              .describe('Highest UV index of the day. Absent when DWD gives no value.'),
          })
          .describe('One day.'),
      )
      .describe('The day of issue and the two days after it.'),
  })
  .optional()
  .describe('UV index forecast. Absent when not asked for or not available.');

const stressOutput = z
  .object({
    ...townOutput,
    days: z
      .array(
        z
          .object({
            date,
            hour_cet: z
              .number()
              .describe('Hour in CET (UTC+1), which is one hour behind German clocks in summer.'),
            stress: z
              .enum(STRESS_LEVELS)
              .optional()
              .describe(
                'Strain on the body from heat or from cold; DWD does not say which. Absent when DWD gives no value or one that is not in this list.',
              ),
            stress_de: z
              .string()
              .optional()
              .describe("DWD's own word for it, in German. Absent when DWD gives no value."),
          })
          .describe('One time of day.'),
      )
      .describe('Every six hours, from the day of issue to 03:00 on the third day after it.'),
  })
  .optional()
  .describe('Heat or cold stress. Absent when not asked for or not available.');

const namedText = {
  name: z.string().describe('What it is about, in German.'),
  value: z.string().optional().describe("DWD's text, in German. Absent when DWD gives none."),
};

const bioweatherOutput = z
  .object({
    zone: z.string().describe('The zone the forecast is for, as DWD names it.'),
    ...issueOutput,
    language: z.literal('de').describe('Language of the names and texts: German.'),
    periods: z
      .array(
        z
          .object({
            date,
            half_day: z.enum(['morning', 'afternoon']).describe('First or second half of the day.'),
            effects: z
              .array(
                z
                  .object({
                    ...namedText,
                    parts: z
                      .array(z.object(namedText).describe('One complaint.'))
                      .describe('Single complaints within the group. Empty when it has none.'),
                  })
                  .describe('One group of complaints.'),
              )
              .describe('How the weather is expected to affect each group of complaints.'),
            recommendations: z
              .array(z.object(namedText).describe('One recommendation.'))
              .describe("DWD's advice for the half day."),
          })
          .describe('Half a day.'),
      )
      .describe('From the afternoon of the day of issue to the end of the second day after it.'),
  })
  .optional()
  .describe('Bioweather forecast. Absent when not asked for or not available.');

const outputSchema = z.object({
  resolved: resolvedOutput,
  pollen: pollenOutput,
  uv: uvOutput,
  thermal_stress: stressOutput,
  bioweather: bioweatherOutput,
  products_unavailable: z
    .array(
      z
        .object({
          product: z.enum(PRODUCTS).describe('The product that is missing.'),
          reason: z.string().describe('Why it is missing, and what helps.'),
        })
        .describe('One product.'),
    )
    .describe('Products asked for that this result does not have. Empty when it has them all.'),
  attribution: attributionOutput,
});
type Output = z.infer<typeof outputSchema>;

export const getHealthForecast = tool(NAME, {
  description:
    "Get DWD's health forecasts for a place in Germany, mountains such as Zugspitze included, for the day of issue and the following two days: pollen load for eight plants, UV index, heat or cold stress, and bioweather (how the weather is expected to affect well-being, in German). Pollen and bioweather are regional; UV and stress values come from the nearest listed town.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    products: z
      .array(
        z
          .preprocess(enumText(PRODUCTS), z.enum(PRODUCTS))
          .describe('One forecast. bioweather is long.'),
      )
      .max(4)
      .default([...DEFAULT_PRODUCTS])
      .describe('Forecasts to return. Default: pollen and uv.'),
  }),

  output: outputSchema,

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
  },
  enrichmentTrailer: {
    notice: { render: (notice) => `> ${inline(notice)}` },
  },

  errors: [
    {
      reason: 'location_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither a place nor coordinates were sent.',
      recovery:
        'Repeat the call with place (a German town or city quarter) or with both latitude and longitude.',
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
      when: 'The place is a district, a state or Germany.',
      recovery:
        'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
      thrownBy: 'service',
    },
    {
      reason: 'outside_germany',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The coordinates lie in no German municipality.',
      recovery:
        'No German municipality lies at these coordinates. Send a point on land in Germany or name a town. For a forecast at the same coordinates call dwd_get_weather, which uses DWD forecast points worldwide.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'DWD could not be reached or gave no usable answer for any product.',
      recovery:
        "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The time limit of the call ran out before any product arrived.',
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
    const query = readLocation(input);
    if (!query) throw locationMissing();
    const asked = new Set(input.products.length > 0 ? input.products : DEFAULT_PRODUCTS);
    const location = await resolvePoint(query, deadline);
    const { point, resolved } = location;

    /** The products without an answer: DWD's failure, or `undefined` where its map has no area at the point. */
    const missing = new Map<Product, McpError | undefined>();
    const load = async <T>(
      product: Product,
      find: () => Promise<T | undefined>,
    ): Promise<T | undefined> => {
      if (!asked.has(product)) return;
      try {
        const found = await find();
        if (found === undefined) missing.set(product, undefined);
        return found;
      } catch (error) {
        if (!isUpstreamFailure(error)) throw error;
        missing.set(product, error);
        return;
      }
    };
    const [pollen, uv, stress, bioweather] = await Promise.all([
      load('pollen', () => findPollen(point, deadline)),
      load('uv', () => findUv(location, deadline)),
      load('thermal_stress', () => findStress(location, deadline)),
      load('bioweather', () => findBioweather(point, deadline)),
    ]);
    const lacking = PRODUCTS.filter((product) => missing.has(product));
    const failures = lacking.flatMap((product) => missing.get(product) ?? []);
    if (failures.length === asked.size) throw failures[0];

    const now = new Date();
    const notice = [
      ...location.notices,
      ...issueNotices({ pollen, uv, thermal_stress: stress, bioweather }, now),
      pollen?.plants.every(({ days }) => days.every(({ level }) => level === '0'))
        ? 'No pollen load is forecast for these days.'
        : undefined,
      uv && townNotice('uv', uv),
      stress && townNotice('thermal_stress', stress),
      pollen
        ? `Pollen is forecast for the region ${pollen.region}, not for ${resolved.name} alone.`
        : undefined,
    ].filter((sentence) => sentence !== undefined);
    if (notice.length > 0) ctx.enrich.notice(notice.join(' '));

    return {
      resolved,
      ...(pollen && {
        pollen: {
          region: pollen.region,
          ...describeIssue(pollen, now),
          plants: [...pollen.plants],
        },
      }),
      ...(uv && { uv: { ...describeTown(uv), ...describeIssue(uv, now), days: [...uv.rows] } }),
      ...(stress && {
        thermal_stress: {
          ...describeTown(stress),
          ...describeIssue(stress, now),
          days: [...stress.rows],
        },
      }),
      ...(bioweather && {
        bioweather: {
          zone: bioweather.zone,
          ...describeIssue(bioweather, now),
          language: 'de' as const,
          periods: [...bioweather.periods],
        },
      }),
      products_unavailable: lacking.map((product) => ({
        product,
        reason: explainMissing(product, missing.get(product)),
      })),
      attribution: [...new Set([ATTRIBUTION.data, ...location.attribution])],
    };
  },

  format(result) {
    const { attribution, resolved } = result;
    const text = joinBlocks([
      `## Health forecast for ${inline(resolved.name)}`,
      renderResolved(resolved),
      result.pollen && renderPollen(result.pollen),
      result.uv && renderUv(result.uv),
      result.thermal_stress && renderStress(result.thermal_stress),
      result.bioweather && renderBioweather(result.bioweather),
      renderUnavailable(result.products_unavailable),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

const isOutOfDate = ({ nextUpdateAt }: Issue, now: Date): boolean => now > nextUpdateAt;

const describeIssue = (issue: Issue, now: Date) => ({
  issued_at: toBerlinIso(issue.issuedAt),
  next_update: toBerlinIso(issue.nextUpdateAt),
  out_of_date: isOutOfDate(issue, now),
});

const describeTown = ({ distanceKm, town }: NearestTown<unknown>) => ({
  town: town.name,
  town_elevation_m: town.elevationM,
  distance_km: roundKm(distanceKm),
});

/** What to know about the age of each forecast, in the order of the products. */
function issueNotices(issues: Record<Product, Issue | undefined>, now: Date): string[] {
  const today = berlinDate(now);
  return PRODUCTS.flatMap((product) => {
    const issue = issues[product];
    if (!issue) return [];
    const { firstDate, nextUpdateAt } = issue;
    const name = PRODUCT_NAMES[product];
    if (isOutOfDate(issue, now)) {
      return `DWD's ${name} file should have been replaced at ${toBerlinIso(nextUpdateAt)}; these values are from ${firstDate}.`;
    }
    // Names the product: pollen and bioweather come at 11:00, and until then start a day before the other two.
    return firstDate < today
      ? `The ${name} values start on ${firstDate}, the day DWD issued them.`
      : [];
  });
}

function townNotice(
  product: Product,
  { distanceKm, isNearerTooHigh, metresApart = 0, town }: NearestTown<unknown>,
): string | undefined {
  if (distanceKm <= NOTABLE_KM && metresApart <= NOTABLE_METRES) return;
  const which = isNearerTooHigh ? ' at a similar height' : '';
  return `The nearest ${PRODUCT_NAMES[product]} forecast${which} is for ${town.name}, ${roundKm(distanceKm)} km away at ${town.elevationM} m.`;
}

function explainMissing(product: Product, failure: McpError | undefined): string {
  const forecast = `DWD's ${PRODUCT_NAMES[product]} forecast`;
  if (!failure) return `${forecast} has no area at this point. Name a town nearby.`;
  if (hasReason(failure, 'upstream_timeout')) {
    return `${forecast} did not arrive in time. Repeat the call to try again.`;
  }
  if (hasReason(failure, 'upstream_changed')) {
    return `${forecast} did not have the expected layout. Repeating the call will not help.`;
  }
  if (hasReason(failure, 'server_busy')) {
    return `${forecast} was not read, because too many calls are waiting for DWD. Repeat the call in a minute.`;
  }
  return `${forecast} could not be read. Wait a minute and repeat the call.`;
}

type Block<P extends Product> = NonNullable<Output[P]>;

function issueFacts(issue: Pick<Block<Product>, keyof typeof issueOutput>): string[] {
  return [
    fact('Issued at', issue.issued_at),
    fact('Next update', issue.next_update),
    fact('Out of date', issue.out_of_date),
  ];
}

function townFacts(block: Block<'thermal_stress' | 'uv'>): string[] {
  return [
    fact('Town', block.town),
    fact('Town elevation', block.town_elevation_m, 'm'),
    fact('Town distance', block.distance_km, 'km'),
    ...issueFacts(block),
  ];
}

function renderPollen(pollen: Block<'pollen'>): string {
  const { plants } = pollen;
  const dates = plants[0]?.days.map((day) => day.date) ?? [];
  const byDate = dates.map(
    (heading, index): Column<(typeof plants)[number]> => ({
      heading,
      show: ({ days }) => {
        const { level, text } = days[index] ?? {};
        return level === undefined ? undefined : `${level} (${text})`;
      },
    }),
  );
  return joinBlocks([
    '### Pollen',
    factList([fact('Region', pollen.region), ...issueFacts(pollen)]),
    renderTable(plants, [
      { heading: 'Plant', show: ({ name }) => name },
      { heading: 'German name', show: ({ name_de }) => name_de },
      ...byDate,
    ]),
  ]);
}

function renderUv(uv: Block<'uv'>): string {
  return joinBlocks([
    '### UV index',
    factList(townFacts(uv)),
    renderTable(uv.days, [
      { heading: 'Date', show: (day) => day.date },
      { heading: 'UV index', show: ({ index }) => index },
    ]),
  ]);
}

function renderStress(stress: Block<'thermal_stress'>): string {
  return joinBlocks([
    '### Thermal stress',
    factList(townFacts(stress)),
    renderTable(stress.days, [
      { heading: 'Date', show: (time) => time.date },
      { heading: 'Hour (CET)', show: ({ hour_cet }) => hour_cet },
      { heading: 'Stress', show: (time) => time.stress },
      { heading: 'In German', show: ({ stress_de }) => stress_de },
    ]),
  ]);
}

function renderBioweather(bioweather: Block<'bioweather'>): string {
  const line = ({ name, value }: { name: string; value?: string | undefined }) =>
    `${name}: ${value ?? NOT_AVAILABLE}`;
  const fence = (lines: readonly string[]) =>
    lines.length === 0 ? 'None.' : markdown().codeBlock(lines.join('\n')).build().trimEnd();
  return joinBlocks([
    '### Bioweather',
    factList([
      fact('Zone', bioweather.zone),
      ...issueFacts(bioweather),
      fact('Language', bioweather.language),
    ]),
    ...bioweather.periods.flatMap((period) => [
      `**${period.date}, ${period.half_day}: effects**`,
      fence(
        period.effects.flatMap((effect) => [
          line(effect),
          ...effect.parts.map((part) => `- ${line(part)}`),
        ]),
      ),
      `**${period.date}, ${period.half_day}: recommendations**`,
      fence(period.recommendations.map(line)),
    ]),
  ]);
}

function renderUnavailable(products: Output['products_unavailable']): string {
  return joinBlocks([
    '### Products not available',
    products.length === 0
      ? 'None.'
      : factList(products.map(({ product, reason }) => fact(product, reason))),
  ]);
}
