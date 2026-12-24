/**
 * @fileoverview `dwd_get_warnings`: the official warnings in force for a place of any kind or for Germany, now or at a
 * moment of the last two days, in DWD's own words.
 * @module mcp-server/tools/definitions/get-warnings.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { startDeadline } from '@/services/dwd/deadline.js';
import { hasReason } from '@/services/dwd/dwd-errors.js';
import { GERMANY } from '@/services/places/regions.js';
import { resolveArea } from '@/services/places/resolve-location.js';
import { toBerlinIso } from '@/services/time/berlin-time.js';
import { type DateValue, parseDateInput } from '@/services/time/date-input.js';
import { nameAreas } from '@/services/warnings/warning-areas.js';
import {
  HAZARDS,
  hazardsOf,
  isWrittenInGermanOnly,
  kindOf,
  levelOf,
  unknownCodesOf,
} from '@/services/warnings/warning-codes.js';
import {
  mayLackWarnings,
  readNewestWarnings,
  readWarningsAt,
  WARNING_LANGUAGES,
  type WarningLanguage,
} from '@/services/warnings/warning-feed.js';
import {
  byImportance,
  countHazards,
  heightRangeOf,
  type PlaceWarning,
  passesFilters,
  warningsFor,
} from '@/services/warnings/warning-match.js';
import { highestLevelOf } from '@/services/warnings/warning-summary.js';
import { fact, factList, inline, joinBlocks, renderTable, tableCell } from '../render/markdown.js';
import { renderAttribution, renderResolved } from '../render/result-blocks.js';
import { ATTRIBUTION, attributionOutput } from '../schemas/attribution.js';
import { applyLimit, limitInput, offsetInput } from '../schemas/limit-input.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_get_warnings';
const DEFAULT_LIMIT = 10;
const MOST_WARNINGS = 100;
/** The cap of `limit` with `warning_id`, which pages the areas of one warning. */
const MOST_AREAS = 1000;
/** Names of areas shown with each warning of a list. */
const AREAS_IN_LIST = 20;

const level = z.number().describe('1 weather warning, 2 marked, 3 severe, 4 extreme.');
const hazard = z
  .string()
  .describe(
    `One of ${HAZARDS.join(', ')}. In capitals, a group of DWD that is none of these, as DWD writes it.`,
  );

