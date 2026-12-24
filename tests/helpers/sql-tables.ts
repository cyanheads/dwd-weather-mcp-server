/**
 * @fileoverview The SQL tables as a running server has them: the framework's canvas over the real DuckDB, started in the
 * order of `src/index.ts`. Contexts of one tenant share their state, which is where the canvas of the tenant is kept.
 * @module tests/helpers/sql-tables
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { createCanvasService } from '@cyanheads/mcp-ts-core/canvas';
import { config, resetConfig } from '@cyanheads/mcp-ts-core/config';
import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import {
  createMockContext,
  type MockContextLogger,
  type MockContextOptions,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { vi } from 'vitest';
import {
  closeSqlTables,
  detectSqlEngine,
  getSqlTables,
  setCanvas,
} from '@/services/canvas/canvas-accessor.js';
import type { StagedTable, StageRequest } from '@/services/canvas/staged-tables.js';

const DAY_MS = 86_400_000;

/** Daily maxima at Berlin-Tempelhof from 1950 on, 0.0 to 39.9 °C over and over, with a gap on every seventh day. */
export function dailyValues(rowCount: number): StageRequest {
  return {
    columns: [
      { description: 'Day of the values', name: 'time', type: 'DATE' },
      { description: 'Station id', name: 'station_id', type: 'VARCHAR' },
      {
        description: 'Highest temperature of the day',
        name: 'temperature_max',
        type: 'DOUBLE',
        unit: '°C',
      },
      { description: 'Quality flag of DWD', name: 'temperature_max_flag', type: 'INTEGER' },
    ],
    rowCount,
    rows: (function* () {
      for (let day = 0; day < rowCount; day++) {
        yield {
          station_id: 'cdc:433',
          temperature_max: day % 7 === 6 ? null : (day % 400) / 10,
          temperature_max_flag: 3,
          time: Date.UTC(1950, 0, 1) + day * DAY_MS,
        };
      }
    })(),
    title: 'Daily values at Berlin-Tempelhof',
    tool: 'dwd_get_observations',
  };
}

/** What a caller learns from an error, and what would be logged with it. */
export interface Failure {
  cause: unknown;
  code: number;
  data: unknown;
  message: string;
  reason: unknown;
}

type AnyTool = Parameters<typeof runToolContract>[0];

export interface ToolCall {
  log: MockContextLogger['calls'];
  result: Awaited<ReturnType<typeof runToolContract>>;
}

export interface SqlServer {
  /** Calls a tool through its whole contract, with the state of the tenant. */
  call(tool: AnyTool, input: unknown, options?: MockContextOptions): Promise<ToolCall>;
  context(options?: MockContextOptions): Context;
  /** The error of a query that has to fail. */
  failure(sql: string, context?: Context): Promise<Failure>;
  /** Runs one SELECT, with 100 rows at most when no limit is given. */
  query: (
    sql: string,
    limit?: number,
    context?: Context,
  ) => ReturnType<NonNullable<ReturnType<typeof getSqlTables>>['queries']['run']>;
  /** Stages a table that has to find room. */
  stage(request?: StageRequest, context?: Context): Promise<StagedTable>;
  stop(): Promise<void>;
  /** The tables that the engine itself has for a tenant, whatever the record says. */
  tablesInEngine(context?: Context): Promise<string[]>;
}

/** The error that a call ends in. An answer is an error of the test. */
export async function failureOf(work: Promise<unknown>): Promise<Failure> {
  let answer: unknown;
  try {
    answer = await work;
  } catch (error) {
    const { cause, code, data, message } = error as McpError;
    return { cause, code, data, message, reason: data?.reason };
  }
  throw new Error(`The call was answered: ${JSON.stringify(answer)?.slice(0, 300)}`);
}

/** Starts the SQL tables of a server. Import tool definitions after it, because they ask for them while they load. */
export async function startSqlTables(env: Record<string, string> = {}): Promise<SqlServer> {
  const variables = {
    CANVAS_PROVIDER_TYPE: 'duckdb',
    DWD_CLAMP_LIMITS: '',
    DWD_DATAFRAME_DROP_ENABLED: 'true',
    ...env,
  };
  for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value);
  resetConfig();
  await detectSqlEngine();
  const canvas = createCanvasService(config);
  setCanvas(canvas);
  const sqlTables = getSqlTables();
  if (!canvas || !sqlTables) throw new Error('There are no SQL tables');
  const { queries, tables } = sqlTables;

  const states = new Map<string, Context['state']>();
  const withState = <C extends Context>(context: C): C => {
    const { tenantId = 'default' } = context;
    // Of a context that no call can cancel, because a state goes with the signal of its context.
    const state = states.get(tenantId) ?? createMockContext({ tenantId }).state;
    states.set(tenantId, state);
    return Object.assign(context, { state });
  };
  const newContext = (options?: MockContextOptions) => withState(createMockContext(options));

  const query: SqlServer['query'] = (sql, limit = 100, context = newContext()) =>
    queries.run(context, sql, limit);

  return {
    async call(tool, input, options = {}) {
      let log: ToolCall['log'] = [];
      const definition = {
        ...tool,
        handler: (values: never, context: never) => {
          log = (withState(context as Context).log as MockContextLogger).calls;
          return tool.handler(values, context);
        },
      } as AnyTool;
      const result = await runToolContract(definition, input as never, { context: options });
      return { log, result };
    },
    context: newContext,
    failure: (sql, context) => failureOf(query(sql, 100, context)),
    query,
    async stage(request = dailyValues(20), context = newContext()) {
      const table = await tables.stage(context, request);
      if (!table) throw new Error('There was no room for the table');
      return table;
    },
    async stop() {
      closeSqlTables();
      await canvas.shutdown(newContext() as never);
      vi.unstubAllEnvs();
      resetConfig();
    },
    async tablesInEngine(context = newContext()) {
      const instance = await canvas.acquireShared(context, { create: false });
      return ((await instance?.describe()) ?? []).map(({ name }) => name);
    },
  };
}
