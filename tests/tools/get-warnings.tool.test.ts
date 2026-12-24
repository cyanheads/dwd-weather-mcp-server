/**
 * @fileoverview `dwd_get_warnings` through its whole contract, over warning files built in the test, so that what is in
 * force is worked out by hand. The text of a result is read back with an independent Markdown parser and has to hold
 * every field of the structured content, DWD's words to the last space. Notices, recovery texts and limits are those of
 * docs/design.md, tool 3.
 * @module tests/tools/get-warnings.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAP_FOLDER,
  type CapFileFacts,
  type CapInput,
  capAddress,
  capAnswer,
  capBodyAnswer,
  capFileName,
} from '../helpers/cap-file.js';
import { directoryListing, htmlPage } from '../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../helpers/fake-dwd.js';
import {
  askedPoints,
  BACKUP_MAPS,
  type CellsAtPoint,
  cellsAnswer,
  MAPS,
  mapFailure,
} from '../helpers/fake-map.js';
import { readCellRows } from '../helpers/place-rows.js';
import { readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import { startCall } from '../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

/** 10:00 in Germany. The files are written at 09:55 unless a test says otherwise. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

type GetWarnings =
  typeof import('@/mcp-server/tools/definitions/get-warnings.tool.js')['getWarnings'];
type Input = Parameters<typeof runToolContract<GetWarnings>>[1];

beforeAll(async () => {
  const [index, regions] = await Promise.all([
    import('@/services/places/place-index.js'),
    import('@/services/places/regions.js'),
  ]);
  await index.getPlaceIndex();
  // The real modules, kept for every start of the tool: reading the lists of places takes longer than a test.
  vi.doMock('@/services/places/place-index.js', () => ({ ...index }));
  vi.doMock('@/services/places/regions.js', () => ({ ...regions }));
});

/** The tool of a process that has just started and has read no warnings yet. */
let tool: GetWarnings;
async function startTool(env: Readonly<Record<string, string>> = {}): Promise<void> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-warnings.tool.js')).getWarnings;
}
beforeEach(async () => {
  await startTool();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  const { abortSharedLoads } = await import('@/services/dwd/shared-load.js');
  await abortSharedLoads();
  await pass(0);
});

async function run(input: Input = {}, options?: { context: { signal: AbortSignal } }) {
  const { content, isError, structuredContent } = await runToolContract(tool, input, options);
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: structuredContent as Record<string, any>, isError, text, trailer };
}

/** A result, not an error. Its text has been compared with its structured content. */
async function ask(input: Input = {}) {
  const result = await run(input);
  expect(result.isError, result.text).toBeFalsy();
  expect(readBack(result.text, result.trailer)).toEqual(asText(result.data));
  return result.data;
}

async function errorOf(input: Input = {}) {
  const { data, isError, text } = await run(input);
  expect(isError, text).toBe(true);
  const { code, data: details, message } = data.error;
  // Both surfaces name the error and what to do about it.
  expect(text.replaceAll('`', '')).toContain(message);
  const retry = details.retryable === undefined ? '' : ' · (not )?retryable';
  expect(text).toMatch(new RegExp(`\\(reason ${details.reason}${retry}`));
  expect(text).toContain(details.recovery.hint);
  return {
    code,
    message,
    reason: details.reason,
    recovery: details.recovery.hint,
    ...(details.retryable !== undefined && { retryable: details.retryable }),
  };
}

/** Serves the newest English file with these warnings. */
const serve = (warnings: readonly CapInput[], facts?: CapFileFacts): void => {
  dwd.answer(capAddress('EN'), capAnswer(warnings, facts));
};

const idsOf = ({ warnings }: Record<string, any>): string[] =>
  warnings.map(({ id }: { id: string }) => id);

/** Labels in the text, and the fields they stand for. */
const PLACE_FACTS: Readonly<Record<string, string>> = {
  'Also matches': 'also_matches',
  District: 'district',
  Kind: 'kind',
  Latitude: 'latitude',
  Longitude: 'longitude',
  'Matched by': 'matched_by',
  'Merged into': 'merged_into',
  Name: 'name',
  Sent: 'input',
  State: 'state',
};
const FORCE_FACTS: Readonly<Record<string, string>> = {
  'Checked for': 'checked_at',
  'DWD file from': 'snapshot_time',
  'Highest level': 'highest_level',
  Status: 'status',
};
const WARNING_FACTS: Readonly<Record<string, string>> = {
  'Area names left out here': 'area_names_omitted',
  Areas: 'area_names',
  'Areas affected': 'areas_affected',
  Begins: 'onset',
  Coverage: 'coverage',
  Ends: 'expires',
  'Event code': 'event_code',
  Hazards: 'hazards',
  'Heights differ by area': 'altitude_varies',
  Id: 'id',
  Issued: 'sent',
  'Issued by': 'sender_name',
  Kind: 'kind',
  Level: 'level',
  'Only above': 'altitude_min_m',
  'Only below': 'altitude_max_m',
  'Open-ended': 'open_ended',
  'Replaces an earlier warning': 'is_update',
  Severity: 'severity',
  'Standard translation': 'standard_translation',
  Web: 'web',
};
const COUNT_COLUMNS: Readonly<Record<string, string>> = {
  Hazard: 'hazard',
  Level: 'level',
  Warnings: 'count',
};
const TEXT_BLOCKS: Readonly<Record<string, string>> = {
  'Description:': 'description',
  'Headline:': 'headline',
  'Instruction:': 'instruction',
};

type Row = Record<string, any>;

const LISTS: Readonly<Record<string, string>> = {
  'Also matches': '; ',
  Areas: '; ',
  Hazards: ', ',
};
const NO_VALUES = ['none', 'none on this page', 'not available', 'nothing else'];

/** A fact as the structured content has it, or `undefined` where the text says that there is none. */
function readValue(label: string, text: string): unknown {
  const separator = LISTS[label];
  if (separator !== undefined) return NO_VALUES.includes(text) ? [] : text.split(separator);
  if (NO_VALUES.includes(text)) return;
  return label.startsWith('Only ') ? text.replace(/ m$/, '') : text;
}

const known = (values: Row): Row =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

/** The result that the text says, with every value as text. */
function readBack(text: string, trailer: string): Row {
  const [blocks = [], [quote] = []] = readMarkdown([text, /^>.*$/m.exec(trailer)?.[0] ?? '']);
  const warnings: Row[] = [];
  const result: Row = { attribution: [], counts: [], warnings };
  let heading = '';
  let words = '';
  for (const block of blocks) {
    const warning = warnings.at(-1) ?? {};
    if (block.kind === 'heading') {
      heading = block.text;
      const isWarning = block.level === 3 && !['Credits', 'In force', 'Place'].includes(heading);
      if (isWarning) warnings.push({ event: heading, parameters: [] });
    } else if (block.kind === 'list') {
      const facts = (names: Readonly<Record<string, string>>): Row =>
        known(
          Object.fromEntries(
            block.items.map(({ label = '', text: value }) => [
              names[label] ?? label,
              readValue(label, value),
            ]),
          ),
        );
      if (heading === 'Credits') result.attribution = block.items.map((item) => item.text);
      else if (heading === 'Place') result.resolved = facts(PLACE_FACTS);
      else if (heading === 'In force') Object.assign(result, facts(FORCE_FACTS));
      else {
        Object.assign(warning, facts(WARNING_FACTS));
        const codes = block.items.flatMap(({ label, text: value }) => {
          const [, name] = /^Unknown code (.*)$/s.exec(label ?? '') ?? [];
          if (name === undefined) return [];
          delete warning[label ?? ''];
          return [{ name, value }];
        });
        if (codes.length > 0) warning.unknown_codes = codes;
      }
    } else if (block.kind === 'table') {
      const { header, rows } = block;
      if (heading === 'In force') {
        result.counts = rows.map((cells) =>
          known(
            Object.fromEntries(
              cells.map((cell, at) => [COUNT_COLUMNS[header[at] ?? ''], readValue('', cell)]),
            ),
          ),
        );
      } else {
        expect(header).toEqual(['Parameter', 'Value']);
        warning.parameters = rows.map(([name, value]) => ({ name, value }));
      }
    } else if (block.kind === 'code') warning[TEXT_BLOCKS[words] ?? words] = block.text;
    else if (block.kind === 'paragraph') {
      words = block.text;
      if (block.label === 'Next offset') result.next_offset = block.text;
    }
  }
  if (quote?.kind === 'quote') result.notice = quote.text;
  const [, total] = /^\*\*(\d+) total\*\*$/m.exec(trailer) ?? [];
  if (total) result.totalCount = total;
  for (const [, name = '', value] of trailer.matchAll(/^\*\*(truncated|shown|cap):\*\* (.*)$/gm)) {
    result[name] = value;
  }
  return result;
}

