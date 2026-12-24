/**
 * @fileoverview Area averages in tables of the real SQL engine: every region and year of a file, which regions join
 * several states, and the comparison of summers that one query over them makes.
 * @module tests/integration/regional-climate.int.test
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import { readMarkdown } from '../helpers/read-markdown.js';
import {
  ownValue,
  REGIONS,
  regionalAddress,
  regionalAnswer,
  regionalFile,
  SUMMER_RAIN,
  summerRainFile,
  YEARLY_TEMPERATURE,
} from '../helpers/regional-files.js';
import { type SqlServer, startSqlTables } from '../helpers/sql-tables.js';

const dwd = useFakeDwd();

let sql: SqlServer;
let tool: typeof import('@/mcp-server/tools/definitions/get-regional-climate.tool.js')['getRegionalClimate'];
beforeAll(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-24T09:00:00Z'), toFake: ['Date'] });
  sql = await startSqlTables();
  tool = (await import('@/mcp-server/tools/definitions/get-regional-climate.tool.js'))
    .getRegionalClimate;
});
afterAll(async () => {
  await sql.stop();
  vi.useRealTimers();
});

/** A result with its table. A file is kept from one test to the next, so each test has files of its own. */
async function stage(input: Record<string, unknown>) {
  const { result } = await sql.call(tool, { ...input, stage: true });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  const [text = ''] = result.content.map((block) => (block.type === 'text' ? block.text : ''));
  const data = result.structuredContent as Record<string, any>;
  return { data, name: data.table.name as string, text };
}

/** The regions as they are shown. Three of them join several states. */
const PUBLISHED = new Map([
  ['Baden-Wuerttemberg', 'Baden-Württemberg'],
  ['Thueringen', 'Thüringen'],
  ['Thueringen/Sachsen-Anhalt', 'Thüringen/Sachsen-Anhalt'],
]);
const JOINED = ['Brandenburg/Berlin', 'Niedersachsen/Hamburg/Bremen', 'Thüringen/Sachsen-Anhalt'];

