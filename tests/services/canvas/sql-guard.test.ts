/**
 * @fileoverview Which statements run over staged tables: the SQL an analyst writes does, and anything but one SELECT
 * over them does not. Every expected number is worked out from `dailyValues`: 20 days from 1 January 1950, a tenth of
 * a degree more on each, and none on the 7th and the 14th.
 * @module tests/services/canvas/sql-guard.test
 */

import { databaseError, JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toSqlError } from '@/services/canvas/sql-errors.js';
import { dailyValues, type SqlServer, startSqlTables } from '../../helpers/sql-tables.js';

let sql: SqlServer;
/** 20 days. */
let days: string;
/** The first 5 of them. */
let week: string;

beforeAll(async () => {
  sql = await startSqlTables();
  days = (await sql.stage()).name;
  week = (await sql.stage(dailyValues(5))).name;
});
afterAll(() => sql.stop());

const named = (text: string) => text.replaceAll('{days}', days).replaceAll('{week}', week);
const rowsOf = async (text: string) => (await sql.query(named(text))).rows;
const failure = (text: string) => sql.failure(named(text));

describe('SQL as an analyst writes it', () => {
  it.each<[string, string, Record<string, unknown>[]]>([
    [
      'aggregates',
      `SELECT count(*)::INTEGER AS days, count(temperature_max)::INTEGER AS measured, max(temperature_max) AS top,
        arg_max(time, temperature_max) AS day, median(temperature_max) AS middle, quantile_cont(temperature_max, 0) AS low,
        count(*) FILTER (temperature_max >= 1.5)::INTEGER AS warm, string_agg(DISTINCT station_id, ', ') AS ids FROM {days}`,
      [
        {
          day: '1950-01-20',
          days: 20,
          ids: 'cdc:433',
          low: 0,
          measured: 18,
          middle: 0.95,
          top: 1.9,
          warm: 5,
        },
      ],
    ],
    [
      'a join',
      'SELECT count(*)::INTEGER AS n, sum(a.temperature_max - b.temperature_max) AS d FROM {days} a JOIN {week} AS b USING (time)',
      [{ d: 0, n: 5 }],
    ],
    [
      'what a join leaves over',
      'SELECT count(*)::INTEGER AS n FROM {days} a LEFT JOIN {week} b ON a.time = b.time WHERE b.time IS NULL',
      [{ n: 15 }],
    ],
    [
      'an ASOF join',
      `SELECT b.time FROM (SELECT DATE '1950-01-10' AS time) a ASOF JOIN {week} b ON a.time >= b.time`,
      [{ time: '1950-01-05' }],
    ],
    [
      'windows',
      `SELECT time, lag(time) OVER w AS before, round(sum(temperature_max) OVER (ORDER BY time ROWS 1 PRECEDING), 1) AS two, rank() OVER (ORDER BY temperature_max DESC NULLS LAST)::INTEGER AS place
        FROM {days} WINDOW w AS (ORDER BY time) QUALIFY two > 3.4 ORDER BY time`,
      [
        { before: '1950-01-18', place: 2, time: '1950-01-19', two: 3.5 },
        { before: '1950-01-19', place: 1, time: '1950-01-20', two: 3.7 },
      ],
    ],
    [
      'the longest run of days with a value',
      `WITH marked AS (SELECT time, sum((temperature_max IS NULL)::INTEGER) OVER (ORDER BY time) AS run, temperature_max FROM {days}),
        runs AS (SELECT run, count(temperature_max)::INTEGER AS n, min(time) FILTER (temperature_max IS NOT NULL) AS start FROM marked GROUP BY run)
        SELECT n, start FROM runs ORDER BY n DESC, start LIMIT 1`,
      [{ n: 6, start: '1950-01-01' }],
    ],
    [
      'GROUPING SETS',
      `SELECT temperature_max_flag AS flag, station_id AS id, count(*)::INTEGER AS n FROM {days}
        GROUP BY GROUPING SETS ((temperature_max_flag), (station_id), ()) ORDER BY flag NULLS LAST, id NULLS LAST`,
      [
        { flag: 3, id: null, n: 20 },
        { flag: null, id: 'cdc:433', n: 20 },
        { flag: null, id: null, n: 20 },
      ],
    ],
    [
      'PIVOT in FROM',
      `SELECT * FROM (PIVOT (SELECT station_id, day(time)::INTEGER AS d, temperature_max AS v FROM {days}) ON d IN (1, 2, 7) USING max(v))`,
      [{ '1': 0, '2': 0.1, '7': null, station_id: 'cdc:433' }],
    ],
    [
      'PIVOT after a table',
      'SELECT * FROM (SELECT station_id, day(time)::INTEGER AS d, temperature_max AS v FROM {days}) PIVOT (max(v) FOR d IN (3, 4))',
      [{ '3': 0.2, '4': 0.3, station_id: 'cdc:433' }],
    ],
    [
      'UNPIVOT',
      "SELECT * FROM (UNPIVOT (SELECT 1.5 AS low, 9.5 AS high) ON low, high INTO NAME kind VALUE v) WHERE kind = 'high'",
      [{ kind: 'high', v: '9.5' }],
    ],
    [
      'unnest',
      'SELECT unnest(l) AS v FROM (SELECT list(temperature_max ORDER BY time) AS l FROM {week}) LIMIT 2 OFFSET 3',
      [{ v: 0.3 }, { v: 0.4 }],
    ],
    [
      'dates',
      `SELECT year(time)::INTEGER AS y, extract(month FROM time)::INTEGER AS m, date_trunc('month', time)::DATE AS month, strftime(time, '%d.%m.%Y') AS text,
        dayname(time) AS weekday, date_diff('day', DATE '1949-12-31', time)::INTEGER AS since, (time + INTERVAL 1 YEAR)::DATE AS later, make_date(1950, 1, 20) = time AS same
        FROM {days} ORDER BY time DESC LIMIT 1`,
      [
        {
          later: '1951-01-20',
          m: 1,
          month: '1950-01-01',
          same: true,
          since: 20,
          text: '20.01.1950',
          weekday: 'Friday',
          y: 1950,
        },
      ],
    ],
    [
      'a calendar that shows missing days',
      `SELECT d::DATE AS missing FROM generate_series(DATE '1950-01-04', DATE '1950-01-07', INTERVAL 1 DAY) c(d)
        LEFT JOIN {week} ON time = d::DATE WHERE time IS NULL ORDER BY d`,
      [{ missing: '1950-01-06' }, { missing: '1950-01-07' }],
    ],
    [
      'a recursive WITH',
      'WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 4) SELECT sum(n)::INTEGER AS s FROM c',
      [{ s: 10 }],
    ],
    [
      'sets',
      'SELECT count(*)::INTEGER AS n FROM ((SELECT time FROM {days} EXCEPT SELECT time FROM {week}) UNION ALL (SELECT time FROM {days} INTERSECT SELECT time FROM {week}))',
      [{ n: 20 }],
    ],
    [
      'correlated and lateral subqueries',
      `SELECT a.time, (SELECT count(*)::INTEGER FROM {days} b WHERE b.time < a.time) AS before, c.next FROM {week} a,
        LATERAL (SELECT min(b.time) AS next FROM {days} b WHERE b.time > a.time) c WHERE EXISTS (SELECT 1 FROM {days} d WHERE d.time = a.time) ORDER BY 1 DESC LIMIT 1`,
      [{ before: 4, next: '1950-01-06', time: '1950-01-05' }],
    ],
    [
      'conditions and casts',
      `SELECT CASE WHEN temperature_max > 0.2 THEN 'mild' ELSE 'cold' END AS kind, coalesce(nullif(count(*), 0), 1)::INTEGER AS n, TRY_CAST('x' AS INTEGER) AS none
        FROM {week} WHERE station_id ILIKE 'CDC:%' AND time BETWEEN DATE '1950-01-01' AND '1950-01-31' GROUP BY ALL ORDER BY ALL`,
      [
        { kind: 'cold', n: 3, none: null },
        { kind: 'mild', n: 2, none: null },
      ],
    ],
    [
      'columns chosen by a rule',
      "SELECT COLUMNS(c -> c LIKE 'temperature%') FROM {week} ORDER BY time LIMIT 1",
      [{ temperature_max: 0, temperature_max_flag: 3 }],
    ],
    [
      'EXCLUDE, REPLACE and DISTINCT ON',
      'SELECT DISTINCT ON (station_id) * EXCLUDE (temperature_max_flag) REPLACE (upper(station_id) AS station_id) FROM {week} ORDER BY station_id, time DESC',
      [{ station_id: 'CDC:433', temperature_max: 0.4, time: '1950-01-05' }],
    ],
    [
      'texts',
      "SELECT split_part('cdc:433', ':', 2) AS id, length('Köln') ::INTEGER AS n, 'a;b' AS semicolon, 'it''s' AS quote, 'a\\nb' AS backslash, trim('  x ') AS trimmed",
      [
        {
          backslash: 'a\\nb',
          id: '433',
          n: 4,
          quote: "it's",
          semicolon: 'a;b',
          trimmed: 'x',
        },
      ],
    ],
    [
      'statistics',
      'SELECT round(corr(temperature_max, epoch(time)), 6) AS r, round(regr_slope(temperature_max, epoch(time) / 86400), 6) AS slope, mode(temperature_max_flag) AS flag FROM {days}',
      [{ flag: 3, r: 1, slope: 0.1 }],
    ],
  ])('runs with %s', async (_, text, expected) => {
    expect(await rowsOf(text)).toEqual(expected);
  });

  it.each([
    ['a semicolon at its end', 'SELECT 1 AS a;'],
    ['a semicolon and a comment', 'SELECT 1 AS a; -- done'],
    ['comments and blank lines first', '-- one\n\n/* two\n */\t( SELECT 1 AS a )'],
    ['no line break after a comment', "SELECT 1 AS a -- it's one"],
    ['small letters', 'with x as (select 1 as a) select a from x'],
    ['no space after SELECT', 'SELECT(1)AS a'],
    ['CRLF line ends', 'SELECT\r\n1\r\nAS a\r\n'],
    ['a table name in capitals and quotes', 'SELECT 1 AS a FROM "{DAYS}" LIMIT 1'],
    ['a table name with its schema', 'SELECT 1 AS a FROM main.{days} LIMIT 1'],
    [
      'a query called query',
      'WITH query AS (SELECT 1 AS a), format AS (FROM query) SELECT * FROM format',
    ],
  ])('may have %s', async (_, text) => {
    expect(await rowsOf(text.replace('{DAYS}', days.toUpperCase()))).toEqual([{ a: 1 }]);
  });

  it('can describe and summarize a table by its name', async () => {
    expect(await rowsOf('SELECT column_name, column_type FROM (DESCRIBE {days}) LIMIT 2')).toEqual([
      { column_name: 'time', column_type: 'DATE' },
      { column_name: 'station_id', column_type: 'VARCHAR' },
    ]);
    expect(
      await rowsOf(
        "SELECT min, max, count::INTEGER AS n FROM (SUMMARIZE {days}) WHERE column_name = 'temperature_max'",
      ),
    ).toEqual([{ max: '1.9', min: '0.0', n: 20 }]);
  });
});

