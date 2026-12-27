/**
 * @fileoverview `dwd_get_outlook`: what DWD's forecasters write for a state, for Germany, for sea and coast, and their
 * warnings for the open sea, word for word.
 * @module mcp-server/tools/definitions/get-outlook.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import { startDeadline } from '@/services/dwd/deadline.js';
import {
  OUTLOOK_LANGUAGES,
  OUTLOOK_SCOPES,
  type Outlook,
  type OutlookScope,
  type OutlookSection,
  readBulletin,
  readStateOutlooks,
  SECTION_IDS,
  type SectionId,
  WHOLE_TEXT,
} from '@/services/outlook/outlook-texts.js';
import { resolveState } from '@/services/places/resolve-location.js';
import { toBerlinIso } from '@/services/time/berlin-time.js';
import { codeBlock, fact, factList, inline, joinBlocks } from '../render/markdown.js';
import { addNotice, noticeTrailer } from '../render/notice.js';
import { renderAttribution, renderResolved } from '../render/result-blocks.js';
import { attributionOutput } from '../schemas/attribution.js';
import { locationInput, readLocation } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { enumText } from '../schemas/text-input.js';

const NAME = 'dwd_get_outlook';
const HOUR_MS = 3_600_000;

const STATE_SECTIONS: readonly SectionId[] = ['headline', 'pattern', 'hazards'];
const OVERVIEW_SECTIONS: readonly SectionId[] = ['headline'];

const sectionId = z.enum([...SECTION_IDS, WHOLE_TEXT]);

const section = z
  .object({
    id: sectionId.describe(
      'Kind of section. bulletin stands for the whole text of a sea or coast bulletin.',
    ),
    source_id: z
      .string()
      .describe("DWD's id of the section, such as WARND1, or name of the text, such as FQEN70."),
    title: z.string().describe("DWD's title."),
    from: z.string().optional().describe('Start of the time the section is about, German time.'),
    to: z.string().optional().describe('End of the time the section is about, German time.'),
    text: z.string().describe('The text, word for word with its line breaks.'),
  })
  .describe('One section.');

const outlookRow = z
  .object({
    region: z.string().describe('Region the text is about.'),
    office: z.string().optional().describe('DWD office that wrote it, where the file names it.'),
    issued_at: z.string().describe('When DWD issued the text, German time.'),
    valid_from: z.string().optional().describe('Start of validity, German time.'),
    valid_to: z.string().optional().describe('End of validity, German time.'),
    language: z
      .string()
      .describe(
        'Language of the text: de or en. en, de for sea_warnings, which has the open sea in English and the coasts in German.',
      ),
    sections: z.array(section).describe("The sections asked for, in DWD's order."),
    sections_available: z
      .array(sectionId.describe('Kind of section.'))
      .describe('Every kind of section the text has today, to choose from with sections.'),
  })
  .describe('One text.');

type OutlookRow = z.infer<typeof outlookRow>;

const outputSchema = z.object({
  resolved: resolvedOutput
    .optional()
    .describe('What the place was taken to mean. Only with scope state.'),
  outlooks: z
    .array(outlookRow)
    .describe(
      'One text. Two for Bavaria: DWD writes one for the north and one for the south and does not say which districts belong to which.',
    ),
  attribution: attributionOutput,
});

export const getOutlook = tool(NAME, {
  description:
    "Read what DWD's forecasters write, in their own words: the outlook for a federal state with expected hazards and the coming days, the national weather overview for the next three or the following days, the sea and coast bulletins, or the strong wind, gale and storm warnings for the German Bight and the Western and Southern Baltic (scope sea_warnings). State and national texts are in German only; sea bulletins also in English. Use it for what may come before a warning exists.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    scope: z
      .preprocess(enumText(OUTLOOK_SCOPES), z.enum(OUTLOOK_SCOPES).default('state'))
      .describe(
        'Which text. state: outlook for the state of the place. germany_short_range: overview for the next three days. germany_medium_range: overview for the days after. sea: forecast for the North Sea and Baltic Sea. coast: forecast for the German coasts. sea_warnings: warnings for the German Bight, the Western and Southern Baltic and the coasts.',
      ),
    ...locationInput,
    place: locationInput.place.describe(
      'German state, such as Bavaria, or a town, village, city quarter or district, which gives the outlook of its state. When several places share the name, add the district or state after a comma: Neuenkirchen, Steinfurt. Only with scope state, which needs it or coordinates.',
    ),
    sections: z
      .array(
        z
          .preprocess(enumText(SECTION_IDS), z.enum(SECTION_IDS))
          .describe(
            'headline: summary. pattern: weather situation. hazards: expected dangerous weather. forecast: the coming days. road: road weather. details: the long part of a national overview, 10 to 16 KB.',
          ),
      )
      .optional()
      .describe(
        'Sections to return. Default: headline, pattern and hazards for a state, headline for Germany. Germany has headline and details. A state normally has headline, pattern, hazards, forecast and road. Other state sections appear under details. Ignored for sea, coast and sea_warnings, which are returned whole.',
      ),
    language: z
      .preprocess(enumText(OUTLOOK_LANGUAGES), z.enum(OUTLOOK_LANGUAGES).default('en'))
      .describe('Language for sea and coast. The other texts exist once and ignore it.'),
  }),

  output: outputSchema,

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'place_not_used',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A place or coordinates were sent with a scope other than state.',
      recovery: 'Remove the place, or use scope state to get the outlook for the state it is in.',
    },
    {
      reason: 'location_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Scope state without a place or coordinates.',
      recovery:
        'Repeat the call with place (a German state, town or city quarter) or with both latitude and longitude. The other scopes need no place.',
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
      reason: 'place_has_no_state',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The place is all of Germany, a sea or a coast.',
      recovery:
        'For all of Germany repeat the call with scope germany_short_range or germany_medium_range, for the sea or a coast with scope sea, coast or sea_warnings, each without a place.',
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
    const { language, latitude, longitude, place, scope, sections } = input;

    if (scope !== 'state') {
      if (place !== undefined || latitude !== undefined || longitude !== undefined) {
        throw ctx.fail('place_not_used', `scope ${scope} is one text for all places.`);
      }
      const outlook = await readBulletin(scope, language, deadline);
      const chosen = chooseSections(scope, sections);
      addNotice(ctx, noticesOn([outlook], { chosen, scope }));
      return { outlooks: [toRow(outlook, chosen)], attribution: [ATTRIBUTION.texts] };
    }

    const location = readLocation(input);
    if (!location) {
      throw ctx.fail('location_missing', 'scope state needs a place or coordinates.');
    }
    const { attribution, notices, resolved, state } = await resolveState(location, deadline);
    const { outlooks, unread } = await readStateOutlooks(state, deadline);
    const chosen = chooseSections(scope, sections);
    addNotice(ctx, [
      ...notices,
      ...noticesOn(outlooks, { chosen, scope }),
      ...unread.map(
        (region) =>
          `DWD's outlook for ${region} could not be read just now, so only the other half of ${state.name} is here.`,
      ),
    ]);
    return {
      resolved,
      outlooks: outlooks.map((outlook) => toRow(outlook, chosen)),
      attribution: [ATTRIBUTION.texts, ...attribution],
    };
  },

  format({ attribution, outlooks, resolved }) {
    const text = joinBlocks([
      "## Text of DWD's forecasters",
      resolved && renderResolved(resolved),
      ...outlooks.map(renderOutlook),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** @returns `undefined` for a text that is returned whole */
