/**
 * @fileoverview Whether this server has SQL tables, and the one record of tables and the one query runner that all
 * tools share. Tool definitions ask while they load, so {@link detectSqlEngine} has to run before they are imported.
 * @module services/canvas/canvas-accessor
 */

import type { DisabledMetadata } from '@cyanheads/mcp-ts-core';
import type { DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import { normalizeEnv } from '@cyanheads/mcp-ts-core/config';
import { tableNotFound } from './sql-errors.js';
import { SqlRunner } from './sql-query.js';
import { StagedTables } from './staged-tables.js';

interface SqlTables {
  readonly queries: SqlRunner;
  readonly tables: StagedTables;
}

const TURNED_OFF: DisabledMetadata = {
  reason: 'SQL tables are turned off on this server.',
  hint: 'CANVAS_PROVIDER_TYPE=duckdb',
};
const NO_ENGINE: DisabledMetadata = {
  reason: 'DuckDB could not be loaded, so this server has no SQL tables.',
  hint: 'Install @duckdb/node-api with its native part for this platform',
};

/** Why there are no SQL tables. `undefined` when there are. */
let missing: DisabledMetadata | undefined = TURNED_OFF;
let sqlTables: SqlTables | undefined;

/**
 * Finds out whether there can be SQL tables, by `CANVAS_PROVIDER_TYPE` and by loading DuckDB: a package can arrive
 * without its native part. Call it once at startup, after the variable has its default. It takes the variable itself,
 * because reading the framework's configuration would throw for any invalid setting.
 */
export async function detectSqlEngine(): Promise<void> {
  if (normalizeEnv(process.env).CANVAS_PROVIDER_TYPE !== 'duckdb') {
    missing = TURNED_OFF;
    return;
  }
  try {
    await import('@duckdb/node-api');
    missing = undefined;
  } catch {
    missing = NO_ENGINE;
  }
}

/** Why the dataframe tools can't be called on this server, in the form `disabledTool()` takes. */
export function whyNoSqlTables(): DisabledMetadata | undefined {
  return missing;
}

/** Takes the canvas of `createApp()`. Call it in `setup()`. */
export function setCanvas(canvas: DataCanvas | undefined): void {
  if (missing || !canvas) return;
  const tables = new StagedTables(canvas);
  sqlTables = { queries: new SqlRunner(tables), tables };
}

/** The staged tables and the queries over them. `undefined` on a server without SQL tables. */
export function getSqlTables(): SqlTables | undefined {
  return sqlTables;
}

/**
 * The same for the dataframe tools, which are disabled on a server without SQL tables.
 *
 * @throws {McpError} `table_not_found` there, since no name can be a table's.
 */
export function requireSqlTables(): SqlTables {
  if (!sqlTables) throw tableNotFound();
  return sqlTables;
}

/** Turns away waiting queries. Call it in `teardown()`; the framework closes the canvas itself. */
export function closeSqlTables(): void {
  sqlTables?.queries.dispose();
  sqlTables = undefined;
}