const asText = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(asText);
  if (typeof value !== 'object' || value === null) return String(value);
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, asText(inner)]));
};

/** Cells of real places, taken from DWD's list apart from the server. */
const [WEST, EAST] = ['708311001', '708311002'];
const ALTENA = '805962004';
const cellsWhere = (column: 'AGS' | 'BLID' | 'KRSID', value: string): string[] =>
  readCellRows()
    .filter((row) => row[column] === value)
    .map(({ WARNCELLID }) => WARNCELLID);
const BERLIN = cellsWhere('AGS', '11000000');
const HARZ = cellsWhere('KRSID', '15085');
const BAVARIA = cellsWhere('BLID', '09');

const TEXT_CREDIT = 'Source: Deutscher Wetterdienst (CC BY 4.0)';
const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const FREIBURG_CREDIT = '© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)';

const FREIBURG = 'Freiburg im Breisgau';
const RANGE_ADVICE =
  'Choose another past_time: not in the future, not before the oldest file and not in a gap that the message names. DWD publishes no older warnings.';
const resolvedFreiburg = {
  also_matches: [],
  district: FREIBURG,
  input: FREIBURG,
  kind: 'municipality',
  matched_by: 'name',
  name: FREIBURG,
  state: 'Baden-Württemberg',
};
const NONE_HERE = `No official warning is in force for ${FREIBURG} as of 2026-12-24T09:55:00+01:00. dwd_get_outlook tells what DWD's forecasters still expect.`;

/** An area with these cells, or without any an outline of the whole warning. */
const area = (...cells: readonly string[]) => ({ cells, name: `Area ${cells[0] ?? 'outline'}` });

describe('a town with warnings', () => {
  it('gets each with every field, the highest level first', async () => {
    serve([
      {
        areas: [area(WEST), { ...area(EAST), altitude: '3280.8399' }],
        description: 'There is a risk of light snowfall.',
        event: 'light snowfall',
        eventCode: '70',
        expires: '2026-12-25T06:00:00+01:00',
        groups: ['SNOWFALL'],
        headline: 'Official WARNING of LIGHT SNOWFALL',
        id: 'snow',
        messageType: 'Update',
        parameters: [
          ['amount', '<5 [cm]'],
          ['snow line', '~600 [m]'],
        ],
        severity: 'Minor',
      },
      { areas: [area(), area(WEST), area(ALTENA)], id: 'gusts' },
      { areas: [area(ALTENA)], id: 'elsewhere', severity: 'Extreme' },
    ]);
    expect(await ask({ place: FREIBURG })).toEqual({
      attribution: [TEXT_CREDIT, PLACES_CREDIT, FREIBURG_CREDIT],
      checked_at: '2026-12-24T10:00:00+01:00',
      counts: [
        { count: 1, hazard: 'wind', level: 2 },
        { count: 1, hazard: 'snow', level: 1 },
      ],
      highest_level: 2,
      resolved: resolvedFreiburg,
      snapshot_time: '2026-12-24T09:55:00+01:00',
      status: 'warnings_active',
      totalCount: 2,
      warnings: [
        {
          area_names: ['Freiburg-West'],
          areas_affected: 1,
          coverage: 'part_of_place',
          description: 'There is a risk of gale-force gusts.',
          event: 'gale-force gusts',
          event_code: '52',
          expires: '2026-12-24T20:00:00+01:00',
          hazards: ['wind'],
          headline: 'Official WARNING of GALE-FORCE GUSTS',
          id: 'gusts',
          instruction: 'NOTE: Be aware of the following possible dangers: falling branches.',
          is_update: false,
          kind: 'warning',
          level: 2,
          onset: '2026-12-24T08:00:00+01:00',
          open_ended: false,
          parameters: [],
          sender_name: 'Deutscher Wetterdienst',
          sent: '2026-12-24T07:40:00+01:00',
          severity: 'Moderate',
          standard_translation: false,
          web: 'https://dwd.de/warnungen',
        },
        {
          altitude_varies: true,
          area_names: [FREIBURG],
          areas_affected: 2,
          coverage: 'whole_place',
          description: 'There is a risk of light snowfall.',
          event: 'light snowfall',
          event_code: '70',
          expires: '2026-12-25T06:00:00+01:00',
          hazards: ['snow'],
          headline: 'Official WARNING of LIGHT SNOWFALL',
          id: 'snow',
          instruction: 'NOTE: Be aware of the following possible dangers: falling branches.',
          is_update: true,
          kind: 'warning',
          level: 1,
          onset: '2026-12-24T08:00:00+01:00',
          open_ended: false,
          parameters: [
            { name: 'amount', value: '<5 [cm]' },
            { name: 'snow line', value: '~600 [m]' },
          ],
          sender_name: 'Deutscher Wetterdienst',
          sent: '2026-12-24T07:40:00+01:00',
          severity: 'Minor',
          standard_translation: false,
          web: 'https://dwd.de/warnungen',
        },
      ],
    });
  });

  it('gets one that lacks all it may lack, with what is not known by name', async () => {
    serve([
      {
        eventCode: null,
        expires: null,
        groups: ['VOLCANIC_ASH'],
        instruction: null,
        messageType: 'Ack',
        severity: 'Unknown',
        status: 'Preliminary',
        urgency: 'Expected',
        without: ['web', 'responseType'],
      },
    ]);
    const { warnings, ...result } = await ask({ place: FREIBURG });
    expect(result).toEqual({
      attribution: [TEXT_CREDIT, PLACES_CREDIT, FREIBURG_CREDIT],
      checked_at: '2026-12-24T10:00:00+01:00',
      counts: [{ count: 1, hazard: 'VOLCANIC_ASH' }],
      notice:
        'A warning here has codes this server does not know, listed in its unknown_codes. Go by its text.',
      resolved: resolvedFreiburg,
      snapshot_time: '2026-12-24T09:55:00+01:00',
      status: 'warnings_active',
      totalCount: 1,
    });
    expect(warnings).toEqual([
      {
        area_names: ['Freiburg-West'],
        areas_affected: 1,
        coverage: 'part_of_place',
        description: 'There is a risk of gale-force gusts.',
        event: 'gale-force gusts',
        hazards: ['VOLCANIC_ASH'],
        headline: 'Official WARNING of GALE-FORCE GUSTS',
        id: '2.49.0.0.276.0.DWD.PVW.1.gusts',
        is_update: false,
        onset: '2026-12-24T08:00:00+01:00',
        open_ended: true,
        parameters: [],
        sender_name: 'Deutscher Wetterdienst',
        sent: '2026-12-24T07:40:00+01:00',
        severity: 'Unknown',
        standard_translation: false,
        unknown_codes: [
          { name: 'status', value: 'Preliminary' },
          { name: 'msgType', value: 'Ack' },
          { name: 'urgency', value: 'Expected' },
          { name: 'severity', value: 'Unknown' },
          { name: 'GROUP', value: 'VOLCANIC_ASH' },
        ],
      },
    ]);
  });
});

