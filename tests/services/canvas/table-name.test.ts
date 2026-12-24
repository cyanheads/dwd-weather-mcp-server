/**
 * @fileoverview The name of a table is the only thing that keeps it apart from other callers. Two tables are staged
 * whose names differ in the last character, and whatever a caller sends who knows only the first, the second must not
 * be in the answer, the error or the log.
 * @module tests/services/canvas/table-name.test
 */

import {
  databaseError,
  JsonRpcErrorCode,
  type McpError,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toSqlError } from '@/services/canvas/sql-errors.js';
import { createTableName, hideOtherTables, isTableName } from '@/services/canvas/table-name.js';
import {
  ENGINE_LISTS,
  guessesAt,
  lookupsOf,
  statementsAbout,
} from '../../helpers/sql-name-probes.js';
import { type SqlServer, startSqlTables } from '../../helpers/sql-tables.js';

/** The next random bytes. Without any, they are random. */
const random = vi.hoisted(() => ({ next: [] as Buffer[] }));
vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>();
  return {
    ...crypto,
    randomBytes: (size: number) => random.next.shift() ?? crypto.randomBytes(size),
  };
});

/** 16 bytes that end in the given one. */
const endingIn = (last: number) => Buffer.from([...Array<number>(15).fill(0x5a), last]);

beforeEach(() => {
  random.next = [];
});

describe('a new name', () => {
  it('is dwd_ and 128 random bits in base32, with zeros in front', () => {
    random.next = [Buffer.alloc(16), endingIn(0), Buffer.alloc(16, 0xff)];
    expect(createTableName()).toBe(`dwd_${'0'.repeat(26)}`);
    expect(createTableName()).toMatch(/^dwd_[0-9a-v]{26}$/);
    // 128 bits are 25 digits of 5 bits and one of 3.
    expect(createTableName()).toBe(`dwd_7${'v'.repeat(25)}`);
  });

  it('is another one every time', () => {
    const names = Array.from({ length: 1000 }, createTableName);
    expect(new Set(names).size).toBe(1000);
    expect(names.every(isTableName)).toBe(true);
  });
});

describe('a text for a caller', () => {
  const MINE = `dwd_${'a1'.repeat(13)}`;
  const OTHER = `dwd_${'a1'.repeat(12)}a2`;

  it('keeps the names in their own SQL, and no others', () => {
    expect(
      hideOtherTables(
        `Did you mean "${OTHER}" or ${MINE.toUpperCase()}?\n${OTHER.toUpperCase()}.time, main.${OTHER}`,
        `SELECT * FROM ${MINE}`,
      ),
    ).toBe(
      `Did you mean "(another table)" or ${MINE.toUpperCase()}?\n(another table).time, main.(another table)`,
    );
  });

  it('has the name as it was sent in capitals', () => {
    const text = `Table ${MINE} is not here`;
    expect(hideOtherTables(text, `SELECT * FROM ${MINE.toUpperCase()}`)).toBe(text);
  });

  // What the engine says today names no other table, except for a missing one, which has a fixed answer.
  it.each([
    ['the SQL', validationError, 'invalid_sql', JsonRpcErrorCode.ValidationError],
    ['anything else', databaseError, undefined, JsonRpcErrorCode.DatabaseError],
  ])('names no other table in an error about %s', (_, makeError, reason, code) => {
    const thrown = makeError(
      `Canvas query failed: Binder Error: "${MINE}" is no function! Did you mean "${OTHER}"?`,
      { recovery: { hint: `Use ${OTHER}` }, ...(reason && { reason }) },
      { cause: new Error(OTHER) },
    );
    const error = toSqlError(thrown, `SELECT ${MINE}(1)`) as McpError;
    expect(error.message).toBe(
      `Binder Error: "${MINE}" is no function! Did you mean "(another table)"?`,
    );
    expect(error.code).toBe(code);
    expect(error.cause).toBeUndefined();
    expect(error.data ?? {}).toEqual(reason ? { reason } : {});
  });

  it('is not cut before the names in it are taken out', () => {
    // The cut at 500 characters goes through the name, which would leave most of it.
    const thrown = validationError(`${'x'.repeat(480)} ${OTHER}`, { reason: 'invalid_sql' });
    const { message } = toSqlError(thrown, 'SELECT 1') as McpError;
    expect(message).toBe(`${'x'.repeat(480)} (another table)`);
  });
});

