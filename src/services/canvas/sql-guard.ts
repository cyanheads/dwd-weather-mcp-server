/**
 * @fileoverview Checks a caller's SQL before it runs: one SELECT, none of the refused functions, and no list of the
 * staged tables. It reads the engine's own parse of the statement, so quotes, letter case and comments around a name
 * make no difference.
 * @module services/canvas/sql-guard
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { invalidSql } from './sql-errors.js';
import { checkCall } from './sql-functions.js';
import { quoteText } from './sql-text.js';
import { nodesOf, type SqlNode } from './sql-tree.js';

/** The most ways a query may group in, in all its parts together. */
const MAX_GROUPINGS = 64;

/** The type of a node that changes data. A SELECT can have one in its WITH. */
const WRITE = /^([A-Z]+)_QUERY_NODE$/;

/** DESCRIBE and SUMMARIZE of what the SQL names. No other kind of SHOW is allowed. */
const SHOWS_OWN_TABLE: ReadonlySet<unknown> = new Set(['DESCRIBE', 'SUMMARY']);

/** One comment, or a run of white space and opening parentheses. */
const LEADING = /--[^\n]*|\/\*[\s\S]*?\*\/|[\s(]+/y;
const FIRST_WORD = /[A-Z]+/iy;

/** What `json_serialize_sql` returns. There are no statements when it isn't all SELECT. */
const treeSchema = z.object({
  statements: z.array(z.object({ node: z.record(z.string(), z.unknown()) })).default([]),
});

export interface Statement {
  /** Its query in the engine's parse. */
  query: SqlNode;
  /** The names in its FROM clauses, in lower case. The names of its own WITH are among them. */
  tables: ReadonlySet<string>;
}

/**
 * Checks what a caller's SQL does. How large it is comes after, with the tables that it names.
 *
 * @throws {McpError} `invalid_sql`, naming what is refused, or what the canvas throws for SQL that isn't one SELECT.
 */
export async function checkStatement(
  canvas: CanvasInstance,
  sql: string,
  signal: AbortSignal,
): Promise<Statement> {
  const word = firstWord(sql);
  if (word !== 'SELECT' && word !== 'WITH') {
    const message = 'The SQL has to start with SELECT or WITH.';
    throw invalidSql(
      word === 'PIVOT' || word === 'UNPIVOT'
        ? `${message} A PIVOT goes in FROM: SELECT * FROM (PIVOT … ON … IN (…) USING …).`
        : message,
    );
  }
  // The engine would read no further, and report an error about SQL the caller didn't send.
  if (sql.includes('\0')) throw invalidSql('The SQL has a NUL character in it.');

  const { rows } = await canvas.query(
    `SELECT json_serialize_sql(${quoteText(sql)})::VARCHAR AS tree`,
    { signal },
  );
  const { statements } = treeSchema.parse(JSON.parse(String(rows[0]?.tree)));
  const tables = new Set<string>();
  let groupings = 0;
  for (const { inFrom, node } of nodesOf(statements)) {
    const write = WRITE.exec(String(node.type))?.[1];
    if (write) throw invalidSql(`${write} is refused here, because a query may only read.`);
    if (node.type === 'SHOW_REF' && !SHOWS_OWN_TABLE.has(node.show_type)) {
      throw invalidSql(
        'SHOW is refused here. dwd_dataframe_describe shows the columns of a table by its name.',
      );
    }
    if (node.type === 'BASE_TABLE') tables.add(String(node.table_name).toLowerCase());
    if (typeof node.function_name === 'string') checkCall(node.function_name, node, inFrom);

    if (Array.isArray(node.group_sets)) groupings += node.group_sets.length;
    if (groupings > MAX_GROUPINGS) {
      throw invalidSql(
        `A query may group in ${MAX_GROUPINGS} ways, and this one has more. Name the ones you need with GROUPING SETS.`,
      );
    }
  }
  const [statement] = statements;
  if (!statement || statements.length > 1) {
    // The canvas refuses what isn't one SELECT, and says why.
    await canvas.query(sql, { denySystemCatalogs: true, rowLimit: 1, signal });
    throw invalidSql('The SQL has to be one SELECT.');
  }
  return { query: statement.node, tables };
}

/** The first word in capitals, after any comments and opening parentheses. */
function firstWord(sql: string): string | undefined {
  let start = 0;
  LEADING.lastIndex = 0;
  while (LEADING.test(sql)) start = LEADING.lastIndex;
  FIRST_WORD.lastIndex = start;
  return FIRST_WORD.exec(sql)?.[0].toUpperCase();
}