describe('none in force', () => {
  it('is said for a town that no warning in the file is for', async () => {
    serve([{ areas: [area(ALTENA)] }]);
    expect(await ask({ place: FREIBURG })).toEqual({
      attribution: [TEXT_CREDIT, PLACES_CREDIT],
      checked_at: '2026-12-24T10:00:00+01:00',
      counts: [],
      notice: NONE_HERE,
      resolved: resolvedFreiburg,
      snapshot_time: '2026-12-24T09:55:00+01:00',
      status: 'no_active_warnings',
      totalCount: 0,
      warnings: [],
    });
  });

  it('is said when all that the file has is over, withdrawn or a test', async () => {
    serve([
      { expires: '2026-12-24T10:00:00+01:00' },
      { messageType: 'Cancel' },
      { responseType: 'AllClear' },
      { status: 'Test' },
      { eventCode: '98' },
      { groups: ['WIND', 'TEST'] },
    ]);
    const { notice, status } = await ask({ place: FREIBURG });
    expect({ notice, status }).toEqual({ notice: NONE_HERE, status: 'no_active_warnings' });
  });

  it('is said for Germany when the file is empty', async () => {
    serve([]);
    const { notice, resolved, status } = await ask();
    expect(status).toBe('no_active_warnings');
    expect(notice).toBe(NONE_HERE.replace(FREIBURG, 'Deutschland'));
    expect(resolved.kind).toBe('germany');
  });
});

/** The ids of the warnings a place gets, with the coverage of each. */
const coverageOf = (data: Record<string, any>) =>
  Object.fromEntries(data.warnings.map((row: Row) => [row.id, row.coverage ?? null]));

describe('a place is matched by its cells', () => {
  it.each([
    [undefined, 'Deutschland', 'Deutschland'],
    ['Germany', 'Germany', 'Deutschland'],
    ['Deutschland', 'Deutschland', 'Deutschland'],
  ])('and Germany, sent as %j, gets all without a coverage', async (place, input, name) => {
    serve([
      { areas: [area(WEST, ALTENA)], id: 'a' },
      { areas: [area('501000005')], id: 'b' },
    ]);
    const data = await ask(place === undefined ? {} : { place });
    expect(coverageOf(data)).toEqual({ a: null, b: null });
    expect(data.resolved).toMatchObject({ input, kind: 'germany', name });
    expect(data.warnings[0]).toMatchObject({
      area_names: [`${FREIBURG} (1 of 2 areas)`, 'Altena'],
      areas_affected: 2,
    });
  });

  it('for a city of 97 areas with all, with some and with one of them', async () => {
    expect(BERLIN).toHaveLength(97);
    serve([
      { areas: BERLIN.map((cell) => area(cell)), id: 'all' },
      { areas: BERLIN.slice(1).map((cell) => area(cell)), id: 'some' },
      { areas: [area('711000101'), area(ALTENA)], id: 'one' },
    ]);
    const data = await ask({ place: 'Berlin' });
    expect(coverageOf(data)).toEqual({
      all: 'whole_place',
      one: 'part_of_place',
      some: 'part_of_place',
    });
    expect(data.resolved).toMatchObject({ kind: 'municipality', name: 'Berlin' });
    const [all, one, some] = data.warnings;
    expect(all).toMatchObject({ area_names: ['Berlin'], areas_affected: 97 });
    expect(one).toMatchObject({ area_names: ['Berlin-Mitte'], areas_affected: 1 });
    expect(some).toMatchObject({ area_names_omitted: 76, areas_affected: 96 });
    expect(some.area_names).toHaveLength(20);
  });

  it('for a quarter of a city, which has its own', async () => {
    serve([
      { areas: [area(WEST)], id: 'west' },
      { areas: [area(EAST)], id: 'east' },
    ]);
    const data = await ask({ place: 'Freiburg-West' });
    expect(coverageOf(data)).toEqual({ west: 'whole_place' });
    expect(data.attribution).toEqual([TEXT_CREDIT, PLACES_CREDIT, FREIBURG_CREDIT]);
  });

  it.each([
    ['Landkreis Harz', 'district', 20, HARZ],
    ['Bavaria', 'state', 2279, BAVARIA],
  ])('for %s, all and one of them', async (place, kind, count, cells) => {
    expect(cells).toHaveLength(count);
    serve([
      { areas: cells.map((cell) => area(cell)), id: 'all' },
      { areas: [area(cells[3] ?? '')], id: 'one' },
      { areas: [area(ALTENA)], id: 'elsewhere' },
    ]);
    const data = await ask({ place });
    expect(data.resolved.kind).toBe(kind);
    expect(coverageOf(data)).toEqual({ all: 'whole_place', one: 'part_of_place' });
    expect(data.warnings.map((row: Row) => row.areas_affected)).toEqual([count, 1]);
  });

  it.each([
    ['Dümmer See', 'lake', '203258000'],
    ['Nordfriesische Küste', 'coast', '501000005'],
  ])('for %s, which has a cell of its own', async (place, kind, cell) => {
    serve([
      { areas: [area(cell)], expires: null, id: 'water' },
      { areas: [area('501000006'), area('209913000')], id: 'elsewhere' },
    ]);
    const data = await ask({ place });
    expect(data.resolved).toMatchObject({ kind, name: place });
    expect(data.warnings).toMatchObject([
      { area_names: [place], coverage: 'whole_place', id: 'water', open_ended: true },
    ]);
  });

  it('for Lake Constance, which is three, one after the other', async () => {
    serve([{ areas: [area('208438000'), area('208440000')], id: 'two' }]);
    const data = await ask({ place: 'Lake Constance' });
    expect(data.warnings).toMatchObject([
      {
        area_names: ['Bodensee - Mitte', 'Bodensee - Ost'],
        areas_affected: 2,
        coverage: 'part_of_place',
      },
    ]);
  });

  it.each([
    ['Chiemsee', '809187123', '209913000', 'The lake of the same name is included.'],
    ['Helgoland', '801056025', '501000002', 'The coast area of the same name is included.'],
  ])('for the town %s, which takes the water of its name too', async (place, town, water, said) => {
    serve([
      { areas: [area(water)], id: 'water' },
      { areas: [area(town)], id: 'town' },
      { areas: [area(water), area(town)], id: 'both' },
    ]);
    const data = await ask({ place });
    expect(data.resolved).toMatchObject({ kind: 'municipality', name: place });
    expect(coverageOf(data)).toEqual({
      both: 'whole_place',
      town: 'part_of_place',
      water: 'part_of_place',
    });
    expect(data.notice).toBe(said);
  });

  it('and other towns of the name are told', async () => {
    serve([{}]);
    const { notice, resolved, warnings } = await ask({ place: 'Freiburg' });
    expect(resolved).toMatchObject({ matched_by: 'short_name', name: FREIBURG });
    expect(resolved.also_matches).toEqual(['Freiburg (Elbe)']);
    expect(warnings).toHaveLength(1);
    expect(notice).toBe(
      `Read as ${FREIBURG} (Baden-Württemberg). Other towns it could mean: Freiburg (Elbe).`,
    );
  });

  it.each([
    'Freiburg im Breisgau, Baden-Württemberg',
    '  freiburg i. Br. ',
    '79098 Freiburg im Breisgau',
    '„Freiburg im Breisgau“',
  ])('for a name as people paste it: %j', async (place) => {
    serve([{}]);
    const data = await ask({ place });
    expect(data.resolved.name).toBe(FREIBURG);
    expect(data.warnings).toHaveLength(1);
  });
});

