/**
 * @fileoverview `dwd_get_rain_return_periods`: heavy rainfall return periods (1 to 100 years) and
 * per-period tolerances for one location from DWD's KOSTRA-DWD-2020 5 km grid, plus non-extrapolating
 * return-period bracketing for a caller-supplied rainfall amount.
 * @module mcp-server/tools/definitions/get-rain-return-periods.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type Deadline, startDeadline } from '@/services/dwd/deadline.js';
import { locationMissing } from '@/services/dwd/dwd-errors.js';
import { type KostraCell, pointToKostraCell } from '@/services/kostra/epsg3035.js';
import {
  DEFAULT_KOSTRA_DURATIONS,
  isKostraDuration,
  KOSTRA_DURATIONS,
  type KostraDuration,
} from '@/services/kostra/kostra-grid.js';
import {
  ASSESSMENT_STATUSES,
  assessRain,
  getKostraReturnPeriods,
  type KostraDurationValues,
  type RainAssessment,
} from '@/services/kostra/return-periods.js';
import type { GeoPoint } from '@/services/places/geo-point.js';
import {
  type LocationQuery,
  type PointAnywhere,
  resolvePointAnywhere,
} from '@/services/places/resolve-location.js';
import { fact, factList, inline, joinBlocks, renderTable } from '../render/markdown.js';
import { addNotice, noticeTrailer } from '../render/notice.js';
import { renderAttribution, renderResolved } from '../render/result-blocks.js';
import { attributionOutput, dataAttribution } from '../schemas/attribution.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';

const NAME = 'dwd_get_rain_return_periods';
const VALID_DURATIONS_LIST = KOSTRA_DURATIONS.join(', ');
const RAIN_DAY_DURATION_MIN = 1440;

const cellOutput = z
  .object({
    index_rc: z
      .string()
      .describe('Six-digit KOSTRA-DWD-2020 grid cell identifier (row × 1000 + col, zero-padded).'),
    row: z
      .number()
      .int()
      .describe('Zero-based grid row from north to south (0 to 299) on the 5 km EPSG:3035 grid.'),
    col: z
      .number()
      .int()
      .describe('Zero-based grid column from west to east (0 to 299) on the 5 km EPSG:3035 grid.'),
  })
  .describe('KOSTRA-DWD-2020 5 km grid cell covering the location.');

const returnPeriodEntryOutput = z
  .object({
    return_period_years: z
      .number()
      .int()
      .describe('Return period in years (1, 2, 3, 5, 10, 20, 30, 50 or 100).'),
    amount_mm: z
      .number()
      .describe('Expected rainfall depth in mm for this duration and return period.'),
    tolerance_pct: z
      .number()
      .int()
      .describe(
        'Per-period uncertainty tolerance in percent (±%) published by DWD for this cell, duration and return period.',
      ),
  })
  .describe('One return period entry.');

const durationRowOutput = z
  .object({
    duration_minutes: z.number().int().describe('Rainfall duration in minutes.'),
    duration_label: z
      .string()
      .describe('Readable duration label, such as 1 h, 24 h or 168 h (7 d).'),
    return_periods: z
      .array(returnPeriodEntryOutput)
      .describe('Return-period rainfall depths and tolerances from 1 to 100 years.'),
  })
  .describe('Return periods for one requested duration.');

const assessmentOutput = z
  .object({
    rain_mm: z.number().describe('The rainfall amount assessed, in mm.'),
    duration_minutes: z
      .number()
      .int()
      .describe('The single rainfall duration assessed, in minutes.'),
    status: z
      .enum(ASSESSMENT_STATUSES)
      .describe(
        'below_1_year (< 1a), exact (equals a published return period), between (between two adjacent return periods), or above_100_years (> 100a).',
      ),
    summary: z
      .string()
      .describe(
        'Plain-language return-period classification without extrapolating beyond 1–100 years.',
      ),
    return_period_years: z
      .number()
      .int()
      .optional()
      .describe('Matched return period in years. Only when status is exact.'),
    amount_mm: z
      .number()
      .optional()
      .describe('Matched return-period rainfall depth in mm. Only when status is exact.'),
    tolerance_pct: z
      .number()
      .int()
      .optional()
      .describe(
        'Tolerance in percent (±%) of the matched return period. Only when status is exact.',
      ),
    lower_return_period_years: z
      .number()
      .int()
      .optional()
      .describe(
        'Lower bracketing return period in years (100 for above_100_years). Present for between and above_100_years.',
      ),
    lower_amount_mm: z
      .number()
      .optional()
      .describe(
        'Rainfall depth in mm at the lower bracketing return period. Present for between and above_100_years.',
      ),
    lower_tolerance_pct: z
      .number()
      .int()
      .optional()
      .describe(
        'Tolerance in percent (±%) at the lower bracketing return period. Present for between and above_100_years.',
      ),
    upper_return_period_years: z
      .number()
      .int()
      .optional()
      .describe(
        'Upper bracketing return period in years (1 for below_1_year). Present for between and below_1_year.',
      ),
    upper_amount_mm: z
      .number()
      .optional()
      .describe(
        'Rainfall depth in mm at the upper bracketing return period. Present for between and below_1_year.',
      ),
    upper_tolerance_pct: z
      .number()
      .int()
      .optional()
      .describe(
        'Tolerance in percent (±%) at the upper bracketing return period. Present for between and below_1_year.',
      ),
  })
  .describe('Return-period classification of rain_mm against the single requested duration.');

const outputSchema = z.object({
  resolved: resolvedOutput,
  cell: cellOutput,
  durations: z
    .array(durationRowOutput)
    .describe('Return periods for each requested duration, in the order asked for.'),
  assessment: assessmentOutput.optional().describe('Present only when rain_mm was sent.'),
  attribution: attributionOutput,
});
type Output = z.infer<typeof outputSchema>;

export const getRainReturnPeriods = tool(NAME, {
  description:
    "Get heavy rainfall return periods (1 to 100 years) and per-period tolerances for one location in Germany from DWD's KOSTRA-DWD-2020 5 km grid, for durations from 5 minutes to 7 days. Send rain_mm with a single duration to bracket an observed or planned rainfall amount between return periods without extrapolating. A town is read at its centre, so send coordinates for an exact spot. For how a day or month ranks in one gauge's own record use dwd_get_station_climate.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    duration_minutes: z
      .array(z.number().int())
      .min(1)
      .max(100)
      .default([...DEFAULT_KOSTRA_DURATIONS])
      .describe(
        `Rainfall durations in minutes to return, default [60, 1440] (1 h and 24 h). Valid values (22): ${VALID_DURATIONS_LIST}. Duplicates are collapsed keeping order.`,
      ),
    rain_mm: z
      .number()
      .positive()
      .optional()
      .describe(
        'Observed or planned rainfall amount in mm (> 0) to bracket against the return periods of one duration. Requires duration_minutes to resolve to a single duration.',
      ),
  }),

  output: outputSchema,

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'invalid_duration',
      code: JsonRpcErrorCode.ValidationError,
      when: 'duration_minutes contains a duration that KOSTRA-DWD-2020 does not publish.',
      recovery: `Choose duration_minutes from the 22 KOSTRA-DWD-2020 durations: ${VALID_DURATIONS_LIST}.`,
    },
    {
      reason: 'rain_mm_requires_single_duration',
      code: JsonRpcErrorCode.ValidationError,
      when: 'rain_mm was sent while duration_minutes resolved to more than one duration (including the default [60, 1440]).',
      recovery:
        'Send duration_minutes with a single duration, such as [60] or [1440], when assessing rain_mm, or leave out rain_mm to read several durations.',
    },
    {
      reason: 'no_return_periods',
      code: JsonRpcErrorCode.NotFound,
      when: 'The coordinates lie outside the KOSTRA-DWD-2020 grid or on a sea or foreign cell with no published values.',
      recovery:
        'Send a place or coordinates on land in Germany or along its immediate border where KOSTRA-DWD-2020 has grid coverage.',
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
      when: 'The time limit of the call ran out before DWD answered.',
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

    const validDurations: KostraDuration[] = [];
    const invalidDurations: number[] = [];
    for (const minutes of new Set(input.duration_minutes)) {
      if (isKostraDuration(minutes)) validDurations.push(minutes);
      else invalidDurations.push(minutes);
    }
    if (invalidDurations.length > 0) {
      throw ctx.fail(
        'invalid_duration',
        `KOSTRA-DWD-2020 has no return periods for duration_minutes ${invalidDurations.join(', ')}. Valid durations (in minutes): ${VALID_DURATIONS_LIST}.`,
        { invalid_durations: invalidDurations, valid_durations: [...KOSTRA_DURATIONS] },
      );
    }

    if (input.rain_mm !== undefined && validDurations.length !== 1) {
      throw ctx.fail(
        'rain_mm_requires_single_duration',
        `rain_mm requires exactly one duration in duration_minutes, got ${validDurations.length} (${validDurations.join(', ')}).`,
        { durations: validDurations },
      );
    }

    const loaded = await resolveAndRead(query, validDurations, deadline);
    if (loaded.kind === 'off_grid') {
      const target = loaded.name
        ? `${loaded.name} (${loaded.point.latitude}, ${loaded.point.longitude})`
        : `Coordinates ${loaded.point.latitude}, ${loaded.point.longitude}`;
      throw ctx.fail('no_return_periods', `${target} lie outside the KOSTRA-DWD-2020 grid.`, {
        latitude: loaded.point.latitude,
        longitude: loaded.point.longitude,
      });
    }
    if (loaded.kind === 'nodata') {
      const target = loaded.name
        ? `${loaded.name} (${loaded.point.latitude}, ${loaded.point.longitude})`
        : `${loaded.point.latitude}, ${loaded.point.longitude}`;
      throw ctx.fail(
        'no_return_periods',
        `KOSTRA-DWD-2020 has no published return periods for cell ${loaded.cell.indexRc} at ${target}.`,
        {
          col: loaded.cell.col,
          index_rc: loaded.cell.indexRc,
          latitude: loaded.point.latitude,
          longitude: loaded.point.longitude,
          row: loaded.cell.row,
        },
      );
    }

    const { cell, location, rows } = loaded;
    const { resolved } = location;
    const [singleRow] = rows;
    const assessment =
      input.rain_mm !== undefined && singleRow
        ? formatAssessmentOutput(
            assessRain(input.rain_mm, singleRow.durationMinutes, singleRow.returnPeriods),
          )
        : undefined;

    addNotice(ctx, [
      ...location.notices,
      isCentre(location)
        ? `Read at the centre of ${resolved.name}; send latitude and longitude for an exact spot.`
        : undefined,
      validDurations.includes(RAIN_DAY_DURATION_MIN)
        ? 'A DWD rain day is a fixed 06:00–06:00 UTC window, whereas KOSTRA 24-hour (1440 min) return periods cover any 24 hours.'
        : undefined,
    ]);

    return {
      resolved,
      cell: {
        index_rc: cell.indexRc,
        row: cell.row,
        col: cell.col,
      },
      durations: rows.map(({ durationLabel, durationMinutes, returnPeriods }) => ({
        duration_minutes: durationMinutes,
        duration_label: durationLabel,
        return_periods: returnPeriods.map(({ amountMm, returnPeriodYears, tolerancePct }) => ({
          return_period_years: returnPeriodYears,
          amount_mm: amountMm,
          tolerance_pct: tolerancePct,
        })),
      })),
      ...(assessment && { assessment }),
      attribution: dataAttribution({ place: location }),
    };
  },

  format(result) {
    const { assessment, attribution, cell, durations, resolved } = result;
    const text = joinBlocks([
      `## Heavy rain return periods for ${inline(resolved.name)}`,
      renderResolved(resolved),
      renderCell(cell),
      assessment && renderAssessment(assessment),
      renderDurations(durations),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

type LoadedResult =
  | { readonly kind: 'off_grid'; readonly name?: string; readonly point: GeoPoint }
  | {
      readonly cell: KostraCell;
      readonly kind: 'nodata';
      readonly name?: string;
      readonly point: GeoPoint;
    }
  | {
      readonly cell: KostraCell;
      readonly kind: 'ok';
      readonly location: PointAnywhere;
      readonly rows: readonly KostraDurationValues[];
    };

/**
 * Checks grid bounds before any HTTP call for bare coordinates, runs municipality resolution in
 * parallel with KOSTRA archive loading when on-grid, and cancels the municipality lookup cleanly
 * if KOSTRA fails or has no values at the cell.
 */