describe('two tables whose names differ in the last character', () => {
  let sql: SqlServer;
  let mine: string;
  let other: string;
  let near: string;
  let tools: {
    describe: Parameters<SqlServer['call']>[0];
    drop: Parameters<SqlServer['call']>[0];
    query: Parameters<SqlServer['call']>[0];
  };

  beforeAll(async () => {
    sql = await startSqlTables();
    random.next = [endingIn(0b001), endingIn(0b010)];
    mine = (await sql.stage()).name;
    other = (await sql.stage()).name;
    near = `${mine.slice(0, -1)}3`;
    const [query, describeTable, drop] = await Promise.all([
      import('@/mcp-server/tools/definitions/dataframe-query.tool.js'),
      import('@/mcp-server/tools/definitions/dataframe-describe.tool.js'),
      import('@/mcp-server/tools/definitions/dataframe-drop.tool.js'),
    ]);
    tools = {
      describe: describeTable.dataframeDescribe,
      drop: drop.dataframeDrop,
      query: query.dataframeQuery,
    };
  });
  afterAll(() => sql.stop());

  it('are what the test is about', () => {
    expect([mine.slice(0, -1), mine.at(-1), other.at(-1)]).toEqual([other.slice(0, -1), '1', '2']);
    expect(near).not.toBe(mine);
  });

  /** Everything that leaves the server for a call, or is written down about it. */
  async function traces(tool: keyof typeof tools, input: Record<string, unknown>) {
    const { log, result } = await sql.call(tools[tool], input);
    return { result, text: JSON.stringify({ log, result }).toLowerCase() };
  }

  /** The error itself, with its stack, its data and its cause. */
  async function errorText(statement: string): Promise<string> {
    const error = await sql.query(statement).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof Error)) return '';
    const { cause, message, stack } = error;
    const { data } = error as { data?: unknown };
    return `${message}\n${stack}\n${JSON.stringify(data)}\n${String(cause)}`.toLowerCase();
  }

  // The whole set, with every way to write the name, runs against a server process in tests/integration/.
  it.each([
    ['the statement', (name: string) => statementsAbout(name, mine)],
    ['a text in it', lookupsOf],
    ['a list of the engine', () => ENGINE_LISTS],
  ])(
    'never lead from the one to the other: the name in %s',
    async (_, asked) => {
      const leaks: string[] = [];
      for (const statement of asked(near)) {
        const { text } = await traces('query', { sql: statement });
        if (`${text}${await errorText(statement)}`.includes(other)) leaks.push(statement);
      }
      expect(leaks).toEqual([]);
    },
    30_000,
  );

  it('are found by the whole name only', async () => {
    for (const name of guessesAt(mine, near)) {
      for (const tool of ['describe', 'drop'] as const) {
        const { result, text } = await traces(tool, { table_name: name });
        expect(result.isError, `${tool} ${name}`).toBe(true);
        expect(text).not.toContain(other);
      }
    }
    expect(await sql.tablesInEngine()).toEqual(expect.arrayContaining([mine, other]));
  });

  it('get one answer for an unknown, a malformed and an expired name', async () => {
    const answers = await Promise.all(
      [near, `${mine}x`, 'dwd_', 'temperature', `"${near} "`].map((name) =>
        sql.failure(`SELECT * FROM ${name}`),
      ),
    );
    for (const answer of answers) {
      expect(answer).toEqual({
        cause: undefined,
        code: JsonRpcErrorCode.NotFound,
        data: { reason: 'table_not_found' },
        message: 'There is no SQL table with this name, or it has expired.',
        reason: 'table_not_found',
      });
    }
  });

  it('are both there for a caller who knows both', async () => {
    const { rows } = await sql.query(
      `SELECT count(*)::INTEGER AS n FROM ${mine} JOIN ${other.toUpperCase()} USING (time)`,
    );
    expect(rows).toEqual([{ n: 20 }]);
  });

  it('are out of reach for another tenant, by the right name too', async () => {
    const stranger = { tenantId: 'other-tenant' };
    // With a table of their own, there is a canvas to look on.
    const own = await sql.stage(undefined, sql.context(stranger));
    for (const statement of [
      `SELECT * FROM ${mine}`,
      `SELECT * FROM ${own.name} JOIN ${mine} USING (time)`,
      `WITH a AS (FROM ${mine}) SELECT 1`,
    ]) {
      expect((await sql.failure(statement, sql.context(stranger))).reason, statement).toBe(
        'table_not_found',
      );
    }
    for (const tool of [tools.describe, tools.drop]) {
      const { result } = await sql.call(tool, { table_name: mine }, stranger);
      expect(result.isError).toBe(true);
    }
    expect(await sql.tablesInEngine(sql.context(stranger))).toEqual([own.name]);
    expect(await sql.tablesInEngine()).toContain(mine);
  });
});
