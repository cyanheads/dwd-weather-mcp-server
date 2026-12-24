/**
 * @fileoverview How large a statement may get with every star, alias and name of a WITH written out. The most that is
 * allowed runs, and one more is refused before the engine plans it.
 * @module tests/services/canvas/statement-size.test
 */

import type { CanvasInstance } from '@cyanheads/mcp-ts-core/canvas';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { requireSqlTables } from '@/services/canvas/canvas-accessor.js';
import { type SqlServer, startSqlTables } from '../../helpers/sql-tables.js';

let sql: SqlServer;
/** 20 days, in 4 columns. */
let days: string;

beforeAll(async () => {
  sql = await startSqlTables();
  days = (await sql.stage()).name;
});
afterAll(() => sql.stop());

const named = (text: string) => text.replaceAll('{days}', days);
const rowsOf = async (text: string) => (await sql.query(named(text))).rows;
const failure = (text: string) => sql.failure(named(text));

const times = (count: number, part: (index: number) => string, separator = ', ') =>
  Array.from({ length: count }, (_, index) => part(index)).join(separator);

/** A WITH whose first step is `first`, and `count` more of them, each over the one before. */
const steps = (count: number, first: string, next: (before: string) => string, kind = '') =>
  `WITH s0 AS (${first}), ${times(count, (index) => `s${index + 1} AS ${kind}(${next(`s${index}`)})`)}`;

describe('the tables of a query', () => {
  const REFUSAL = {
    message:
      'A query may read from 40 tables, and this one has more, each use counted. Read a table once, and tell its rows apart with GROUP BY, FILTER or a window.',
    reason: 'invalid_sql',
  };
  const ONE = 'WITH one AS (SELECT 1 AS a)';

  it.each<[string, (count: number) => string]>([
    ['side by side', (count) => `${ONE} SELECT 1 AS n FROM ${times(count, (n) => `one t${n}`)}`],
    [
      'joined',
      (count) =>
        `${ONE} SELECT 1 AS n FROM one ${times(count - 1, (n) => `JOIN one t${n} USING (a)`, ' ')}`,
    ],
    ['that are subqueries', (count) => `SELECT 1 AS n FROM ${times(count, () => '(SELECT 1)')}`],
    ['made by a function', (count) => `SELECT 1 AS n FROM ${times(count, () => 'range(1)')}`],
    [
      'of subqueries in the SELECT list',
      (count) => `${ONE} SELECT 1 AS n WHERE 0 < ${times(count, () => '(SELECT a FROM one)', '+')}`,
    ],
    [
      'in the parts of a UNION',
      (count) =>
        `SELECT max(n) AS n FROM (${times(count, () => 'SELECT 1 AS n FROM {days}', ' UNION ALL ')})`,
    ],
  ])('are 40 at most: %s', async (_, build) => {
    expect(await rowsOf(build(40))).toEqual([{ n: 1 }]);
    expect(await failure(build(41))).toMatchObject(REFUSAL);
  });

  it('count again for each use of a step that is NOT MATERIALIZED, and once otherwise', async () => {
    const build = (count: number, kind: string) =>
      `${steps(count, 'SELECT 1 AS n', (before) => `SELECT p.n FROM ${before} p, ${before} q`, kind)} SELECT n FROM s${count}`;
    expect(await rowsOf(build(3, 'NOT MATERIALIZED '))).toEqual([{ n: 1 }]);
    expect(await failure(build(5, 'NOT MATERIALIZED '))).toMatchObject(REFUSAL);
    expect(await rowsOf(build(15, ''))).toEqual([{ n: 1 }]);
    expect(await rowsOf(build(15, 'MATERIALIZED '))).toEqual([{ n: 1 }]);
  });
});

