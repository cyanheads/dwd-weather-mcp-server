/**
 * @fileoverview `dwd_dataframe_describe`, `dwd_dataframe_query` and `dwd_dataframe_drop` through their whole contract.
 * The text of each answer is read back with an independent Markdown parser and held against the structured content.
 * @module tests/tools/dataframe-tools.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { MockContextOptions } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { dailyValues, type SqlServer, startSqlTables } from '../helpers/sql-tables.js';

type AnyTool = Parameters<SqlServer['call']>[0];

const ATTRIBUTION =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const AGAIN =
  'Run the tool that made the table (dwd_get_observations, dwd_compare_stations or dwd_get_regional_climate) again with stage true and use the table name it returns.';

let sql: SqlServer;
let tools: Record<'describe' | 'drop' | 'query', AnyTool>;

beforeAll(async () => {
  sql = await startSqlTables();
  const [{ dataframeDescribe }, { dataframeDrop }, { dataframeQuery }] = await Promise.all([
    import('@/mcp-server/tools/definitions/dataframe-describe.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-drop.tool.js'),
    import('@/mcp-server/tools/definitions/dataframe-query.tool.js'),
  ]);
  tools = { describe: dataframeDescribe, drop: dataframeDrop, query: dataframeQuery };
});
afterAll(() => sql.stop());

/** Stands for NULL in a cell that was read back. No text can look like it, because every `*` of a text is escaped. */
const NULL_CELL = '␀';

async function call(
  tool: keyof typeof tools,
  input: Record<string, unknown>,
  options?: MockContextOptions,
) {
  const { log, result } = await sql.call(tools[tool], input, options);
  const text = result.content.map((block) => ('text' in block ? block.text : '')).join('\n\n');
  return { data: result.structuredContent as Record<string, any>, log, result, text };
}
const query = (statement: string, limit?: number) =>
  call('query', { sql: statement, ...(limit === undefined ? {} : { limit }) });

/** The blocks of an answer of `dwd_dataframe_query`: facts, the table if there is one, and what comes after. */
function read(text: string) {
  const blocks = readMarkdown([text.replaceAll('| *null* ', `| ${NULL_CELL} `)])[0] ?? [];
  const [facts, ...rest] = blocks;
  if (facts?.kind !== 'list') throw new Error(`No facts in ${text}`);
  const table = rest.find((block) => block.kind === 'table');
  return {
    after: rest.filter((block) => block !== table),
    facts: Object.fromEntries(facts.items.map(({ label, text }) => [label, text])),
    table: table as Extract<ReadBlock, { kind: 'table' }> | undefined,
  };
}

/** The error of a call as a client gets it, which has to say the same in both places. */
async function errorOf(work: ReturnType<typeof call>) {
  const { result, text } = await work;
  expect(result.isError).toBe(true);
  const { error } = result.structuredContent as {
    error: { code: number; data: { reason: string; recovery?: { hint: string } }; message: string };
  };
  const { code, data, message } = error;
  const recovery = data.recovery?.hint;
  // Without the backslashes that keep a text from being read as Markdown.
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)/g, '');
  expect(plain).toContain(message);
  if (recovery !== undefined) expect(plain).toContain(recovery);
  return { code, message, reason: data.reason, recovery };
}