describe('coordinates', () => {
  const LAND = '708311002,Freiburg-Ost mit Schwarzwald';
  const LAKE = '209913000,Chiemsee';
  const COAST = '501000005,Nordfriesische Küste';
  const served: CapInput[] = [
    { areas: [area(EAST)], id: 'land' },
    { areas: [area('209913000')], id: 'lake' },
    { areas: [area('501000005')], id: 'coast' },
  ];
  /** The warnings at a point where DWD's map has these cells. */
  function serveMap(cells: CellsAtPoint): void {
    serve(served);
    dwd.answer(MAPS, cellsAnswer(cells), cellsAnswer(cells), cellsAnswer(cells));
  }

  it.each([
    ['on land', { Gemeinden: [LAND] }, ['land'], 'quarter'],
    ['on a lake outside every municipality', { Binnenseen: [LAKE] }, ['lake'], 'lake'],
    ['on the coast', { Kueste: [COAST] }, ['coast'], 'coast'],
    [
      'on a lake inside one',
      { Binnenseen: [LAKE], Gemeinden: [LAND] },
      ['lake', 'land'],
      'quarter',
    ],
    ['on a shore', { Gemeinden: [LAND], Kueste: [COAST] }, ['coast', 'land'], 'quarter'],
  ] satisfies [string, CellsAtPoint, string[], string][])(
    '%s get the warnings of every cell there',
    async (_where, cells, ids, kind) => {
      serveMap(cells);
      const data = await ask({ latitude: 47.995, longitude: 7.85 });
      expect(idsOf(data)).toEqual(ids);
      expect(data.resolved).toMatchObject({
        input: '47.995, 7.85',
        kind,
        latitude: 47.995,
        longitude: 7.85,
        matched_by: 'coordinates',
      });
      expect(askedPoints(dwd).sort()).toEqual([
        'Binnenseen 47.995 7.85',
        'Gemeinden 47.995 7.85',
        'Kueste 47.995 7.85',
      ]);
    },
  );

  it('are looked up at the backup server when the first gives no answer for 2 s', async () => {
    serve(served);
    const cells = cellsAnswer({ Gemeinden: [LAND] });
    dwd.answer(MAPS, never, never, never);
    dwd.answer(BACKUP_MAPS, cells, cells, cells);
    const call = track(ask({ latitude: 47.995, longitude: 7.85 }));
    await pass(1999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(idsOf(call.value ?? {})).toEqual(['land']);
  });

  it('of a mountain with a weather station are looked up for its name', async () => {
    const grainau: CellsAtPoint = { Gemeinden: ['809180118,Gemeinde Grainau'] };
    serve([{ areas: [area('809180118')], id: 'summit' }, { id: 'elsewhere' }]);
    dwd.answer(STATION_LIST, stationListAnswer());
    dwd.answer(MAPS, cellsAnswer(grainau), cellsAnswer(grainau), cellsAnswer(grainau));
    const data = await ask({ place: 'Zugspitze' });
    expect(data.resolved).toMatchObject({ kind: 'station', matched_by: 'station_name' });
    expect(data.warnings).toMatchObject([{ area_names: ['Grainau'], id: 'summit' }]);
  });

  it('at sea are an error, never "none in force"', async () => {
    serveMap({});
    expect(await errorOf({ latitude: 55.5, longitude: 4 })).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message: 'No DWD warning area lies at 55.5, 4.',
      reason: 'outside_warning_area',
      recovery:
        'DWD has no warning area at these coordinates. Name a coast or lake instead, such as Nordfriesische Küste; dwd_list_reference with topic regions lists them. For the open sea call dwd_get_outlook with scope sea_warnings.',
    });
  });

  it('are an error when one of the three layers cannot be read: the lake might be warned', async () => {
    serve(served);
    const land = cellsAnswer({ Gemeinden: [LAND] });
    dwd.answer(
      MAPS,
      ...Array.from({ length: 3 }, () => (request: Request) => {
        const isLake = new URL(request.url).searchParams.get('typeNames')?.endsWith('Binnenseen');
        return isLake ? mapFailure() : (land as (request: Request) => Response)(request);
      }),
    );
    expect((await errorOf({ latitude: 47.995, longitude: 7.85 })).reason).toBe(
      'upstream_unavailable',
    );
  });
});

describe('a sea area', () => {
  it('is an error while the file has nothing for it, because the file never says', async () => {
    serve([{ areas: [area(WEST)] }]);
    expect(await errorOf({ place: 'Deutsche Bucht' })).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message:
        "DWD's warning files leave out the open sea, so they do not say whether a warning is in force for Deutsche Bucht.",
      reason: 'sea_not_covered',
      recovery:
        "Call dwd_get_outlook with scope sea_warnings for DWD's warnings for the German Bight and the Western and Southern Baltic, or with scope sea for the forecast of every sea area. For the coast, repeat this call with a coast area such as Nordfriesische Küste.",
    });
  });

  it('gets its warning if the file has one', async () => {
    serve([{ areas: [area('401000008')], eventCode: '15', expires: null, id: 'sea' }]);
    const data = await ask({ place: 'German Bight' });
    expect(data.resolved).toMatchObject({ kind: 'sea', name: 'Deutsche Bucht' });
    expect(coverageOf(data)).toEqual({ sea: 'whole_place' });
  });
});

describe('the height range', () => {
  it.each([
    ['from 600 m', [['1968.50394', '9842.5197']], { altitude_min_m: 600 }],
    ['up to 800 m', [['0.0', '2624.67192']], { altitude_max_m: 800 }],
    ['without a limit', [['0.0', '9842.5197']], {}],
    [
      'that differs, as the widest',
      [
        ['3280.8399', '4921.25985'],
        ['1968.50394', '3280.8399'],
      ],
      { altitude_max_m: 1500, altitude_min_m: 600, altitude_varies: true },
    ],
  ])('%s is given in metres', async (_what, heights, expected) => {
    serve([
      {
        areas: heights.map(([altitude = '', ceiling = ''], at) => ({
          altitude,
          ceiling,
          cells: [[WEST, EAST][at] ?? ''],
        })),
      },
    ]);
    const { warnings } = await ask({ place: FREIBURG });
    const given = Object.entries(warnings[0]).filter(([name]) => name.startsWith('altitude'));
    expect(Object.fromEntries(given)).toEqual(expected);
  });

  it('is that of the place, whatever the warning has elsewhere', async () => {
    serve([
      { areas: [{ ...area(ALTENA), altitude: '3280.8399' }, { cells: [WEST] }, { cells: [EAST] }] },
    ]);
    const { warnings } = await ask({ place: FREIBURG });
    expect(warnings[0]).not.toHaveProperty('altitude_min_m');
    expect(warnings[0]).not.toHaveProperty('altitude_varies');
  });
});

