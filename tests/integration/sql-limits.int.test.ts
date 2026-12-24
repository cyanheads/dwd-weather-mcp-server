/**
 * @fileoverview Limits of the SQL check that keep the processor busy: groupings, and the work a long text takes.
 * @module tests/integration/sql-limits.int.test
 */

import { databaseError } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toSqlError } from '@/services/canvas/sql-errors.js';
import { checkStatement } from '@/services/canvas/sql-guard.js';
import { cpuGrowth, IN_STEP } from '../helpers/cpu-growth.js';
import { type SqlServer, startSqlTables } from '../helpers/sql-tables.js';

describe('groupings', () => {
  let sql: SqlServer;
  beforeAll(async () => {
    sql = await startSqlTables();
    // Queries run only for a caller who has a table.
    await sql.stage();
  });
  afterAll(() => sql.stop());
  const rowsOf = async (text: string) => (await sql.query(text)).rows;
  const failure = (text: string) => sql.failure(text);

  const grouped = (ways: string, columns: number) =>
    `SELECT count(*) AS n FROM (SELECT ${Array.from({ length: columns }, (_, n) => `${n} AS g${n}`).join()}) GROUP BY ${ways}(${Array.from({ length: columns }, (_, n) => `g${n}`).join()})`;
  const REFUSAL = {
    message:
      'A query may group in 64 ways, and this one has more. Name the ones you need with GROUPING SETS.',
    reason: 'invalid_sql',
  };

  it.each([
    ['CUBE', 6, 7],
    ['ROLLUP', 63, 64],
    ['GROUPING SETS', 64, 65],
  ])('are 64 at most: %s', async (ways, most, tooMany) => {
    expect(await rowsOf(grouped(ways, most))).toHaveLength(64);
    expect(await failure(grouped(ways, tooMany))).toMatchObject(REFUSAL);
  });

  it('count in all parts of a query together', async () => {
    const two = (one: number, other: number) =>
      `${grouped('GROUPING SETS', one)} UNION ALL ${grouped('GROUPING SETS', other)}`;
    expect(await rowsOf(two(32, 32))).toHaveLength(64);
    expect(await failure(two(32, 33))).toMatchObject(REFUSAL);
  });
});

describe('the work grows in step with the length', () => {
  it('of the SQL whose first word is read', () => {
    const { signal } = new AbortController();
    const read = (text: string) => {
      // The first word is read before anything is awaited. There is none, so the engine is not asked.
      checkStatement(undefined as never, text, signal).catch(() => undefined);
    };
    for (const part of ['/**/', '(', ' ', '-- x\n', '/*', '/* *', '--']) {
      const growth = cpuGrowth(read, (size) => part.repeat(size));
      expect(growth, part).toBeLessThan(IN_STEP);
    }
  });

  it('of an engine error that is shortened', () => {
    const shorten = (message: string) => {
      toSqlError(databaseError(message), 'SELECT 1');
    };
    for (const part of ['\nLINE 1: x\n  ^^ ', '\nLINE 1: ', '\nLINE 1: \n ', 'dwd_', '^', ' ']) {
      const growth = cpuGrowth(shorten, (size) => part.repeat(size));
      expect(growth, part).toBeLessThan(IN_STEP);
    }
  });
});
