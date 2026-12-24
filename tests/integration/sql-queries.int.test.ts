/**
 * @fileoverview Queries that keep the engine busy: the time limit, cancelling, the two turns, and the largest table
 * there may be. The clock of the limit is moved by hand while the engine works in real time, so no test waits 20 seconds.
 * @module tests/integration/sql-queries.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeSqlTables } from '@/services/canvas/canvas-accessor.js';
import { stageTable } from '@/services/canvas/stage-table.js';
import { dailyValues, failureOf, type SqlServer, startSqlTables } from '../helpers/sql-tables.js';
import { pass, type TrackedCall, track } from '../helpers/tracked-call.js';

const LIMIT_MS = 20_000;

/** Lets work outside of JavaScript go on until something is so. The clock of the server stands still meanwhile. */
async function until(isSo: () => boolean): Promise<void> {
  while (!isSo()) await new Promise((resolve) => setImmediate(resolve));
}
const settled = (...calls: TrackedCall<unknown>[]) =>
  until(() => calls.every(({ status }) => status !== 'pending'));

/** Turns of the event loop in which a query over few rows would have ended many times. */
const aMoment = async () => {
  let turns = 0;
  await until(() => ++turns > 2000);
};

describe('the time of a query', () => {
  let sql: SqlServer;
  let lasting: string;
  let short: string;

  beforeEach(async () => {
    vi.useFakeTimers({
      now: new Date('2026-12-24T09:00:00Z'),
      toFake: ['Date', 'clearTimeout', 'performance', 'setTimeout'],
    });
    sql = await startSqlTables();
    const { name } = await sql.stage(dailyValues(20_000));
    // It ends when it is stopped, not before.
    lasting = `SELECT max(a.temperature_max * b.temperature_max + c.temperature_max) AS v FROM ${name} a, ${name} b, ${name} c`;
    short = `SELECT count(*)::INTEGER AS n FROM ${name}`;
  });
  afterEach(async () => {
    await sql.stop();
    vi.useRealTimers();
  });

  const TIMEOUT = { code: JsonRpcErrorCode.Timeout, reason: 'query_timeout' };
  const failed = ({ error }: TrackedCall<unknown>) => failureOf(Promise.reject(error));

  it('is 20 seconds, and the next query works', async () => {
    const query = track(sql.query(lasting));
    await aMoment();
    await pass(LIMIT_MS - 1);
    await aMoment();
    expect(query.status).toBe('pending');
    await pass(1);
    expect(query).toMatchObject({ settledAtMs: LIMIT_MS, status: 'rejected' });
    expect(await failed(query)).toEqual({
      ...TIMEOUT,
      cause: undefined,
      data: { reason: 'query_timeout' },
      message: 'The query was stopped after 20 seconds.',
    });
    expect((await sql.query(short)).rows).toEqual([{ n: 20_000 }]);
  });

  it('is told to a client with what to do, and a cancelled call is told as that', async () => {
    const { dataframeQuery } = await import(
      '@/mcp-server/tools/definitions/dataframe-query.tool.js'
    );
    const call = new AbortController();
    const slow = track(sql.call(dataframeQuery, { sql: lasting }));
    const cancelled = track(sql.call(dataframeQuery, { sql: lasting }, { signal: call.signal }));
    await aMoment();
    call.abort(new Error('The client went away'));
    await settled(cancelled);
    expect(cancelled.value?.result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled, message: 'The client went away' },
    });
    await pass(LIMIT_MS);
    await settled(slow);
    const recovery =
      'Add a WHERE clause or aggregate over fewer rows, then repeat dwd_dataframe_query.';
    expect(slow.value?.result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.Timeout, data: { recovery: { hint: recovery } } },
    });
    expect(slow.value?.result.content).toEqual([
      { text: expect.stringContaining(recovery), type: 'text' },
    ]);
  });

  it('counts the wait for a turn, and two run at a time', async () => {
    const running = [track(sql.query(lasting)), track(sql.query(lasting))];
    await pass(5000);
    const waiting = track(sql.query(short));
    await aMoment();
    expect(waiting.status).toBe('pending');

    // The first two are stopped, so the third has its turn 5 seconds before its own time is up.
    await pass(LIMIT_MS - 5000);
    expect(running.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    await settled(waiting);
    expect(waiting).toMatchObject({ status: 'resolved', value: { rows: [{ n: 20_000 }] } });
  });

  it('says that a query was not run when others took all of its time', async () => {
    const running = [track(sql.query(lasting)), track(sql.query(lasting))];
    const waiting = track(sql.query(short));
    await aMoment();
    // All three at the same instant, before the engine can stop one of the first two and free its turn.
    vi.advanceTimersByTime(LIMIT_MS);
    await settled(...running, waiting);
    expect(running.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(await failed(waiting)).toMatchObject({
      ...TIMEOUT,
      message: 'Other queries were still running after 20 seconds, so this one was not run.',
    });
    expect((await sql.query(short)).rows).toEqual([{ n: 20_000 }]);
  });

  it('ends at once when the call is cancelled, and gives its turn to the next', async () => {
    const calls = [new AbortController(), new AbortController()];
    const reason = new Error('The client went away');
    const running = calls.map(({ signal }) =>
      track(sql.query(lasting, 1, sql.context({ signal }))),
    );
    const waiting = track(sql.query(short));
    await aMoment();
    expect(waiting.status).toBe('pending');
    calls[0]?.abort(reason);
    await settled(running[0] as TrackedCall<unknown>, waiting);
    expect(running[0]?.error).toBe(reason);
    expect(waiting).toMatchObject({ status: 'resolved', value: { rows: [{ n: 20_000 }] } });
    expect(running[1]?.status).toBe('pending');
    calls[1]?.abort(reason);
    await settled(running[1] as TrackedCall<unknown>);
  });

  it('is not spent on a query that was cancelled while it waited', async () => {
    const calls = [new AbortController(), new AbortController()];
    const reason = new Error('The client went away');
    const running = [0, 1].map(() =>
      track(sql.query(lasting, 1, sql.context({ signal: calls[0]?.signal as AbortSignal }))),
    );
    const { name } = await sql.stage(dailyValues(3));
    const waiting = track(
      sql.query(
        `SELECT * FROM ${name}`,
        1,
        sql.context({ signal: calls[1]?.signal as AbortSignal }),
      ),
    );
    await aMoment();
    calls[1]?.abort(reason);
    await settled(waiting);
    expect(waiting.error).toBe(reason);
    expect(running.map(({ status }) => status)).toEqual(['pending', 'pending']);
    calls[0]?.abort(reason);
    await settled(...running);
    expect((await sql.query(short)).rows).toEqual([{ n: 20_000 }]);
  });

  it('is refused at once when a hundred others wait', async () => {
    const call = new AbortController();
    const context = () => sql.context({ signal: call.signal });
    const queries = Array.from({ length: 102 }, () => track(sql.query(lasting, 1, context())));
    await aMoment();
    expect(queries.filter(({ status }) => status !== 'pending')).toEqual([]);
    expect(await sql.failure(short)).toMatchObject({
      ...TIMEOUT,
      message: 'Too many other queries are waiting, so this one was not run.',
    });
    call.abort(new Error('The client went away'));
    await settled(...queries);
    expect((await sql.query(short)).rows).toEqual([{ n: 20_000 }]);
  });

  it('ends when the server shuts down, for those that wait too', async () => {
    const call = new AbortController();
    const running = [0, 1].map(() =>
      track(sql.query(lasting, 1, sql.context({ signal: call.signal }))),
    );
    const waiting = track(sql.query(short));
    await aMoment();
    closeSqlTables();
    await settled(waiting);
    expect(waiting.status).toBe('rejected');
    call.abort(new Error('The server shuts down'));
    await settled(...running);
  });
});

