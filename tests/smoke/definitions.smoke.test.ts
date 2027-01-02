/**
 * @fileoverview The surface of the server as a whole: which tools there are, what each says about itself, and that they
 * agree with each other. The definitions are loaded in the order of `src/index.ts`, once for each configuration. What a
 * client is sent by a running server is tested in `tests/integration/server-start.int.test.ts`.
 * @module tests/smoke/definitions.smoke.test
 */

import { readFileSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core/tools';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { publishedInput, publishedOutput, undescribedFields } from '../helpers/published-schema.js';

/** § MCP Surface of the design. */
const TOOLS = [
  'dwd_get_weather',
  'dwd_get_rain_radar',
  'dwd_get_warnings',
  'dwd_get_outlook',
  'dwd_get_health_forecast',
  'dwd_find_stations',
  'dwd_get_observations',
  'dwd_compare_stations',
  'dwd_get_station_climate',
  'dwd_rank_stations',
  'dwd_get_regional_climate',
  'dwd_get_rain_return_periods',
  'dwd_list_reference',
  'dwd_dataframe_describe',
  'dwd_dataframe_query',
  'dwd_dataframe_drop',
];
const SQL_TOOLS = TOOLS.slice(13);

/** On one line, from a capital letter to a full stop. */
const SENTENCES = /^[A-Z].*\.$/;

type Definition = AnyToolDefinition & { __mcpDisabled?: { hint?: string; reason: string } };

interface Surface {
  readonly instructions: string;
  readonly tools: readonly Definition[];
}

/** The definitions as a server with this configuration has them. */
async function loadSurface(env: Readonly<Record<string, string>> = {}): Promise<Surface> {
  const variables = {
    CANVAS_PROVIDER_TYPE: 'duckdb',
    DWD_CLAMP_LIMITS: '',
    DWD_DATAFRAME_DROP_ENABLED: '',
    ...env,
  };
  for (const [name, value] of Object.entries(variables)) vi.stubEnv(name, value);
  vi.resetModules();
  const { resetConfig } = await import('@cyanheads/mcp-ts-core/config');
  resetConfig();
  const canvas = await import('@/services/canvas/canvas-accessor.js');
  await canvas.detectSqlEngine();
  const { allToolDefinitions } = await import('@/mcp-server/tools/definitions/index.js');
  const { buildInstructions } = await import('@/mcp-server/server-instructions.js');
  vi.unstubAllEnvs();
  resetConfig();
  return {
    instructions: buildInstructions({ hasSqlTables: canvas.whyNoSqlTables() === undefined }),
    tools: allToolDefinitions,
  };
}

const callable = ({ tools }: Surface): Definition[] =>
  tools.filter((definition) => !definition.__mcpDisabled);
const namesOf = (tools: readonly Definition[]): string[] => tools.map(({ name }) => name);

/** The schemas of a tool as a client gets them, with the fields that enrichment adds. */
function schemasOf({ enrichment, input, output }: Definition) {
  return {
    enrichment: publishedOutput(z.object((enrichment ?? {}) as z.ZodRawShape)),
    input: publishedInput(input as z.ZodObject),
    output: publishedOutput(output as z.ZodObject),
  };
}

/** Everything a client can read of a tool before it calls it, and the recovery texts of its errors. */
const textOf = (definition: Definition): string =>
  JSON.stringify([definition.description, schemasOf(definition), definition.errors ?? []]);

const toolsNamedIn = (text: string): string[] => [
  ...new Set([...text.matchAll(/\bdwd_[a-z]+(?:_[a-z]+)*\b/g)].map(([name]) => name)),
];

const standard = await loadSurface();
const withDrop = await loadSurface({ DWD_DATAFRAME_DROP_ENABLED: 'true' });
const withoutSql = await loadSurface({
  CANVAS_PROVIDER_TYPE: 'none',
  DWD_DATAFRAME_DROP_ENABLED: 'true',
});
afterAll(() => {
  vi.resetModules();
});

describe('the tools', () => {
  it('are the sixteen of the design, in its order', () => {
    for (const { tools } of [standard, withDrop, withoutSql]) expect(namesOf(tools)).toEqual(TOOLS);
  });

  it('leave out dwd_dataframe_drop unless it is switched on, and say how to', () => {
    expect(namesOf(callable(standard))).toEqual(TOOLS.slice(0, 15));
    expect(standard.tools.at(-1)?.__mcpDisabled).toEqual({
      hint: 'DWD_DATAFRAME_DROP_ENABLED=true',
      reason: 'Dropping SQL tables is turned off on this server.',
    });
    expect(namesOf(callable(withDrop))).toEqual(TOOLS);
  });

  it('leave out all three SQL tools when the canvas is off, whatever else is switched on', () => {
    expect(namesOf(callable(withoutSql))).toEqual(TOOLS.slice(0, 13));
    for (const definition of withoutSql.tools.slice(13)) {
      expect(definition.__mcpDisabled).toEqual({
        hint: 'CANVAS_PROVIDER_TYPE=duckdb',
        reason: 'SQL tables are turned off on this server.',
      });
    }
  });
});

describe.each(TOOLS)('%s', (name) => {
  const definition = () => withDrop.tools.find((tool) => tool.name === name) as Definition;

  it('says whether it changes anything and whether it reads DWD', () => {
    const readsDwd = !['dwd_list_reference', ...SQL_TOOLS].includes(name);
    expect(definition().annotations).toEqual(
      name === 'dwd_dataframe_drop'
        ? { destructiveHint: true, idempotentHint: true, openWorldHint: false, readOnlyHint: false }
        : { idempotentHint: true, openWorldHint: readsDwd, readOnlyHint: true },
    );
  });

  it('describes itself and every field that goes in or comes out', () => {
    expect(definition().description).toMatch(SENTENCES);
    const { enrichment, input, output } = schemasOf(definition());
    expect({
      enrichment: undescribedFields(enrichment),
      input: undescribedFields({ ...input }),
      output: undescribedFields(output),
    }).toEqual({ enrichment: [], input: [], output: [] });
    expect(Object.keys(input.properties)).not.toEqual([]);
  });

  it('writes its result as text, and has a way out of each error', () => {
    expect(definition().format).toBeTypeOf('function');
    const errors = definition().errors ?? [];
    expect(new Set(errors.map(({ reason }) => reason)).size).toBe(errors.length);
    for (const { reason, recovery, when } of errors) {
      expect(recovery, reason).toMatch(SENTENCES);
      expect(when, reason).toMatch(/\S/);
    }
  });
});

describe('undescribedFields', () => {
  it('finds a field without a description at any depth', () => {
    const shared = z.object({ inner: z.string() }).meta({ id: 'Shared' });
    const schema = z.object({
      fine: z.string().describe('Described.'),
      list: z.array(z.object({ hidden: z.number() })).describe('Described.'),
      map: z.record(z.string(), z.object({ value: z.number() })).describe('Described.'),
      one: shared.describe('Described.'),
      plain: z.boolean(),
      two: shared.optional(),
      union: z.union([z.object({ left: z.string() }), z.string()]).describe('Described.'),
    });
    expect(undescribedFields(publishedOutput(schema)).sort()).toEqual([
      'list[].hidden',
      'map{}.value',
      'one.inner',
      'plain',
      'two',
      'two.inner',
      'union.left',
    ]);
  });
});

/** Each parameter of the server and what it is for. A new one goes here, unless there is one for the same thing. */
const MEANINGS: Readonly<Record<string, string>> = {
  active_only: 'leaves out stations that no longer report',
  all_time: 'ranks the whole record',
  data_after: 'latest first date a station’s last value may have',
  data_before: 'latest date a station’s first value may have',
  date: 'the day, month or year in which stations are ranked',
  days: 'how many days ahead',
  detail: 'by day or by hour',
  duration_minutes: 'rainfall durations in minutes for heavy rain return periods',
  element: 'what was measured',
  elements: 'several things that were measured',
  end: 'the last moment of a period',
  filter: 'words of a reference entry',
  hazard: 'what a warning is about',
  include: 'more about each station',
  interval: 'time step of the values',
  language: 'language of DWD’s texts',
  latitude: 'where, north',
  limit: 'most rows to return',
  longitude: 'where, east',
  min_level: 'lowest warning level',
  month: 'a month of the calendar',
  offset: 'rows to skip',
  order: 'which row comes first',
  past_time: 'a moment in the past instead of now',
  period: 'whether days, months, seasons or years are ranked',
  place: 'where, by name',
  products: 'which health forecasts',
  quality: 'which quality codes to give',
  query: 'words of a station’s name',
  radius_km: 'how far around the place',
  rain_mm: 'rainfall amount in mm to classify against return periods',
  reference_period: 'the years of the normal',
  reference_periods: 'the years of several normals',
  region: 'whose average, a state or Germany',
  repeat_stations: 'whether a station may fill several ranks',
  scope: 'which kind of outlook',
  season: 'a season of the year',
  sections: 'which parts of an outlook',
  sql: 'the query',
  stage: 'whether to make a SQL table',
  start: 'the first moment of a period',
  state: 'only stations of one state',
  station_id: 'one station',
  station_ids: 'several stations',
  table_name: 'a SQL table',
  target: 'the day, month or year whose rank is asked for',
  topic: 'which reference list',
  value: 'a value whose rank is asked for',
  warning_id: 'one warning',
  year: 'a year of the calendar',
};

describe('the parameters', () => {
  const parameters = () =>
    withDrop.tools.flatMap((definition) =>
      Object.entries(schemasOf(definition).input.properties).map(([name, schema]) => ({
        name,
        schema,
        tool: definition.name,
      })),
    );
  const namesByMeaning = () => {
    const names = [...new Set(parameters().map(({ name }) => name))].sort();
    return [...Map.groupBy(names, (name) => MEANINGS[name]).values()];
  };

  it('are the ones listed here', () => {
    const names = [...new Set(parameters().map(({ name }) => name))].sort();
    expect(names).toEqual(Object.keys(MEANINGS).sort());
  });

  it('with one meaning have one name', () => {
    expect(namesByMeaning().filter((names) => names.length > 1)).toEqual([]);
  });

  it('with one name have one type', () => {
    const types = Map.groupBy(parameters(), ({ name }) => name);
    const mixed = [...types].filter(
      ([, uses]) => new Set(uses.map(({ schema }) => JSON.stringify(schema.type))).size > 1,
    );
    expect(mixed).toEqual([]);
  });

  it('that say where, which station and how many rows are described alike in the station tools', () => {
    for (const name of ['latitude', 'longitude', 'offset']) {
      const texts = parameters()
        .filter((parameter) => parameter.name === name)
        .map(({ schema }) => schema.description);
      expect(texts.length).toBeGreaterThan(5);
      expect(new Set(texts).size, name).toBe(1);
    }
  });
});

describe('a tool that a text names', () => {
  const unknownIn = (texts: readonly (readonly [string, string])[], known: readonly string[]) =>
    texts.flatMap(([where, text]) =>
      toolsNamedIn(text)
        .filter((name) => !known.includes(name))
        .map((name) => `${where}: ${name}`),
    );
  const textsOf = (surface: Surface): [string, string][] => [
    ['instructions', surface.instructions],
    ...callable(surface).map((definition): [string, string] => [
      definition.name,
      textOf(definition),
    ]),
  ];

  it('exists and can be called', () => {
    const texts = textsOf(standard);
    // The search does find names.
    expect(toolsNamedIn(texts.map(([, text]) => text).join(' ')).length).toBeGreaterThan(10);
    expect(unknownIn(texts, namesOf(callable(standard)))).toEqual([]);
  });

  it('is never dwd_dataframe_drop, even where it can be called', () => {
    for (const surface of [standard, withDrop]) {
      const naming = textsOf(surface).filter(([, text]) =>
        toolsNamedIn(text).includes('dwd_dataframe_drop'),
      );
      expect(naming.map(([where]) => where)).toEqual([]);
    }
  });

  it('is no SQL tool in the instructions of a server without them', () => {
    expect(unknownIn([['instructions', withoutSql.instructions]], TOOLS.slice(0, 13))).toEqual([]);
  });

  // The parameter `stage` sends the caller to dwd_dataframe_query, which such a server does not offer.
  it('is no SQL tool in a description of a server without them', () => {
    expect(unknownIn(textsOf(withoutSql), TOOLS.slice(0, 13))).toEqual([]);
  });

  it('exists in the reference lists', async () => {
    const { getReferenceList, REFERENCE_TOPICS } = await import(
      '@/services/reference/reference-topics.js'
    );
    const texts = REFERENCE_TOPICS.map((topic): [string, string] => [
      topic,
      JSON.stringify(getReferenceList(topic, { now: new Date() })),
    ]);
    expect(unknownIn(texts, TOOLS.slice(0, 13))).toEqual([]);
  });

  it('exists in the published skill', () => {
    const skill = readFileSync(
      new URL('../../skills/dwd-weather-guide/SKILL.md', import.meta.url),
      'utf8',
    );
    expect(toolsNamedIn(skill)).not.toEqual([]);
    expect(unknownIn([['skill', skill]], TOOLS.slice(0, 15))).toEqual([]);
  });
});
