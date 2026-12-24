/**
 * @fileoverview That a result which is too large never leaves the engine. The limit itself, to the byte, is tested with
 * `dwd_dataframe_query`.
 * @module tests/services/canvas/result-size.test
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireSqlTables } from '@/services/canvas/canvas-accessor.js';
import { readRows } from '@/services/canvas/result-size.js';
import { failureOf, type SqlServer, startSqlTables } from '../../helpers/sql-tables.js';

const ROWS = 1100;

let sql: SqlServer;
let table: string;
beforeAll(async () => {
  sql = await startSqlTables();
  const staged = await sql.stage({
    columns: [{ description: 'Text', name: 't', type: 'VARCHAR' }],
    rowCount: ROWS,
    rows: Array.from({ length: ROWS }, () => ({ t: 'x'.repeat(1000) })),
    title: 'Texts',
    tool: 'dwd_get_observations',
  });
  table = staged.name;
});
afterAll(() => sql.stop());

/** The canvas itself, with a note of how many bytes each of its answers brings into the server. */
async function watchedCanvas() {
  const canvas = await requireSqlTables().tables.open(sql.context());
  if (!canvas) throw new Error('There is no canvas');
  const bytes: number[] = [];
  const query: CanvasInstance['query'] = async (...input) => {
    const answer = await canvas.query(...input);
    bytes.push(Buffer.byteLength(JSON.stringify(answer.rows)));
    return answer;
  };
  return { bytes, canvas: { query } as CanvasInstance };
}

describe('readRows', () => {
  const { signal } = new AbortController();

  it.each([
    ['many rows', 'SELECT t FROM {table}'],
    ['one long text', "SELECT string_agg(t, '') AS t FROM {table}"],
    ['one long list', 'SELECT list(t) AS t FROM {table}'],
    ['one deep value', "SELECT {'a': [map_from_entries([(1, list(t))])]} AS t FROM {table}"],
    ['long names of fields', `SELECT list({'${'n'.repeat(1000)}': 1}) AS t FROM {table}`],
  ])('leaves a result that is too large in the engine: %s', async (_, statement) => {
    const { bytes, canvas } = await watchedCanvas();
    const work = readRows(canvas, statement.replace('{table}', table), 1000, signal);
    expect((await failureOf(work)).reason).toBe('result_too_large');
    expect(bytes.length).toBeGreaterThan(0);
    expect(Math.max(...bytes)).toBeLessThan(10_000);
  });

  it('reads one row more than it gives, and none of its values', async () => {
    const { bytes, canvas } = await watchedCanvas();
    const { rows, truncated } = await readRows(canvas, `SELECT t FROM ${table}`, 5, signal);
    expect([rows.length, truncated]).toEqual([5, true]);
    expect(Math.max(...bytes)).toBeLessThan(6000);
  });
});
