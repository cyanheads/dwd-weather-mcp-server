/**
 * @fileoverview The functions a query may not call, each in every spelling and place, and those that take fixed
 * arguments only. One list drives the cases. It is copied from § SQL tables of the design and from `sql-functions.ts`,
 * and held against the functions the engine has.
 * @module tests/services/canvas/sql-functions.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SqlServer, startSqlTables } from '../../helpers/sql-tables.js';

/** Function, arguments that suit it, and what the message has to name in its place. */
type Refused = [name: string, args: string[], instead?: string];

const FOLD = "list_sum(x), list_max(x) or list_aggregate(x, 'avg') sum up a list.";
const FORMATTED = "concat(round(x, 1), '%') makes the same text, and strftime(…) formats a date.";
const LONG_TEXTS = 'jaro_winkler_similarity(…) compares two texts as well.';
const HISTOGRAM = 'histogram(…) works in the SELECT list, where it counts each value.';

const REFUSED_EVERYWHERE: readonly Refused[] = [
  ['approx_top_k', ['1', '3'], 'Count with GROUP BY, and take the first with ORDER BY and LIMIT.'],
  ['array_reduce', ['[1, 2]', 'lambda a, b: a + b'], FOLD],
  ['array_resize', ['[1, 2]', '3']],
  ['array_select', ['[1, 2]', '[1]']],
  ['bitstring', ["'101'", '4']],
  ['bitstring_agg', ['1', '0', '4']],
  ['combine_aggr', ['1', '2']],
  ['damerau_levenshtein', ["'Köln'", "'Koeln'"], LONG_TEXTS],
  ['duckdb_format_sql', ["'SELECT 1'"]],
  ['editdist3', ["'Köln'", "'Koeln'"], LONG_TEXTS],
  ['equi_width_bins', ['0', '10', '5', 'false']],
  ['format', ["'{}'", '1'], FORMATTED],
  ['json_execute_serialized_sql', ["'{}'"]],
  ['json_pretty', ["'[1]'"]],
  ['json_serialize_plan', ["'SELECT 1'"]],
  ['json_serialize_sql', ["'SELECT 1'"]],
  ['levenshtein', ["'Köln'", "'Koeln'"], LONG_TEXTS],
  ['list_reduce', ['[1, 2]', 'lambda a, b: a + b'], FOLD],
  ['list_resize', ['[1, 2]', '3']],
  ['list_select', ['[1, 2]', '[1]']],
  ['lpad', ["'7'", '2', "'0'"], "right(concat('00', x), 2) pads a short text."],
  ['pg_sleep', ['0']],
  ['printf', ["'%d'", '1'], FORMATTED],
  ['query', ["'SELECT 1'"]],
  ['query_table', ["'kreise'"]],
  ['reduce', ['[1, 2]', 'lambda a, b: a + b'], FOLD],
  ['repeat', ["'x'", '2']],
  ['rpad', ["'7'", '2', "' '"], "left(concat(x, '  '), 2) pads a short text."],
  ['sleep_ms', ['0']],
  ['to_aggregate_state', ['1', "'sum'", "['INTEGER']"]],
  ['variant_bytes_to_variant', ["'\\x01'::BLOB"]],
];

/** These give rows a batch at a time in FROM. */
const REFUSED_OUTSIDE_FROM: readonly Refused[] = [
  ['generate_series', ['1', '3'], 'It works in FROM: SELECT … FROM generate_series(…).'],
  ['range', ['1', '3'], 'It works in FROM: SELECT … FROM range(…).'],
];

const REFUSED_IN_FROM: readonly Refused[] = [
  ['histogram', ['{table}', 'temperature_max'], HISTOGRAM],
  ['histogram_values', ['{table}', 'temperature_max'], HISTOGRAM],
];

