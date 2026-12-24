/**
 * @fileoverview `dwd_dataframe_describe`: what is in one staged SQL table.
 * @module mcp-server/tools/definitions/dataframe-describe.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { requireSqlTables, whyNoSqlTables } from '@/services/canvas/canvas-accessor.js';
import type { StagedTable } from '@/services/canvas/staged-tables.js';
import { DOUBTFUL_FLAGS } from '@/services/climate/quality.js';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import { codeBlock, fact, factList, joinBlocks, renderTable } from '../render/markdown.js';
import { renderAttribution } from '../render/result-blocks.js';
import { attributionOutput } from '../schemas/attribution.js';

const definition = tool('dwd_dataframe_describe', {
  description:
    'Show the columns, types, units, row count and expiry of one SQL table that dwd_get_observations, dwd_compare_stations or dwd_get_regional_climate staged. Needs the table name from that result.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },

  input: z.object({
    table_name: z
      .string()
      .trim()
      .toLowerCase()
      .describe('Name of the table, exactly as the tool that made it returned it in table.name.'),
  }),

  output: z.object({
    table: z
      .object({
        name: z.string().describe('Name of the table for SQL.'),
        row_count: z.number().describe('Rows in the table.'),
        source: z.string().describe('The tool that made the table, and what its rows are.'),
        expires_at: z
          .string()
          .describe(
            'When the table is removed, ISO 8601 in UTC. Each query over it moves this to an hour later, up to six hours after it was made. When table space runs out, it can go 10 minutes after its last use.',
          ),
        columns: z
          .array(
            z
              .object({
                name: z.string().describe('Column name for SQL.'),
                type: z.string().describe('DuckDB type, such as DOUBLE or DATE.'),
                unit: z.string().optional().describe('Unit of the values. Absent without one.'),
                description: z.string().describe('What the column holds.'),
              })
              .describe('One column.'),
          )
          .describe('Columns of the table, in order.'),
      })
      .describe('The table.'),
    sample_sql: z.string().describe('A query over this table to start from.'),
    attribution: attributionOutput,
  }),

  errors: [
    {
      reason: 'table_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The name is unknown, expired or malformed.',
      recovery:
        'Run the tool that made the table (dwd_get_observations, dwd_compare_stations or dwd_get_regional_climate) again with stage true and use the table name it returns.',
      thrownBy: 'service',
    },
  ],

  async handler({ table_name }, ctx) {
    const table = await requireSqlTables().tables.describe(ctx, table_name);
    return {
      table: {
        name: table.name,
        row_count: table.rowCount,
        source: table.source,
        expires_at: table.expiresAt,
        columns: table.columns.map(({ description, name, type, unit }) => ({
          name,
          type,
          ...(unit === undefined ? {} : { unit }),
          description,
        })),
      },
      sample_sql: sampleSql(table),
      attribution: [ATTRIBUTION.data],
    };
  },

  format({ attribution, sample_sql, table }) {
    const text = joinBlocks([
      `## ${table.name}`,
      factList([
        fact('Rows', table.row_count),
        fact('Source', table.source),
        fact('Expires', table.expires_at),
      ]),
      renderTable(table.columns, [
        { heading: 'Column', show: ({ name }) => name },
        { heading: 'Type', show: ({ type }) => type },
        { heading: 'Unit', show: ({ unit }) => unit ?? 'none' },
        { heading: 'Description', show: ({ description }) => description },
      ]),
      '### Sample SQL',
      codeBlock(sample_sql, 'sql'),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/**
 * The ten highest values that DWD did not object to. In a staged table the last DOUBLE column is a measured one, since
 * places come before it, and its flags are in the column after it.
 */
function sampleSql({ columns, name }: StagedTable): string {
  const value = columns.findLast(({ type }) => type === 'DOUBLE')?.name;
  if (value === undefined) return `SELECT * FROM ${name} LIMIT 10`;
  const flag = columns.find((column) => column.name === `${value}_flag` || column.name === 'flag');
  const isUsable = flag
    ? ` AND (${flag.name} IS NULL OR ${flag.name} NOT IN (${DOUBTFUL_FLAGS.join(', ')}))`
    : '';
  return `SELECT * FROM ${name} WHERE ${value} IS NOT NULL${isUsable} ORDER BY ${value} DESC LIMIT 10`;
}

const reason = whyNoSqlTables();
export const dataframeDescribe = reason ? disabledTool(definition, reason) : definition;