const warningRow = z
  .object({
    id: z
      .string()
      .describe(
        "DWD's id, the same in every language. Send it as warning_id to read the names of all areas.",
      ),
    event: z.string().describe("DWD's name for the event."),
    event_code: z
      .string()
      .optional()
      .describe("DWD's event code. dwd_list_reference with topic warning_events explains it."),
    hazards: z.array(hazard).describe('What the warning is about.'),
    level: level.optional().describe('1 weather warning, 2 marked, 3 severe, 4 extreme.'),
    severity: z.string().describe('The level as DWD writes it: Minor, Moderate, Severe, Extreme.'),
    kind: z
      .enum(['warning', 'watch'])
      .optional()
      .describe('watch is early notice of severe weather that is not certain yet.'),
    headline: z.string().describe('Headline, word for word.'),
    description: z.string().describe('What is expected, word for word.'),
    instruction: z.string().optional().describe('Dangers and advice, word for word.'),
    sent: z.string().describe('When DWD issued the warning, German time.'),
    onset: z.string().describe('When the weather is expected to begin, German time.'),
    expires: z.string().optional().describe('When the warning ends, German time.'),
    open_ended: z
      .boolean()
      .describe('True when DWD set no end: the warning holds until DWD withdraws it.'),
    altitude_min_m: z
      .number()
      .optional()
      .describe('Applies only above this height in metres. Absent without a lower limit.'),
    altitude_max_m: z
      .number()
      .optional()
      .describe('Applies only below this height in metres. Absent without an upper limit.'),
    altitude_varies: z
      .boolean()
      .optional()
      .describe('True when the heights differ between the areas. The widest range is given.'),
    coverage: z
      .enum(['whole_place', 'part_of_place'])
      .optional()
      .describe('Whether all warning areas of the place are covered. Absent for Germany.'),
    areas_affected: z
      .number()
      .describe('Warning areas inside the place that are covered. A large city is several.'),
    area_names: z
      .array(z.string().describe('Municipality, city quarter or water area.'))
      .describe(
        'Covered areas inside the place, largest population first. A list of warnings shows 20 for each.',
      ),
    area_names_omitted: z
      .number()
      .optional()
      .describe(
        `How many names are left out here. Send the id as warning_id with limit ${MOST_AREAS} to read them all.`,
      ),
    parameters: z
      .array(
        z
          .object({
            name: z.string().describe('What is given, such as gusts.'),
            value: z.string().describe('Value with its unit, as DWD writes it.'),
          })
          .describe('One figure.'),
      )
      .describe('Figures DWD gives with the warning.'),
    is_update: z.boolean().describe('Whether it replaces an earlier warning.'),
    sender_name: z.string().describe('Office that issued it.'),
    standard_translation: z
      .boolean()
      .describe(
        'True when forecasters wrote this warning in German and the text here is a standard one.',
      ),
    unknown_codes: z
      .array(
        z
          .object({
            name: z.string().describe("Name of the code in DWD's file."),
            value: z.string().describe('The code as DWD writes it.'),
          })
          .describe('One code.'),
      )
      .optional()
      .describe('Codes this server has no meaning for. Absent when there are none.'),
    web: z.string().optional().describe("DWD's page on warnings."),
  })
  .describe('One warning.');

type WarningRow = z.infer<typeof warningRow>;

const outputSchema = z.object({
  resolved: resolvedOutput,
  status: z
    .enum(['warnings_active', 'no_active_warnings'])
    .describe(
      'Whether any official warning is in force for the place, before min_level and hazard.',
    ),
  snapshot_time: z.string().describe('When DWD wrote the file this was read from, German time.'),
  checked_at: z.string().describe('The moment the answer is for: now, or past_time.'),
  highest_level: level
    .optional()
    .describe('Highest level in force for the place, before min_level and hazard, 1 to 4.'),
  counts: z
    .array(
      z
        .object({
          hazard: hazard.optional(),
          level: level.optional(),
          count: z.number().describe('Number of warnings.'),
        })
        .describe('One hazard at one level.'),
    )
    .describe(
      'Everything in force for the place, before min_level and hazard. A warning about two hazards counts under both.',
    ),
  warnings: z
    .array(warningRow)
    .describe('Highest level first, then by onset. Only what min_level and hazard let through.'),
  next_offset: z
    .number()
    .optional()
    .describe('Offset of the next page of warnings, or of areas with warning_id.'),
  attribution: attributionOutput,
});

