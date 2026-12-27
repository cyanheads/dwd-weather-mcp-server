/**
 * @fileoverview Checks SQL result types and reads one page in the caller's order.
 * @module services/canvas/result-size
 */

import { z } from '@cyanheads/mcp-ts-core';
import { type CanvasInstance, quoteIdentifier } from '@cyanheads/mcp-ts-core/canvas';
import { invalidSql, resultTooLarge } from './sql-errors.js';
import { quoteText } from './sql-text.js';

/** The most characters that the types of all lists and records in a result may have, as the engine writes them. */
const MAX_TYPE_LENGTH = 4000;

const SCALAR =
  /^(?:NULL|BOOLEAN|U?(?:TINY|SMALL|BIG|HUGE)INT|U?INTEGER|FLOAT|DOUBLE|DECIMAL|DATE|TIME[\w ]*|INTERVAL|UUID|ENUM|JSON|VARCHAR|BLOB)$/;
/** A type, as the engine's parser reads its name. */
const typeSchema = z.object({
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
 * @throws `invalid_sql` for unsupported types and `result_too_large` for overly wide nested types.
 */
export async function readRows(
  canvas: CanvasInstance,
  sql: string,
  limit: number,
  signal: AbortSignal,
): Promise<SqlResult> {
  const columns = await readColumns(canvas, sql, signal);
  await checkTypes(canvas, columns, signal);
  const { rows, truncated = false } = await canvas.query(pageQuery(sql, columns, limit), {
    denySystemCatalogs: true,
    rowLimit: limit,
    signal,
  });
  return { columns, rows, truncated };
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

/** DuckDB's parser separates nested types from their field names and enum labels. */
async function checkTypes(
  canvas: CanvasInstance,
  columns: readonly ResultColumn[],
  signal: AbortSignal,
): Promise<void> {
  const composed: string[] = [];
  let length = 0;
  for (const { type } of columns) {
    if (/^[\w ]+$/.test(type)) {
      checkType({ type_name: type, children: [] });
      continue;
    }
    composed.push(type);
    if (!type.startsWith('DECIMAL')) length += type.length;
  }
  if (!composed.length) return;
  if (length > MAX_TYPE_LENGTH) {
    throw resultTooLarge(
      'The lists and records in the result have more fields than can be returned. Take out the ones you need, as in x.name.',
    );
  }
  const select = `SELECT ${composed.map((type) => `NULL::${type}`).join(', ')}`;
  const { rows } = await canvas.query(
    `SELECT json_serialize_sql(${quoteText(select)})::VARCHAR AS tree`,
    { signal },
  );
  const { statements } = typesSchema.parse(JSON.parse(String(rows[0]?.tree)));
  if (!statements) {
    throw invalidSql("A column has a type that can't be returned. Cast it to VARCHAR.");
  }
  for (const { type_expr } of statements[0].node.select_list) checkType(type_expr);
}

function checkType({ type_name, children }: Type): void {
  const type = type_name.toUpperCase();
  if (SCALAR.test(type)) return;
  if (type === 'LIST' || type === 'ARRAY') {
    if (children[0]) checkType(children[0]);
    return;
  }
  if (type === 'MAP' || type === 'STRUCT' || type === 'TUPLE') {
    for (const child of children) checkType(child);
    return;
  }
  throw invalidSql(`A column of type ${type_name} can't be returned. Cast it to VARCHAR.`);
}

/**
 * Number the ordered result before applying LIMIT so DuckDB cannot reorder ties with a top-N sort.
 * The extra row tells the canvas there is another page without bringing its values into memory.
 */
function pageQuery(sql: string, columns: readonly ResultColumn[], limit: number): string {
  const ids = columns.map((_, index) => `c${index}`);
  const values = columns.map(
    ({ name }, index) => `CASE WHEN n <= ${limit} THEN c${index} END AS ${quoteIdentifier(name)}`,
  );
  // query() accepts a trailing semicolon or comment in the caller's statement.
  return `SELECT ${values.join(', ')} FROM (SELECT *, row_number() OVER () AS n FROM query(${quoteText(sql)}) AS page(${ids.join(', ')})) LIMIT ${limit + 1}`;
}
