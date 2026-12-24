/**
 * @fileoverview What a tool calls when its `stage` input is true: all rows go to a SQL table, or a notice says why not.
 * @module services/canvas/stage-table
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { getSqlTables } from './canvas-accessor.js';
import type { StageRequest } from './staged-tables.js';

/** Beyond this nothing is staged. A table is never cut. */
const MAX_TABLE_ROWS = 300_000;

/** The `table` field of the tools that stage. */
export const stagedTableOutput = z
  .object({
    name: z
      .string()
      .describe('Name of the table for SQL. It is the only way to the table, so keep it.'),
    row_count: z.number().describe('Rows in the table.'),
    columns: z
      .array(
        z
          .object({
            name: z.string().describe('Column name for SQL.'),
            type: z.string().describe('DuckDB type, such as DOUBLE or DATE.'),
          })
          .describe('One column.'),
      )
      .describe('Columns of the table, in order.'),
    expires_at: z
      .string()
      .describe(
        'When the table is removed, ISO 8601 in UTC. Each query over it moves this to an hour later, up to six hours after it was made. When table space runs out, it can go 10 minutes after its last use.',
      ),
    next_step: z.string().describe('What to call next.'),
  })
  .describe('The SQL table that holds all rows of this request.');

export type StageOutcome =
  | { isStaged: false; notice: string }
  | { isStaged: true; table: z.infer<typeof stagedTableOutput> };

/**
 * Puts all rows of a request in a new SQL table. When there can't be one, the notice goes to the caller, and the page
 * of the result stays as it is.
 *
 * @throws The reason of `ctx.signal` when the call is cancelled. Nothing is left behind.
 */
export async function stageTable(ctx: Context, request: StageRequest): Promise<StageOutcome> {
  const { rowCount, tool } = request;
  const sqlTables = getSqlTables();
  if (!sqlTables) {
    return refused(
      'SQL tables are not available on this server, so this result has none. Where next_offset is given, page with offset instead.',
    );
  }
  if (rowCount > MAX_TABLE_ROWS) {
    return refused(
      `${rowCount.toLocaleString('en-US')} rows are more than one table may hold (${MAX_TABLE_ROWS.toLocaleString('en-US')}); shorten the period or drop an element.`,
    );
  }
  const table = await sqlTables.tables.stage(ctx, request);
  if (!table) {
    ctx.log.warning('No room for a SQL table', { rowCount, tool });
    return refused(
      "No SQL table was made because the server's table space is full; the rows here are complete for this page. Try again later.",
    );
  }
  return {
    isStaged: true,
    table: {
      name: table.name,
      row_count: table.rowCount,
      columns: table.columns.map(({ name, type }) => ({ name, type })),
      expires_at: table.expiresAt,
      next_step:
        'Call dwd_dataframe_query with a SELECT over this table. dwd_dataframe_describe explains its columns and their units.',
    },
  };
}

function refused(notice: string): StageOutcome {
  return { isStaged: false, notice };
}