/** The same call, as people and models write it. */
function spellings(name: string, args: readonly string[]): string[] {
  const list = args.join(', ');
  const [first, ...rest] = args;
  const upper = name.toUpperCase();
  const mixed = name.replace(/^./, (letter) => letter.toUpperCase());
  return [
    `${name}(${list})`,
    `${upper}(${list})`,
    `"${name}"(${list})`,
    `"${mixed}"(${list})`,
    `${name}/* one */ (${list})`,
    `${mixed} -- one\n(${list})`,
    `main.${name}(${list})`,
    `system.main.${name}(${list})`,
    `"MAIN" . /* two */ "${upper}" /* three */ (${list})`,
    `(${first}).${name}(${rest.join(', ')})`,
    `(${first})."${upper}" (${rest.join(', ')})`,
  ];
}

/** Places that every function is tried in. */
const PLACES: readonly ((call: string) => string)[] = [
  (call) => `WITH a AS (SELECT ${call} AS x) SELECT 1`,
  (call) => `SELECT (SELECT ${call})`,
  (call) => `SELECT ${call} OVER ()`,
  (call) => `SELECT count(*) OVER (PARTITION BY ${call})`,
  (call) => `SELECT list_transform([1], lambda n: ${call})`,
  (call) => `SELECT CASE WHEN true THEN 1 ELSE ${call} END`,
];

/** Every other place of a query that takes a value. The way to them is the same for all functions. */
const MORE_PLACES: readonly ((call: string) => string)[] = [
  (call) =>
    `WITH RECURSIVE a AS (SELECT 1 AS n UNION ALL SELECT n + 1 FROM a WHERE ${call}) SELECT * FROM a`,
  (call) => `SELECT * FROM (SELECT ${call}) AS a`,
  (call) => `SELECT 1 WHERE EXISTS (SELECT ${call})`,
  (call) => `SELECT count(*) OVER w FROM {table} WINDOW w AS (ORDER BY ${call})`,
  (call) => `SELECT 1 QUALIFY row_number() OVER (ORDER BY ${call}) = 1`,
  (call) => `SELECT list_filter([1], lambda n: ${call})`,
  (call) => `SELECT [${call} FOR n IN [1, 2]]`,
  (call) => `SELECT CASE WHEN ${call} THEN 1 END`,
  (call) => `SELECT CASE ${call} WHEN 1 THEN 1 END`,
  (call) => `SELECT {'a': [${call}]}`,
  (call) => `SELECT coalesce(upper(${call}), 'x')`,
  (call) => `SELECT ${call}::VARCHAR`,
  (call) => `SELECT TRY(${call})`,
  (call) => `SELECT 1 IN (${call})`,
  (call) => `SELECT count(*) FILTER (${call}) FROM {table}`,
  (call) => `SELECT list(time ORDER BY ${call}) FROM {table}`,
  (call) => `SELECT * REPLACE (${call} AS time) FROM {table}`,
  (call) => `SELECT time FROM {table} WHERE ${call}`,
  (call) => `SELECT count(*) FROM {table} GROUP BY ${call}`,
  (call) => `SELECT count(*) FROM {table} GROUP BY GROUPING SETS ((time), (${call}))`,
  (call) => `SELECT count(*) FROM {table} HAVING ${call}`,
  (call) => `SELECT time FROM {table} ORDER BY ${call}`,
  (call) => `SELECT time FROM {table} LIMIT ${call}`,
  (call) => `SELECT time FROM {table} LIMIT 1 OFFSET ${call}`,
  (call) => `SELECT 1 FROM {table} a JOIN {table} b ON ${call}`,
  (call) => `SELECT * FROM {table} a, LATERAL (SELECT ${call})`,
  (call) => `SELECT * FROM (VALUES (${call}))`,
  (call) => `SELECT * FROM unnest([${call}])`,
  (call) => `SELECT * FROM range(1, ${call})`,
  (call) => `SELECT * FROM (PIVOT {table} ON station_id IN ('cdc:433') USING max(${call}))`,
  (call) => `SELECT * FROM (DESCRIBE SELECT ${call})`,
  (call) => `SELECT * FROM (SUMMARIZE SELECT ${call} AS x)`,
  (call) => `SELECT 1 UNION ALL SELECT ${call}`,
  (call) => `SELECT 1 EXCEPT (SELECT ${call})`,
  (call) => `SELECT ${call};`,
];