describe('a SQL table of area averages', () => {
  it('has every region and year of the file, whatever region and page the call asked for', async () => {
    // The regions stand the other way round, so a value taken by its place would be another one.
    const turned = regionalFile({ columns: REGIONS.toReversed() });
    dwd.answer(YEARLY_TEMPERATURE, regionalAnswer(turned));
    const { data, name, text } = await stage({ limit: 2, region: 'Berlin', year: 2003 });
    expect(data).toMatchObject({
      next_offset: 2,
      notice: 'DWD publishes Berlin only together as Brandenburg/Berlin.',
      regions: [{ value: ownValue('Brandenburg/Berlin', 2003) }],
      table: {
        columns: [
          { name: 'region', type: 'VARCHAR' },
          { name: 'combined', type: 'BOOLEAN' },
          { name: 'year', type: 'INTEGER' },
          { name: 'value', type: 'DOUBLE' },
          { name: 'element', type: 'VARCHAR' },
          { name: 'period', type: 'VARCHAR' },
        ],
        name: expect.stringMatching(/^dwd_[0-9a-v]{26}$/),
        row_count: 17 * 145,
      },
    });
    expect(data.ranking).toHaveLength(2);

    const regions = await sql.query(`SELECT DISTINCT region, combined FROM ${name}`);
    expect(regions.rows.toSorted((a, b) => (String(a.region) < String(b.region) ? -1 : 1))).toEqual(
      REGIONS.map((header) => PUBLISHED.get(header) ?? header)
        .toSorted()
        .map((region) => ({ combined: JOINED.includes(region), region })),
    );
    for (const header of REGIONS) {
      const region = PUBLISHED.get(header) ?? header;
      const { rows } = await sql.query(
        `SELECT year, value, element, period FROM ${name} WHERE region = '${region}' ORDER BY year`,
        200,
      );
      expect(rows, region).toEqual(
        Array.from({ length: 145 }, (_, index) => ({
          element: 'temperature',
          period: 'year',
          value: ownValue(header, 1881 + index),
          year: 1881 + index,
        })),
      );
    }

    const [blocks = []] = readMarkdown([text]);
    const at = blocks.findIndex((block) => block.kind === 'heading' && block.text === 'SQL table');
    expect(blocks.slice(at + 1, at + 3)).toEqual([
      {
        items: [
          { label: 'Name', text: name },
          { label: 'Rows', text: '2465' },
          { label: 'Expires', text: data.table.expires_at },
          { label: 'Next step', text: data.table.next_step },
        ],
        kind: 'list',
      },
      {
        header: ['Column', 'Type'],
        kind: 'table',
        rows: data.table.columns.map((column: Record<string, string>) => [
          column.name,
          column.type,
        ]),
      },
    ]);
  });

  it('answers which summers were dry in which state with one query', async () => {
    dwd.answer(SUMMER_RAIN, regionalAnswer(summerRainFile()));
    const { data, name } = await stage({
      element: 'precipitation',
      region: 'all',
      season: 'summer',
    });
    expect(data).toMatchObject({ ranking: [], table: { row_count: 17 * 146 } });
    expect(data.regions).toHaveLength(17);

    const { rows } = await sql.query(`
      WITH usual AS (
        SELECT region,
          avg(value) FILTER (WHERE year BETWEEN 1991 AND 2020) AS newer,
          avg(value) FILTER (WHERE year BETWEEN 1961 AND 1990) AS older
        FROM ${name} GROUP BY region
      ), ranked AS (
        SELECT *, (rank() OVER (PARTITION BY region ORDER BY value))::INTEGER AS place
        FROM ${name} WHERE year <= 2025
      )
      SELECT region, year, value, place,
        round(100 * value / newer)::INTEGER AS newer, round(100 * value / older)::INTEGER AS older
      FROM ranked JOIN usual USING (region)
      WHERE year IN (2003, 2018, 2022) AND region IN ('Deutschland', 'Sachsen-Anhalt') AND NOT combined
      ORDER BY region, year`);
    // Counted from the same file with exact fractions.
    expect(rows).toEqual([
      { newer: 64, older: 64, place: 7, region: 'Deutschland', value: 153, year: 2003 },
      { newer: 54, older: 54, place: 2, region: 'Deutschland', value: 129.4, year: 2018 },
      { newer: 59, older: 60, place: 5, region: 'Deutschland', value: 142.9, year: 2022 },
      { newer: 63, older: 67, place: 8, region: 'Sachsen-Anhalt', value: 115.8, year: 2003 },
      { newer: 37, older: 39, place: 1, region: 'Sachsen-Anhalt', value: 67.9, year: 2018 },
      { newer: 52, older: 55, place: 5, region: 'Sachsen-Anhalt', value: 96.3, year: 2022 },
    ]);
  });

  it('joins with another one, and each says what it holds', async () => {
    const folders = 'air_temperature_mean/regional_averages_tm';
    dwd.answer(
      regionalAddress(`seasonal/${folders}_winter.txt`),
      regionalAnswer(regionalFile({ first: 1882, last: 2026, period: 'winter' })),
    );
    dwd.answer(
      regionalAddress(`monthly/${folders}_06.txt`),
      regionalAnswer(
        regionalFile({
          last: 2026,
          period: '06',
          valueAt: (region, year) => ownValue(region, year) + 200,
        }),
      ),
    );
    const winter = await stage({ season: 'winter' });
    const june = await stage({ month: 6 });
    expect(june.name).not.toBe(winter.name);
    expect(winter.data.table.row_count).toBe(17 * 145);
    expect(june.data.table.row_count).toBe(17 * 146);

    const { rows } = await sql.query(`
      SELECT w.period AS cold, j.period AS warm, count(*)::INTEGER AS pairs,
        min(w.year) AS first, max(w.year) AS last,
        round(min(j.value - w.value), 2) AS least, round(max(j.value - w.value), 2) AS most
      FROM ${winter.name} w JOIN ${june.name} j USING (region, year, element)
      GROUP BY ALL`);
    expect(rows).toEqual([
      { cold: 'winter', first: 1882, last: 2026, least: 200, most: 200, pairs: 2465, warm: '06' },
    ]);

    const { dataframeDescribe } = await import(
      '@/mcp-server/tools/definitions/dataframe-describe.tool.js'
    );
    const { result } = await sql.call(dataframeDescribe, { table_name: winter.name });
    const { table } = result.structuredContent as Record<string, any>;
    expect(table).toMatchObject({
      row_count: 2465,
      source: expect.stringMatching(/winter.*temperature.*1882 to 2026/i),
    });
    const described = Object.fromEntries(
      table.columns.map((column: Record<string, string>) => [column.name, column]),
    );
    expect(described.value).toMatchObject({ type: 'DOUBLE', unit: '°C' });
    expect(described.year.description).toContain('January');
    expect(described.combined.description).toContain('Berlin, Hamburg and Bremen');
  });

  it('of a year so far has the values this server computed, and names their months', async () => {
    for (const [month, share] of [
      ['01', 10.5],
      ['02', 20],
      ['03', 30],
    ] as const) {
      dwd.answer(
        regionalAddress(`monthly/sunshine_duration/regional_averages_sd_${month}.txt`),
        regionalAnswer(
          regionalFile({
            decimals: 1,
            first: 1951,
            last: 2026,
            period: month,
            valueAt: (region) => (region === 'Hessen' ? 2 * share : share),
          }),
        ),
      );
    }
    const { data, name } = await stage({ element: 'sunshine', month: 3, period: 'year_so_far' });
    expect(data.table.row_count).toBe(17 * 76);
    const { rows } = await sql.query(
      `SELECT DISTINCT region = 'Hessen' AS hessen, value, period FROM ${name} ORDER BY 1`,
    );
    expect(rows).toEqual([
      { hessen: false, period: '01-03', value: 60.5 },
      { hessen: true, period: '01-03', value: 121 },
    ]);
  });
});