async function resolveAndRead(
  query: LocationQuery,
  durations: readonly KostraDuration[],
  deadline: Deadline,
): Promise<LoadedResult> {
  if (query.by === 'point') {
    const cell = pointToKostraCell(query.point);
    if (!cell) return { kind: 'off_grid', point: query.point };

    const locateAbort = new AbortController();
    const locating = resolvePointAnywhere(query, {
      ...deadline,
      signal: AbortSignal.any([deadline.signal, locateAbort.signal]),
    });
    let rows: readonly KostraDurationValues[] | undefined;
    try {
      rows = await getKostraReturnPeriods(cell, durations, deadline);
    } catch (error) {
      locateAbort.abort();
      await settle(locating);
      throw error;
    }
    if (!rows) {
      locateAbort.abort();
      await settle(locating);
      return { cell, kind: 'nodata', point: query.point };
    }
    const location = await locating;
    return { cell, kind: 'ok', location, rows };
  }

  const location = await resolvePointAnywhere(query, deadline);
  const cell = pointToKostraCell(location.point);
  if (!cell) return { kind: 'off_grid', name: location.resolved.name, point: location.point };
  const rows = await getKostraReturnPeriods(cell, durations, deadline);
  if (!rows) {
    return { cell, kind: 'nodata', name: location.resolved.name, point: location.point };
  }
  return { cell, kind: 'ok', location, rows };
}