describe('the largest table', () => {
  let sql: SqlServer;
  beforeAll(async () => {
    sql = await startSqlTables();
  });
  afterAll(() => sql.stop());

  it('holds 300,000 rows, and one more is refused', async () => {
    const outcome = await stageTable(sql.context(), dailyValues(300_000));
    if (!outcome.isStaged) throw new Error(outcome.notice);
    expect(outcome.table.row_count).toBe(300_000);
    const { rows } = await sql.query(
      `SELECT count(*)::INTEGER AS n, count(DISTINCT time)::INTEGER AS days, max(time) AS last FROM ${outcome.table.name}`,
    );
    const last = new Date(Date.UTC(1950, 0, 300_000)).toISOString().slice(0, 10);
    expect(rows).toEqual([{ days: 300_000, last, n: 300_000 }]);

    // Pages of the SQL itself follow on from one another, up to the end.
    const page = async (offset: number) =>
      sql.query(
        `SELECT row_number() OVER (ORDER BY time)::INTEGER AS n FROM ${outcome.table.name} ORDER BY time LIMIT 1000 OFFSET ${offset}`,
        1000,
      );
    const [first, second, end] = await Promise.all([page(0), page(1000), page(299_500)]);
    expect([first.rows[0], first.rows.at(-1), first.rows.length]).toEqual([
      { n: 1 },
      { n: 1000 },
      1000,
    ]);
    expect(second.rows[0]).toEqual({ n: 1001 });
    expect([end.rows.at(-1), end.rows.length]).toEqual([{ n: 300_000 }, 500]);

    expect(await stageTable(sql.context(), dailyValues(300_001))).toEqual({
      isStaged: false,
      notice:
        '300,001 rows are more than one table may hold (300,000); shorten the period or drop an element.',
    });
  });
});

describe('a server with little memory', () => {
  let sql: SqlServer;
  beforeAll(async () => {
    // The least that can be set.
    sql = await startSqlTables({ CANVAS_DEFAULT_MEMORY_LIMIT_MB: '64' });
  });
  afterAll(() => sql.stop());

  it('says that a query needs too much of it, and answers the next', async () => {
    const { name } = await sql.stage(dailyValues(60_000));
    expect(
      await sql.failure(
        `SELECT len(list(concat(a.time, b.time))) FROM ${name} a, (SELECT time FROM ${name} LIMIT 50) b`,
      ),
    ).toEqual({
      cause: undefined,
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'result_too_large' },
      message: 'The query needs more memory than one query may use.',
      reason: 'result_too_large',
    });
    expect((await sql.query(`SELECT count(*)::INTEGER AS n FROM ${name}`)).rows).toEqual([
      { n: 60_000 },
    ]);
  });
});