let sql: SqlServer;
let table: string;

beforeAll(async () => {
  sql = await startSqlTables();
  table = (await sql.stage()).name;
});
afterAll(() => sql.stop());

const query = (text: string) => sql.query(text.replaceAll('{table}', table));
const failure = (text: string) => sql.failure(text.replaceAll('{table}', table));

/** Runs statements that all have to be refused for one function, and lists those that are not. */
async function notRefused(name: string, instead: string | undefined, statements: string[]) {
  const start = `${name}() is refused here`;
  const missed: string[] = [];
  for (const statement of statements) {
    const { code, message, reason } = await failure(statement).catch(({ message }: Error) => ({
      code: 0,
      message,
      reason: 'none',
    }));
    const isRefused =
      code === JsonRpcErrorCode.ValidationError &&
      reason === 'invalid_sql' &&
      (message.startsWith(`${start}.`) || message.startsWith(`${start}, because `)) &&
      (instead === undefined ? /^[^.]+\.$/.test(message) : message.endsWith(`. ${instead}`));
    if (!isRefused) missed.push(`${statement} → [${String(reason)}] ${message}`);
  }
  return missed;
}

describe('a refused function', () => {
  it.each([...REFUSED_EVERYWHERE, ...REFUSED_OUTSIDE_FROM])(
    'is %s, however it is written and wherever it is',
    async (name, args, instead) => {
      const statements = [
        ...spellings(name, args).map((call) => `SELECT ${call} AS x`),
        ...PLACES.map((place) => place(`${name}(${args.join(', ')})`)),
      ];
      expect(await notRefused(name, instead, statements)).toEqual([]);
    },
  );

  it.each([
    ['a plain function', 'repeat'],
    ['an aggregate', 'approx_top_k'],
    ['one with a lambda', 'list_reduce'],
    ['one that is allowed in FROM', 'range'],
  ])('is found in every place that takes a value: %s, %s', async (_, wanted) => {
    const [name, args, instead] = [...REFUSED_EVERYWHERE, ...REFUSED_OUTSIDE_FROM].find(
      ([listed]) => listed === wanted,
    ) as Refused;
    const statements = MORE_PLACES.map((place) => place(`${name}(${args.join(', ')})`));
    expect(await notRefused(name, instead, statements)).toEqual([]);
  });

  it.each([...REFUSED_EVERYWHERE, ...REFUSED_IN_FROM])(
    'is %s in FROM, however it is written',
    async (name, args, instead) => {
      const call = `${name}(${args.join(', ')})`;
      const statements = [
        // A call on a value is no source of rows, so those two spellings are left out.
        ...spellings(name, args)
          .slice(0, -2)
          .map((spelled) => `SELECT * FROM ${spelled}`),
        `SELECT 1 FROM {table}, ${call} AS a`,
        `WITH a AS (FROM ${call}) SELECT 1`,
        `SELECT (SELECT count(*) FROM ${call})`,
      ];
      expect(await notRefused(name, instead, statements)).toEqual([]);
    },
  );

  it('is not a column, an alias or a text with such a name', async () => {
    const { columns, rows } = await query(
      `SELECT 'repeat(1) and query(2)' AS "query", a.format, "range", format AS lpad FROM (SELECT 7 AS format, 8 AS "range") AS a -- printf(1)`,
    );
    expect(columns.map(({ name }) => name)).toEqual(['query', 'format', 'range', 'lpad']);
    expect(rows).toEqual([{ format: 7, lpad: 7, query: 'repeat(1) and query(2)', range: 8 }]);
  });
});

