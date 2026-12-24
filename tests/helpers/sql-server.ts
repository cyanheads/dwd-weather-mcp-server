/**
 * @fileoverview A server with the three real dataframe tools, and one that stages days without asking DWD for them. It
 * starts in the order of `src/index.ts`. Tests run it in a process of its own.
 * @module tests/helpers/sql-server
 */

import { createApp, tool, z } from '@cyanheads/mcp-ts-core';
import { closeSqlTables, detectSqlEngine, setCanvas } from '@/services/canvas/canvas-accessor.js';
import { stagedTableOutput, stageTable } from '@/services/canvas/stage-table.js';

await detectSqlEngine();
const [{ dataframeDescribe }, { dataframeDrop }, { dataframeQuery }] = await Promise.all([
  import('@/mcp-server/tools/definitions/dataframe-describe.tool.js'),
  import('@/mcp-server/tools/definitions/dataframe-drop.tool.js'),
  import('@/mcp-server/tools/definitions/dataframe-query.tool.js'),
]);

const stageDays = tool('stage_days', {
  description: 'Stage a number of days.',
  annotations: { openWorldHint: false, readOnlyHint: true },
  input: z.object({ days: z.number().describe('How many days.') }),
  output: z.object({
    notice: z.string().optional().describe('Why there is no table.'),
    table: stagedTableOutput.optional(),
  }),
  async handler({ days }, ctx) {
    const outcome = await stageTable(ctx, {
      columns: [
        { description: 'Day of the values', name: 'time', type: 'DATE' },
        { description: 'Highest temperature', name: 'temperature_max', type: 'DOUBLE', unit: '°C' },
      ],
      rowCount: days,
      rows: Array.from({ length: days }, (_, day) => ({
        temperature_max: day / 10,
        time: day * 86_400_000,
      })),
      title: 'Daily values at Berlin-Tempelhof',
      tool: 'dwd_get_observations',
    });
    return outcome.isStaged ? { table: outcome.table } : { notice: outcome.notice };
  },
  format: (result) => [{ text: JSON.stringify(result), type: 'text' }],
});

await createApp({
  name: 'sql-server',
  title: 'sql-server',
  tools: [stageDays, dataframeDescribe, dataframeQuery, dataframeDrop],
  sessionMode: 'stateless',
  setup(core) {
    setCanvas(core.canvas);
  },
  teardown() {
    closeSqlTables();
  },
});
