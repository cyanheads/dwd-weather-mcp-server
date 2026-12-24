/**
 * @fileoverview How long a staged table lives, how many there may be, and that a staging that fails leaves nothing
 * behind. The clock is moved by hand, and the canvas starts under it, so that its own end can be reached as well.
 * @module tests/services/canvas/staged-tables.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requireSqlTables } from '@/services/canvas/canvas-accessor.js';
import { stageTable } from '@/services/canvas/stage-table.js';
import type { StagedValue, StageRequest } from '@/services/canvas/staged-tables.js';
import {
  dailyValues,
  failureOf,
  type SqlServer,
  startSqlTables,
} from '../../helpers/sql-tables.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The bounds of § SQL tables. */
const MOST_TABLES = 50;
const MOST_ROWS = 5_000_000;

useFakeClock('2026-12-24T09:00:00Z');

let sql: SqlServer;
beforeEach(async () => {
  sql = await startSqlTables();
});
afterEach(() => sql.stop());

const isThere = (name: string) =>
  sql.query(`SELECT 1 FROM ${name} LIMIT 1`).then(
    () => true,
    ({ data }) => {
      expect(data).toEqual({ reason: 'table_not_found' });
      return false;
    },
  );
const stage = (request: StageRequest, options?: Parameters<SqlServer['context']>[0]) =>
  stageTable(sql.context(options), request);
/** What the record says about a table, which is no use of it. */
const infoOf = (name: string) => requireSqlTables().tables.describe(sql.context(), name);
const staged = async (request: StageRequest) => {
  const outcome = await stage(request);
  return outcome.isStaged ? outcome.table : undefined;
};

/** Rows of one column. The number that is announced can be another one. */
const flags = (
  rows: Iterable<Record<string, StagedValue>>,
  rowCount: number,
  type: StageRequest['columns'][number]['type'] = 'INTEGER',
): StageRequest => ({
  columns: [{ description: 'Quality flag of DWD', name: 'flag', type }],
  rowCount,
  rows,
  title: 'Flags at Berlin-Tempelhof',
  tool: 'dwd_get_observations',
});
const some = (count: number) => Array.from({ length: count }, () => ({ flag: 3 }));

describe('a staged table', () => {
  it('comes back with all a caller needs to go on', async () => {
    expect(await stage(dailyValues(20))).toEqual({
      isStaged: true,
      table: {
        columns: [
          { name: 'time', type: 'DATE' },
          { name: 'station_id', type: 'VARCHAR' },
          { name: 'temperature_max', type: 'DOUBLE' },
          { name: 'temperature_max_flag', type: 'INTEGER' },
        ],
        expires_at: '2026-12-24T10:00:00.000Z',
        name: expect.stringMatching(/^dwd_[0-9a-v]{26}$/),
        next_step:
          'Call dwd_dataframe_query with a SELECT over this table. dwd_dataframe_describe explains its columns and their units.',
        row_count: 20,
      },
    });
  });

  it('gets a new name every time, for the same rows too', async () => {
    const [one, other] = [await staged(dailyValues(5)), await staged(dailyValues(5))];
    expect(one?.name).not.toBe(other?.name);
  });

  it('may have no rows', async () => {
    const table = await staged(dailyValues(0));
    expect(table?.row_count).toBe(0);
    const { columns, rows } = await sql.query(`SELECT * FROM ${table?.name}`);
    expect(rows).toEqual([]);
    expect(columns.map(({ type }) => type)).toEqual(['DATE', 'VARCHAR', 'DOUBLE', 'INTEGER']);
  });

  it('holds each value as it was, in UTC', async () => {
    const { name } = await sql.stage({
      columns: [
        { description: 'Which', name: 'n', type: 'INTEGER' },
        { description: 'Day', name: 'day', type: 'DATE' },
        { description: 'Moment', name: 'at', type: 'TIMESTAMP' },
        { description: 'Name', name: 'station', type: 'VARCHAR' },
        { description: 'Amount', name: 'amount', type: 'DOUBLE' },
        { description: 'Doubtful', name: 'is_doubtful', type: 'BOOLEAN' },
      ],
      rowCount: 4,
      // The zone of the tests is 14 hours ahead, where all of these are the day after.
      rows: [
        {
          amount: -0.1,
          at: '2018-07-31T23:50:00Z',
          day: '2018-07-31',
          is_doubtful: true,
          n: 1,
          station: "Garmisch-Partenkirchen 'Süd'",
        },
        {
          amount: 1e-9,
          at: new Date('2018-07-31T23:50:00Z'),
          day: new Date('2018-07-31T00:00:00Z'),
          is_doubtful: false,
          n: 2,
          station: '',
        },
        {
          amount: 0,
          at: Date.UTC(2018, 6, 31, 23, 50),
          day: Date.UTC(2018, 6, 31),
          is_doubtful: null,
          n: 3,
          station: 'a\nb',
        },
        { n: 4, station: undefined },
      ],
      title: 'Values of every type',
      tool: 'dwd_compare_stations',
    });
    const moment = { at: '2018-07-31 23:50:00', day: '2018-07-31' };
    expect((await sql.query(`SELECT * FROM ${name} ORDER BY n`)).rows).toEqual([
      { ...moment, amount: -0.1, is_doubtful: true, n: 1, station: "Garmisch-Partenkirchen 'Süd'" },
      { ...moment, amount: 1e-9, is_doubtful: false, n: 2, station: '' },
      { ...moment, amount: 0, is_doubtful: null, n: 3, station: 'a\nb' },
      { amount: null, at: null, day: null, is_doubtful: null, n: 4, station: null },
    ]);
  });
});