function settle(promise: Promise<unknown>): Promise<void> {
  return promise.then(
    () => undefined,
    () => undefined,
  );
}

/** Coordinates and stations are exact spots; a town, quarter or lake is read at its centre. */
const isCentre = ({ resolved: { kind, matched_by } }: PointAnywhere): boolean =>
  matched_by !== 'coordinates' && kind !== 'station';

function formatAssessmentOutput(assessment: RainAssessment): NonNullable<Output['assessment']> {
  return {
    rain_mm: assessment.rainMm,
    duration_minutes: assessment.durationMinutes,
    status: assessment.status,
    summary: assessment.summary,
    ...(assessment.returnPeriodYears !== undefined && {
      return_period_years: assessment.returnPeriodYears,
    }),
    ...(assessment.amountMm !== undefined && { amount_mm: assessment.amountMm }),
    ...(assessment.tolerancePct !== undefined && { tolerance_pct: assessment.tolerancePct }),
    ...(assessment.lowerReturnPeriodYears !== undefined && {
      lower_return_period_years: assessment.lowerReturnPeriodYears,
    }),
    ...(assessment.lowerAmountMm !== undefined && { lower_amount_mm: assessment.lowerAmountMm }),
    ...(assessment.lowerTolerancePct !== undefined && {
      lower_tolerance_pct: assessment.lowerTolerancePct,
    }),
    ...(assessment.upperReturnPeriodYears !== undefined && {
      upper_return_period_years: assessment.upperReturnPeriodYears,
    }),
    ...(assessment.upperAmountMm !== undefined && { upper_amount_mm: assessment.upperAmountMm }),
    ...(assessment.upperTolerancePct !== undefined && {
      upper_tolerance_pct: assessment.upperTolerancePct,
    }),
  };
}

