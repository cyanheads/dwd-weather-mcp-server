/**
 * @fileoverview The notice of a result: its sentences joined into one, and the quoted line the text shows it in.
 * @module mcp-server/tools/render/notice
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { DWD_SOURCES, type DwdSource } from '@/services/dwd/source-status.js';
import { toUtc } from '@/services/reference/source-entries.js';
import { inline } from './markdown.js';

/** Distinguish a failed read from the product's issue and validity dates. */
export function refreshNotice(source: DwdSource, readAt: Date | undefined): string | undefined {
  if (!readAt) return;
  return `${DWD_SOURCES[source].title} — refresh failed. DWD may have newer data than the copy read at ${toUtc(readAt)}.`;
}

/** Keep source order stable across parallel reads, excluding products that could not be served. */
export function refreshNotices({ fallbacks }: Deadline, missing: readonly DwdSource[] = []) {
  return [...fallbacks.keys()]
    .filter((source) => !missing.includes(source))
    .sort()
    .map((source) => refreshNotice(source, fallbacks.get(source)));
}

/** The `enrichmentTrailer` of a tool with a notice. */
export const noticeTrailer = {
  notice: { render: (notice: string) => `> ${inline(notice)}` },
};

/** Sets the sentences that apply as the notice, and none when no sentence does. */
export function addNotice(
  ctx: { readonly enrich: { notice(text: string): void } },
  sentences: readonly (string | undefined)[],
): void {
  const notice = sentences.filter((sentence) => sentence !== undefined);
  if (notice.length > 0) ctx.enrich.notice(notice.join(' '));
}

const conjunction = new Intl.ListFormat('en-GB');

/** `a, b and c`, and nothing for no parts. */
export function listInWords(parts: readonly string[]): string {
  return conjunction.format(parts);
}