describe('a statement that is not one SELECT', () => {
  it.each([
    '',
    ' \n\t ',
    '-- SELECT 1',
    '/* SELECT 1',
    '()',
    'SELECTED 1',
    'WITHOUT x',
    'FROM {days}',
    'VALUES (1)',
    'TABLE {days}',
    'EXPLAIN SELECT 1',
    'DESCRIBE {days}',
    'SHOW TABLES',
    'SUMMARIZE {days}',
    'DROP TABLE {days}',
    'DELETE FROM {days}',
    'UPDATE {days} SET station_id = NULL',
    "INSERT INTO {days} VALUES (NULL, 'x', 1, 1)",
    'CREATE TABLE x AS SELECT 1',
    "COPY {days} TO 'days.csv'",
    "ATTACH 'x.db'",
    'PRAGMA show_tables',
    'SET threads = 1',
    'CALL pragma_version()',
    'INSTALL httpfs',
    ';SELECT 1',
  ])('is refused by its first word: %s', async (text) => {
    expect(await failure(text)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'The SQL has to start with SELECT or WITH.',
      reason: 'invalid_sql',
    });
  });

  it.each([
    'PIVOT {days} ON station_id IN (1) USING count(*)',
    '-- by station\n (pivot {days} ON station_id IN (1) USING count(*))',
    'UNPIVOT {days} ON temperature_max INTO NAME element VALUE v',
  ])('is refused by its first word, and told where a PIVOT goes: %s', async (text) => {
    expect(await failure(text)).toMatchObject({
      message:
        'The SQL has to start with SELECT or WITH. A PIVOT goes in FROM: SELECT * FROM (PIVOT … ON … IN (…) USING …).',
      reason: 'invalid_sql',
    });
  });

  it.each([
    'SELECT 1; SELECT 2',
    'SELECT 1; DROP TABLE {days}',
    'SELECT 1; DELETE FROM {days};',
    'SELECT 1 /* ; */; /* ; */ SELECT 2',
    'WITH a AS (SELECT 1) DELETE FROM {days}',
    "WITH a AS (SELECT 1) INSERT INTO {days} VALUES (NULL, 'x', 1, 1)",
    "WITH a AS (SELECT 1) UPDATE {days} SET station_id = 'x'",
    'SELECT 1 INTO x',
    'SELECT 1 +',
    'SELECT * FROM (SELECT 1',
    'SELECT 1 /* open',
    "SELECT 'open",
    'SELECT $1',
    'SELECT ?',
  ])('is refused further on: %s', async (text) => {
    expect(await failure(text)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_sql',
    });
  });

  it.each([
    ['DELETE', 'DELETE FROM {days} RETURNING *'],
    ['INSERT', "INSERT INTO {days} VALUES (NULL, 'x', 1, 1) RETURNING *"],
    ['UPDATE', "UPDATE {days} SET station_id = 'x' RETURNING *"],
  ])('is refused with %s in its WITH, used or not', async (word, write) => {
    for (const text of [
      `WITH a AS (${write}) SELECT * FROM a`,
      `WITH a AS (${write}) SELECT 1`,
      `SELECT * FROM (WITH a AS (${write}) SELECT * FROM a)`,
    ]) {
      expect(await failure(text)).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message: `${word} is refused here, because a query may only read.`,
        reason: 'invalid_sql',
      });
    }
  });

  it('has changed nothing', async () => {
    expect(
      await rowsOf(
        "SELECT count(*)::INTEGER AS n, count(*) FILTER (station_id = 'cdc:433')::INTEGER AS same FROM {days}",
      ),
    ).toEqual([{ n: 20, same: 20 }]);
  });

  it('is refused with a NUL character, in words about what was sent', async () => {
    expect(await failure("SELECT 'a\0b' AS a")).toMatchObject({
      message: 'The SQL has a NUL character in it.',
      reason: 'invalid_sql',
    });
  });
});

