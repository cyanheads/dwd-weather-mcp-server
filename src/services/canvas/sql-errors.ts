/**
 * @fileoverview The reasons a call on a staged table can fail for, and what the canvas throws turned into them. No
 * error from here has a `cause`, so the engine's own text is not logged with the call.
 * @module services/canvas/sql-errors
 */

import { DUCKDB_ERROR_REASONS, SQL_GATE_REASONS } from '@cyanheads/mcp-ts-core/canvas';
import {
  databaseError,
  McpError,
  notFound,
  timeout,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { hideOtherTables } from './table-name.js';

type SqlReason =
  'invalid_sql' | 'query_timeout' | 'result_too_large' | 'sql_too_long' | 'table_not_found';

const reason = (value: SqlReason) => ({ reason: value });

/** What the canvas refuses because of the SQL. Its message says what to change. */
const REFUSED_SQL: ReadonlySet<unknown> = new Set([
  DUCKDB_ERROR_REASONS.sqlExecutionError,
  DUCKDB_ERROR_REASONS.sqlParseError,
  DUCKDB_ERROR_REASONS.sqlReadOnly,
  SQL_GATE_REASONS.deniedFunction,
  SQL_GATE_REASONS.deniedFunctionInPlan,
  SQL_GATE_REASONS.invalidSql,
  SQL_GATE_REASONS.multiStatement,
  SQL_GATE_REASONS.nonSelectStatement,
  SQL_GATE_REASONS.planOperatorNotAllowed,
  SQL_GATE_REASONS.systemCatalogAccess,
]);

/** An engine message can repeat the whole statement. */
const MAX_MESSAGE_LENGTH = 500;

/** What the canvas puts before an engine message. */
const PREFIX =
  /^Canvas (?:query failed(?: to prepare)?|SQL rejected): (?:Failed to extract statements: )?/;

/** What the canvas calls itself in its own messages, and the words a caller knows. */
const inCallersWords = (message: string): string =>
  message
    .replace(/^Canvas (?:query|SQL) /, 'The SQL ')
    .replace('so the canvas ', 'so this server ');

/** The line of SQL that an engine message ends with, and the marks under it. It can be a line of this server's own. */
const EXCERPT = /\nLINE \d+: [^\n]*\n *\^+$/;

const PIVOT_HINT =
  'A PIVOT has to list the values it makes columns of, as in PIVOT … ON year IN (2003, 2018) USING avg(value).';

/** One answer for a name that is unknown, expired or malformed. */
export function tableNotFound(): McpError {
  return notFound(
    'There is no SQL table with this name, or it has expired.',
    reason('table_not_found'),
  );
}

export function invalidSql(message: string): McpError {
  return validationError(message, reason('invalid_sql'));
}

export function sqlTooLong(message: string): McpError {
  return validationError(message, reason('sql_too_long'));
}

export function resultTooLarge(message: string): McpError {
  return validationError(message, reason('result_too_large'));
}

export function queryTimeout(message: string): McpError {
  return timeout(message, reason('query_timeout'));
}

/** The error for the caller, from what the canvas threw for their SQL. */
export function toSqlError(error: unknown, sql: string): unknown {
  if (!(error instanceof McpError)) return error;
  const cause = error.data?.reason;
  if (cause === 'missing_table' || cause === 'canvas_not_found') return tableNotFound();
  // One of the errors above. It is already in the words for the caller.
  if (cause === 'table_not_found' || cause === 'result_too_large') return error;
  if (error.message.startsWith('Out of Memory Error')) {
    return resultTooLarge('The query needs more memory than one query may use.');
  }

  const text = inCallersWords(error.message.replace(PREFIX, '').replace(EXCERPT, '').trimEnd());
  const message = shorten(hideOtherTables(text, sql));
  // What the engine can't do with these arguments is for the caller to change as well.
  if (!REFUSED_SQL.has(cause) && !text.startsWith('Not implemented Error')) {
    return databaseError(message);
  }
  return invalidSql(isPivotWithoutValues(error) ? `${message} ${PIVOT_HINT}` : message);
}

/** To the engine, a PIVOT that doesn't list its values is more than a SELECT. Only the hint of the canvas tells it. */
function isPivotWithoutValues({ data }: McpError): boolean {
  return JSON.stringify(data?.recovery ?? null).includes('PIVOT');
}

function shorten(message: string): string {
  if (message.length <= MAX_MESSAGE_LENGTH) return message;
  // The cut can fall inside a surrogate pair.
  return `${message.slice(0, MAX_MESSAGE_LENGTH - 1).toWellFormed()}…`;
}
