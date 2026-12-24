/**
 * @fileoverview Runs callers' SELECTs over staged tables, two at a time and each for a limited time.
 * @module services/canvas/sql-query
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import { readRows, type SqlResult } from './result-size.js';
import { queryTimeout, sqlTooLong, tableNotFound, toSqlError } from './sql-errors.js';
import { checkStatement } from './sql-guard.js';
import type { StagedTables } from './staged-tables.js';
import { checkSize } from './statement-size.js';

/** The most rows a query can ask for. */
export const MAX_SQL_ROWS = 1000;

const MAX_SQL_LENGTH = 10_000;

/** From the call to its answer, the wait for a turn included. */
const TIME_LIMIT_MS = 20_000;

/** Queries that run at a time, and that may wait for a turn. */
const MAX_CONCURRENT = 2;
const MAX_WAITING = 100;

export class SqlRunner {
  readonly #tables: StagedTables;
  readonly #turns = createPacer({
    name: 'dwd-sql',
    maxConcurrent: MAX_CONCURRENT,
    maxQueueDepth: MAX_WAITING,
  });

  constructor(tables: StagedTables) {
    this.#tables = tables;
  }

  /**
   * Runs one SELECT.
   *
   * @param limit The most rows to return, {@link MAX_SQL_ROWS} at most.
   * @throws {McpError} `table_not_found`, `invalid_sql`, `sql_too_long`, `result_too_large` or `query_timeout`.
   */
  async run(ctx: Context, sql: string, limit: number): Promise<SqlResult> {
    if (sql.length > MAX_SQL_LENGTH) {
      throw sqlTooLong(
        `The SQL has ${sql.length} characters. At most ${MAX_SQL_LENGTH} are allowed.`,
      );
    }
    const timer = new AbortController();
    const timeLimit = setTimeout(() => timer.abort(), TIME_LIMIT_MS);
    const signal = AbortSignal.any([ctx.signal, timer.signal]);
    let hasStarted = false;
    const work = () => {
      hasStarted = true;
      return this.#runNow(ctx, sql, limit, signal);
    };
    try {
      // The caller gets an answer when the time is up. The query keeps its turn until the engine has stopped it.
      return await orAborted(this.#turns.run(work, { signal }), signal);
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (timer.signal.aborted) {
        const seconds = TIME_LIMIT_MS / 1000;
        throw queryTimeout(
          hasStarted
            ? `The query was stopped after ${seconds} seconds.`
            : `Other queries were still running after ${seconds} seconds, so this one was not run.`,
        );
      }
      if (error instanceof McpError && error.data?.reason === 'pacer_shed') {
        throw queryTimeout('Too many other queries are waiting, so this one was not run.');
      }
      throw toSqlError(error, sql);
    } finally {
      clearTimeout(timeLimit);
    }
  }

  async #runNow(ctx: Context, sql: string, limit: number, signal: AbortSignal): Promise<SqlResult> {
    const canvas = await this.#tables.open(ctx);
    if (!canvas) throw tableNotFound();
    const { query, tables } = await checkStatement(canvas, sql, signal);
    checkSize(query, this.#tables.use(ctx, tables));
    return await readRows(canvas, sql, limit, signal);
  }

  /** Turns away the queries that are still waiting. */
  dispose(): void {
    this.#turns.dispose();
  }
}

/** The result of the work, or the reason of the signal as soon as it fires. */
async function orAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