describe('min_level and hazard', () => {
  const four: CapInput[] = [
    { id: 'gusts', severity: 'Minor' },
    { eventCode: '63', groups: ['RAIN'], id: 'rain', severity: 'Moderate' },
    { eventCode: '74', groups: ['SNOWDRIFT', 'WIND'], id: 'drifts', severity: 'Moderate' },
    { eventCode: '55', id: 'storm', severity: 'Severe' },
  ];
  const everything = {
    counts: [
      { count: 1, hazard: 'wind', level: 3 },
      { count: 1, hazard: 'snow', level: 2 },
      { count: 1, hazard: 'wind', level: 2 },
      { count: 1, hazard: 'rain', level: 2 },
      { count: 1, hazard: 'wind', level: 1 },
    ],
    highest_level: 3,
    status: 'warnings_active',
  };

  it.each([
    [{}, ['storm', 'drifts', 'rain', 'gusts']],
    [{ min_level: 2 }, ['storm', 'drifts', 'rain']],
    [{ min_level: 3 }, ['storm']],
    [{ hazard: 'wind' }, ['storm', 'drifts', 'gusts']],
    [{ hazard: 'Wind', min_level: 2 }, ['storm', 'drifts']],
    [{ hazard: 'snow' }, ['drifts']],
    [{ hazard: 'snow', min_level: 3 }, []],
    [{ hazard: 'fog' }, []],
  ] satisfies [Input, string[]][])(
    '%j leave %j, and still say what is in force',
    async (filters, ids) => {
      serve(four);
      const data = await ask({ place: FREIBURG, ...filters });
      expect(idsOf(data)).toEqual(ids);
      expect(data).toMatchObject({ ...everything, totalCount: ids.length });
    },
  );

  const few: CapInput[] = [
    { severity: 'Minor' },
    { id: 'rain', groups: ['RAIN'], severity: 'Minor' },
  ];
  it.each([
    [1, { min_level: 3 }, '1 warning below level 3 is in force; leave out min_level to see it.'],
    [1, { hazard: 'fog' }, '1 warning for other hazards is in force; leave out hazard to see it.'],
    [
      2,
      { min_level: 2 },
      '2 warnings below level 2 are in force; leave out min_level to see them.',
    ],
    [
      2,
      { hazard: 'fog', min_level: 1 },
      '2 warnings for other hazards are in force; leave out hazard to see them.',
    ],
    [
      2,
      { hazard: 'fog', min_level: 4 },
      '2 warnings below level 4 or for other hazards are in force; leave out min_level and hazard to see them.',
    ],
  ] satisfies [number, Input, string][])(
    'that leave none of %i say so, and name what was sent: %j',
    async (count, filters, notice) => {
      serve(few.slice(0, count));
      const data = await ask({ place: FREIBURG, ...filters });
      expect(data).toMatchObject({ notice, status: 'warnings_active', warnings: [] });
      expect(data.counts).not.toEqual([]);
    },
  );

  it.each([
    ['UV', 'uv'],
    ['Thunderstorm', 'thunderstorm'],
    [' thaw ', 'thaw'],
  ])('take the hazard %j', async (hazard, group) => {
    serve([{ groups: [group.toUpperCase()] }, { groups: ['FOG'], id: 'fog' }]);
    const data = await ask({ hazard: hazard as 'uv', place: FREIBURG });
    expect(data.warnings).toHaveLength(1);
    expect(data.warnings[0].hazards).toEqual([group]);
  });

  it('refuse a hazard and a level that do not exist', async () => {
    for (const input of [{ hazard: 'meteor' }, { min_level: 0 }, { min_level: 5 }]) {
      const { data, isError } = await run(input as Input);
      expect(isError).toBe(true);
      expect(data.error.code).toBe(JsonRpcErrorCode.InvalidParams);
    }
    expect(dwd.sent).toEqual([]);
  });
});