describe('dwd_dataframe_describe', () => {
  it('shows what is in a table, by its name in any letter case and with spaces around it', async () => {
    const table = await sql.stage();
    const { data, result, text } = await call('describe', {
      table_name: ` ${table.name.toUpperCase()}\n`,
    });
    const columns = [
      { description: 'Day of the values', name: 'time', type: 'DATE' },
      { description: 'Station id', name: 'station_id', type: 'VARCHAR' },
      {
        description: 'Highest temperature of the day',
        name: 'temperature_max',
        type: 'DOUBLE',
        unit: '°C',
      },
      { description: 'Quality flag of DWD', name: 'temperature_max_flag', type: 'INTEGER' },
    ];
    const sample = `SELECT * FROM ${table.name} WHERE temperature_max IS NOT NULL AND (temperature_max_flag IS NULL OR temperature_max_flag NOT IN (5, 7)) ORDER BY temperature_max DESC LIMIT 10`;
    expect(result.isError).toBeFalsy();
    expect(data).toEqual({
      attribution: [ATTRIBUTION],
      sample_sql: sample,
      table: {
        columns,
        expires_at: table.expiresAt,
        name: table.name,
        row_count: 20,
        source: 'dwd_get_observations: Daily values at Berlin-Tempelhof',
      },
    });

    const code = `\`\`\`sql\n${sample}\n\`\`\``;
    expect(text).toContain(`\n\n${code}\n\n`);
    const [heading, facts, list, sampleHeading, ...after] =
      readMarkdown([text.replace(code, '')])[0] ?? [];
    expect(heading).toEqual({ kind: 'heading', level: 2, text: table.name });
    expect(facts).toEqual({
      items: [
        { label: 'Rows', text: '20' },
        { label: 'Source', text: 'dwd_get_observations: Daily values at Berlin-Tempelhof' },
        { label: 'Expires', text: table.expiresAt },
      ],
      kind: 'list',
    });
    expect(list).toEqual({
      header: ['Column', 'Type', 'Unit', 'Description'],
      kind: 'table',
      rows: columns.map(({ description, name, type, unit = 'none' }) => [
        name,
        type,
        unit,
        description,
      ]),
    });
    expect(sampleHeading).toEqual({ kind: 'heading', level: 3, text: 'Sample SQL' });
    expect(JSON.stringify(after)).toContain(ATTRIBUTION);
  });

  it('gives a sample that runs, with the highest values first', async () => {
    const { data } = await call('describe', { table_name: (await sql.stage()).name });
    const { rows } = (await query(data.sample_sql)).data;
    expect(rows.map((row: { temperature_max: number }) => row.temperature_max)).toEqual([
      1.9, 1.8, 1.7, 1.6, 1.5, 1.4, 1.2, 1.1, 1, 0.9,
    ]);
  });

  it.each(['temperature_max_flag', 'flag'])(
    'gives a sample that leaves out values DWD objected to, by the column %s',
    async (flag) => {
      const name = flag === 'flag' ? 'value' : 'temperature_max';
      const flags = [3, 5, 7, null, 1];
      const table = await sql.stage({
        columns: [
          { description: 'Value', name, type: 'DOUBLE', unit: '°C' },
          { description: 'Quality flag of DWD', name: flag, type: 'INTEGER' },
        ],
        rowCount: flags.length,
        rows: flags.map((code, index) => ({ [flag]: code, [name]: 30 + index })),
        title: 'Values with every kind of flag',
        tool: 'dwd_compare_stations',
      });
      const { data } = await call('describe', { table_name: table.name });
      const { rows } = (await query(data.sample_sql)).data;
      expect(rows.map((row: Record<string, unknown>) => row[name])).toEqual([34, 33, 30]);
    },
  );

  it('gives a sample that runs for a table without measured values, and keeps odd texts', async () => {
    const { name } = await sql.stage({
      columns: [
        { description: 'Name | *as* `published` <b>\nby DWD', name: 'station', type: 'VARCHAR' },
      ],
      rowCount: 1,
      rows: [{ station: 'Ulm' }],
      title: 'Stations | *in* Bayern_1',
      tool: 'dwd_compare_stations',
    });
    const { data, text } = await call('describe', { table_name: name });
    expect(data.sample_sql).toBe(`SELECT * FROM ${name} LIMIT 10`);
    expect((await query(data.sample_sql)).data.rows).toEqual([{ station: 'Ulm' }]);

    const [, facts, list] = readMarkdown([text.slice(0, text.indexOf('### Sample'))])[0] ?? [];
    expect(facts).toMatchObject({
      items: [{}, { text: 'dwd_compare_stations: Stations | *in* Bayern_1' }, {}],
    });
    expect(list).toMatchObject({
      rows: [['station', 'VARCHAR', 'none', 'Name | *as* `published` <b>\nby DWD']],
    });
  });

  it.each(['', 'dwd_', 'temperature_max', `dwd_${'0'.repeat(26)}`, '“dwd_0”', '%'])(
    'has one answer for a name that is no table: %s',
    async (name) => {
      for (const tool of ['describe', 'drop'] as const) {
        expect(await errorOf(call(tool, { table_name: name }))).toEqual({
          code: JsonRpcErrorCode.NotFound,
          message: 'There is no SQL table with this name, or it has expired.',
          reason: 'table_not_found',
          recovery: AGAIN,
        });
      }
    },
  );
});

