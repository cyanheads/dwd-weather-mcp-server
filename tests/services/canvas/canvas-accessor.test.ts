/**
 * @fileoverview The SQL tables on a server that is set up in another way: turned off, without the engine, without the
 * tool that drops tables, or with limits that are refused and not lowered. Each case loads the modules anew, because
 * definitions read all of this while they load.
 * @module tests/services/canvas/canvas-accessor.test
 */

import { resetConfig } from '@cyanheads/mcp-ts-core/config';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishedInput } from '../../helpers/published-schema.js';
import { dailyValues, type SqlServer } from '../../helpers/sql-tables.js';

beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.doUnmock('@duckdb/node-api');
  vi.unstubAllEnvs();
  resetConfig();
});

/** The three tools as they are registered, with the reason for each that can't be called. */
async function loadTools(env: Record<string, string>) {
  vi.stubEnv('DWD_CLAMP_LIMITS', '');
  vi.stubEnv('DWD_DATAFRAME_DROP_ENABLED', '');
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  resetConfig();
  const accessor = await import('@/services/canvas/canvas-accessor.js');
  await accessor.detectSqlEngine();
  const [{ dataframeDescribe }, { dataframeDrop }, { dataframeQuery }] = await Promise.all([
    import('@/mcp-server/tools/definitions/dataframe-describe.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-drop.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-query.tool.js'),
  ]);
  const { stageTable } = await import('@/services/canvas/stage-table.js');
  const disabled = [dataframeDescribe, dataframeQuery, dataframeDrop].map((definition) => {
    const { __mcpDisabled } = definition as { __mcpDisabled?: { hint: string; reason: string } };
    return __mcpDisabled && { hint: __mcpDisabled.hint, reason: __mcpDisabled.reason };
  });
  return { accessor, dataframeDrop, dataframeQuery, disabled, stageTable };
}

const DROP_OFF = {
  hint: 'DWD_DATAFRAME_DROP_ENABLED=true',
  reason: 'Dropping SQL tables is turned off on this server.',
};

describe('a server without SQL tables', () => {
  const TURNED_OFF = {
    hint: 'CANVAS_PROVIDER_TYPE=duckdb',
    reason: 'SQL tables are turned off on this server.',
  };
  const NO_ENGINE = {
    hint: 'Install @duckdb/node-api with its native part for this platform',
    reason: 'DuckDB could not be loaded, so this server has no SQL tables.',
  };

  it.each([
    ['turned off', 'none', false, TURNED_OFF],
    ['turned off, with no engine either', 'none', true, TURNED_OFF],
    ['with an engine that does not load', 'duckdb', true, NO_ENGINE],
  ])('lists all three tools as disabled: %s', async (_, provider, isBroken, expected) => {
    if (isBroken) {
      vi.doMock('@duckdb/node-api', () => {
        throw new Error('Cannot find native binding');
      });
    }
    const { accessor, disabled, stageTable } = await loadTools({
      CANVAS_PROVIDER_TYPE: provider,
      DWD_DATAFRAME_DROP_ENABLED: 'true',
    });
    expect(disabled).toEqual([expected, expected, expected]);
    expect(accessor.whyNoSqlTables()).toEqual(expected);

    // As the setup of the server does, with the canvas that the framework makes or does not.
    const { createCanvasService } = await import('@cyanheads/mcp-ts-core/canvas');
    const { config } = await import('@cyanheads/mcp-ts-core/config');
    accessor.setCanvas(createCanvasService(config));
    expect(accessor.getSqlTables()).toBeUndefined();

    const context = createMockContext();
    expect(await stageTable(context, dailyValues(5))).toEqual({
      isStaged: false,
      notice:
        'SQL tables are not available on this server, so this result has none. Where next_offset is given, page with offset instead.',
    });
    // The size does not matter where there is no table for any.
    expect(await stageTable(context, dailyValues(300_001))).toMatchObject({
      notice:
        'SQL tables are not available on this server, so this result has none. Where next_offset is given, page with offset instead.',
    });
  });

  it('knows no table', async () => {
    const { accessor } = await loadTools({ CANVAS_PROVIDER_TYPE: 'none' });
    let thrown: unknown;
    try {
      accessor.requireSqlTables();
    } catch (error) {
      thrown = error;
    }
    expect((thrown as McpError).code).toBe(JsonRpcErrorCode.NotFound);
    expect((thrown as McpError).data).toEqual({ reason: 'table_not_found' });
  });
});