describe('pages of a list', () => {
  /** Ids `000` to the last, in the order they are returned. */
  const many = (count: number): CapInput[] =>
    Array.from({ length: count }, (_, at) => ({ id: String(at).padStart(3, '0') })).reverse();

  it('follow one another without a gap, and the last one has no next', async () => {
    serve(many(23));
    const first = await ask({ place: FREIBURG });
    expect(first).toMatchObject({
      cap: 10,
      next_offset: 10,
      shown: 10,
      totalCount: 23,
      truncated: true,
    });
    const second = await ask({ offset: 10, place: FREIBURG });
    const third = await ask({ offset: 20, place: FREIBURG });
    expect([first, second, third].flatMap(idsOf)).toEqual(
      Array.from({ length: 23 }, (_, at) => String(at).padStart(3, '0')),
    );
    expect(third).toMatchObject({ totalCount: 23 });
    for (const field of ['next_offset', 'truncated', 'shown', 'cap', 'notice']) {
      expect(third).not.toHaveProperty(field);
    }
    // What is in force does not depend on the page.
    expect(third.counts).toEqual([{ count: 23, hazard: 'wind', level: 2 }]);
  });

  it('that end exactly with the list have no next', async () => {
    serve(many(10));
    expect(await ask({ place: FREIBURG })).not.toHaveProperty('next_offset');
  });

  it('past the end are empty and give the total', async () => {
    serve(many(3));
    const data = await ask({ offset: 3, place: FREIBURG });
    expect(data).toMatchObject({
      notice: 'offset 3 is past the end: there are 3.',
      status: 'warnings_active',
      totalCount: 3,
      warnings: [],
    });
    expect(data).not.toHaveProperty('next_offset');
  });

  it('hold at most 100, and say so for a larger limit', async () => {
    serve(many(101));
    const atCap = await ask({ limit: 100, place: FREIBURG });
    expect(atCap.warnings).toHaveLength(100);
    expect(atCap).toMatchObject({ cap: 100, next_offset: 100, shown: 100, totalCount: 101 });
    expect(atCap).not.toHaveProperty('notice');
    const above = await ask({ limit: 101, place: FREIBURG });
    expect(above.warnings).toEqual(atCap.warnings);
    expect(above).toMatchObject({
      cap: 100,
      next_offset: 100,
      notice: "limit 101 is above this tool's maximum of 100; 100 were returned.",
    });
  });

  it('refuse a larger limit while clamping is off, before asking DWD', async () => {
    await startTool({ DWD_CLAMP_LIMITS: 'false' });
    expect(await errorOf({ limit: 101, place: FREIBURG })).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message: "limit 101 is above this tool's maximum of 100.",
      reason: 'limit_too_large',
      recovery: 'Repeat the call with a value at or below the maximum named in the message.',
    });
    expect(dwd.sent).toEqual([]);
    serve(many(101));
    expect((await ask({ limit: 100, place: FREIBURG })).warnings).toHaveLength(100);
  });

  it.each([{ limit: 0 }, { limit: 1.5 }, { offset: -1 }])('refuse %j', async (input) => {
    const { data, isError } = await run(input);
    expect(isError).toBe(true);
    expect(data.error.code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('name 20 areas of each warning, and how many they leave out', async () => {
    serve([
      { areas: HARZ.map((cell) => area(cell)), id: 'a' },
      { areas: [...HARZ, ALTENA].map((cell) => area(cell)), id: 'b' },
    ]);
    const [a, b] = (await ask()).warnings;
    expect(a.area_names).toHaveLength(20);
    expect(a).not.toHaveProperty('area_names_omitted');
    expect(b.area_names).toHaveLength(20);
    expect(b).toMatchObject({ area_names_omitted: 1, areas_affected: 21 });
  });
});

describe('one warning by its id', () => {
  const ID = '2.49.0.0.276.0.DWD.PVW.1798021020000.4048b497-5346-421d-8a2f-ce316f6800b7';
  const harz: CapInput[] = [
    { areas: [...HARZ, ALTENA].map((cell) => area(cell)), id: ID, severity: 'Minor' },
    { areas: HARZ.map((cell) => area(cell)), id: 'other', severity: 'Severe' },
  ];
  /** By inhabitants in DWD's list, from 40,329 to 9,565. */
  const LARGEST = [
    'Halberstadt',
    'Wernigerode',
    'Quedlinburg',
    'Blankenburg (Harz)',
    'Thale',
    'Osterwieck',
    'Oberharz am Brocken',
    'Ilsenburg (Harz)',
  ];

  it('comes with its areas in the place, page by page', async () => {
    serve(harz);
    const place = 'Landkreis Harz';
    const first = await ask({ limit: 8, place, warning_id: ID });
    expect(first.warnings[0].area_names).toEqual(LARGEST);
    expect(first).toMatchObject({
      cap: 8,
      next_offset: 8,
      shown: 8,
      totalCount: 20,
      truncated: true,
      warnings: [{ areas_affected: 20, coverage: 'whole_place', id: ID }],
    });
    // Everything in force for the place, not this warning alone.
    expect(first).toMatchObject({ highest_level: 3, status: 'warnings_active' });
    const second = await ask({ limit: 8, offset: 8, place, warning_id: ID });
    const third = await ask({ limit: 8, offset: 16, place, warning_id: ID });
    const names = [first, second, third].flatMap(({ warnings }) => warnings[0].area_names);
    expect(new Set(names).size).toBe(20);
    expect(third).not.toHaveProperty('next_offset');
    expect(third.warnings[0].area_names).toHaveLength(4);
  });

  it('is not subject to min_level and hazard', async () => {
    serve(harz);
    const data = await ask({ hazard: 'fog', min_level: 4, warning_id: ID });
    expect(idsOf(data)).toEqual([ID]);
    expect(data).not.toHaveProperty('notice');
  });

  it('keeps the warning on a page past its last area', async () => {
    serve(harz);
    const data = await ask({ offset: 21, warning_id: ID });
    expect(data).toMatchObject({
      notice: 'offset 21 is past the end: there are 21.',
      totalCount: 21,
      warnings: [{ area_names: [], areas_affected: 21, id: ID }],
    });
    expect(data).not.toHaveProperty('next_offset');
  });

  it('gives at most 1,000 areas, and says so for a larger limit', async () => {
    serve([{ areas: BAVARIA.map((cell) => area(cell)), id: ID }]);
    const atCap = await ask({ limit: 1000, warning_id: ID });
    expect(atCap.warnings[0].area_names).toHaveLength(1000);
    expect(atCap).toMatchObject({ cap: 1000, next_offset: 1000, shown: 1000 });
    expect(atCap).not.toHaveProperty('notice');
    const above = await ask({ limit: 1001, warning_id: ID });
    expect(above.warnings).toEqual(atCap.warnings);
    expect(above.notice).toBe(
      "limit 1001 is above this tool's maximum of 1000; 1000 were returned.",
    );
  });

  it.each([
    ['that has ended', [{ expires: '2026-12-24T09:59:00+01:00', id: ID }]],
    ['that DWD withdrew', [{ id: ID, messageType: 'Cancel' }]],
    ['that the file does not have', [{ id: 'other' }]],
  ] satisfies [string, CapInput[]][])('is not found when it is one %s', async (_what, warnings) => {
    serve(warnings);
    expect(await errorOf({ warning_id: ID })).toEqual({
      code: JsonRpcErrorCode.NotFound,
      message: `DWD's file from 2026-12-24T09:55:00+01:00 has no warning ${ID}.`,
      reason: 'warning_not_found',
      recovery:
        'The warning has ended or was replaced. Call dwd_get_warnings with the place to see what is in force now.',
    });
  });

  it('is said to be in force elsewhere when the place has others', async () => {
    serve([{ areas: [area(ALTENA)], id: ID }, { id: 'here' }]);
    expect(await ask({ place: FREIBURG, warning_id: ID })).toMatchObject({
      notice: `The warning ${ID} is in force, but not for ${FREIBURG}.`,
      status: 'warnings_active',
      totalCount: 0,
      warnings: [],
    });
  });

  it('is said to be in force elsewhere when the place has none', async () => {
    serve([{ areas: [area(ALTENA)], id: ID }]);
    const { notice, status } = await ask({ place: FREIBURG, warning_id: ID });
    expect(status).toBe('no_active_warnings');
    expect(notice).toContain(`The warning ${ID} is in force, but not for ${FREIBURG}.`);
  });

  it.each([` ${ID}`, `${ID}\n`, `\u00a0${ID} `])('is found by a pasted id: %j', async (id) => {
    serve([{ id: ID }]);
    expect(idsOf(await ask({ warning_id: id }))).toEqual([ID]);
  });

  it('is not asked for by a blank id', async () => {
    serve([{ id: 'a' }, { id: 'b' }]);
    expect(idsOf(await ask({ warning_id: ' ' }))).toEqual(['a', 'b']);
  });
});

describe('past_time', () => {
  const listing = (...times: readonly string[]) =>
    new Response(
      directoryListing(
        '/weather/alerts/cap/COMMUNEUNION_DWD_STAT/',
        times.map((time) => capFileName(time)),
      ),
      { headers: { 'Content-Type': 'text/html' } },
    );
  /** Lists files by their time in UTC and serves the first with these warnings, written a second after its name. */
  function serveDated(times: readonly string[], warnings: readonly CapInput[]): void {
    dwd.answer(CAP_FOLDER, listing(...times));
    const [time = ''] = times;
    const [, year, month, day, hour, minute] = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)/.exec(time) ?? [];
    const writtenAt = `${year}-${month}-${day}T${hour}:${minute}:01Z`;
    dwd.answer(capAddress('EN', time), capAnswer(warnings, { writtenAt }));
  }
  const YESTERDAY: CapInput = {
    expires: '2026-12-23T22:00:00+01:00',
    id: 'yesterday',
    onset: '2026-12-23T12:00:00+01:00',
  };

  it('gives what was in force then, though it has ended since', async () => {
    serveDated(
      ['20261223165500', '20261223170500'],
      [YESTERDAY, { ...YESTERDAY, expires: '2026-12-23T18:00:00+01:00', id: 'over then' }],
    );
    const data = await ask({ past_time: '2026-12-23T18:00', place: FREIBURG });
    expect(idsOf(data)).toEqual(['yesterday']);
    expect(data).toMatchObject({
      checked_at: '2026-12-23T18:00:00+01:00',
      notice: 'This is what was in force at 2026-12-23T18:00:00+01:00, not now.',
      snapshot_time: '2026-12-23T17:55:01+01:00',
      status: 'warnings_active',
    });
  });

  const LATER: CapInput = { ...YESTERDAY, id: 'later', onset: '2026-12-23T18:00:01+01:00' };
  it.each([
    [[YESTERDAY, LATER], '1 of the 2 warnings in force for the place begins'],
    [
      [YESTERDAY, LATER, { ...LATER, id: 'too' }],
      '2 of the 3 warnings in force for the place begin',
    ],
    [[LATER], 'The warning in force for the place begins'],
  ])('says how many of the warnings in force begin later: %#', async (warnings, which) => {
    serveDated(['20261223165500'], warnings);
    const data = await ask({ past_time: '2026-12-23T18:00', place: FREIBURG });
    expect(idsOf(data)).toEqual(warnings.map(({ id }) => id));
    expect(data.notice).toBe(
      `This is what was in force at 2026-12-23T18:00:00+01:00, not now. ${which} only after 2026-12-23T18:00:00+01:00; onset gives the time.`,
    );
  });

  it('with nothing in force says one sentence in the past tense, and nothing on what is expected', async () => {
    serveDated(['20261223165500'], []);
    expect(await ask({ past_time: '2026-12-23T18:00', place: FREIBURG })).toMatchObject({
      notice: `No official warning was in force for ${FREIBURG} at 2026-12-23T18:00:00+01:00.`,
      status: 'no_active_warnings',
      warnings: [],
    });
  });

  it.each([
    '2026-12-23 18:00',
    '2026-12-23T18:00:00',
    '2026-12-23T18',
    '2026-12-23T17:00Z',
    '2026-12-23T12:00-05:00',
    '2026-12-23T18:00:00.000+01:00',
    '23.12.2026 18:00',
    ' 2026-12-23t18:00 ',
  ])('reads %j as 18:00 in Germany', async (past_time) => {
    serveDated(['20261223165500'], [YESTERDAY]);
    const data = await ask({ past_time });
    expect(data.checked_at).toBe('2026-12-23T18:00:00+01:00');
    expect(idsOf(data)).toEqual(['yesterday']);
  });

  it.each([
    ['2026-12-23', 'past_time has no time of day: "2026-12-23".'],
    ['yesterday', 'past_time has no time of day: "yesterday".'],
    ['2026-12', 'past_time has no time of day: "2026-12".'],
    ['last night', 'past_time is not a date in a form this server reads: "last night".'],
    [
      '2026-12-23T24:00',
      'past_time is not a date in a form this server reads: "2026-12-23T24:00".',
    ],
    [
      '2026–12–23T18:00',
      'past_time is not a date in a form this server reads: "2026–12–23T18:00".',
    ],
    ['2026-11-31T18:00', 'past_time names a day that does not exist: "2026-11-31T18:00".'],
  ])('refuses %j, with advice for a moment', async (past_time, message) => {
    expect(await errorOf({ past_time })).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message,
      reason: 'invalid_date',
      recovery:
        'Send past_time as a date with a time, such as 2026-12-23T18:00 for German local time, or with an offset such as 2026-12-23T17:00Z.',
    });
    expect(dwd.sent).toEqual([]);
  });

  it('refuses the hour that the clocks skip in March, and takes it with an offset', async () => {
    vi.setSystemTime(new Date('2027-03-28T09:00:00Z'));
    expect(await errorOf({ past_time: '2027-03-28T02:30' })).toMatchObject({
      message:
        'past_time names a time that does not exist in Germany, because clocks were put forward over it: "2027-03-28T02:30". Send a time one hour later, or give its offset, such as Z for UTC.',
      reason: 'invalid_date',
    });
    serveDated(['20270328012500'], []);
    const { checked_at } = await ask({ past_time: '2027-03-28T02:30+01:00' });
    expect(checked_at).toBe('2027-03-28T03:30:00+02:00');
  });

  it('reads the hour that comes twice in October as the first, and takes the second with an offset', async () => {
    vi.setSystemTime(new Date('2026-10-25T09:00:00Z'));
    const times = ['20261025002500', '20261025012500'];
    serveDated(times, [{ id: 'first' }]);
    const first = await ask({ past_time: '2026-10-25T02:30' });
    expect(first.checked_at).toBe('2026-10-25T02:30:00+02:00');
    expect(idsOf(first)).toEqual(['first']);
    dwd.answer(
      capAddress('EN', '20261025012500'),
      capAnswer([{ id: 'second' }], { writtenAt: '2026-10-25T01:25:01Z' }),
    );
    const second = await ask({ past_time: '2026-10-25T02:30+01:00' });
    expect(second.checked_at).toBe('2026-10-25T02:30:00+01:00');
    expect(idsOf(second)).toEqual(['second']);
  });

  it.each([
    ['in the future', '2026-12-24T10:01'],
    ['before the oldest file', '2026-12-22T09:59'],
  ])('%s is out of range, and the message names the oldest file', async (_when, past_time) => {
    dwd.answer(CAP_FOLDER, listing('20261222090000', '20261224085000'));
    expect(await errorOf({ past_time })).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message: `past_time is ${past_time}, which is not between DWD's oldest warning file, from 2026-12-22T10:00:00+01:00, and now.`,
      reason: 'past_time_out_of_range',
      recovery: RANGE_ADVICE,
    });
  });

  it('tells the age of a file written over 15 minutes before', async () => {
    serveDated(['20261223164400'], [YESTERDAY]);
    expect((await ask({ past_time: '2026-12-23T18:00' })).notice).toBe(
      "This is what was in force at 2026-12-23T18:00:00+01:00, not now. These are the warnings in DWD's file from 2026-12-23T17:44:01+01:00. One issued after that is not among them.",
    );
  });

  it('is an error when DWD wrote no file in the hour before', async () => {
    dwd.answer(CAP_FOLDER, listing('20261223155900', '20261223170500'));
    expect(await errorOf({ past_time: '2026-12-23T18:00' })).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message:
        'DWD wrote no warning file in the hour before 2026-12-23T18:00:00+01:00, so it is not known what was in force then. The last one before is from 2026-12-23T16:59:00+01:00.',
      reason: 'past_time_out_of_range',
      recovery: RANGE_ADVICE,
    });
  });

  it('names a warning that was in force elsewhere', async () => {
    serveDated(['20261223165500'], [{ ...YESTERDAY, areas: [area(ALTENA)] }]);
    const input = { past_time: '2026-12-23T18:00', place: FREIBURG, warning_id: 'yesterday' };
    expect(await ask(input)).toMatchObject({
      notice: expect.stringContaining(
        `The warning yesterday was in force, but not for ${FREIBURG}.`,
      ),
      status: 'no_active_warnings',
      warnings: [],
    });
  });

  it('looks up a warning by its id in the file of that time', async () => {
    serveDated(['20261223165500'], [YESTERDAY]);
    const data = await ask({ past_time: '2026-12-23T18:00', warning_id: 'yesterday' });
    expect(idsOf(data)).toEqual(['yesterday']);
    expect(await errorOf({ past_time: '2026-12-23T18:00', warning_id: 'gone' })).toMatchObject({
      message: "DWD's file from 2026-12-23T17:55:01+01:00 has no warning gone.",
      reason: 'warning_not_found',
    });
  });
});

