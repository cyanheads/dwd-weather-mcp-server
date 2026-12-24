/**
 * @fileoverview Reader for DWD's delimited text: the CSV of the map servers and the semicolon files.
 * @module services/dwd/delimited-text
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
export function readDelimited<C extends string>(
  text: string,
  delimiter: ',' | ';',
  columns: readonly C[],
): Generator<Record<C, string>> {
  return new TableReader(delimiter, columns).read(text);
}

/** Reads a table that comes in pieces, by the rules of {@link readDelimited}. */
export class TableReader<C extends string> {
  readonly #columns: readonly C[];
  readonly #delimiter: ',' | ';';
  /** How many fields the header has, and where the columns are. Known from the first piece on. */
  #layout?: { readonly fieldCount: number; readonly positions: readonly (readonly [C, number])[] };
  #row = 0;

  constructor(delimiter: ',' | ';', columns: readonly C[]) {
    this.#columns = columns;
    this.#delimiter = delimiter;
  }

  /** The rows of the next piece, which holds whole lines. The first one begins with the header. */
  *read(piece: string): Generator<Record<C, string>> {
    const lines = readLines(piece, this.#delimiter);
    this.#layout ??= this.#readHeader(lines.next().value);
    const { fieldCount, positions } = this.#layout;
    for (const fields of lines) {
      this.#row++;
      if (fields.length !== fieldCount) {
        throw upstreamChanged(
          `row ${this.#row} has ${fields.length} fields where the header has ${fieldCount}.`,
        );
      }
      yield Object.fromEntries(
        positions.map(([column, position]) => [column, fields[position]]),
      ) as Record<C, string>;
    }
  }

  #readHeader(names: readonly string[] | undefined) {
    if (!names) throw upstreamChanged('the table is empty, without even a header.');
    const positions = this.#columns.map((column) => {
      const position = names.indexOf(column);
      if (position === -1) throw upstreamChanged(`the column ${column} is missing.`, { column });
      return [column, position] as const;
    });
    return { fieldCount: names.length, positions };
  }
}

/**
 * Decodes a file that comes in pieces and cuts it at line ends, for {@link TableReader}. Whatever follows the last line end
 * comes last.
 */
export async function* readWholeLines(pieces: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  /** The beginning of a line whose end is in a later piece. */
  let begun: Uint8Array[] = [];
  for await (const piece of pieces) {
    const end = piece.lastIndexOf(LINE_FEED) + 1;
    if (end > 0) {
      yield decode([...begun, piece.subarray(0, end)]);
      begun = [];
    }
    if (end < piece.byteLength) begun.push(piece.subarray(end));
  }
  if (begun.length > 0) yield decode(begun);
}

const decode = (parts: readonly Uint8Array[]): string =>
  new TextDecoder().decode(Buffer.concat(parts));

/** Splits text into the fields of each line, in one pass over its characters. */
function* readLines(text: string, delimiter: string): Generator<string[], undefined> {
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