function chooseSections(
  scope: OutlookScope,
  sections: readonly SectionId[] | undefined,
): readonly SectionId[] | undefined {
  switch (scope) {
    case 'coast':
    case 'sea':
    case 'sea_warnings':
      return;
    case 'germany_medium_range':
    case 'germany_short_range':
      return sections?.length ? sections : OVERVIEW_SECTIONS;
    case 'state':
      return sections?.length ? sections : STATE_SECTIONS;
    default:
      return scope satisfies never;
  }
}

/** Each kind of section once, in DWD's order. */
const kindsIn = ({ sections }: Outlook) => [...new Set(sections.map(({ id }) => id))];

/** DWD writes the warnings for the sea every three hours, the other texts at least once a day. */
const notableAgeHours = (scope: OutlookScope): number => (scope === 'sea_warnings' ? 6 : 24);

function noticesOn(
  outlooks: readonly Outlook[],
  { chosen, scope }: { chosen: readonly SectionId[] | undefined; scope: OutlookScope },
): string[] {
  const now = Date.now();
  return outlooks.flatMap((outlook) => {
    // Two texts need to be told apart.
    const forRegion = outlooks.length > 1 ? ` for ${outlook.region}` : '';
    const the = forRegion === '' ? 'This' : 'The';
    const available = kindsIn(outlook);
    const missing = [...new Set(chosen)].filter((id) => !available.includes(id));
    const unsupported = missing.filter((id) =>
      scope === 'state' ? id === 'details' : id !== 'headline' && id !== 'details',
    );
    const ageHours = Math.floor((now - outlook.issuedAt.getTime()) / HOUR_MS);
    return [
      ...missing
        .filter((id) => !unsupported.includes(id))
        .map(
          (id) =>
            `DWD's text${forRegion} has no ${id} section today${available.length > 0 ? `; available: ${available.join(', ')}` : ''}.`,
        ),
      unsupported.length === 0
        ? undefined
        : scope === 'state'
          ? `State outlooks${forRegion} normally have no details section. The usual sections are headline, pattern, hazards, forecast and road.`
          : `National outlooks support only headline and details. Unsupported sections: ${unsupported.join(', ')}.`,
      ageHours >= notableAgeHours(scope)
        ? `${the} text${forRegion} was issued ${ageHours} hours ago.`
        : undefined,
      outlook.validTo && outlook.validTo.getTime() < now
        ? `${the} outlook${forRegion} has expired.`
        : undefined,
      outlook.stale
        ? `DWD could not be read again just now, so there may be a newer text${forRegion}.`
        : undefined,
    ].filter((sentence) => sentence !== undefined);
  });
}

