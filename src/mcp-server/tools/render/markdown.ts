/**
 * @fileoverview Pieces of Markdown that every tool's `format()` is built from. They keep the
 * text of a result equal to its structured content: a value reads back as it was, and a value
 * that is absent says so.
 * @module mcp-server/tools/render/markdown
 */

import { escapeMarkdownInline, markdown } from '@cyanheads/mcp-ts-core/utils';

/** What stands in the text for a value DWD did not give. */
export const NOT_AVAILABLE = 'not available';

/** A value that a field of a result can hold in one place. */
export type Scalar = boolean | number | string;

/** A column of a table: its heading, and what it shows of a row. */
export interface Column<Row> {
  readonly heading: string;
  readonly show: (row: Row) => Scalar | null | undefined;
}

/**
 * A value for running text, a heading, a list item or a table cell. It stays on one line: a line
 * break is written as a numeric reference, which reads back as the line break.
 */
export function inline(value: Scalar | null | undefined): string {
  if (value === null || value === undefined) return NOT_AVAILABLE;
  return String(value)
    .split(/(\r\n|\r|\n)/)
    .map((part, index) => (index % 2 === 0 ? escapeMarkdownInline(part) : toReferences(part)))
    .join('');
}

/** `**Label:** value`, with the unit after a value that is there. */
export function fact(label: string, value: Scalar | null | undefined, unit?: string): string {
  const isThere = value !== null && value !== undefined;
  return `**${label}:** ${inline(value)}${isThere && unit !== undefined ? ` ${unit}` : ''}`;
}

/** One {@link fact} to a line, as a list. What is `undefined` is left out. */
export function factList(facts: readonly (string | undefined)[]): string {
  return facts
    .filter((line) => line !== undefined)
    .map((line) => `- ${line}`)
    .join('\n');
}

/** A table of one or more rows. */
export function renderTable<Row>(rows: readonly Row[], columns: readonly Column<Row>[]): string {
  return markdown()
    .table(
      columns.map(({ heading }) => inline(heading)),
      rows.map((row) => columns.map(({ show }) => inline(show(row)))),
    )
    .build()
    .trimEnd();
}

/** Text in a fenced block, which keeps it unchanged to the last space. */
export function codeBlock(text: string, language?: string): string {
  return markdown().codeBlock(text, language).build().trimEnd();
}

/** Blocks with an empty line between them. What is `undefined` is left out. */
export function joinBlocks(blocks: readonly (string | undefined)[]): string {
  return blocks.filter((block) => block !== undefined && block !== '').join('\n\n');
}

function toReferences(lineBreak: string): string {
  return lineBreak.replaceAll('\r', '&#13;').replaceAll('\n', '&#10;');
}
