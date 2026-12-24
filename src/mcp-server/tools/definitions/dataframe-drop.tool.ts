/**
 * @fileoverview `dwd_dataframe_drop`: removes one staged SQL table. Disabled unless `DWD_DATAFRAME_DROP_ENABLED` is
 * `true`, and no text of another tool names it.
 * @module mcp-server/tools/definitions/dataframe-drop.tool
 */

import { disabledTool, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getRegistrationFlags } from '@/config/server-config.js';
import { requireSqlTables, whyNoSqlTables } from '@/services/canvas/canvas-accessor.js';
import { fact, factList } from '../render/markdown.js';

const definition = tool('dwd_dataframe_drop', {
  description:
    'Remove one SQL table staged by dwd_get_observations, dwd_compare_stations or dwd_get_regional_climate. Tables also expire on their own.',
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },

  input: z.object({
    table_name: z
      .string()
      .trim()
      .toLowerCase()
      .describe('Name of the table, exactly as the tool that made it returned it in table.name.'),
  }),

  output: z.object({
    dropped: z.literal(true).describe('The table is gone.'),
    row_count: z.number().describe('Rows the table had.'),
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
    const { rowCount } = await requireSqlTables().tables.drop(ctx, table_name);
    return { dropped: true as const, row_count: rowCount };
  },

  format({ dropped, row_count }) {
    const text = factList([fact('Dropped', dropped ? 'yes' : 'no'), fact('Rows', row_count)]);
    return [{ type: 'text', text }];
  },
});

const reason =
  whyNoSqlTables() ??
  (getRegistrationFlags().dataframeDropEnabled
    ? undefined
    : {
        reason: 'Dropping SQL tables is turned off on this server.',
        hint: 'DWD_DATAFRAME_DROP_ENABLED=true',
      });
export const dataframeDrop = reason ? disabledTool(definition, reason) : definition;
