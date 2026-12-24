/**
 * @fileoverview `dwd_get_rain_radar`: rain at one point from DWD's radar, the last hour and the next two or the hours
 * around a past moment.
 * @module mcp-server/tools/definitions/get-rain-radar.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { startDeadline } from '@/services/dwd/deadline.js';
import { hasReason, locationMissing } from '@/services/dwd/dwd-errors.js';
import { type PointAnywhere, resolvePointAnywhere } from '@/services/places/resolve-location.js';
import {
  findChanges,
  forecastMm,
  getRainSeries,
  peakRate,
  RAIN_THRESHOLD_MM_PER_H,
  type RainStep,
  totalMm,
} from '@/services/radar/rain-radar.js';
import { toBerlinIso } from '@/services/time/berlin-time.js';
import { parseDateInput } from '@/services/time/date-input.js';
import { fact, factList, inline, joinBlocks, renderTable } from '../render/markdown.js';
import { renderAttribution, renderResolved } from '../render/result-blocks.js';
import { ATTRIBUTION, attributionOutput } from '../schemas/attribution.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_get_rain_radar';
const HOUR_MS = 3_600_000;
const OLDEST_HOURS = 72;

const summaryOutput = z
  .object({
    raining_now: z
      .boolean()
      .optional()
      .describe(
        'Whether the step at the current time reaches the threshold. That step is a forecast when radar_time is older. Absent with past_time and when the radar has no value for now.',
      ),
    starts_at: z
      .string()
      .optional()
      .describe(
        'When rain next begins, ISO 8601: the first step at the threshold after a dry one. When it is raining now, this is the next rain after stops_at. Absent when none begins within the forecast, and with past_time.',
      ),
    stops_at: z
      .string()
      .optional()
      .describe(
        'When rain next ends, ISO 8601: the first dry step after rain. When it is dry now, this is the end of the rain that begins at starts_at. Absent when none ends within the forecast, and with past_time.',
      ),
    peak_mm_per_h: z
      .number()
      .describe('Highest rate of all steps returned, the measured ones included.'),
    total_next_2h_mm: z
      .number()
      .optional()
      .describe(
        'Rain in the two hours after radar_time, in mm. Absent when a step of the forecast has no value, and with past_time.',
      ),
    total_mm: z
      .number()
      .optional()
      .describe('Rain of all steps returned, in mm. Only with past_time.'),
  })
  .optional()
  .describe('What the steps come to. Absent when the radar has no data at the point.');

const outputSchema = z.object({
  resolved: resolvedOutput,
  status: z
    .enum(['rain', 'dry', 'outside_radar_area', 'no_radar_coverage'])
    .describe(
      'rain when any step reaches rain_threshold_mm_per_h, the past hour included, else dry. outside_radar_area and no_radar_coverage mean that the radar has no data at the point, not that it is dry.',
    ),
  radar_time: z
    .string()
    .optional()
    .describe(
      "Time of DWD's last measurement, ISO 8601, also with past_time. Absent outside the radar area.",
    ),
  summary: summaryOutput,
  rain_threshold_mm_per_h: z.number().describe('Rate from which on a step counts as rain.'),
  steps: z
    .array(
      z
        .object({
          time: z.string().describe('Time of the step, ISO 8601.'),
          minutes_from_radar_time: z
            .number()
            .describe('Minutes after the last measurement, negative before it.'),
          rain_mm_per_h: z.number().describe('Rain rate in mm per hour.'),
          kind: z
            .enum(['measured', 'forecast'])
            .describe('Measured by radar, or forecast by DWD from the last measurements.'),
        })
        .describe('One step of 5 minutes.'),
    )
    .describe('One row every 5 minutes. Empty when the radar has no data at the point.'),
  steps_missing: z
    .number()
    .describe('Steps of the period for which the radar has no value. They are not in steps.'),
  attribution: attributionOutput,
});
type Output = z.infer<typeof outputSchema>;

export const getRainRadar = tool(NAME, {
  description:
    "Get rain at one point from DWD's radar, every 5 minutes: the last hour measured and the next two hours forecast. Set past_time to read the hour before and after a moment in the last 72 hours instead. Values are rain rates in mm per hour for a 1 km cell; a town is read at its centre, so send coordinates for an exact spot.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    past_time: optionalText.describe(
      'A moment in the last 72 hours, as date and time: 2026-07-01T17:00, or with an offset 2026-07-01T15:00Z. A time without an offset is German time. Default: now.',
    ),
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
      reason: 'past_time_out_of_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'past_time is in the future or more than 72 hours ago, or the radar layer does not have it.',
      recovery:
        'Choose a past_time within the last 72 hours. For older rain use dwd_get_observations with element precipitation and interval 10min or hour.',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'past_time is no moment that exists, or a date without a time of day.',
      recovery:
        'Send past_time as a date and a time of day, such as 2026-07-01T17:00 for German time or 2026-07-01T15:00Z for UTC.',
    },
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
      when: 'The time limit of the call ran out before the radar answered.',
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
    const query = readLocation(input);
    if (!query) throw locationMissing();
    const moment = readMoment(input.past_time, now);
    if (typeof moment === 'string') throw ctx.fail('invalid_date', moment);
    const outOfRange = (why: string) =>
      ctx.fail('past_time_out_of_range', `past_time ${input.past_time} ${why}.`);
    if (moment && moment > now) throw outOfRange('is in the future');
    if (moment && now.getTime() - moment.getTime() > OLDEST_HOURS * HOUR_MS) {
      throw outOfRange(`is more than ${OLDEST_HOURS} hours ago`);
    }

    // The municipality of coordinates takes some seconds to find, and the radar needs only the point.
    const locating = resolvePointAnywhere(query, deadline);
    const { point } = query.by === 'point' ? query : await locating;
    const [location, series] = await Promise.all([
      locating,
      getRainSeries(point, moment, deadline),
    ]);
    if (!series) throw outOfRange("is not among the times that DWD's radar layer has");

    const { resolved } = location;
    const { radarTime, status, steps, stepsMissing } = series;
    const notice = [
      ...location.notices,
      isCentre(location)
        ? `Read at the centre of ${resolved.name}; send latitude and longitude for an exact spot.`
        : undefined,
      steps.length === 0
        ? 'The radar has no data here, which does not mean it is dry. dwd_get_weather gives the forecast.'
        : undefined,
      steps.length > 0 && stepsMissing > 0
        ? `The radar has no value for ${stepsMissing} of ${steps.length + stepsMissing} steps; status and summary cover only the others.`
        : undefined,
    ].filter((sentence) => sentence !== undefined);
    if (notice.length > 0) ctx.enrich.notice(notice.join(' '));

    return {
      resolved,
      status,
      ...(radarTime && { radar_time: toBerlinIso(radarTime) }),
      ...(steps.length > 0 && {
        summary: moment
          ? { peak_mm_per_h: peakRate(steps), total_mm: totalMm(steps) }
          : summarizeNow(steps, now),
      }),
      rain_threshold_mm_per_h: RAIN_THRESHOLD_MM_PER_H,
      steps: steps.map(({ at, kind, minutesFromRadarTime, rateMmPerH }) => ({
        time: toBerlinIso(at),
        minutes_from_radar_time: minutesFromRadarTime,
        rain_mm_per_h: rateMmPerH,
        kind,
      })),
      steps_missing: stepsMissing,
      attribution: [...new Set([ATTRIBUTION.data, ...location.attribution])],
    };
  },

  format(result) {
    const { attribution, resolved } = result;
    const text = joinBlocks([
      `## Rain radar for ${inline(resolved.name)}`,
      renderResolved(resolved),
      renderRain(result),
      renderSteps(result),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** The moment that `past_time` names, or a sentence on why it names none. */
