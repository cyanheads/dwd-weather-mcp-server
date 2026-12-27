/**
 * @fileoverview `dwd_dataframe_query`: one SELECT over staged SQL tables.
 * @module mcp-server/tools/definitions/dataframe-query.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { markdown } from '@cyanheads/mcp-ts-core/utils';
import { requireSqlTables, whyNoSqlTables } from '@/services/canvas/canvas-accessor.js';
import { MAX_SQL_ROWS } from '@/services/canvas/sql-query.js';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import { fact, factList, inline, joinBlocks } from '../render/markdown.js';
import { addNotice } from '../render/notice.js';
import { renderAttribution } from '../render/result-blocks.js';
import { attributionOutput } from '../schemas/attribution.js';
import { applyLimit, limitInput } from '../schemas/limit-input.js';

const NAME = 'dwd_dataframe_query';

const definition = tool(NAME, {
  description:
    'Run one read-only SQL SELECT (DuckDB) over tables staged by dwd_get_observations, dwd_compare_stations or dwd_get_regional_climate, by the table names those tools returned. Several tables can be joined. Returns up to limit rows; page a longer result with ORDER BY, LIMIT and OFFSET in the SQL. COUNT and other 64-bit results come back as text; cast them to INTEGER for numbers.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    sql: z
      .string()
      .describe(
        'One statement that starts with SELECT or WITH, at most 10,000 characters. Example: SELECT year(time)::INTEGER AS year, count(*)::INTEGER AS hot_days FROM <table name> WHERE temperature_max >= 30 GROUP BY 1 ORDER BY 1',
      ),
    limit: limitInput({ cap: MAX_SQL_ROWS, defaultValue: 100, description: 'Rows to return.' }),
  }),

  output: z.object({
    columns: z
      .array(
        z
          .object({
            name: z
              .string()
              .describe(
                'Key of the column in rows. A name that is there already gets a number at its end.',
              ),
            type: z.string().describe('DuckDB type of the values, such as DOUBLE or BIGINT.'),
          })
          .describe('One column.'),
      )
      .describe('Columns of the result, in the order of the SELECT.'),
    rows: z
      .array(
        z
          .record(z.string(), z.unknown().describe('One value. SQL NULL is null.'))
          .describe('One row, keyed by column name.'),
      )
      .describe(
        'The rows. 64-bit integers, DECIMAL values, dates, and NaN and infinite numbers are text.',
      ),
    row_count: z.number().describe('Rows returned here.'),
    truncated: z.boolean().describe('Whether more rows matched than were returned.'),
    attribution: attributionOutput,
  }),

  enrichment: {
    notice: z.string().optional().describe('What to know about how the request was served.'),
  },

  errors: [
    {
      reason: 'table_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'A table name is unknown, expired or malformed.',
      recovery:
        'Run the tool that made the table (dwd_get_observations, dwd_compare_stations or dwd_get_regional_climate) again with stage true and use the table name it returns.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_sql',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Not one read-only SELECT, a refused function, more than 60 tables, or a syntax or column error.',
      recovery:
        'Correct the SQL as the message says. It has to be one SELECT over the staged tables; dwd_dataframe_describe shows their column names.',
      thrownBy: 'service',
    },
    {
      reason: 'sql_too_long',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The SQL has more than 10,000 characters.',
      recovery: 'Shorten the SQL to at most 10,000 characters and repeat dwd_dataframe_query.',
      thrownBy: 'service',
    },
    {
      reason: 'result_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The result has too many columns or nested fields, or the query needs more memory than is available.',
      recovery: 'Select fewer columns, aggregate, or lower limit, then repeat dwd_dataframe_query.',
      thrownBy: 'service',
    },
    {
      reason: 'query_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The query took more than 20 seconds, the wait for its turn included.',
      recovery: 'Add a WHERE clause or aggregate over fewer rows, then repeat dwd_dataframe_query.',
      thrownBy: 'service',
    },
    {
      reason: 'limit_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'limit is above the maximum while clamping is off.',
      recovery: 'Repeat the call with a value at or below the maximum named in the message.',
      thrownBy: 'service',
    },
  ],

  async handler({ limit: requested, sql }, ctx) {
    const limit = applyLimit({ cap: MAX_SQL_ROWS, requested, tool: NAME }, ctx);
    const { columns, rows, truncated } = await requireSqlTables().queries.run(
      ctx,
      sql,
      limit.value,
    );
    addNotice(ctx, [limit.notice?.(rows.length)]);
    return {
      columns,
      rows,
      row_count: rows.length,
      truncated,
      attribution: [ATTRIBUTION.data],
    };
  },

  format({ attribution, columns, row_count, rows, truncated }) {
    // In the order of the SELECT: the rows themselves put names such as `2021` first.
    const names = [...new Set([...columns.map(({ name }) => name), ...Object.keys(rows[0] ?? {})])];
    const text = joinBlocks([
      factList([
        fact('Rows', row_count),
        fact('More rows matched', truncated),
        `**Columns:** ${columns.map(({ name, type }) => `${inline(name)} (${inline(type)})`).join(', ')}`,
      ]),
      rows.length === 0
        ? undefined
        : markdown()
            .table(
              names.map(inline),
              rows.map((row) => names.map((name) => valueCell(row[name]))),
            )
            .build()
            .trimEnd(),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** NULL is emphasised, which no text can be, because every `*` in a value is escaped. */
function valueCell(value: unknown): string {
  if (value === null) return '*null*';
  return inline(typeof value === 'string' ? value : JSON.stringify(value));
}

const reason = whyNoSqlTables();
export const dataframeQuery = reason ? disabledTool(definition, reason) : definition;