describe('a server with SQL tables', () => {
  it('has two tools, and the third only when it is asked for', async () => {
    const usual = await loadTools({ CANVAS_PROVIDER_TYPE: 'duckdb' });
    expect(usual.disabled).toEqual([undefined, undefined, DROP_OFF]);
    expect(usual.accessor.whyNoSqlTables()).toBeUndefined();

    vi.resetModules();
    const more = await loadTools({
      CANVAS_PROVIDER_TYPE: 'duckdb',
      DWD_DATAFRAME_DROP_ENABLED: 'true',
    });
    expect(more.disabled).toEqual([undefined, undefined, undefined]);
  });

  it('says that dropping a table changes something, and can be repeated', async () => {
    const { dataframeDrop, dataframeQuery } = await loadTools({ CANVAS_PROVIDER_TYPE: 'duckdb' });
    expect(dataframeDrop.annotations).toEqual({
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: false,
    });
    expect(dataframeQuery.annotations).toMatchObject({ readOnlyHint: true });
  });

  it('names the tool that drops tables nowhere else', async () => {
    await loadTools({ CANVAS_PROVIDER_TYPE: 'duckdb', DWD_DATAFRAME_DROP_ENABLED: 'true' });
    const { allToolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
    const { buildInstructions } = await import('@/mcp-server/server-instructions.js');
    const others = allToolDefinitions.filter(({ name }) => name !== 'dwd_dataframe_drop');
    expect(others).toHaveLength(14);
    const texts = others.map(({ description, errors, input, name }) =>
      JSON.stringify([name, description, errors, publishedInput(input as never)]),
    );
    expect([...texts, buildInstructions({ hasSqlTables: true })].join()).not.toContain(
      'dwd_dataframe_drop',
    );
    // Loads every tool anew, with the lists of places.
  }, 30_000);

  it('refuses a high limit where limits are not lowered, and publishes the highest', async () => {
    const { startSqlTables } = await import('../../helpers/sql-tables.js');
    const sql: SqlServer = await startSqlTables({ DWD_CLAMP_LIMITS: 'false' });
    try {
      const { dataframeQuery } = await import(
        '@/mcp-server/tools/definitions/dataframe-query.tool.js'
      );
      expect(publishedInput(dataframeQuery.input).properties.limit).toMatchObject({
        default: 100,
        maximum: 1000,
        minimum: 1,
        type: 'integer',
      });
      const { result } = await sql.call(dataframeQuery, { limit: 1001, sql: 'SELECT 1' });
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: {
            reason: 'limit_too_large',
            recovery: {
              hint: 'Repeat the call with a value at or below the maximum named in the message.',
            },
          },
          message: expect.stringContaining('1000'),
        },
      });
      const { name } = await sql.stage();
      const { result: answer } = await sql.call(dataframeQuery, {
        limit: 1000,
        sql: `SELECT * FROM ${name}`,
      });
      expect(answer.structuredContent).toMatchObject({ row_count: 20 });
    } finally {
      await sql.stop();
    }
  });

  it('publishes no highest limit where a higher one is lowered', async () => {
    const { dataframeQuery } = await loadTools({ CANVAS_PROVIDER_TYPE: 'duckdb' });
    expect(publishedInput(dataframeQuery.input).properties.limit).not.toHaveProperty('maximum');
  });

  it('knows no table before it is set up and after it has shut down', async () => {
    const { startSqlTables } = await import('../../helpers/sql-tables.js');
    const sql = await startSqlTables();
    const { dataframeQuery } = await import(
      '@/mcp-server/tools/definitions/dataframe-query.tool.js'
    );
    const { name } = await sql.stage();
    await sql.stop();
    const result = await runToolContract(dataframeQuery, { sql: `SELECT * FROM ${name}` });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'table_not_found' } },
    });
  });
});
