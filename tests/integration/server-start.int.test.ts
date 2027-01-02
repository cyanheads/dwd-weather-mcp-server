/**
 * @fileoverview The server as `src/index.ts` starts it, in a process of its own: what a client is told when it connects
 * and when it lists the tools, and what an invalid setting does. No call here reaches DWD.
 * @module tests/integration/server-start.int.test
 */

import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildInstructions } from '@/mcp-server/server-instructions.js';
import { undescribedFields } from '../helpers/published-schema.js';
import { type StdioServer, startStdioServer } from '../helpers/stdio-server.js';

const SCRIPT = 'src/index.ts';

/** § MCP Surface of the design, without `dwd_dataframe_drop`, which is off by default. */
const OFFERED = [
  'dwd_get_weather',
  'dwd_get_rain_radar',
  'dwd_get_warnings',
  'dwd_get_outlook',
  'dwd_get_health_forecast',
  'dwd_find_stations',
  'dwd_get_observations',
  'dwd_compare_stations',
  'dwd_get_station_climate',
  'dwd_rank_stations',
  'dwd_get_regional_climate',
  'dwd_get_rain_return_periods',
  'dwd_list_reference',
  'dwd_dataframe_describe',
  'dwd_dataframe_query',
];

interface PublishedTool {
  annotations: Record<string, boolean>;
  description: string;
  inputSchema: Record<string, unknown>;
  name: string;
  outputSchema: Record<string, unknown>;
}

describe('a server without any setting', () => {
  let server: StdioServer;
  beforeAll(async () => {
    server = await startStdioServer(SCRIPT);
  }, 30_000);
  afterAll(async () => {
    await server?.stop();
  });

  it('says who it is and how to begin', () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(server.about.serverInfo).toMatchObject({
      name: 'dwd-weather-mcp-server',
      title: 'dwd-weather-mcp-server',
      version,
    });
    expect(server.about.instructions).toBe(buildInstructions({ hasSqlTables: true }));
  });

  it('lists fifteen tools in the order of the design, each read-only and with a full schema', async () => {
    const { tools } = (await server.ask('tools/list')) as { tools: PublishedTool[] };
    expect(tools.map(({ name }) => name)).toEqual(OFFERED);
    for (const { annotations, description, inputSchema, name, outputSchema } of tools) {
      expect(annotations.readOnlyHint, name).toBe(true);
      expect(description, name).toMatch(/\S/);
      expect(undescribedFields(inputSchema), name).toEqual([]);
      // `error` is added to every tool by the framework, which describes most of what is in it.
      const own = undescribedFields(outputSchema).filter((path) => !path.startsWith('error.'));
      expect(own, name).toEqual([]);
    }
  });

  it('has no prompt, and no resource but its own skill', async () => {
    expect((await server.ask('prompts/list')).prompts).toEqual([]);
    const { resources } = await server.ask('resources/list');
    expect(resources.map(({ uri }: { uri: string }) => uri)).toEqual([
      'skill://dwd-weather-guide/SKILL.md',
    ]);
  });

  it('answers dwd_list_reference on both surfaces', async () => {
    const { content, isError, structuredContent } = await server.call('dwd_list_reference', {
      filter: 'Höchsttemperatur',
      topic: 'Elements',
    });
    expect(isError).toBeFalsy();
    expect(structuredContent.entries.map(({ code }: { code: string }) => code)).toEqual([
      'temperature_max',
    ]);
    expect(content[0].text).toContain('(German: Höchsttemperatur)');
  });

  it('does not run a tool that is switched off', async () => {
    const answer = await server
      .call('dwd_dataframe_drop', { table_name: 'dwd_x' })
      .catch((error: Error) => ({ content: [{ text: error.message }], isError: true }));
    expect(answer.isError).toBe(true);
    expect(answer.content[0].text).toContain('dwd_dataframe_drop');
    expect(answer).not.toHaveProperty('structuredContent.dropped');
  });
});

describe('a server without SQL tables', () => {
  it('does not speak of them when a client connects', async () => {
    const server = await startStdioServer(SCRIPT, { CANVAS_PROVIDER_TYPE: 'none' });
    try {
      expect(server.about.instructions).toBe(buildInstructions({ hasSqlTables: false }));
      expect(await server.listTools()).toEqual(OFFERED.slice(0, 13));
    } finally {
      await server.stop();
    }
  });
});

describe('an invalid setting', () => {
  it.each(['DWD_CLAMP_LIMITS', 'DWD_DATAFRAME_DROP_ENABLED'])(
    'stops the start with a message that names it: %s',
    async (name) => {
      await expect(startStdioServer(SCRIPT, { [name]: 'perhaps' })).rejects.toThrow(name);
    },
  );

  it('of the framework is reported in the same words, without a stack', async () => {
    const settings = { CANVAS_PROVIDER_TYPE: 'sqlite', MCP_LOG_LEVEL: 'loud' };
    const { message } = await startStdioServer(SCRIPT, settings).then(
      () => new Error('It has started.'),
      (error: Error) => error,
    );
    expect(message).toContain('CANVAS_PROVIDER_TYPE');
    expect(message).toContain('MCP_LOG_LEVEL');
    expect(message).not.toMatch(/^\s+at /m);
  });
});
