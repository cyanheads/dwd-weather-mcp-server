/**
 * @fileoverview SQL pages preserve wide values, enforce type limits and omit the lookahead row's payload.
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

const fields = (count: number) =>
  Array.from({ length: count }, (_, index) => `f${100_000_000 + index}: 1`).join();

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
  ])('keeps a wide page intact: %s', async (_, statement) => {
    const { canvas } = await watchedCanvas();
    const { rows, truncated } = await readRows(
      canvas,
      statement.replace('{table}', table),
      1000,
      signal,
    );
    const many = statement === 'SELECT t FROM {table}';
    expect(rows).toHaveLength(many ? 1000 : 1);
    expect(truncated).toBe(many);
    expect(Buffer.byteLength(JSON.stringify(rows))).toBeGreaterThan(1_000_000);
  });

  it.each([
    ['one column', (count: number) => `{${fields(count)}} AS a`],
    [
      'several columns together',
      (count: number) => `{${fields(count / 2)}} AS a, [{${fields(count / 2)}}] AS b`,
    ],
  ])('reads types up to 4,000 characters, in %s', async (_, columns) => {
    const { bytes, canvas } = await watchedCanvas();
    // Each field takes 20 characters: `f100000000 INTEGER, `.
    const { rows } = await readRows(canvas, `SELECT ${columns(190)}`, 1, signal);
    expect(rows).toHaveLength(1);
    const answers = bytes.length;
    const work = readRows(canvas, `SELECT ${columns(202)}`, 1, signal);
    expect(await failureOf(work)).toMatchObject({
      message:
        'The lists and records in the result have more fields than can be returned. Take out the ones you need, as in x.name.',
      reason: 'result_too_large',
    });
    // Only what the columns are was asked for.
    expect(bytes).toHaveLength(answers + 1);
  });

  it('reads one row more than it gives, and none of its values', async () => {
    const { bytes, canvas } = await watchedCanvas();
    const { rows, truncated } = await readRows(canvas, `SELECT t FROM ${table}`, 5, signal);
    expect([rows.length, truncated]).toEqual([5, true]);
    expect(Math.max(...bytes)).toBeLessThan(6000);
  });
});
