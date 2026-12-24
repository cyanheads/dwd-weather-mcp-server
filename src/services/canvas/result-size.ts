/**
 * @fileoverview Keeps the result of a caller's SQL to a size that a call can return. The engine adds up the least that
 * the rows can take as JSON while it makes them, and ends the query when that is too much, before any of them is read.
 * What gets through is then measured exactly.
 * @module services/canvas/result-size
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type CanvasInstance, quoteIdentifier } from '@cyanheads/mcp-ts-core/canvas';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { invalidSql, resultTooLarge } from './sql-errors.js';
import { quoteText } from './sql-text.js';

/** The most the rows may take as JSON. */
const MAX_RESULT_BYTES = 1_000_000;

/** The most characters that the types of all lists and records in a result may have, as the engine writes them. */
const MAX_TYPE_LENGTH = 4000;

/** What the engine's error says when it ended a query for its size. */
const SIZE_ERROR = 'The result is too large to read.';

const TEXTS: ReadonlySet<string> = new Set(['ENUM', 'JSON', 'VARCHAR']);
const LISTS: ReadonlySet<string> = new Set(['ARRAY', 'LIST']);
const RECORDS: ReadonlySet<string> = new Set(['STRUCT', 'TUPLE']);

/** Types whose values are short, whatever they are. A type in none of these sets is refused. */
const SHORT =
  /^(?:NULL|BOOLEAN|U?(?:TINY|SMALL|BIG|HUGE)INT|U?INTEGER|FLOAT|DOUBLE|DECIMAL|DATE|TIME[\w ]*|INTERVAL|UUID)$/;

/** Around a named value in JSON: two quotes, a colon and a comma. */
const NAME_BYTES = 4;

/** A type, as the engine's parser reads its name. */
const typeSchema = z.object({
  /** The name of a column or of a struct's field. */
  alias: z.string(),
  /** What it is made of. The labels of an ENUM and the length of an array are in here as well. */
  get children(): z.ZodDefault<z.ZodArray<typeof typeSchema>> {
    return z.array(typeSchema).default([]);
  },
  type_name: z.string().default(''),
});
type Type = z.infer<typeof typeSchema>;

/** A parsed `SELECT NULL::…, NULL::…`. Without statements when the engine couldn't read it. */
const typesSchema = z.object({
  statements: z
    .tuple([
      z.object({
        node: z.object({ select_list: z.array(z.object({ type_expr: typeSchema })) }),
      }),
    ])
    .optional(),
});

/** A column of a result. `name` is its key in the rows. */
export interface ResultColumn {
  name: string;
  /** As the engine writes it, such as `DOUBLE` or `BIGINT[]`. */
  type: string;
}

export interface SqlResult {
  columns: ResultColumn[];
  rows: Record<string, unknown>[];
  /** Whether more rows matched than were asked for. */
  truncated: boolean;
}

/**
 * Runs one SELECT and reads up to `limit` of its rows, in the order of the SQL by itself.
 *
 * @throws {McpError} `result_too_large`, `invalid_sql` for a column of a type that can't be measured, and the canvas's
 * own errors.
 */
export async function readRows(
  canvas: CanvasInstance,
  sql: string,
  limit: number,
  signal: AbortSignal,
): Promise<SqlResult> {
  const columns = await readColumns(canvas, sql, signal);
  const types = await parseTypes(canvas, columns, signal);
  try {
    const { rows, truncated = false } = await canvas.query(
      withSizeCheck(sql, columns, types, limit),
      { denySystemCatalogs: true, rowLimit: limit, signal },
    );
    if (Buffer.byteLength(JSON.stringify(rows)) > MAX_RESULT_BYTES) throw tooLarge();
    return { columns, rows, truncated };
  } catch (error) {
    if (error instanceof McpError && error.message.endsWith(SIZE_ERROR)) throw tooLarge();
    throw error;
  }
}

function tooLarge(): McpError {
  return resultTooLarge(`The result is larger than ${MAX_RESULT_BYTES / 1_000_000} MB.`);
}

/**
 * The columns of the result, without running the SQL. What is wrong with it comes up here, in the words the canvas has
 * for the SQL by itself.
 */