describe('the life of a table', () => {
  it('is 60 minutes without a query', async () => {
    const [kept, left] = [await sql.stage(), await sql.stage()];
    await pass(HOUR - 1);
    expect(await isThere(kept.name)).toBe(true);
    await pass(1);
    expect(await isThere(left.name)).toBe(false);
    expect(await isThere(kept.name)).toBe(true);
  });

  it('is 60 minutes more after each query, for every table in it and no other', async () => {
    const expiryOf = async (name: string) => (await infoOf(name)).expiresAt;
    const [one, two, three] = [await sql.stage(), await sql.stage(), await sql.stage()];
    await pass(40 * MINUTE);
    await sql.query(
      `WITH a AS (SELECT * FROM ${one.name.toUpperCase()}) SELECT count(*) FROM a JOIN main."${two.name}" USING (time)`,
    );
    expect(await expiryOf(one.name)).toBe('2026-12-24T10:40:00.000Z');
    expect(await expiryOf(two.name)).toBe('2026-12-24T10:40:00.000Z');
    expect(await expiryOf(three.name)).toBe('2026-12-24T10:00:00.000Z');
    await pass(20 * MINUTE);
    expect(await isThere(three.name)).toBe(false);
    expect(await isThere(one.name)).toBe(true);
  });

  it('is not longer for looking at its columns', async () => {
    const { name } = await sql.stage();
    await pass(59 * MINUTE);
    expect((await infoOf(name)).expiresAt).toBe('2026-12-24T10:00:00.000Z');
    await pass(MINUTE);
    expect((await failureOf(infoOf(name))).reason).toBe('table_not_found');
  });

  it('is six hours at most, however often it is used', async () => {
    const { name } = await sql.stage();
    for (let minutes = 50; minutes <= 300; minutes += 50) {
      await pass(50 * MINUTE);
      expect(await isThere(name)).toBe(true);
    }
    expect((await infoOf(name)).expiresAt).toBe('2026-12-24T15:00:00.000Z');
    await pass(HOUR - 1);
    expect(await isThere(name)).toBe(true);
    await pass(1);
    expect(await isThere(name)).toBe(false);
  });

  it('ends in the engine too, with the next call of anyone', async () => {
    const [old, dropped] = [await sql.stage(), await sql.stage()];
    await pass(HOUR);
    const { name } = await sql.stage();
    expect(await sql.tablesInEngine()).toEqual([name]);
    expect([old.name, dropped.name]).not.toContain(name);
  });

  it('ends with the canvas, and says so before', async () => {
    const start = Date.now();
    await sql.stage();
    // A canvas goes after a day without a call, and after seven days in any case.
    for (let day = 1; day <= 6; day++) {
      await pass(DAY - MINUTE);
      await sql.query('SELECT 1');
    }
    await pass(start + 7 * DAY - 30 * MINUTE - Date.now());
    const { expiresAt, name } = await sql.stage();
    expect(expiresAt).toBe(new Date(start + 7 * DAY).toISOString());
    await pass(30 * MINUTE - 1);
    expect(await isThere(name)).toBe(true);
    await pass(1);
    expect(await isThere(name)).toBe(false);

    const next = await sql.stage();
    expect(await isThere(next.name)).toBe(true);
    expect(await sql.tablesInEngine()).toEqual([next.name]);
  });

  it('ends when the server no longer knows the canvas of its owner, and only then', async () => {
    const stranger = sql.context({ tenantId: 'other-tenant' });
    const kept = await sql.stage(undefined, stranger);
    const { name } = await sql.stage();
    const { state } = sql.context();
    const { items } = await state.list();
    expect(items).toHaveLength(1);
    await Promise.all(items.map(({ key }) => state.delete(key)));

    const next = await sql.stage();
    expect((await failureOf(infoOf(name))).reason).toBe('table_not_found');
    expect(await isThere(name)).toBe(false);
    expect(await isThere(next.name)).toBe(true);
    const { rows } = await sql.query(`SELECT 1 AS a FROM ${kept.name} LIMIT 1`, 1, stranger);
    expect(rows).toEqual([{ a: 1 }]);
  });

  it('leaves its place to others when the canvas goes', async () => {
    await Promise.all(Array.from({ length: MOST_TABLES }, () => sql.stage(dailyValues(1))));
    expect(await staged(dailyValues(1))).toBeUndefined();
    await pass(DAY);
    expect(await staged(dailyValues(1))).toBeDefined();
  });
});

