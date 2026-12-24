/**
 * @fileoverview The notice of a result: its sentences joined into one, and the quoted line the text shows it in.
 * @module mcp-server/tools/render/notice
 */

import { inline } from './markdown.js';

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