export const getWarnings = tool(NAME, {
  description:
    "Get the official DWD weather warnings in force for a town, district, state, coast or lake, or for all of Germany when no place is given. For the open sea use dwd_get_outlook with scope sea_warnings. Each warning has level 1 to 4, times, height range and DWD's own wording. status no_active_warnings means none is in force there at the time shown; dwd_get_outlook tells what forecasters still expect. Set past_time to see what was in force at a moment in the last 48 hours. Texts exist in German, English, Spanish and French.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    place: locationInput.place.describe(
      'German town, city quarter, district, state, coast or lake, such as Freiburg im Breisgau, Landkreis Harz, Bavaria, Nordfriesische Küste or Chiemsee. When several places share the name, add the district or state after a comma: Neuenkirchen, Steinfurt. Leave out for all of Germany or when sending coordinates.',
    ),
    min_level: z
      .number()
      .int()
      .min(1)
      .max(4)
      .default(1)
      .describe('Lowest level to return: 1 weather warning, 2 marked, 3 severe, 4 extreme.'),
    hazard: z
      .preprocess(enumText(HAZARDS), z.enum(HAZARDS).optional())
      .describe('Only warnings about this. Without it, all are returned.'),
    language: z
      .preprocess(enumText(WARNING_LANGUAGES), z.enum(WARNING_LANGUAGES).default('en'))
      .describe(
        'Language of the texts. Watches and warnings for coast, lakes, heat and UV are written in German; other languages carry a standard text for them.',
      ),
    past_time: optionalText.describe(
      'Show what was in force at this moment of the last 48 hours: German local time (2026-12-23T18:00) or ISO 8601 with an offset. Default now.',
    ),
    warning_id: optionalText.describe(
      `One warning, by the id of an earlier result, with the names of its areas in pages of limit: ${DEFAULT_LIMIT} unless limit says otherwise. min_level and hazard are not applied.`,
    ),
    limit: limitInput({
      cap: MOST_AREAS,
      capText: `${MOST_WARNINGS} warnings, or ${MOST_AREAS} areas with warning_id`,
      defaultValue: DEFAULT_LIMIT,
      description: 'Most warnings to return. With warning_id, most names of its areas.',
    }),
    offset: offsetInput(),
  }),

  output: outputSchema,

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
    totalCount: z
      .number()
      .optional()
      .describe('Warnings on all pages. With warning_id, the names of its areas on all pages.'),
    truncated: z.boolean().optional().describe('True when there is more than this page shows.'),
    shown: z.number().optional().describe('Warnings, or names of areas, on this page.'),
    cap: z.number().optional().describe('The limit this page was served with.'),
  },
  enrichmentTrailer: {
    notice: { render: (notice) => `> ${inline(notice)}` },
  },

  errors: [
    {
      reason: 'past_time_out_of_range',
      code: JsonRpcErrorCode.ValidationError,
      when: 'past_time is in the future, before the oldest file DWD keeps, or over an hour after the last file before it.',
      recovery:
        'Choose another past_time: not in the future, not before the oldest file and not in a gap that the message names. DWD publishes no older warnings.',
    },
    {
      reason: 'warning_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'warning_id is not in the file read.',
      recovery:
        'The warning has ended or was replaced. Call dwd_get_warnings with the place to see what is in force now.',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'past_time is no date and time that exists.',
      recovery:
        'Send past_time as a date with a time, such as 2026-12-23T18:00 for German local time, or with an offset such as 2026-12-23T17:00Z.',
    },
    {
      reason: 'sea_not_covered',
      code: JsonRpcErrorCode.ValidationError,
      when: "The place is an open-sea area, whose warnings are not in DWD's files.",
      recovery:
        "Call dwd_get_outlook with scope sea_warnings for DWD's warnings for the German Bight and the Western and Southern Baltic, or with scope sea for the forecast of every sea area. For the coast, repeat this call with a coast area such as Nordfriesische Küste.",
    },
    {
      reason: 'warnings_out_of_date',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'The newest file that could be read is over 60 minutes old.',
      recovery:
        'Whether a warning is in force cannot be said right now. Repeat the call in a few minutes, or read https://www.dwd.de/warnungen directly.',
      retryable: true,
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
      reason: 'outside_warning_area',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The coordinates are in no municipality, coast or lake area.',
      recovery:
        'DWD has no warning area at these coordinates. Name a coast or lake instead, such as Nordfriesische Küste; dwd_list_reference with topic regions lists them. For the open sea call dwd_get_outlook with scope sea_warnings.',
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
    const { hazard, language, min_level: minLevel, offset, warning_id: id } = input;
    const cap = id === undefined ? MOST_WARNINGS : MOST_AREAS;
    const limit = applyLimit({ cap, requested: input.limit, tool: NAME }, ctx);
    const location = readLocation(input) ?? { by: 'place' as const, place: GERMANY.name };
    const moment =
      input.past_time === undefined
        ? undefined
        : readMoment(input.past_time, (message) => ctx.fail('invalid_date', message));

    const [place, snapshot] = await Promise.all([
      resolveArea(location, deadline),
      moment ? readWarningsAt(moment, language, deadline) : readNewestWarnings(language, deadline),
    ]);
    if ('oldestFileAt' in snapshot) {
      const oldest = toBerlinIso(snapshot.oldestFileAt);
      throw ctx.fail(
        'past_time_out_of_range',
        `past_time is ${input.past_time}, which is not between DWD's oldest warning file, from ${oldest}, and now.`,
        { oldest_file: oldest },
      );
    }

    const checkedAt = moment ?? new Date();
    if ('lastFileAt' in snapshot) {
      const last = toBerlinIso(snapshot.lastFileAt);
      throw ctx.fail(
        'past_time_out_of_range',
        `DWD wrote no warning file in the hour before ${toBerlinIso(checkedAt)}, so it is not known what was in force then. The last one before is from ${last}.`,
        { last_file: last },
      );
    }
    const inForce = warningsFor(snapshot.warnings, place.cells, checkedAt).sort(byImportance);
    // DWD's CAP profile has codes for the open sea, but its files leave such warnings out while they are in force.
    if (place.resolved.kind === 'sea' && inForce.length === 0) {
      throw ctx.fail(
        'sea_not_covered',
        `DWD's warning files leave out the open sea, so they do not say whether a warning is in force for ${place.resolved.name}.`,
      );
    }
    const matches =
      id === undefined
        ? inForce.filter((warning) => passesFilters(warning, { hazard, minLevel }))
        : inForce.filter(({ warning }) => warning.id === id);
    if (id !== undefined && matches.length === 0) {
      const anywhere = warningsFor(snapshot.warnings, undefined, checkedAt);
      if (!anywhere.some(({ warning }) => warning.id === id)) {
        const file = toBerlinIso(snapshot.writtenAt);
        throw ctx.fail('warning_not_found', `DWD's file from ${file} has no warning ${id}.`);
      }
    }

    // A list pages its warnings and names some areas of each. A single warning pages the names of its areas.
    const page = id === undefined ? matches.slice(offset, offset + limit.value) : matches;
    const areas = await Promise.all(page.map((match) => nameAreas(match.areas)));
    const [first, most] = id === undefined ? [0, AREAS_IN_LIST] : [offset, limit.value];
    const warnings = page.map((match, index): WarningRow => {
      const names = areas[index]?.names ?? [];
      const omitted = id === undefined ? Math.max(0, names.length - AREAS_IN_LIST) : 0;
      return {
        ...toRow(match, language),
        area_names: names.slice(first, first + most),
        ...(omitted > 0 && { area_names_omitted: omitted }),
      };
    });
    const total = id === undefined ? matches.length : (areas[0]?.names.length ?? 0);
    const shown = id === undefined ? warnings.length : (warnings[0]?.area_names.length ?? 0);
    const hasMore = shown > 0 && offset + shown < total;

    const { name } = place.resolved;
    const file = toBerlinIso(snapshot.writtenAt);
    const asOf = moment ? toBerlinIso(moment) : file;
    const notice = [
      ...place.notices,
      limit.notice?.(shown),
      inForce.length === 0
        ? moment
          ? `No official warning was in force for ${name} at ${asOf}.`
          : `No official warning is in force for ${name} as of ${asOf}. dwd_get_outlook tells what DWD's forecasters still expect.`
        : undefined,
      id === undefined && inForce.length > 0 && matches.length === 0
        ? filteredNotice(inForce.length, minLevel, hazard)
        : undefined,
      id !== undefined && matches.length === 0
        ? `The warning ${id} ${moment ? 'was' : 'is'} in force, but not for ${name}.`
        : undefined,
      total > 0 && shown === 0
        ? `offset ${offset} is past the end: there are ${total}.`
        : undefined,
      moment && inForce.length > 0 ? `This is what was in force at ${asOf}, not now.` : undefined,
      standardTextNotice(warnings),
      mayLackWarnings(snapshot, checkedAt)
        ? `These are the warnings in DWD's file from ${file}. One issued after that is not among them.`
        : undefined,
      warnings.some(({ unknown_codes }) => unknown_codes)
        ? 'A warning here has codes this server does not know, listed in its unknown_codes. Go by its text.'
        : undefined,
    ].filter((sentence) => sentence !== undefined);
    if (notice.length > 0) ctx.enrich.notice(notice.join(' '));
    ctx.enrich.total(total);
    if (hasMore) ctx.enrich({ truncated: true, shown, cap: limit.value });

    const highestLevel = highestLevelOf(inForce);
    return {
      resolved: place.resolved,
      status: inForce.length > 0 ? ('warnings_active' as const) : ('no_active_warnings' as const),
      snapshot_time: file,
      checked_at: toBerlinIso(checkedAt),
      ...(highestLevel !== undefined && { highest_level: highestLevel }),
      counts: countHazards(inForce),
      warnings,
      ...(hasMore && { next_offset: offset + shown }),
      attribution: [
        ...new Set([
          ATTRIBUTION.texts,
          ATTRIBUTION.places,
          ...place.attribution,
          ...areas.flatMap(({ credits }) => credits),
        ]),
      ],
    };
  },

  format(result) {
    const { attribution, counts, next_offset, resolved, warnings } = result;
    const text = joinBlocks([
      '## Official warnings',
      renderResolved(resolved),
      '### In force',
      factList([
        fact('Status', result.status),
        fact('Highest level', counts.length === 0 ? 'none' : result.highest_level),
        fact('DWD file from', result.snapshot_time),
        fact('Checked for', result.checked_at),
      ]),
      counts.length === 0
        ? undefined
        : renderTable(counts, [
            { heading: 'Hazard', show: ({ hazard }) => hazard },
            { heading: 'Level', show: (row) => row.level },
            { heading: 'Warnings', show: ({ count }) => count },
          ]),
      ...(warnings.length === 0 ? ['No warning on this page.'] : warnings.map(renderWarning)),
      next_offset === undefined ? undefined : `**Next offset:** ${next_offset}`,
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** @param refuse makes the tool's own error, whose advice fits a moment better than the one for dates */
function readMoment(text: string, refuse: (message: string) => McpError): Date {
  let value: DateValue;
  try {
    value = parseDateInput(text, { field: 'past_time', now: new Date() });
  } catch (error) {
    throw hasReason(error, 'invalid_date') ? refuse(error.message) : error;
  }
  if (value.precision !== 'instant') {
    throw refuse(`past_time has no time of day: ${JSON.stringify(text)}.`);
  }
  return value.instant;
}

/** Everything of a warning but the names of its areas. */
function toRow(
  { areas, coversWholePlace, warning }: PlaceWarning,
  language: WarningLanguage,
): Omit<WarningRow, 'area_names' | 'area_names_omitted'> {
  const { eventCode, expires, instruction, web } = warning;
  const level = levelOf(warning.severity);
  const kind = kindOf(warning.urgency);
  const height = heightRangeOf(areas);
  const unknownCodes = unknownCodesOf(warning);
  return {
    id: warning.id,
    event: warning.event,
    ...(eventCode !== undefined && { event_code: eventCode }),
    hazards: hazardsOf(warning),
    ...(level !== undefined && { level }),
    severity: warning.severity,
    ...(kind && { kind }),
    headline: warning.headline,
    description: warning.description,
    ...(instruction !== undefined && { instruction }),
    sent: warning.sent,
    onset: warning.onset,
    ...(expires !== undefined && { expires }),
    open_ended: expires === undefined,
    ...(height.minM !== undefined && { altitude_min_m: height.minM }),
    ...(height.maxM !== undefined && { altitude_max_m: height.maxM }),
    ...(height.varies && { altitude_varies: true }),
    ...(coversWholePlace !== undefined && {
      coverage: coversWholePlace ? 'whole_place' : 'part_of_place',
    }),
    areas_affected: areas.length,
    parameters: warning.parameters.map((parameter) => ({ ...parameter })),
    is_update: warning.messageType === 'Update',
    sender_name: warning.senderName,
    standard_translation: language !== 'de' && isWrittenInGermanOnly(warning),
    ...(unknownCodes.length > 0 && { unknown_codes: unknownCodes }),
    ...(web !== undefined && { web }),
  };
}

/** At least one of the two filters is set: `min_level` is 1 when it isn't. */
function filteredNotice(count: number, minLevel: number, hazard: string | undefined): string {
  const [warnings, are] = count === 1 ? ['warning', 'is'] : ['warnings', 'are'];
  const filters = [
    ...(minLevel > 1 ? [{ input: 'min_level', leavesOut: `below level ${minLevel}` }] : []),
    ...(hazard === undefined ? [] : [{ input: 'hazard', leavesOut: 'for other hazards' }]),
  ];
  const leftOut = filters.map(({ leavesOut }) => leavesOut).join(' or ');
  const inputs = filters.map(({ input }) => input).join(' and ');
  return `${count} ${warnings} ${leftOut} ${are} in force; leave out ${inputs} to see ${count === 1 ? 'it' : 'them'}.`;
}

function standardTextNotice(warnings: readonly WarningRow[]): string | undefined {
  if (!warnings.some((row) => row.standard_translation)) return;
  return warnings.length === 1
    ? 'DWD wrote this warning in German only; the text here is its standard wording. Repeat the call with language de for the original.'
    : 'DWD wrote the warnings with standard_translation in German only; the text here is their standard wording. Repeat the call with language de for the original.';
}

function renderWarning(row: WarningRow): string {
  const names = row.area_names.map(inline).join('; ');
  const omitted = row.area_names_omitted;
  return joinBlocks([
    `### ${tableCell(row.event)}`,
    factList([
      fact('Level', row.level),
      fact('Severity', row.severity),
      fact('Kind', row.kind),
      fact('Hazards', row.hazards.length === 0 ? undefined : row.hazards.join(', ')),
      fact('Event code', row.event_code),
      fact('Begins', row.onset),
      row.expires === undefined ? undefined : fact('Ends', row.expires),
      fact('Open-ended', row.open_ended),
      row.altitude_min_m === undefined ? undefined : fact('Only above', row.altitude_min_m, 'm'),
      row.altitude_max_m === undefined ? undefined : fact('Only below', row.altitude_max_m, 'm'),
      row.altitude_varies === undefined
        ? undefined
        : fact('Heights differ by area', row.altitude_varies),
      row.coverage === undefined ? undefined : fact('Coverage', row.coverage),
      fact('Areas affected', row.areas_affected),
      `**Areas:** ${names || 'none on this page'}`,
      omitted === undefined ? undefined : fact('Area names left out here', omitted),
      fact('Issued', row.sent),
      fact('Replaces an earlier warning', row.is_update),
      fact('Issued by', row.sender_name),
      fact('Standard translation', row.standard_translation),
      ...(row.unknown_codes ?? []).map(({ name, value }) =>
        fact(`Unknown code ${inline(name)}`, value),
      ),
      row.web === undefined ? undefined : fact('Web', row.web),
      fact('Id', row.id),
    ]),
    'Headline:',
    fence(row.headline),
    'Description:',
    fence(row.description),
    ...(row.instruction === undefined ? [] : ['Instruction:', fence(row.instruction)]),
    row.parameters.length === 0
      ? undefined
      : renderTable(row.parameters, [
          { heading: 'Parameter', show: ({ name }) => name },
          { heading: 'Value', show: ({ value }) => value },
        ]),
  ]);
}

/** DWD's words, unchanged to the last space. */
const fence = (text: string): string => markdown().codeBlock(text).build().trimEnd();