describe('the room for all callers together', () => {
  const FULL = {
    isStaged: false,
    notice:
      "No SQL table was made because the server's table space is full; the rows here are complete for this page. Try again later.",
  };

  it('is 50 tables, whoever they belong to', async () => {
    const callers = Array.from({ length: MOST_TABLES + 3 }, (_, index) => ({
      tenantId: index % 2 === 0 ? 'one' : 'other',
    }));
    const outcomes = await Promise.all(callers.map((caller) => stage(dailyValues(2), caller)));
    const refused = outcomes.filter(({ isStaged }) => !isStaged);
    expect(refused).toEqual([FULL, FULL, FULL]);
  });

  it('has one winner when two calls want the last place', async () => {
    const tables = await Promise.all(
      Array.from({ length: MOST_TABLES - 1 }, () => sql.stage(dailyValues(1))),
    );
    const last = await Promise.all([stage(dailyValues(1)), stage(dailyValues(1))]);
    expect(last.map(({ isStaged }) => isStaged).toSorted()).toEqual([false, true]);
    expect(await sql.tablesInEngine()).toHaveLength(MOST_TABLES);
    expect(await isThere(tables[0]?.name ?? '')).toBe(true);
  });

  it('is written to the log without a name', async () => {
    const [first] = await Promise.all(
      Array.from({ length: MOST_TABLES }, () => sql.stage(dailyValues(1))),
    );
    const context = sql.context();
    expect(await stageTable(context, dailyValues(7))).toEqual(FULL);
    const { calls } = context.log as unknown as { calls: unknown[] };
    expect(calls).toEqual([
      {
        data: { rowCount: 7, tool: 'dwd_get_observations' },
        level: 'warning',
        msg: 'No room for a SQL table',
      },
    ]);
    expect(JSON.stringify(calls)).not.toContain(first?.name);
  });

  it('is 5,000,000 rows, those of a table that is still being written among them', async () => {
    // These announce all but ten of the rows there is room for, and go on until they are told to stop.
    let isWriting = true;
    const announced = [...Array<number>(16).fill(300_000), MOST_ROWS - 16 * 300_000 - 10];
    const large = announced.map((rowCount) => {
      const rows = (function* () {
        while (isWriting) yield { flag: 3 };
      })();
      return failureOf(stage(flags(rows, rowCount)));
    });
    try {
      expect(await stage(flags(some(11), 11))).toEqual(FULL);
      expect(await staged(flags(some(10), 10))).toBeDefined();
      expect(await stage(flags(some(1), 1))).toEqual(FULL);
    } finally {
      isWriting = false;
    }
    // They gave another number of rows than they had announced, so none of them stays.
    for (const { code } of await Promise.all(large)) {
      expect(code).toBe(JsonRpcErrorCode.InternalError);
    }
    expect(await staged(flags(some(11), 11))).toBeDefined();
  });

  it('is there again after an hour', async () => {
    await Promise.all(Array.from({ length: MOST_TABLES }, () => sql.stage(dailyValues(1))));
    await pass(HOUR - 1);
    expect(await stage(dailyValues(1))).toEqual(FULL);
    await pass(1);
    expect(await staged(dailyValues(1))).toBeDefined();
  });
});

describe('more rows than a table may hold', () => {
  it('are not staged, not even in part', async () => {
    let read = 0;
    const rows = (function* () {
      for (;;) {
        read += 1;
        yield { flag: 3 };
      }
    })();
    expect(await stage(flags(rows, 300_001))).toEqual({
      isStaged: false,
      notice:
        '300,001 rows are more than one table may hold (300,000); shorten the period or drop an element.',
    });
    expect(read).toBe(0);
    expect(await sql.tablesInEngine()).toEqual([]);
  });
});

describe('a staging that fails', () => {
  it.each([
    ['fewer rows than announced', some(9), 10],
    ['more rows than announced', some(11), 10],
    ['a value of another type', [...some(6000), { flag: 'a text' }], 6001],
    ['a fraction for a whole number', [{ flag: 1 }, { flag: 1.5 }], 2],
  ])('leaves nothing behind: %s', async (_, rows, rowCount) => {
    const kept = await sql.stage();
    const { reason } = await failureOf(stage(flags(rows, rowCount)));
    expect(reason).not.toBe('table_not_found');
    expect(await sql.tablesInEngine()).toEqual([kept.name]);
    await Promise.all(Array.from({ length: MOST_TABLES - 1 }, () => sql.stage(dailyValues(1))));
  });

  it('leaves nothing behind when the call is cancelled halfway', async () => {
    const call = new AbortController();
    const reason = new Error('The client went away');
    let read = 0;
    const rows = (function* () {
      for (; read < 100_000; read++) {
        if (read === 7000) call.abort(reason);
        yield { flag: 3 };
      }
    })();
    await expect(stage(flags(rows, 100_000), { signal: call.signal })).rejects.toBe(reason);
    expect(read).toBeLessThan(20_000);
    expect(await sql.tablesInEngine()).toEqual([]);
    expect(await staged(dailyValues(1))).toBeDefined();
  });

  it('leaves nothing behind when the call was cancelled before', async () => {
    const reason = new Error('The client went away');
    await expect(stage(dailyValues(5), { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(await sql.tablesInEngine()).toEqual([]);
  });
});
