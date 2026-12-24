/**
 * @fileoverview Reader for DWD's delimited text: the CSV of the map servers and the semicolon files.
 * @module src/services/dwd/delimited-text
 */

import { upstreamChanged } from './dwd-errors.js';

const QUOTE = '"'.charCodeAt(0);
const LINE_FEED = '\n'.charCodeAt(0);
const CARRIAGE_RETURN = '\r'.charCodeAt(0);

/**
 * Yields the rows below the header line, each with the columns asked for, found by their trimmed
 * header names. Quotes follow RFC 4180, line ends are LF or CRLF, unquoted values are trimmed and
 * blank lines skipped. Cut off a title line above the header before calling, and go through the rows
 * inside the request's `parse`.
 *
 * Throws `upstream_changed` for a missing column, which it names, for a row with another number of
 * fields than the header, and for text without a line break at its end, which was cut off.
 */
export function* readDelimited<C extends string>(
  text: string,
  delimiter: ',' | ';',
  columns: readonly C[],
): Generator<Record<C, string>> {
  const lines = readLines(text, delimiter);
  const header = lines.next();
  if (header.done) throw upstreamChanged('the table is empty, without even a header.');

  const names = header.value;
  const positions = columns.map((column) => {
    const position = names.indexOf(column);
    if (position === -1) throw upstreamChanged(`the column ${column} is missing.`, { column });
    return [column, position] as const;
  });
  let row = 0;
  for (const fields of lines) {
    row++;
    if (fields.length !== names.length) {
      throw upstreamChanged(
        `row ${row} has ${fields.length} fields where the header has ${names.length}.`,
      );
    }
    yield Object.fromEntries(
      positions.map(([column, position]) => [column, fields[position]]),
    ) as Record<C, string>;
  }
}

/** Splits text into the fields of each line, in one pass over its characters. */
function* readLines(text: string, delimiter: string): Generator<string[]> {
  const separator = delimiter.charCodeAt(0);
  let at = 0;
  while (at < text.length) {
    const fields: string[] = [];
    let lineEnded = false;
    while (!lineEnded) {
      let value: string;
      if (text.charCodeAt(at) === QUOTE) {
        const end = closingQuote(text, at + 1);
        value = text.slice(at + 1, end).replaceAll('""', '"');
        at = end + 1;
        if (text.charCodeAt(at) === CARRIAGE_RETURN) at++;
      } else {
        const start = at;
        let code = text.charCodeAt(at);
        while (code !== separator && code !== LINE_FEED && at < text.length) {
          code = text.charCodeAt(++at);
        }
        value = text.slice(start, at).trim();
      }
      fields.push(value);

      const next = text.charCodeAt(at);
      if (next !== separator && next !== LINE_FEED) {
        throw upstreamChanged(
          at >= text.length ? 'the table is cut off.' : 'a quoted field is not closed properly.',
        );
      }
      lineEnded = next === LINE_FEED;
      at++;
    }
    if (fields.length > 1 || fields[0] !== '') yield fields;
  }
}

function closingQuote(text: string, from: number): number {
  let end = text.indexOf('"', from);
  while (end !== -1 && text.charCodeAt(end + 1) === QUOTE) end = text.indexOf('"', end + 2);
  if (end === -1) throw upstreamChanged('the table is cut off.');
  return end;
}