describe('SHOW in FROM', () => {
  it.each([
    'SHOW TABLES',
    'SHOW ALL TABLES',
    'SHOW TABLES FROM main',
    'SHOW',
    'SHOW DATABASES',
    'show tables',
    'DESCRIBE',
    'DESCRIBE TABLES',
  ])('is refused: %s', async (show) => {
    for (const text of [
      `SELECT * FROM (${show})`,
      `WITH a AS (FROM (${show})) SELECT 1`,
      `SELECT 1 FROM {days} WHERE EXISTS (FROM (${show}))`,
    ]) {
      expect(await failure(text), text).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message:
          'SHOW is refused here. dwd_dataframe_describe shows the columns of a table by its name.',
        reason: 'invalid_sql',
      });
    }
  });
});

describe('the catalogs of the engine', () => {
  it.each([
    'information_schema.tables',
    '"INFORMATION_SCHEMA" . /* one */ "columns"',
    'system.information_schema.schemata',
    'pg_catalog.pg_class',
    'pg_tables',
    'sqlite_master',
    'duckdb_columns',
  ])('are refused as such: %s', async (catalog) => {
    for (const text of [
      `SELECT * FROM ${catalog}`,
      `WITH a AS (FROM ${catalog}) SELECT 1`,
      `SELECT (SELECT count(*) FROM ${catalog}) FROM {days}`,
    ]) {
      const { code, message, reason } = await failure(text);
      expect({ code, reason }, text).toEqual({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'invalid_sql',
      });
      expect(message, text).toContain('System catalogs are not permitted.');
    }
  });
});

