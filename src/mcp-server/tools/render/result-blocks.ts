/**
 * @fileoverview Markdown of the blocks that several tools have: what the location was taken to mean, the SQL table, and
 * the credits.
 * @module mcp-server/tools/render/result-blocks
 */

import type { z } from '@cyanheads/mcp-ts-core';
import type { stagedTableOutput } from '@/services/canvas/stage-table.js';
import type { resolvedOutput } from '../schemas/resolved-output.js';
import { fact, factList, inline, joinBlocks, renderTable } from './markdown.js';

export function renderResolved(resolved: z.infer<typeof resolvedOutput>): string {
  return joinBlocks([
    '### Place',
    factList([
      fact('Sent', resolved.input),
      fact('Name', resolved.name),
      fact('Kind', resolved.kind),
      fact('District', resolved.district),
      fact('State', resolved.state),
      fact('Latitude', resolved.latitude),
      fact('Longitude', resolved.longitude),
      fact('Matched by', resolved.matched_by),
      resolved.merged_into === undefined ? undefined : fact('Merged into', resolved.merged_into),
      `**Also matches:** ${resolved.also_matches.length === 0 ? 'nothing else' : resolved.also_matches.map(inline).join('; ')}`,
    ]),
  ]);
}

export function renderStagedTable(table: z.infer<typeof stagedTableOutput>): string {
  return joinBlocks([
    '### SQL table',
    factList([
      fact('Name', table.name),
      fact('Rows', table.row_count),
      fact('Expires', table.expires_at),
      fact('Next step', table.next_step),
    ]),
    renderTable(table.columns, [
      { heading: 'Column', show: ({ name }) => name },
      { heading: 'Type', show: ({ type }) => type },
    ]),
  ]);
}

/** Nothing on the last page. */
export function renderNextOffset(nextOffset: number | undefined): string | undefined {
  return nextOffset === undefined ? undefined : fact('Next offset', nextOffset);
}

/** The last block of every result. */
export function renderAttribution(lines: readonly string[]): string {
  return joinBlocks(['### Credits', factList(lines.map(inline))]);
}