describe('dwd_dataframe_query', () => {
  let table: string;
  beforeAll(async () => {
    table = (await sql.stage()).name;
  });

  it('gives the rows by name, and the same in its text', async () => {
    const { data, log, text } = await query(
      `SELECT time, temperature_max AS "max | °C", count(*) OVER () AS n FROM ${table} ORDER BY time LIMIT 2 OFFSET 5`,
    );
    expect(data).toEqual({
      attribution: [ATTRIBUTION],
      columns: [
        { name: 'time', type: 'DATE' },
        { name: 'max | °C', type: 'DOUBLE' },
        { name: 'n', type: 'BIGINT' },
      ],
      row_count: 2,
      rows: [
        { 'max | °C': 0.5, n: '20', time: '1950-01-06' },
        { 'max | °C': null, n: '20', time: '1950-01-07' },
      ],
      truncated: false,
    });
    const { after, facts, table: cells } = read(text);
    expect(facts).toEqual({
      Columns: 'time (DATE), max | °C (DOUBLE), n (BIGINT)',
      'More rows matched': 'false',
      Rows: '2',
    });
    expect(cells).toEqual({
      header: ['time', 'max | °C', 'n'],
      kind: 'table',
      rows: [
        ['1950-01-06', '0.5', '20'],
        ['1950-01-07', NULL_CELL, '20'],
      ],
    });
    expect(JSON.stringify(after)).toContain(ATTRIBUTION);
    expect(log).toEqual([]);
  });

  it('keeps the order of the SELECT for names that are numbers', async () => {
    const { data, text } = await query(
      `SELECT * FROM (PIVOT (SELECT 'Bayern' AS state, y, v FROM (VALUES (2021, 1.5), (2020, 2.5), (3, 3.5)) t(y, v)) ON y IN (2021, 2020, 3) USING max(v))`,
    );
    const names = ['state', '2021', '2020', '3'];
    expect(data.columns.map(({ name }: { name: string }) => name)).toEqual(names);
    expect(data.rows).toEqual([{ '3': '3.5', '2020': '2.5', '2021': '1.5', state: 'Bayern' }]);
    const { facts, table: cells } = read(text);
    expect(cells).toMatchObject({ header: names, rows: [['Bayern', '1.5', '2.5', '3.5']] });
    expect(facts.Columns).toMatch(/^state \(VARCHAR\), 2021 \(.*\), 2020 \(.*\), 3 \(/);
  });

  it('gives a number to a column name that is there already', async () => {
    const { data, text } = await query(
      'SELECT 1 AS a, 2 AS a, 3 AS a, 4 AS a_2, 5 AS "A", 6 AS constructor, 7 AS b_2, 8 AS b, 9 AS b',
    );
    const names = data.columns.map(({ name }: { name: string }) => name);
    expect(names).toEqual(['a', 'a_2', 'a_3', 'a_2_2', 'A', 'constructor', 'b_2', 'b', 'b_3']);
    expect(names.map((name: string) => data.rows[0][name])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(read(text).table).toMatchObject({
      header: names,
      rows: [['1', '2', '3', '4', '5', '6', '7', '8', '9']],
    });
  });

  it('gives no value the name of a prototype', async () => {
    const { data } = await query('SELECT 1 AS "__proto__", 2 AS b');
    expect(data.columns.map(({ name }: { name: string }) => name)).toEqual(['__proto___2', 'b']);
    expect(data.rows).toEqual([{ __proto___2: 1, b: 2 }]);
  });

  it.each<[string, string, unknown, string]>([
    ['9007199254740993', 'BIGINT', '9007199254740993', '9007199254740993'],
    [
      '12345678901234567890123::HUGEINT',
      'HUGEINT',
      '12345678901234567890123',
      '12345678901234567890123',
    ],
    ['18446744073709551615::UBIGINT', 'UBIGINT', '18446744073709551615', '18446744073709551615'],
    ['2147483647', 'INTEGER', 2147483647, '2147483647'],
    ['1.10::DECIMAL(9, 2)', 'DECIMAL(9,2)', '1.10', '1.10'],
    ['0.1::DOUBLE + 0.2::DOUBLE', 'DOUBLE', 0.30000000000000004, '0.30000000000000004'],
    ["'nan'::DOUBLE", 'DOUBLE', 'NaN', 'NaN'],
    ["'-inf'::DOUBLE", 'DOUBLE', '-Infinity', '-Infinity'],
    ["'inf'::FLOAT", 'FLOAT', 'Infinity', 'Infinity'],
    ['true', 'BOOLEAN', true, 'true'],
    ["DATE '2018-07-31'", 'DATE', '2018-07-31', '2018-07-31'],
    ["TIMESTAMP '2018-07-31 23:50:00'", 'TIMESTAMP', '2018-07-31 23:50:00', '2018-07-31 23:50:00'],
    ["TIME '23:50:00'", 'TIME', '23:50:00', '23:50:00'],
    ['NULL::DATE', 'DATE', null, NULL_CELL],
    ["'null'", 'VARCHAR', 'null', 'null'],
    ["'*null*'", 'VARCHAR', '*null*', '*null*'],
    ["''", 'VARCHAR', '', ''],
    ["e'a\\nb|c'", 'VARCHAR', 'a\nb|c', 'a\nb|c'],
    ["e'a\\r\\nb'", 'VARCHAR', 'a\r\nb', 'a\r\nb'],
    [
      "'<b>x</b> `y` \\ [z](u) &#10; &amp;'",
      'VARCHAR',
      '<b>x</b> `y` \\ [z](u) &#10; &amp;',
      '<b>x</b> `y` \\ [z](u) &#10; &amp;',
    ],
    ["'Köln 🌧'", 'VARCHAR', 'Köln 🌧', 'Köln 🌧'],
    ['[1, NULL, 3]', 'INTEGER[]', [1, null, 3], '[1,null,3]'],
    [
      "{'a': 1, 'b|c': [9007199254740993]}",
      'STRUCT(a INTEGER, "b|c" BIGINT[])',
      { a: 1, 'b|c': ['9007199254740993'] },
      '{"a":1,"b|c":["9007199254740993"]}',
    ],
    [
      "MAP {'x': 1.5::DOUBLE}",
      'MAP(VARCHAR, DOUBLE)',
      [{ key: 'x', value: 1.5 }],
      '[{"key":"x","value":1.5}]',
    ],
    ['NULL::STRUCT(a VARCHAR)', 'STRUCT(a VARCHAR)', null, NULL_CELL],
    ["'warm'::ENUM('cold', 'warm')", "ENUM('cold', 'warm')", 'warm', 'warm'],
    ['\'{"a": [1]}\'::JSON', 'JSON', '{"a": [1]}', '{"a": [1]}'],
    ['array_value(1, 2)', 'INTEGER[2]', [1, 2], '[1,2]'],
    [
      "'00000000-0000-0000-0000-000000000433'::UUID",
      'UUID',
      '00000000-0000-0000-0000-000000000433',
      '00000000-0000-0000-0000-000000000433',
    ],
  ])('passes a value through both ways: %s', async (expression, type, value, cell) => {
    const { data, text } = await query(`SELECT ${expression} AS v, 1 AS after`);
    expect(data.columns[0]).toEqual({ name: 'v', type });
    expect(data.rows).toEqual([{ after: 1, v: value }]);
    expect(read(text).table?.rows).toEqual([[cell, '1']]);
  });

  it.each([
    ['BIT', "'101'::BIT", '101'],
    ['BIGNUM', '5::BIGNUM', '5'],
    ['VARIANT', '5::VARIANT', '5'],
    ['UNION', '5::UNION(num INTEGER, str VARCHAR)', '5'],
    ['GEOMETRY', "'POINT (7 51)'::GEOMETRY", 'POINT (7 51)'],
  ])('asks for a cast of a %s, which then works', async (type, expression, text) => {
    for (const column of [expression, `[${expression}]`, `{'a': ${expression}}`]) {
      const { code, message, reason } = await errorOf(query(`SELECT ${column} AS v`));
      expect({ code, reason }, column).toEqual({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'invalid_sql',
      });
      expect(message, `${type}: ${column}`).toMatch(/Cast it to VARCHAR\.$/);
    }
    expect((await query(`SELECT (${expression})::VARCHAR AS v`)).data.rows).toEqual([{ v: text }]);
  });

  it('says what the columns are when there are no rows', async () => {
    const { data, text } = await query(`SELECT time FROM ${table} WHERE false`);
    expect(data).toEqual({
      attribution: [ATTRIBUTION],
      columns: [{ name: 'time', type: 'DATE' }],
      row_count: 0,
      rows: [],
      truncated: false,
    });
    const { facts, table: cells } = read(text);
    expect(facts).toEqual({ Columns: 'time (DATE)', 'More rows matched': 'false', Rows: '0' });
    expect(cells).toBeUndefined();
  });

  describe('limit', () => {
    const numbers = (count: number) =>
      `SELECT n::INTEGER AS n FROM range(${count}) t(n) ORDER BY n DESC`;

    it.each([
      [3, 2, 2, true],
      [3, 3, 3, false],
      [3, 4, 3, false],
      [1, 1, 1, false],
      [100, undefined, 100, false],
      [101, undefined, 100, true],
      [1000, 1000, 1000, false],
      [1001, 1000, 1000, true],
    ])('of %s rows, %s are asked for', async (there, limit, returned, truncated) => {
      const { data, text } = await query(numbers(there), limit);
      expect(data).toMatchObject({ row_count: returned, truncated });
      expect(data).not.toHaveProperty('notice');
      expect(data.rows).toHaveLength(returned);
      expect(data.rows[0]).toEqual({ n: there - 1 });
      expect(data.rows.at(-1)).toEqual({ n: there - returned });
      expect(read(text).facts).toMatchObject({
        'More rows matched': String(truncated),
        Rows: String(returned),
      });
    });

    it('is served at 1,000 when it is higher, with a notice and a log line', async () => {
      const { data, log, text } = await query(numbers(1500), 5000);
      const notice = "limit 5000 is above this tool's maximum of 1000; 1000 were returned.";
      expect(data).toMatchObject({ notice, row_count: 1000, truncated: true });
      expect(text).toContain(notice);
      expect(log).toHaveLength(1);
      expect(JSON.stringify(log)).toContain('dwd_dataframe_query');
    });

    it.each([0, -1, 1.5, 'ten'])('is a whole number from 1: %j', async (limit) => {
      const { result } = await call('query', { limit, sql: 'SELECT 1' });
      expect(result.structuredContent).toMatchObject({
        error: { code: JsonRpcErrorCode.InvalidParams },
      });
    });
  });

  describe('the size of a result', () => {
    /** Rows that take 8 bytes and those of their text, a comma between two rows and two brackets around all. */
    const bytesOf = (lengths: readonly number[]) =>
      lengths.reduce((sum, length) => sum + length + 8, 0) + lengths.length - 1 + 2;
    const stageTexts = async (texts: readonly string[]) =>
      (
        await sql.stage({
          columns: [
            { description: 'Text', name: 't', type: 'VARCHAR' },
            { description: 'Which', name: 'n', type: 'INTEGER' },
          ],
          rowCount: texts.length,
          rows: texts.map((t, n) => ({ n, t })),
          title: 'Texts',
          tool: 'dwd_get_observations',
        })
      ).name;
    it('keeps a full page on either side of one million JSON bytes', async () => {
      const fitting = [990, ...Array<number>(999).fill(991)];
      expect(bytesOf(fitting)).toBe(1_000_000);
      const name = await stageTexts(fitting.map((length) => 'x'.repeat(length)));
      const { data } = await query(`SELECT t FROM ${name} ORDER BY n`, 1000);
      expect(Buffer.byteLength(JSON.stringify(data.rows))).toBe(1_000_000);

      const longer = `SELECT concat(t, CASE n WHEN 0 THEN 'x' ELSE '' END) AS t FROM ${name} ORDER BY n`;
      const page = await query(longer, 1000);
      expect(Buffer.byteLength(JSON.stringify(page.data.rows))).toBe(1_000_001);
      expect(page.data.truncated).toBe(false);
      expect(page.text.split('x'.repeat(991))).toHaveLength(1001);
      // The rows that a limit leaves out don't count.
      expect((await query(`SELECT t, t AS u FROM ${name}`, 400)).data).toMatchObject({
        row_count: 400,
        truncated: true,
      });
      expect((await query(`SELECT t, t AS u FROM ${name}`, 600)).data).toMatchObject({
        row_count: 600,
        truncated: true,
      });
    });

    it.each([
      ['two bytes', 'ü', 495, 496],
      ['a quote, which JSON escapes', '"', 495, 496],
      ['a control character, which JSON writes as six', '\u0001', 165, 166],
    ])(
      'preserves multibyte and escaped values across the page: %s',
      async (_, character, most, tooMany) => {
        const name = await stageTexts(Array<string>(1000).fill(character.repeat(tooMany)));
        const { data } = await query(`SELECT left(t, ${most}) AS t FROM ${name}`, 1000);
        expect(data.row_count).toBe(1000);
        const full = await query(`SELECT t FROM ${name}`, 1000);
        expect(full.data.rows).toHaveLength(1000);
        expect(full.data.rows[999]).toEqual({ t: character.repeat(tooMany) });
      },
    );

    it('returns large lists, structs and maps in full', async () => {
      const name = await stageTexts(Array<string>(1100).fill('x'.repeat(1000)));
      for (const column of [
        'list(t)',
        "list({'a': [t]})",
        'map_from_entries(list((n, t)))',
        "{'a': {'b': string_agg(t, '')}}",
        'array_agg(t)::JSON',
      ]) {
        const full = await query(`SELECT ${column} AS v FROM ${name}`);
        expect(full.data.row_count, column).toBe(1);
        const json = JSON.stringify(full.data.rows);
        expect(json.length - json.replaceAll('x', '').length, column).toBe(1_100_000);
        const { data } = await query(`SELECT ${column} AS v FROM ${name} WHERE n < 900`);
        expect(data.row_count, column).toBe(1);
      }
    });

    it('has 1,000 columns at most', async () => {
      const columns = (count: number) => `SELECT ${Array(count).fill(1).join()}`;
      expect((await query(columns(1000))).data.columns).toHaveLength(1000);
      expect(await errorOf(query(columns(1001)))).toEqual({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'result_too_large',
        recovery:
          'Select fewer columns, aggregate, or lower limit, then repeat dwd_dataframe_query.',
        message:
          'The result of a SELECT may have 1,000 columns, and one in this query has more, with the fields in its records counted. Name the columns you need.',
      });
    });
  });

  it.each([
    [
      'a table that is not there',
      'SELECT * FROM dwd_x',
      JsonRpcErrorCode.NotFound,
      'table_not_found',
      AGAIN,
    ],
    [
      'SQL that is refused',
      'DROP TABLE x',
      JsonRpcErrorCode.ValidationError,
      'invalid_sql',
      'Correct the SQL as the message says. It has to be one SELECT over the staged tables; dwd_dataframe_describe shows their column names.',
    ],
    [
      'SQL that is too long',
      'SELECT 1'.padEnd(10_001),
      JsonRpcErrorCode.ValidationError,
      'sql_too_long',
      'Shorten the SQL to at most 10,000 characters and repeat dwd_dataframe_query.',
    ],
  ])('says what to do about %s', async (_, statement, code, reason, recovery) => {
    expect(await errorOf(query(statement))).toMatchObject({ code, reason, recovery });
  });

  it.each([
    ['a no-break space', 'SELECT\u00a01 AS a'],
    ['a thin space', 'SELECT 1\u2009AS\u202fa'],
  ])('reads SQL as it is pasted, with %s', async (_, statement) => {
    expect((await query(statement)).data.rows).toEqual([{ a: 1 }]);
  });

  it('names what it can not read in curly quotes', async () => {
    const { message, reason } = await errorOf(
      query(`SELECT time FROM ${table} WHERE station_id = ‘cdc433’`),
    );
    expect(reason).toBe('invalid_sql');
    expect(message).toContain('‘cdc433’');
  });

  it('ends with the call', async () => {
    const { result } = await call(
      'query',
      { sql: 'SELECT 1' },
      { signal: AbortSignal.abort(new Error('The client went away')) },
    );
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled, message: 'The client went away' },
    });
  });
});

describe('dwd_dataframe_drop', () => {
  it('removes one table and leaves the others', async () => {
    const [gone, kept] = [await sql.stage(dailyValues(7)), await sql.stage()];
    const { data, text } = await call('drop', { table_name: ` ${gone.name.toUpperCase()} ` });
    expect(data).toEqual({ dropped: true, row_count: 7 });
    expect(readMarkdown([text])[0]).toEqual([
      {
        items: [
          { label: 'Dropped', text: expect.stringMatching(/^(?:yes|true)$/) },
          { label: 'Rows', text: '7' },
        ],
        kind: 'list',
      },
    ]);
    for (const work of [
      call('drop', { table_name: gone.name }),
      call('describe', { table_name: gone.name }),
      query(`SELECT * FROM ${gone.name}`),
    ]) {
      expect((await errorOf(work)).reason).toBe('table_not_found');
    }
    const inEngine = await sql.tablesInEngine();
    expect(inEngine).toContain(kept.name);
    expect(inEngine).not.toContain(gone.name);
  });
});