describe('files, settings and the network', () => {
  // The file exists where the tests run, so an answer would hold its text.
  it.each([
    "SELECT * FROM 'package.json'",
    'SELECT * FROM "package.json"',
    "SELECT * FROM read_text('package.json')",
    "SELECT * FROM read_blob('package.json')",
    "SELECT * FROM read_json('package.json')",
    "SELECT * FROM read_json_auto('package.json')",
    "SELECT * FROM read_csv('package.json')",
    "SELECT * FROM READ_CSV_AUTO /* one */ ('package.json')",
    "SELECT * FROM read_ndjson_objects('package.json')",
    "SELECT * FROM read_parquet('package.json')",
    "SELECT * FROM parquet_scan(['package.json'])",
    "SELECT * FROM sniff_csv('package.json')",
    "SELECT * FROM glob('*')",
    "SELECT * FROM read_text('https://opendata.dwd.de/')",
    "SELECT (SELECT content FROM read_text('package.json'))",
    "SELECT getenv('HOME')",
  ])('are out of reach: %s', async (text) => {
    const { code, message, reason } = await failure(text);
    expect({ code, reason }).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_sql',
    });
    expect(message).not.toContain('cyanheads');
  });
});

describe('the length of the SQL', () => {
  const ofLength = (length: number) => 'SELECT 1 AS a'.padEnd(length);

  it('is 10,000 characters at most', async () => {
    expect(await rowsOf(ofLength(10_000))).toEqual([{ a: 1 }]);
    expect(await failure(ofLength(10_001))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'The SQL has 10001 characters. At most 10000 are allowed.',
      reason: 'sql_too_long',
    });
  });

  it('is measured before the SQL is read', async () => {
    expect((await failure(`DROP TABLE {days} ${' '.repeat(10_000)}`)).reason).toBe('sql_too_long');
  });

  it('may go into parentheses', async () => {
    expect(await rowsOf(`SELECT ${'('.repeat(400)}1${')'.repeat(400)} AS a`)).toEqual([{ a: 1 }]);
    expect((await failure(`SELECT ${'('.repeat(4000)}1${')'.repeat(4000)} AS a`)).reason).toBe(
      'invalid_sql',
    );
    expect(await rowsOf('SELECT 1 AS a')).toEqual([{ a: 1 }]);
  });
});