function readMoment(text: string | undefined, now: Date): Date | string | undefined {
  if (text === undefined) return;
  try {
    const value = parseDateInput(text, { field: 'past_time', now });
    if (value.precision === 'instant') return value.instant;
    return `past_time needs a time of day, and ${JSON.stringify(text)} has none.`;
  } catch (error) {
    // The shared advice for dates is to send one without a time, which is refused here.
    if (hasReason(error, 'invalid_date')) return error.message;
    throw error;
  }
}

/** Coordinates and stations are exact spots; a town, quarter or lake is read at its centre. */
const isCentre = ({ resolved: { kind, matched_by } }: PointAnywhere): boolean =>
  matched_by !== 'coordinates' && kind !== 'station';

function summarizeNow(steps: readonly RainStep[], now: Date): NonNullable<Output['summary']> {
  const { rainingNow, startsAt, stopsAt } = findChanges(steps, now);
  const total = forecastMm(steps);
  return {
    ...(rainingNow !== undefined && { raining_now: rainingNow }),
    ...(startsAt && { starts_at: toBerlinIso(startsAt) }),
    ...(stopsAt && { stops_at: toBerlinIso(stopsAt) }),
    peak_mm_per_h: peakRate(steps),
    ...(total !== undefined && { total_next_2h_mm: total }),
  };
}

function renderRain({
  radar_time: radarTime,
  rain_threshold_mm_per_h: threshold,
  status,
  steps_missing: missing,
  summary,
}: Output): string {
  const none = missing > 0 ? 'not in the steps with a value' : 'none within the forecast';
  const { raining_now, starts_at, stops_at, total_mm, total_next_2h_mm } = summary ?? {};
  // With `past_time` the result says nothing about now, and neither does the text.
  const isAboutNow = summary !== undefined && total_mm === undefined;
  const ifKnown = (value: unknown, line: string) =>
    isAboutNow || value !== undefined ? line : undefined;
  return joinBlocks([
    '### Rain',
    factList([
      fact('Status', status),
      fact('Radar time', radarTime),
      fact('Counts as rain from', threshold, 'mm/h'),
      ifKnown(raining_now, fact('Raining now', raining_now)),
      ifKnown(starts_at, fact('Next start', starts_at ?? none)),
      ifKnown(stops_at, fact('Next stop', stops_at ?? none)),
      ifKnown(total_next_2h_mm, fact('Total of the next 2 hours', total_next_2h_mm, 'mm')),
      total_mm === undefined ? undefined : fact('Total of the steps', total_mm, 'mm'),
      summary && fact('Peak', summary.peak_mm_per_h, 'mm/h'),
    ]),
  ]);
}

function renderSteps({ steps, steps_missing: missing }: Output): string {
  return joinBlocks([
    '### Every 5 minutes',
    steps.length === 0
      ? 'No steps.'
      : renderTable(steps, [
          { heading: 'Time', show: ({ time }) => time },
          { heading: 'Minutes from radar time', show: (step) => step.minutes_from_radar_time },
          { heading: 'Rain (mm/h)', show: ({ rain_mm_per_h }) => rain_mm_per_h },
          { heading: 'Kind', show: ({ kind }) => kind },
        ]),
    factList([fact('Steps missing', missing)]),
  ]);
}
