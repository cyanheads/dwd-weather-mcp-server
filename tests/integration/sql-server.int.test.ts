/**
 * @fileoverview The SQL tables of a server in a process of its own, with all that the framework adds to an answer and to
 * the log. It shows which of the three tools a client is offered, and that nothing the server writes for one caller
 * holds the name of another's table.
 * @module tests/integration/sql-server.int.test
 */

import { afterEach, describe, expect, it } from 'vitest';
import { ENGINE_LISTS, guessesAt, lookupsOf, statementsAbout } from '../helpers/sql-name-probes.js';
import { type StdioServer, startStdioServer } from '../helpers/stdio-server.js';

const SQL_TOOLS = ['dwd_dataframe_describe', 'dwd_dataframe_query', 'dwd_dataframe_drop'];

let server: StdioServer | undefined;
afterEach(async () => {
  await server?.stop();
  server = undefined;
});

describe('the tools a client is offered', () => {
  it.each([
    ['nothing set', {}, SQL_TOOLS.slice(0, 2)],
    ['a blank provider', { CANVAS_PROVIDER_TYPE: '' }, SQL_TOOLS.slice(0, 2)],
    ['dropping turned on', { DWD_DATAFRAME_DROP_ENABLED: 'true' }, SQL_TOOLS],
    [
      'SQL tables turned off',
      { CANVAS_PROVIDER_TYPE: 'none', DWD_DATAFRAME_DROP_ENABLED: 'true' },
      [],
    ],
  ])('with %s', async (_, env, expected) => {
    server = await startStdioServer('src/index.ts', env);
    const names = await server.listTools();
    expect(names.filter((name) => name.startsWith('dwd_dataframe_'))).toEqual(expected);
    // The other tools don't depend on it.
    expect(names).toHaveLength(12 + expected.length);
  });
});

describe('two callers on one server', () => {
  it('never see the name of the other’s table, in an answer or in the log', async () => {
    server = await startStdioServer('tests/helpers/sql-server.ts', {
      CANVAS_PROVIDER_TYPE: 'duckdb',
      DWD_DATAFRAME_DROP_ENABLED: 'true',
    });
    const { call, output } = server;
    const stage = async (): Promise<string> =>
      (await call('stage_days', { days: 20 })).structuredContent.table.name;
    const mine = await stage();
    const other = await stage();
    // What is written up to here is about the call that made the table, by one more call to be sure it is all there.
    await call('dwd_dataframe_describe', { table_name: mine });
    const own = output().length;
    // One character from being the other's name, so the engine would suggest it.
    const near = `${other.slice(0, -1)}${other.endsWith('0') ? '1' : '0'}`;

    const guesses = guessesAt(mine, near).concat(other.slice(0, -1), other.slice(0, 24));
    const statements = [
      ...guesses.flatMap((name) => [
        ...statementsAbout(name, mine),
        ...lookupsOf(name.replaceAll('"', '')),
      ]),
      ...ENGINE_LISTS,
    ];
    const calls = [
      ...statements.map((sql) => ({ input: { sql }, name: 'dwd_dataframe_query' })),
      ...guesses.flatMap((guess) =>
        ['dwd_dataframe_describe', 'dwd_dataframe_drop'].map((name) => ({
          input: { table_name: guess },
          name,
        })),
      ),
    ];
    const leaks: string[] = [];
    for (let at = 0; at < calls.length; at += 40) {
      await Promise.all(
        calls.slice(at, at + 40).map(async ({ input, name }) => {
          const answer = JSON.stringify(await call(name, input)).toLowerCase();
          if (answer.includes(other)) leaks.push(JSON.stringify(input));
        }),
      );
    }
    expect(leaks).toEqual([]);

    const log = output().slice(own).toLowerCase();
    expect(log).toContain('there is no sql table with this name, or it has expired.');
    expect(log.split('\n').filter((line) => line.includes(other))).toEqual([]);

    // The other's table is still there, for whoever has its name.
    const { structuredContent } = await call('dwd_dataframe_query', {
      sql: `SELECT count(*)::INTEGER AS n FROM ${other} JOIN ${mine} USING (time)`,
    });
    expect(structuredContent.rows).toEqual([{ n: 20 }]);
  }, 180_000);
});