describe('the age of the file', () => {
  const OLD = (time: string) =>
    `These are the warnings in DWD's file from ${time}. One issued after that is not among them.`;

  it.each([
    ['15 minutes', '2026-12-24T08:45:00Z', undefined],
    ['15 minutes and a second', '2026-12-24T08:44:59Z', OLD('2026-12-24T09:44:59+01:00')],
    ['59 minutes', '2026-12-24T08:01:00Z', OLD('2026-12-24T09:01:00+01:00')],
  ])('is told from 15 minutes on: %s', async (_age, writtenAt, notice) => {
    serve([{}], { writtenAt });
    expect((await ask({ place: FREIBURG })).notice).toBe(notice);
  });

  it('is told after "none in force", which holds only until then', async () => {
    serve([], { writtenAt: '2026-12-24T08:30:00Z' });
    expect((await ask({ place: FREIBURG })).notice).toBe(
      `No official warning is in force for ${FREIBURG} as of 2026-12-24T09:30:00+01:00. dwd_get_outlook tells what DWD's forecasters still expect. ${OLD('2026-12-24T09:30:00+01:00')}`,
    );
  });

  it('ends in an error after 60 minutes, never in "none in force"', async () => {
    serve([], { writtenAt: '2026-12-24T07:59:00Z' });
    expect(await errorOf({ place: FREIBURG })).toEqual({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message:
        'The newest warning file of DWD that could be read is from 2026-12-24T08:59:00+01:00, over an hour before 2026-12-24T10:00:00+01:00.',
      reason: 'warnings_out_of_date',
      recovery:
        'Whether a warning is in force cannot be said right now. Repeat the call in a few minutes, or read https://www.dwd.de/warnungen directly.',
      retryable: true,
    });
  });

  it('is told for a kept file that could not be read again, however new it is', async () => {
    serve([{}]);
    await ask({ place: FREIBURG });
    vi.setSystemTime(new Date('2026-12-24T09:03:00Z'));
    dwd.answer(capAddress('EN'), htmlPage(504));
    const data = await ask({ place: FREIBURG });
    expect(data).toMatchObject({
      checked_at: '2026-12-24T10:03:00+01:00',
      notice: OLD('2026-12-24T09:55:00+01:00'),
      warnings: [{}],
    });
  });

  it('ends in an error when a kept file is 70 minutes old and cannot be read again', async () => {
    serve([]);
    await ask({ place: FREIBURG });
    vi.setSystemTime(new Date('2026-12-24T10:05:00Z'));
    dwd.answer(capAddress('EN'), htmlPage(504));
    expect((await errorOf({ place: FREIBURG })).reason).toBe('warnings_out_of_date');
  });
});