describe('the advice in a message', () => {
  it('works', async () => {
    const { rows } = await query(
      `SELECT concat(round(12.345, 1), '%') AS share, strftime(DATE '2018-07-31', '%d.%m.%Y') AS day,
        right(concat('00', 7), 2) AS month, left(concat('7', '  '), 2) AS wide,
        list_sum([1, 2])::INTEGER AS total, list_max([1, 2]) AS top, list_aggregate([1, 2], 'avg') AS mean,
        jaro_winkler_similarity('Köln', 'Köln') AS alike`,
    );
    expect(rows).toEqual([
      {
        alike: 1,
        day: '31.07.2018',
        mean: 1.5,
        month: '07',
        share: '12.3%',
        top: 2,
        total: 3,
        wide: '7 ',
      },
    ]);
  });

  it('gives rows from range and generate_series in FROM', async () => {
    expect((await query('SELECT n::INTEGER AS n FROM range(3) t(n)')).rows).toEqual([
      { n: 0 },
      { n: 1 },
      { n: 2 },
    ]);
    const { rows } = await query(
      `SELECT d::DATE AS d FROM "GENERATE_SERIES"(DATE '2018-02-28', DATE '2018-03-01', INTERVAL 1 DAY) t(d)`,
    );
    expect(rows).toEqual([{ d: '2018-02-28' }, { d: '2018-03-01' }]);
    expect(
      (await query('SELECT count(*)::INTEGER AS n FROM main.range(1, 4), {table}')).rows,
    ).toEqual([{ n: 60 }]);
  });

  it('counts each value with histogram in the SELECT list', async () => {
    // 20 days, and every seventh has no value.
    const { rows } = await query(
      'SELECT cardinality(histogram(temperature_max))::INTEGER AS n FROM {table}',
    );
    expect(rows).toEqual([{ n: 18 }]);
  });
});

describe('the name of an aggregate in a text', () => {
  const CALLERS = ['aggregate', 'array_aggr', 'array_aggregate', 'list_aggr', 'list_aggregate'];

  it.each(CALLERS)('is refused in %s() as it is by itself', async (caller) => {
    const statements = [
      `SELECT ${caller}([1, 2], 'approx_top_k', 1)`,
      `SELECT "${caller.toUpperCase()}"([1, 2], 'Approx_Top_K', 1)`,
      `SELECT ${caller}([1, 2], $$approx_top_k$$, 1)`,
      `SELECT ${caller}([1, 2], e'approx\\x5ftop_k', 1)`,
      `SELECT [1, 2].${caller}('approx_top_k', 1)`,
      `SELECT l.${caller}('approx_top_k', 1) FROM (SELECT [1, 2] AS l)`,
      `SELECT main.${caller}(l, 'approx_top_k', 1) FROM (SELECT [1, 2] AS l)`,
      `SELECT system.main.${caller}(l, 'approx_top_k', 1) FROM (SELECT [1, 2] AS l)`,
    ];
    expect(
      await notRefused(
        'approx_top_k',
        'Count with GROUP BY, and take the first with ORDER BY and LIMIT.',
        statements,
      ),
    ).toEqual([]);
    expect(
      await notRefused('bitstring_agg', undefined, [
        `SELECT ${caller}([1, 2], 'bitstring_agg', 0, 4)`,
      ]),
    ).toEqual([]);
  });

  it.each(CALLERS)('has to be a plain text in %s()', async (caller) => {
    for (const statement of [
      `SELECT ${caller}([1, 2], 'approx_' || 'top_k', 1)`,
      `SELECT ${caller}([1, 2], lower('SUM'))`,
      `SELECT ${caller}([1, 2], 'sum'::VARCHAR)`,
      `SELECT ${caller}([1, 2], (SELECT 'sum'))`,
      `SELECT ${caller}([1, 2], s) FROM (SELECT 'sum' AS s)`,
      `SELECT l.${caller}('su' || 'm') FROM (SELECT [1, 2] AS l)`,
      `SELECT main.${caller}(l, concat('su', 'm')) FROM (SELECT [1, 2] AS l)`,
      `SELECT main.${caller}([1, 2], concat('su', 'm'))`,
    ]) {
      expect(await failure(statement), statement).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message: `${caller}() is refused here unless the name of its aggregate is a plain text, as in ${caller}(x, 'sum').`,
        reason: 'invalid_sql',
      });
    }
  });

  it.each<[string, unknown]>([
    ["list_aggregate([1, 2], 'avg')", 1.5],
    ["[1, 2].list_aggr('max')", 2],
    ["l.array_aggregate('min')", 3],
    ["main.aggregate(l, 'max')", 4],
    ["main.list_aggregate([1, 2], 'max')", 2],
    ["array_aggr(['Ulm', 'Köln'], 'string_agg', ' und ')", 'Ulm und Köln'],
    ["list_aggr([3, 1, 2], 'quantile_disc', 0.5)", 2],
    ["list_aggregate(['approx_top_k'], 'max')", 'approx_top_k'],
  ])('is allowed otherwise: %s', async (expression, value) => {
    const { rows } = await query(`SELECT ${expression} AS v FROM (SELECT [3, 4] AS l)`);
    expect(rows).toEqual([{ v: value }]);
  });
});

