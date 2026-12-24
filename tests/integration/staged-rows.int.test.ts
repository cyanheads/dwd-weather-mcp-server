/**
 * @fileoverview The rows all staged tables may have together, with tables large enough to reach that number.
 * @module tests/integration/staged-rows.int.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stageTable } from '@/services/canvas/stage-table.js';
import type { StagedValue, StageRequest } from '@/services/canvas/staged-tables.js';
import { failureOf, type SqlServer, startSqlTables } from '../helpers/sql-tables.js';
import { pass, useFakeClock } from '../helpers/tracked-call.js';

const TEN_MINUTES = 10 * 60 * 1000;
/** The bounds of § SQL tables in `docs/design.md`. */
const MOST_ROWS = 5_000_000;
const MOST_ROWS_OF_A_TABLE = 300_000;

useFakeClock('2026-12-24T09:00:00Z');

let sql: SqlServer;
beforeAll(async () => {
  sql = await startSqlTables();
});
afterAll(() => sql.stop());

const isThere = (name: string) =>
  sql.query(`SELECT 1 FROM ${name} LIMIT 1`).then(
    () => true,
    ({ data }) => {
      expect(data).toEqual({ reason: 'table_not_found' });
      return false;
    },
  );
/** Rows of one column. The number that is announced can be another one. */
const flags = (rows: Iterable<Record<string, StagedValue>>, rowCount: number): StageRequest => ({
  columns: [{ description: 'Quality flag of DWD', name: 'flag', type: 'INTEGER' }],
  rowCount,
  rows,
  title: 'Flags at Berlin-Tempelhof',
  tool: 'dwd_get_observations',
});
const stage = (request: StageRequest) => stageTable(sql.context(), request);
/** The name of a new table with this many rows, and nothing when there is no room for it. */
const stageRows = async (count: number) => {
  const rows = Array.from({ length: count }, () => ({ flag: 3 }));
  const outcome = await stage(flags(rows, count));
  return outcome.isStaged ? outcome.table.name : undefined;
};

describe('the room for the rows of all callers together', () => {
  it('is 5,000,000, those of a table that is still being written among them', async () => {
    const two = (await stageRows(2)) ?? '';
    // These announce all but ten of the rows there is room for, and go on until they are told to stop.
    let isWriting = true;
    const full = Math.floor(MOST_ROWS / MOST_ROWS_OF_A_TABLE);
    const announced = [
      ...Array<number>(full).fill(MOST_ROWS_OF_A_TABLE),
      MOST_ROWS - full * MOST_ROWS_OF_A_TABLE - 12,
    ];
    const large = announced.map((rowCount) => {
      const rows = (function* () {
        while (isWriting) yield { flag: 3 };
      })();
      return failureOf(stage(flags(rows, rowCount)));
    });
    try {
      expect(await stageRows(11)).toBeUndefined();
      const ten = (await stageRows(10)) ?? '';
      expect(await stageRows(1)).toBeUndefined();
      // After 10 minutes without use both small tables may go, but only when their places are enough.
      await pass(TEN_MINUTES);
      expect(await stageRows(13)).toBeUndefined();
      expect(await isThere(ten)).toBe(true);
      await pass(1);
      expect(await isThere(two)).toBe(true);
      await pass(TEN_MINUTES);
      // The one used longest ago goes, and the other stays when that is enough.
      expect(await stageRows(10)).toBeDefined();
      expect(await isThere(ten)).toBe(false);
      expect(await isThere(two)).toBe(true);
    } finally {
      isWriting = false;
    }
    // They gave another number of rows than they had announced, so none of them stays.
    for (const { code } of await Promise.all(large)) {
      expect(code).toBe(JsonRpcErrorCode.InternalError);
    }
    expect(await stageRows(100)).toBeDefined();
  });
});
