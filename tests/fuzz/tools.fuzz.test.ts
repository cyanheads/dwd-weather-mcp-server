/**
 * @fileoverview Generated and hostile inputs for the tools that need no network: the reference lists, and the three
 * dataframe tools over a real table. A tool may refuse an input, but may not break, tell of its own files, or change
 * what it was not asked to.
 * @module tests/fuzz/tools.fuzz.test
 */

import { type FuzzOptions, fuzzTool, loadFc } from '@cyanheads/mcp-ts-core/testing/fuzz';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core/tools';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import {
  getReferenceList,
  REFERENCE_TOPICS,
  type ReferenceTopic,
} from '@/services/reference/reference-topics.js';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import { type SqlServer, startSqlTables } from '../helpers/sql-tables.js';

const SEED = 20_261_224;

/** Any request would fail the test. */
useFakeDwd();

async function expectSafe(definition: AnyToolDefinition, options: FuzzOptions): Promise<void> {
  const report = await fuzzTool(definition, { seed: SEED, ...options });
  expect(report.crashes).toEqual([]);
  expect(report.leaks).toEqual([]);
  expect(report.prototypePollution).toBe(false);
  expect(report.totalRuns).toBeGreaterThan(100);
}

describe('dwd_list_reference', () => {
  it('survives any input', async () => {
    await expectSafe(listReference, { numAdversarial: 100, numRuns: 100 });
  });

  const now = new Date('2026-12-24T09:00:00Z');
  const whole = REFERENCE_TOPICS.map((topic) => ({
    topic,
    written: getReferenceList(topic, { now }).entries.map((entry) => JSON.stringify(entry)),
  }));
  const keptBy = (topic: ReferenceTopic, filter: string): string[] =>
    getReferenceList(topic, { filter, now }).entries.map((entry) => JSON.stringify(entry));

  it('gives a part of the list, unchanged and in its order, for any text as a filter', async () => {
    const fc = await loadFc();
    const texts = fc.oneof(
      fc.string({ maxLength: 200, unit: 'binary' }),
      fc.string({ maxLength: 200, unit: 'grapheme' }),
      fc.string({ maxLength: 3, unit: 'grapheme-ascii' }),
    );
    await fc.assert(
      fc.property(fc.constantFrom(...whole), texts, ({ topic, written }, filter) => {
        const kept = new Set(keptBy(topic, filter));
        expect([...kept]).toEqual(written.filter((entry) => kept.has(entry)));
      }),
      { numRuns: 200, seed: SEED },
    );
  });

  it('finds an entry by any of its own words, in any order', async () => {
    const fc = await loadFc();
    const entries = whole.flatMap(({ topic, written }) =>
      written.map((entry) => {
        const { code, description, details = {}, name, name_de = '' } = JSON.parse(entry);
        const text = [code, name, name_de, description, ...Object.values(details)].join(' ');
        // A sign that stands alone, such as %, is no word.
        const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
        return { entry, topic, words };
      }),
    );
    const asked = fc.constantFrom(...entries).chain(({ entry, topic, words }) =>
      fc.record({
        entry: fc.constant(entry),
        filter: fc.shuffledSubarray(words, { maxLength: 4, minLength: 1 }),
        topic: fc.constant(topic),
      }),
    );
    await fc.assert(
      fc.property(asked, ({ entry, filter, topic }) => {
        expect(keptBy(topic, filter.join(' '))).toContain(entry);
      }),
      { numRuns: 300, seed: SEED },
    );
  });
});

describe('the dataframe tools, over a real table', () => {
  let server: SqlServer;
  let table: string;
  let tools: Record<'describe' | 'drop' | 'query', AnyToolDefinition>;

  beforeAll(async () => {
    server = await startSqlTables();
    const [{ dataframeDescribe }, { dataframeDrop }, { dataframeQuery }] = await Promise.all([
      import('@/mcp-server/tools/definitions/dataframe-describe.tool.js'),
      import('@/mcp-server/tools/definitions/dataframe-drop.tool.js'),
      import('@/mcp-server/tools/definitions/dataframe-query.tool.js'),
    ]);
    tools = { describe: dataframeDescribe, drop: dataframeDrop, query: dataframeQuery };
    ({ name: table } = await server.stage());
  });
  afterAll(async () => {
    await server?.stop();
  });

  /** The tool in the state of the tenant that has the table. Without one, every call ends at the same check. */
  const overTable = (definition: AnyToolDefinition): AnyToolDefinition => ({
    ...definition,
    handler: (input: never, ctx: never) =>
      definition.handler(input, Object.assign(ctx, { state: server.context().state }) as never),
  });
  const rowsOfTable = async () =>
    (await server.query(`SELECT count(*)::INTEGER AS n, sum(temperature_max) AS t FROM ${table}`))
      .rows;

  it.each(['describe', 'query', 'drop'] as const)(
    '%s survives any input and leaves the table as it was',
    async (name) => {
      const before = await rowsOfTable();
      expect(before).toMatchObject([{ n: 20 }]);
      await expectSafe(overTable(tools[name]), { numAdversarial: 60, numRuns: 60 });
      expect(await rowsOfTable()).toEqual(before);
    },
  );

  it('query answers or refuses any statement about the table, and never changes it', async () => {
    const fc = await loadFc();
    const before = await rowsOfTable();
    const pieces =
      `SELECT|WITH x AS (|FROM|WHERE|*|(|)|,|;|--|/*|*/|'|"|DROP TABLE|DELETE FROM|UPDATE|INSERT INTO|CREATE TABLE y AS|COPY|ATTACH|temperature_max|time|count(*)|= 1|NULL|UNION ALL|LIMIT 1|${table}`.split(
        '|',
      );
    const statements = fc
      .array(fc.constantFrom(...pieces), { maxLength: 12 })
      .map((rest) => `SELECT * FROM ${table} ${rest.join(' ')}`);
    const reasons = new Set<unknown>();
    await fc.assert(
      fc.property(statements, async (sql) => {
        const { result } = await server.call(tools.query, { sql });
        const { error } = result.structuredContent as {
          error?: { data?: { reason?: string } };
        };
        reasons.add(result.isError ? error?.data?.reason : 'answered');
      }),
      { numRuns: 60, seed: SEED },
    );
    // The third is for a statement that names a table there is not, such as `time`.
    expect([...reasons].sort()).toEqual(['answered', 'invalid_sql', 'table_not_found']);
    expect(await rowsOfTable()).toEqual(before);
  });
});