describe('the texts of replace and regexp_replace', () => {
  it.each(['replace', 'regexp_replace'])('have to be in the SQL itself: %s', async (name) => {
    for (const statement of [
      `SELECT ${name}(station_id, 'c', station_id) FROM {table}`,
      `SELECT ${name}(station_id, station_id, 'c') FROM {table}`,
      `SELECT "${name.toUpperCase()}"(station_id, 'c', upper('d')) FROM {table}`,
      `SELECT main.${name}(station_id, 'c', concat('a', 'b')) FROM {table}`,
      `SELECT station_id.${name}('c', station_id) FROM {table}`,
      `SELECT ${name}('abc', 'c', (SELECT 'd'))`,
      `SELECT ${name}('abc', 'c', 'd' || 'e')`,
    ]) {
      expect(await failure(statement), statement).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message: `${name}() is refused here unless what it looks for and what it puts there are plain texts, as in ${name}(x, '.', ',').`,
        reason: 'invalid_sql',
      });
    }
  });

  it('may be any text there', async () => {
    const { rows } = await query(
      `SELECT DISTINCT replace(station_id, 'cdc:', '') AS a, station_id.replace('cdc:', 'DWD ') AS b, main.replace(station_id, ':', '''') AS c,
        regexp_replace(station_id, '[^0-9]', '', 'g') AS d, regexp_replace(concat(station_id, 'x'), '(\\d)$|x', '-') AS e FROM {table}`,
    );
    expect(rows).toEqual([{ a: '433', b: 'DWD 433', c: "cdc'433", d: '433', e: 'cdc:433-' }]);
  });
});

describe('the separator of concat_ws', () => {
  it.each([
    "SELECT concat_ws(station_id, 'a', 'b') FROM {table}",
    "SELECT CONCAT_WS(', ' || ' ', 'a', 'b')",
    "SELECT station_id.concat_ws('a', 'b') FROM {table}",
    "SELECT main.concat_ws(station_id, 'a', 'b') FROM {table}",
    "SELECT concat_ws((SELECT ', '), 'a', 'b')",
    'SELECT concat_ws(NULL, 1, 2)',
    'SELECT concat_ws()',
  ])('has to be in the SQL itself: %s', async (statement) => {
    expect(await failure(statement)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message:
        "concat_ws() is refused here unless its separator is a plain text, as in concat_ws(', ', x, y).",
      reason: 'invalid_sql',
    });
  });

  it('may be any text there', async () => {
    const { rows } = await query(
      "SELECT DISTINCT concat_ws(', ', station_id, 'Berlin') AS a, \"Concat_WS\"('', 1, 2) AS b FROM {table}",
    );
    expect(rows).toEqual([{ a: 'cdc:433, Berlin', b: '12' }]);
  });
});