function renderCell({ col, index_rc, row }: Output['cell']): string {
  return joinBlocks([
    '### Grid cell',
    factList([fact('Index RC', index_rc), fact('Row', row), fact('Column', col)]),
  ]);
}

function renderAssessment(assessment: NonNullable<Output['assessment']>): string {
  return joinBlocks([
    '### Rain assessment',
    factList([
      fact('Rain assessed', assessment.rain_mm, 'mm'),
      fact('Duration', assessment.duration_minutes, 'min'),
      fact('Status', assessment.status),
      fact('Summary', assessment.summary),
      assessment.return_period_years === undefined
        ? undefined
        : fact('Matched return period', assessment.return_period_years, 'years'),
      assessment.amount_mm === undefined
        ? undefined
        : fact('Matched amount', assessment.amount_mm, 'mm'),
      assessment.tolerance_pct === undefined
        ? undefined
        : fact('Matched tolerance', `±${assessment.tolerance_pct}%`),
      assessment.lower_return_period_years === undefined
        ? undefined
        : fact('Lower return period', assessment.lower_return_period_years, 'years'),
      assessment.lower_amount_mm === undefined
        ? undefined
        : fact('Lower amount', assessment.lower_amount_mm, 'mm'),
      assessment.lower_tolerance_pct === undefined
        ? undefined
        : fact('Lower tolerance', `±${assessment.lower_tolerance_pct}%`),
      assessment.upper_return_period_years === undefined
        ? undefined
        : fact('Upper return period', assessment.upper_return_period_years, 'years'),
      assessment.upper_amount_mm === undefined
        ? undefined
        : fact('Upper amount', assessment.upper_amount_mm, 'mm'),
      assessment.upper_tolerance_pct === undefined
        ? undefined
        : fact('Upper tolerance', `±${assessment.upper_tolerance_pct}%`),
    ]),
  ]);
}

function renderDurations(durations: Output['durations']): string {
  return joinBlocks([
    '### Return periods',
    ...durations.map(({ duration_label, duration_minutes, return_periods }) =>
      joinBlocks([
        `#### ${inline(duration_label)} · ${duration_minutes} min`,
        renderTable(return_periods, [
          {
            heading: 'Return period (years)',
            show: ({ return_period_years }) => return_period_years,
          },
          { heading: 'Amount (mm)', show: ({ amount_mm }) => amount_mm },
          { heading: 'Tolerance (±%)', show: ({ tolerance_pct }) => tolerance_pct },
        ]),
      ]),
    ),
  ]);
}