describe('an error of the engine', () => {
  it('reports an exhausted query memory budget as a result too large', () => {
    const failure = databaseError('Query memory exhausted', { reason: 'query_out_of_memory' });
    expect(toSqlError(failure, 'SELECT 1')).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: { reason: 'result_too_large' },
      message: 'The query needs more memory than one query may use.',
    });
  });

  it('names the column that is missing, and those there are', async () => {
    const { cause, code, message, reason } = await failure(
      'SELECT temperature_min FROM {days} WHERE time IS NOT NULL',
    );
    expect({ cause, code, reason }).toEqual({
      cause: undefined,
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_sql',
    });
    expect(message).toMatch(/^Binder Error: .*"temperature_min" not found/);
    expect(message).toContain('temperature_max');
  });

  it.each([
    ['SELECT nope(1)', /^Catalog Error: .*nope/],
    ["SELECT 'x'::INTEGER", /^Conversion Error: /],
    ["SELECT DATE '2018-02-30'", /^Conversion Error: /],
    ['SELECT 1 FORM {days}', /^Parser Error: /],
    ["SELECT error('own words')", /own words/],
    ['SELECT sum(station_id) FROM {days}', /^Binder Error: /],
    ['SELECT station_id, count(*) FROM {days}', /^Binder Error: .*GROUP BY/],
  ])('is passed on without lines of SQL or a cause: %s', async (text, words) => {
    const { cause, code, message, reason } = await failure(text);
    expect(message).toMatch(words);
    expect(message).not.toMatch(/LINE \d|\^$|Canvas query|json_serialize_sql|row_number/);
    expect({ cause, code, reason }).toEqual({
      cause: undefined,
      code: JsonRpcErrorCode.ValidationError,
      reason: 'invalid_sql',
    });
  });

  it.each([
    ['SELECT 1; SELECT 2', 'The SQL must contain exactly one SQL statement.'],
    ['SELECT * FROM information_schema.tables', /^The SQL references a system catalog: /],
    ["SELECT * FROM read_csv('x')", /^The SQL references disallowed table function: read_csv\./],
    ["SELECT current_setting('x')", /^The SQL references disallowed function: current_setting\./],
    [
      'SELECT current_schema',
      /^The SQL references current_schema unqualified\. .*this server refuses it/,
    ],
  ])('has no word for the store behind the tables: %s', async (text, words) => {
    const { message, reason } = await failure(text);
    expect(reason).toBe('invalid_sql');
    expect(message).toMatch(words);
    expect(message).not.toMatch(/canvas/i);
  });

  it('says how a PIVOT has to be written', async () => {
    for (const text of [
      'SELECT * FROM (PIVOT {days} ON station_id USING count(*))',
      'WITH p AS (PIVOT {days} ON station_id USING count(*)) SELECT * FROM p',
    ]) {
      const { message, reason } = await failure(text);
      expect(reason).toBe('invalid_sql');
      expect(message).toMatch(
        / A PIVOT has to list the values it makes columns of, as in PIVOT … ON year IN \(2003, 2018\) USING avg\(value\)\.$/,
      );
    }
  });

  it('has 500 characters at most, and no half of one', async () => {
    const { message } = await failure(`SELECT '${'x'.repeat(2000)}'::INTEGER`);
    expect(message).toHaveLength(500);
    expect(message.endsWith('x…')).toBe(true);
    for (const start of ['', 'x']) {
      const cut = await failure(`SELECT '${start}${'🌧'.repeat(1000)}'::INTEGER`);
      expect(cut.message.length).toBeLessThanOrEqual(500);
      expect(cut.message.isWellFormed()).toBe(true);
    }
  });

  it('that is not about the SQL is no fault of the caller', () => {
    const error = toSqlError(databaseError('Canvas query failed: IO Error: disk full'), 'SELECT 1');
    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.DatabaseError,
      message: 'IO Error: disk full',
    });
    expect((error as McpError).data?.reason).toBeUndefined();
  });
});