describe('a lambda', () => {
  const CALLERS = ['apply', 'array_apply', 'array_transform', 'list_apply', 'list_transform'];

  it.each(CALLERS)('reads only its own parameters in %s()', async (caller) => {
    for (const [expression, outer] of [
      [`${caller}(l, lambda x: l)`, 'l'],
      [`${caller}(l, lambda x: x + s)`, 's'],
      [`${caller}(l, x -> s)`, 's'],
      [`"${caller.toUpperCase()}"(l, lambda x: "S")`, 's'],
      [`main.${caller}(l, lambda x: a.s)`, 'a'],
      [`l.${caller}(lambda x: s)`, 's'],
      [`${caller}(l, lambda x, i: x + i + s)`, 's'],
      [`${caller}([l], lambda x: list_filter(x, lambda y: y > s))`, 's'],
      [`${caller}([l], lambda x: ${caller}(x, lambda y: y + s))`, 's'],
      [`${caller}(l, lambda x: (SELECT max(s)))`, 's'],
    ] as const) {
      const { message, reason } = await failure(
        `SELECT ${expression} FROM (SELECT [1, 2] AS l, 5 AS s) AS a`,
      );
      expect(message, expression).toBe(
        `The lambda in ${caller}() may use its own parameters only, and this one uses ${outer}. Take the list apart with unnest(…) to use other columns.`,
      );
      expect(reason).toBe('invalid_sql');
    }
  });

  it('is the same in a list comprehension', async () => {
    expect(await failure('SELECT [l FOR x IN l] FROM (SELECT [1, 2] AS l)')).toMatchObject({
      message: expect.stringContaining('may use its own parameters only, and this one uses l.'),
      reason: 'invalid_sql',
    });
  });

  it('works with its own', async () => {
    const { rows } = await query(
      `SELECT list_transform([1.25, 2.5], lambda x: round(x, 1)::VARCHAR) AS a, [x + 1 FOR x IN [1, 2, 3] IF x > 1] AS b,
        list_transform([[1, 2], [3]], lambda x: list_transform(x, lambda y, i: (y * 10 + i)::INTEGER)) AS c, [1, 2].array_transform(X -> x * 2) AS d,
        list_transform([{'v': 4}], lambda x: x.v) AS e`,
    );
    expect(rows).toEqual([
      { a: ['1.3', '2.5'], b: [3, 4], c: [[11, 22], [31]], d: [2, 4], e: [4] },
    ]);
  });

  it('may read other columns to choose items, which makes no list longer', async () => {
    const { rows } = await query(
      'SELECT list_filter(l, lambda x: x > s) AS v FROM (SELECT [1, 2, 3] AS l, 1 AS s)',
    );
    expect(rows).toEqual([{ v: [2, 3] }]);
  });
});

describe('the list of refused functions', () => {
  interface EngineFunction {
    alias_of: string | null;
    function_name: string;
    function_type: string;
  }
  let functions: EngineFunction[];

  beforeAll(async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    const answer = await connection.runAndReadAll(
      "SELECT DISTINCT function_name, function_type, alias_of FROM duckdb_functions() WHERE function_type <> 'pragma' ORDER BY ALL",
    );
    functions = answer.getRowObjectsJson() as unknown as EngineFunction[];
    connection.closeSync();
    instance.closeSync();
  });

  const LISTED = [...REFUSED_EVERYWHERE, ...REFUSED_OUTSIDE_FROM, ...REFUSED_IN_FROM].map(
    ([name]) => name,
  );

  it('has no name that the engine no longer knows', () => {
    const known = new Set(functions.map(({ function_name }) => function_name));
    expect(LISTED.filter((name) => !known.has(name))).toEqual([]);
  });

  it('has every other name of a function in it', () => {
    const listed = new Set(LISTED);
    const missing = functions.filter(
      ({ alias_of, function_name }) =>
        !listed.has(function_name) && alias_of !== null && listed.has(alias_of),
    );
    const originals = functions.filter(
      ({ alias_of, function_name }) =>
        listed.has(function_name) && alias_of !== null && !listed.has(alias_of),
    );
    expect([...missing, ...originals]).toEqual([]);
  });

  it('covers every duckdb_ function of the engine', async () => {
    const names = functions
      .map(({ function_name }) => function_name)
      .filter((name) => name.startsWith('duckdb_'));
    expect(names.length).toBeGreaterThan(10);
    for (const name of new Set(names)) {
      expect(
        await notRefused(name, undefined, [
          `SELECT * FROM ${name}()`,
          `SELECT * FROM "${name.toUpperCase()}"()`,
          `SELECT * FROM main.${name}('x')`,
          `SELECT ${name}('x')`,
        ]),
      ).toEqual([]);
    }
  });
});