async function readColumns(
  canvas: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<ResultColumn[]> {
  // `checkSize` has bounded their number.
  const { rows } = await canvas.query(`DESCRIBE ${sql}`, { denySystemCatalogs: true, signal });

  // Setting this one on an object does nothing, so it gets a number like a name that is there already.
  const taken = new Set(['__proto__']);
  return rows.map(({ column_name, column_type }) => {
    const wanted = String(column_name);
    let name = wanted;
    for (let count = 2; taken.has(name); count += 1) name = `${wanted}_${count}`;
    taken.add(name);
    return { name, type: String(column_type) };
  });
}

/** The types of the columns. The engine reads the names of those that are made of others. */
async function parseTypes(
  canvas: CanvasInstance,
  columns: readonly ResultColumn[],
  signal: AbortSignal,
): Promise<Type[]> {
  const isComposed = ({ type }: ResultColumn) => !/^[\w ]+$/.test(type);
  const composed = columns.filter(isComposed);
  const length = composed.reduce(
    (sum, { type }) => sum + (type.startsWith('DECIMAL') ? 0 : type.length),
    0,
  );
  if (length > MAX_TYPE_LENGTH) {
    throw resultTooLarge(
      'The lists and records in the result have more fields than can be returned. Take out the ones you need, as in x.name.',
    );
  }
  const parsed: Type[] = [];
  if (composed.length > 0) {
    const select = `SELECT ${composed.map(({ type }) => `NULL::${type}`).join(', ')}`;
    const { rows } = await canvas.query(
      `SELECT json_serialize_sql(${quoteText(select)})::VARCHAR AS tree`,
      { signal },
    );
    const { statements } = typesSchema.parse(JSON.parse(String(rows[0]?.tree)));
    if (!statements) {
      throw invalidSql("A column has a type that can't be returned. Cast it to VARCHAR.");
    }
    parsed.push(...statements[0].node.select_list.map(({ type_expr }) => type_expr));
  }
  const types = parsed.values();
  return columns.map((column) => {
    const type = isComposed(column) ? types.next().value : undefined;
    return { children: [], type_name: column.type, ...type, alias: column.name };
  });
}

/**
 * The SQL inside a SELECT that ends in an error once the rows so far are larger than a result may be. A running total
 * needs one row at a time, so nothing is held back for it, and the rows stay in their order. A LIMIT right around the
 * SQL would let the engine sort in another way, and rows that compare as equal would change places.
 *
 * One row more than `limit` is read, to know that there is one. It comes without its values.
 */
function withSizeCheck(
  sql: string,
  columns: readonly ResultColumn[],
  types: readonly Type[],
  limit: number,
): string {
  const ids = columns.map((_, index) => `c${index}`);
  const values = columns.map(
    ({ name }, index) => `CASE WHEN n <= ${limit} THEN c${index} END AS ${quoteIdentifier(name)}`,
  );
  const size = sizeOfFields(types, (index) => `c${index}`);
  // As a text for query(), the SQL may end in a semicolon or a comment.
  return `SELECT ${values.join(', ')} FROM (SELECT *, row_number() OVER () AS n, sum(${size}) OVER (ROWS UNBOUNDED PRECEDING) AS size FROM query(${quoteText(sql)}) AS page(${ids.join(', ')})) WHERE CASE WHEN n > ${limit} OR size <= ${MAX_RESULT_BYTES} THEN true ELSE error(${quoteText(SIZE_ERROR)}) END LIMIT ${limit + 1}`;
}

/**
 * SQL for the least number of bytes that a value takes as JSON. It is never NULL.
 *
 * @param depth How many lists the value is in, which keeps the names of their items apart.
 */
function sizeOf({ children, type_name }: Type, value: string, depth: number): string {
  const type = type_name.toUpperCase();
  if (SHORT.test(type)) return '1';
  if (TEXTS.has(type)) return `coalesce(strlen(${value}::VARCHAR), 1)`;
  if (type === 'BLOB') return `coalesce(octet_length(${value}), 1)`;
  if (LISTS.has(type)) return sizeOfItems(children[0], value, depth);
  if (type === 'MAP') {
    const parts = children.map((part, index) => ({
      ...part,
      alias: index === 0 ? 'key' : 'value',
    }));
    const entry = { alias: '', children: parts, type_name: 'STRUCT' };
    return sizeOfItems(entry, `map_entries(${value})`, depth);
  }
  if (RECORDS.has(type)) {
    const fields = sizeOfFields(
      children,
      (index) => `struct_extract_at(${value}, ${index + 1})`,
      depth,
    );
    return `CASE WHEN ${value} IS NULL THEN 1 ELSE ${fields} END`;
  }
  throw invalidSql(`A column of type ${type_name} can't be returned. Cast it to VARCHAR.`);
}

function sizeOfItems(item: Type | undefined, list: string, depth: number): string {
  const id = `v${depth}`;
  const size = item ? sizeOf(item, id, depth + 1) : '1';
  if (size === '1') return `coalesce(len(${list}), 1)`;
  return `coalesce(list_sum(list_transform(${list}, lambda ${id}: ${size})), 1)`;
}

/** The size of a row, or of a struct in it, with the names of its fields. */
function sizeOfFields(
  fields: readonly Type[],
  fieldAt: (index: number) => string,
  depth = 0,
): string {
  const sizes = fields.map((field, index) => sizeOf(field, fieldAt(index), depth));
  const long = sizes.filter((size) => size !== '1');
  const names = fields.reduce((sum, { alias }) => sum + Buffer.byteLength(alias) + NAME_BYTES, 0);
  return `(${[names + sizes.length - long.length, ...long].join(' + ')})`;
}