describe('the language', () => {
  const ONE =
    'DWD wrote this warning in German only; the text here is its standard wording. Repeat the call with language de for the original.';

  it.each([
    ['de', 'DE', 'de-DE', 'SCHNEEVERWEHUNG'],
    ['es', 'ES', 'es', 'acumulación de nieve'],
    // DWD's French files have the space at the end.
    ['fr', 'FR', 'fr', 'Congères '],
    ['EN', 'EN', 'en', 'snow drifts'],
  ])('%s is read from its own file', async (language, file, inFile, event) => {
    dwd.answer(capAddress(file), capAnswer([{ event, language: inFile }]));
    const data = await ask({ language: language as 'en', place: FREIBURG });
    expect(data.warnings[0].event).toBe(event);
    expect(dwd.sent).toHaveLength(1);
  });

  it.each([
    ['a coast', { eventCode: '11' }, true],
    ['a lake', { eventCode: '57' }, true],
    ['heat', { eventCode: '247', groups: ['HEAT'] }, true],
    ['UV', { eventCode: '246', groups: ['UV'] }, true],
    ['a watch', { urgency: 'Future' }, true],
    ['land', { eventCode: '52' }, false],
  ] satisfies [string, CapInput, boolean][])(
    'other than German has a standard text for %s: %s %s',
    async (_what, warning, isStandard) => {
      serve([warning]);
      const data = await ask({ place: FREIBURG });
      expect(data.warnings[0].standard_translation).toBe(isStandard);
      expect(data.notice).toBe(isStandard ? ONE : undefined);
    },
  );

  it('German has the text that forecasters wrote', async () => {
    dwd.answer(
      capAddress('DE'),
      capAnswer([
        { eventCode: '11', language: 'de-DE' },
        { id: 'watch', language: 'de-DE', urgency: 'Future' },
      ]),
    );
    const data = await ask({ language: 'de', place: FREIBURG });
    expect(data.warnings.map((row: Row) => row.standard_translation)).toEqual([false, false]);
    expect(data).not.toHaveProperty('notice');
  });

  it('is told of the warnings on the page only, for several in the plural', async () => {
    serve([{ id: 'a' }, { eventCode: '11', id: 'b' }]);
    expect(await ask({ limit: 1, place: FREIBURG })).not.toHaveProperty('notice');
    expect((await ask({ place: FREIBURG })).notice).toBe(
      'DWD wrote the warnings with standard_translation in German only; the text here is their standard wording. Repeat the call with language de for the original.',
    );
  });
});

describe('DWD’s words', () => {
  it.each([
    ['spaces at line ends and an end of line', 'Danger: branches. \nAdvice: \n stay inside  \n'],
    ['empty lines at both ends', '\n\nGusts.\n\n'],
    ['indented lines', '    four spaces\n      six'],
    ['a fence of three backticks', '```\nGusts\n```'],
    ['longer runs of backticks', 'a `` b ````` c'],
    ['a fence of tildes', '~~~\nGusts\n~~~'],
    ['a row of #', '##########\n# Gusts #\n##########'],
    ['tables, quotes and lists', '| a | b |\n|---|---|\n> c\n- d\n1. e\n---'],
    ['tags and entities', '<b>70</b> km/h &amp; more &#10; <!-- x -->'],
    ['umlauts, raised digits and a no-break space', 'Böen, 40 l/m² um 3\u00a0Uhr'],
    ['stars, underlines and links', '**70** _km/h_ [x](https://dwd.de) \\ end\\'],
  ])('come through on both surfaces: %s', async (_what, words) => {
    serve([{ description: words, headline: words, instruction: words }]);
    // `ask` has compared the text with the structured content.
    expect((await ask({ place: FREIBURG })).warnings[0]).toMatchObject({
      description: words,
      headline: words,
      instruction: words,
    });
  });

  it('keep a tab, which the parser of the tests writes as spaces', async () => {
    serve([{ description: '\tGusts\n\tup to\t70 km/h' }]);
    const { data, text } = await run({ place: FREIBURG });
    expect(data.warnings[0].description).toBe('\tGusts\n\tup to\t70 km/h');
    expect(text).toContain('```\n\tGusts\n\tup to\t70 km/h\n```');
  });

  it.each([
    'Chutes de neige ',
    '* STARK_REGEN_ `x` #1 | <b>',
    '### Gusts ###',
    '1. Böen',
    'first line\nsecond line',
  ])('come through in the names of events, codes and offices: %j', async (words) => {
    serve([
      {
        event: words,
        eventCode: words,
        groups: [words],
        id: words,
        parameters: [[words, words]],
        senderName: words,
        severity: words,
      },
    ]);
    expect((await ask({ place: FREIBURG })).warnings[0]).toMatchObject({
      event: words,
      event_code: words,
      hazards: [words],
      id: words,
      parameters: [{ name: words, value: words }],
      sender_name: words,
      severity: words,
    });
  });
});

describe('a call that cannot be answered', () => {
  it.each([
    [
      'place and coordinates together',
      { latitude: 48, longitude: 7.8, place: FREIBURG },
      'place was sent together with coordinates.',
    ],
    ['one coordinate alone', { latitude: 48 }, 'latitude was sent without longitude.'],
  ] satisfies [string, Input, string][])('has %s', async (_what, input, message) => {
    expect(await errorOf(input)).toEqual({
      code: JsonRpcErrorCode.ValidationError,
      message,
      reason: 'location_conflict',
      recovery: 'Repeat the call with either place alone or latitude and longitude together.',
    });
    expect(dwd.sent).toEqual([]);
  });

  it('has a name that several towns share', async () => {
    serve([{}]);
    const { message, reason, recovery } = await errorOf({ place: 'Neuenkirchen' });
    expect(reason).toBe('place_ambiguous');
    expect(message).toContain('Neuenkirchen, Steinfurt');
    expect(recovery).toBe(
      'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
    );
  });

  it('has a name that nothing has', async () => {
    serve([{}]);
    // The names of weather stations are looked at last.
    dwd.answer(STATION_LIST, stationListAnswer());
    expect(await errorOf({ place: 'Atlantis' })).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      reason: 'place_not_found',
      recovery:
        'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
    });
  });

  it.each([
    [
      'cannot be reached',
      () => htmlPage(504),
      JsonRpcErrorCode.ServiceUnavailable,
      'upstream_unavailable',
      "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
    ],
    [
      'sends an empty file',
      () => capBodyAnswer(''),
      JsonRpcErrorCode.SerializationError,
      'upstream_changed',
      "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    ],
    [
      'sends one warning that cannot be read among good ones',
      () => capAnswer([{}, { without: ['urgency'] }, {}]),
      JsonRpcErrorCode.SerializationError,
      'upstream_changed',
      "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    ],
  ])('finds that DWD %s', async (_what, answer, code, reason, recovery) => {
    dwd.answer(capAddress('EN'), answer());
    expect(await errorOf({ place: FREIBURG })).toMatchObject({ code, reason, recovery });
  });

  it('ends after 20 s when the file does not come', async () => {
    dwd.answer(capAddress('EN'), never, never);
    const call = track(run({ place: FREIBURG }));
    await pass(19_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value?.data.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: {
        reason: 'upstream_timeout',
        recovery: {
          hint: 'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
        },
      },
    });
  });

  it('is told to wait while too many others do', async () => {
    const { fetchDwd } = await import('@/services/dwd/dwd-client.js');
    const waiting = startCall();
    // Two requests at once and 30 in the queue.
    dwd.answer('opendata.dwd.de/busy', never, never);
    const others = Array.from({ length: 32 }, () =>
      track(
        fetchDwd(
          { limit: 'hourly_zip', parse: () => '', path: '/busy', source: 'warnings' },
          waiting.deadline,
        ),
      ),
    );
    await pass(0);
    expect(await errorOf({ place: FREIBURG })).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      reason: 'server_busy',
      recovery:
        'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
    });
    waiting.cancel();
    await pass(0);
    expect(others.every(({ status }) => status === 'rejected')).toBe(true);
  });

  it('is cancelled together with its request', async () => {
    const controller = new AbortController();
    dwd.answer(capAddress('EN'), (request) => {
      controller.abort();
      return (never as (request: Request) => Promise<Response>)(request);
    });
    const { data, isError } = await run(
      { place: FREIBURG },
      { context: { signal: controller.signal } },
    );
    expect(isError).toBe(true);
    expect(data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    await pass(0);
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true]);
  });
});