function toRow(outlook: Outlook, chosen: readonly SectionId[] | undefined): OutlookRow {
  const { office, sections, validFrom, validTo } = outlook;
  const wanted: ReadonlySet<string> | undefined = chosen && new Set(chosen);
  return {
    region: outlook.region,
    ...(office !== undefined && { office }),
    issued_at: toBerlinIso(outlook.issuedAt),
    ...(validFrom && { valid_from: toBerlinIso(validFrom) }),
    ...(validTo && { valid_to: toBerlinIso(validTo) }),
    language: outlook.language,
    sections: sections.filter(({ id }) => wanted?.has(id) ?? true).map(toSectionRow),
    sections_available: kindsIn(outlook),
  };
}

const toSectionRow = ({
  from,
  id,
  sourceId,
  text,
  title,
  to,
}: OutlookSection): OutlookRow['sections'][number] => ({
  id,
  source_id: sourceId,
  title,
  ...(from && { from: toBerlinIso(from) }),
  ...(to && { to: toBerlinIso(to) }),
  text,
});

function renderOutlook(row: OutlookRow): string {
  return joinBlocks([
    `### ${inline(row.region)}`,
    factList([
      row.office === undefined ? undefined : fact('Office', row.office),
      fact('Issued', row.issued_at),
      row.valid_from === undefined ? undefined : fact('Valid from', row.valid_from),
      row.valid_to === undefined ? undefined : fact('Valid to', row.valid_to),
      fact('Language', row.language),
      fact('Sections available', row.sections_available.join(', ')),
    ]),
    ...(row.sections.length === 0
      ? ['None of the sections asked for is in this text.']
      : row.sections.map(renderSection)),
  ]);
}

function renderSection({ from, id, source_id, text, title, to }: OutlookRow['sections'][number]) {
  return joinBlocks([
    `#### ${inline(title)}`,
    factList([
      fact('Section', id),
      fact("DWD's id", source_id),
      from === undefined ? undefined : fact('From', from),
      to === undefined ? undefined : fact('To', to),
    ]),
    codeBlock(text),
  ]);
}
