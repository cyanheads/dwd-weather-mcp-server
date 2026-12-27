/**
 * @fileoverview `dwd_list_reference`: what the inputs and codes of the other tools mean, and when each DWD source was
 * last read.
 * @module mcp-server/tools/definitions/list-reference.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { referenceWords } from '@/services/reference/filter-entries.js';
import { getReferenceList, REFERENCE_TOPICS } from '@/services/reference/reference-topics.js';
import { toUtc } from '@/services/reference/source-entries.js';
import { fact, inline, joinBlocks } from '../render/markdown.js';
import { noticeTrailer } from '../render/notice.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const referenceEntry = z
  .object({
    code: z
      .string()
      .describe(
        'The value or code as the tools take or return it. In weather_codes and quality two tables share numbers, told apart in details.',
      ),
    name: z.string().describe('What it is called or means.'),
    name_de: z
      .string()
      .optional()
      .describe('German name. Absent when there is none or when code is that name.'),
    description: z.string().describe('What it means for a result.'),
    details: z
      .record(
        z.string().describe('What is given, such as unit or level.'),
        z.string().describe('Its value.'),
      )
      .optional()
      .describe('Further facts by name. Absent when there are none.'),
  })
  .describe('One entry.');

export const listReference = tool('dwd_list_reference', {
  description:
    "Look up what this server's inputs and codes mean: climate elements and their intervals, forecast and report weather codes, quality flags, warning levels and event codes, regions, station id forms, data sources with their age, and attribution.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    topic: z
      .preprocess(enumText(REFERENCE_TOPICS), z.enum(REFERENCE_TOPICS))
      .describe(
        'What to look up. regions lists the states, coasts, lakes and seas. quality also has the values DWD withdrew. data_status shows when each source was last read and whether that failed.',
      ),
    filter: optionalText.describe(
      'Only entries that have all of these words, in any order: a code, a name such as Höchsttemperatur, or level 3 wind. German words find entries that have a German name.',
    ),
  }),

  output: z.object({
    topic: z.enum(REFERENCE_TOPICS).describe('The topic looked up.'),
    title: z.string().describe('Title of the list.'),
    summary: z.string().describe('Where the codes are used and how to read the entries.'),
    entries: z
      .array(referenceEntry)
      .describe('All entries of the topic, or those the filter keeps.'),
    data_status_as_of: z
      .string()
      .optional()
      .describe('The moment the ages in the entries refer to, in UTC. Only with data_status.'),
  }),

  enrichment: {
    notice: z.string().optional().describe('Says so when the filter matches nothing.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'filter_without_words',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The nonblank filter has no searchable words.',
      recovery: 'Send a code or name in filter, such as Bayern for regions, or omit filter.',
    },
  ],

  handler({ filter, topic }, ctx) {
    if (filter !== undefined && referenceWords(filter).length === 0) {
      throw ctx.fail('filter_without_words', 'filter needs at least one letter or digit.');
    }
    const now = new Date();
    const list = getReferenceList(topic, { filter, now });
    if (list.entries.length === 0) {
      ctx.enrich.notice(`Nothing under ${topic} matches; call without filter for the full list.`);
    }
    return {
      topic,
      ...list,
      ...(topic === 'data_status' && { data_status_as_of: toUtc(now) }),
    };
  },

  format({ data_status_as_of, entries, summary, title, topic }) {
    const text = joinBlocks([
      `## ${inline(title)}`,
      fact('Topic', topic),
      inline(summary),
      data_status_as_of === undefined ? undefined : fact('As of', data_status_as_of),
      entries.length > 0 ? entries.map(renderEntry).join('\n') : 'No entries.',
    ]);
    return [{ type: 'text', text }];
  },
});

/** Two lines: what the code means, and its details. */
function renderEntry(entry: z.infer<typeof referenceEntry>): string {
  const { code, description, details, name, name_de } = entry;
  const german = name_de === undefined ? '' : ` (German: ${inline(name_de)})`;
  const facts = Object.entries(details ?? {}).map(([label, value]) => fact(inline(label), value));
  return [
    `- ${fact(inline(code), name)}${german}. ${inline(description)}`,
    ...(facts.length > 0 ? [`  ${facts.join('; ')}`] : []),
  ].join('\n');
}