describe('subqueries in subqueries', () => {
  const REFUSAL = {
    message:
      'Subqueries may be 10 deep, and these go deeper. Put the inner ones in a WITH before the SELECT.',
    reason: 'invalid_sql',
  };
  const nested = (count: number, open: (level: number) => string, close: string) =>
    `${times(count, open, '')}1${close.repeat(count)}`;

  it.each<[string, (count: number) => string]>([
    ['in a SELECT list', (count) => `SELECT ${nested(count, () => '(SELECT ', ')')} AS n`],
    [
      'in a WHERE',
      (count) => `SELECT 1 AS n WHERE 1 IN (${nested(count, () => 'SELECT 1 WHERE 1 IN (', ')')})`,
    ],
    [
      'that look at the one around them',
      (count) =>
        `SELECT 1 AS n FROM (SELECT 1 AS a) t0 WHERE a = ${nested(count, (level) => `(SELECT max(t${level + 1}.a) FROM (SELECT 1 AS a) t${level + 1} WHERE t${level + 1}.a = t${level}.a AND 1 = `, ')')}`,
    ],
    [
      'beside another table in FROM',
      (count) =>
        `SELECT 1 AS n FROM ${nested(count, () => '(SELECT 1) a, (SELECT 1 FROM ', ') b').replace('FROM 1', 'FROM (SELECT 1) c')}`,
    ],
  ])('are 10 deep at most: %s', async (_, build) => {
    expect(await rowsOf(build(10))).toEqual([{ n: 1 }]);
    expect(await failure(build(11))).toMatchObject(REFUSAL);
  });

  it('may go deeper where each only reads from the next', async () => {
    const build = (count: number) =>
      `SELECT 1 AS n FROM ${'(SELECT * FROM '.repeat(count)}(SELECT 1)${')'.repeat(count)}`;
    expect(await rowsOf(build(30))).toEqual([{ n: 1 }]);
  });
});

describe('the columns of a step', () => {
  const REFUSAL = {
    message:
      'The result of a SELECT may have 1,000 columns, and one in this query has more, with the fields in its records counted. Name the columns you need.',
    reason: 'result_too_large',
  };
  const wide = (count: number) => `SELECT ${times(count, (n) => `1 c${n}`)}`;
  const columnsOf = async (text: string) => (await sql.query(named(text))).columns;

  it.each<[string, (count: number) => string]>([
    ['named one by one', wide],
    ['from a star', (count) => `SELECT * FROM (${wide(count - 1)}), (SELECT 1 AS last)`],
    ['from the star of one table', (count) => `SELECT a.*, 1 AS last FROM (${wide(count - 1)}) a`],
    ['from COLUMNS', (count) => `SELECT COLUMNS(*) + 1, 1 AS last FROM (${wide(count - 1)})`],
    [
      'from a PIVOT',
      (count) =>
        `SELECT * FROM (PIVOT (SELECT 1 AS y, 1 AS v) ON y IN (${times(count, String)}) USING max(v))`,
    ],
  ])('are 1,000 at most: %s', async (_, build) => {
    expect((await columnsOf(build(998))).length).toBeGreaterThanOrEqual(998);
    expect(await failure(build(1001))).toMatchObject(REFUSAL);
  });

  it('count for a step in between too, and for a staged table as many as it has', async () => {
    const build = (count: number) =>
      `${steps(count, 'SELECT * FROM {days}', (before) => `SELECT *, * FROM ${before}`)} SELECT count(*)::INTEGER AS n FROM s${count}`;
    expect(await rowsOf(build(7))).toEqual([{ n: 20 }]);
    expect(await failure(build(8))).toMatchObject(REFUSAL);
  });

  it.each<[string, (before: string) => string]>([
    ['a record', (before) => `SELECT {'x': s, 'y': s} AS s FROM ${before}`],
    ['row()', (before) => `SELECT row(s, s) AS s FROM ${before}`],
    ['a map', (before) => `SELECT map([s], [s]) AS s FROM ${before}`],
    ['a list of records', (before) => `SELECT [{'x': s, 'y': s}] AS s FROM ${before}`],
    ['the row of a table', (before) => `SELECT {'x': t, 'y': t} AS s FROM ${before} t`],
    [
      'a lambda',
      (before) => `SELECT list_transform([s], lambda x: {'x': x, 'y': x}) AS s FROM ${before}`,
    ],
    ['two lists', (before) => `SELECT list_zip([s], [s]) AS s FROM ${before}`],
    ['REPLACE', (before) => `SELECT * REPLACE ({'x': s, 'y': s} AS s) FROM ${before}`],
    [
      'an alias of an alias',
      (before) => `SELECT {'x': q, 'y': q} AS s FROM (SELECT s AS p, p AS q FROM ${before})`,
    ],
    [
      'a name from a list',
      (before) => `SELECT {'x': t.k, 'y': t.k} AS s FROM (SELECT s FROM ${before}) t(k)`,
    ],
    [
      'records that are put together',
      (before) =>
        `SELECT coalesce(a, b) AS s FROM (SELECT {'x': s} AS a, {'y': s} AS b FROM ${before})`,
    ],
    [
      'the parts of a UNION',
      (before) => `SELECT {'x': s} AS s FROM ${before} UNION ALL SELECT {'y': s} FROM ${before}`,
    ],
  ])('count the fields in a record: %s', async (_, next) => {
    const build = (count: number) =>
      `${steps(count, "SELECT {'z': 1} AS s", next)} SELECT 1 AS n FROM s${count} LIMIT 1`;
    expect(await rowsOf(build(5))).toEqual([{ n: 1 }]);
    expect(await failure(build(11))).toMatchObject(REFUSAL);
  });

  it('are not more for a record that is only read', async () => {
    const chain = steps(
      5,
      "SELECT {'low': min(temperature_max), 'high': max(temperature_max)} AS s FROM {days}",
      (before) => `SELECT {'low': s.low - 1, 'high': s.high + 1} AS s FROM ${before}`,
    );
    expect(await rowsOf(`${chain} SELECT s.low, s.high FROM s5`)).toEqual([{ high: 6.9, low: -5 }]);
  });
});

describe('the columns and values of a whole query', () => {
  const REFUSAL = {
    message:
      'With each alias and each * written out, a query may have 5,000 columns and values, and this one has more. Name the columns you need, and put what you use often in a WITH.',
    reason: 'result_too_large',
  };

  it('are 5,000 at most, those behind an alias counted for each use', async () => {
    const build = (count: number) =>
      `SELECT 0 AS n, n + n AS a0, ${times(count, (n) => `a${n} + a${n} AS a${n + 1}`)}`;
    expect(await rowsOf(build(8))).toMatchObject([{ a8: 0, n: 0 }]);
    expect(await failure(build(12))).toMatchObject(REFUSAL);
  });

  it('count for each star', async () => {
    const wide = `SELECT ${times(900, (n) => `1 c${n}`)}`;
    const build = (count: number) =>
      `${steps(count, wide, (before) => `SELECT * FROM ${before}`)} SELECT c0 AS n FROM s${count}`;
    expect(await rowsOf(build(4))).toEqual([{ n: 1 }]);
    expect(await failure(build(5))).toMatchObject(REFUSAL);
  });

  it('may be as many as the SQL has room for', async () => {
    const rows = times(1200, () => '(1,1,1)', ',');
    expect(await rowsOf(`SELECT sum(a)::INTEGER AS n FROM (VALUES ${rows}) v(a, b, c)`)).toEqual([
      { n: 1200 },
    ]);
  });
});

describe('a statement that is too large', () => {
  it('is refused before the engine is asked for anything but its parse', async () => {
    const { tables } = requireSqlTables();
    const canvas = await tables.open(sql.context());
    if (!canvas) throw new Error('There is no canvas');
    const asked: string[] = [];
    const query: CanvasInstance['query'] = (text, options) => {
      asked.push(text);
      return canvas.query(text, options);
    };
    vi.spyOn(tables, 'open').mockResolvedValueOnce({ query } as CanvasInstance);
    expect(await failure(`SELECT 1 FROM ${times(41, () => 'range(1)')}`)).toMatchObject({
      reason: 'invalid_sql',
    });
    expect(asked).toEqual([expect.stringContaining('json_serialize_sql')]);
  });
});
