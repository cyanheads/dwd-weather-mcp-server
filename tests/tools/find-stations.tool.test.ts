/**
 * @fileoverview `dwd_find_stations` through its whole contract, over lists with rows that DWD served on 24 December
 * 2026. The text of a result is read back with an independent Markdown parser and has to hold every field of the
 * structured content. Distances are worked out apart from the server.
 * @module tests/tools/find-stations.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findStations as warm } from '@/mcp-server/tools/definitions/find-stations.tool.js';
import {
  dailySolarStationListAnswer,
  dailySolarStationListFile,
  pastFileName,
  pastFolder,
  pastListing,
  recentFileName,
  recentFolder,
  recentListing,
  stationDescriptionAnswer,
  stationDescriptionFile,
} from '../helpers/climate-files.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { cellsAnswer, MAPS } from '../helpers/fake-map.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import { readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import {
  CATALOGUE,
  CLIMATE,
  type ClimateList,
  type ClimateLists,
  catalogueAnswer,
  climateAnswer,
  listAsked,
  PAIRS,
  REPORT_FOLDER,
  reportsAnswer,
  type SeriesRow,
  type SiteRow,
  times,
} from '../helpers/station-server.js';
import { startCall } from '../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

type FindStations =
  typeof import('@/mcp-server/tools/definitions/find-stations.tool.js')['findStations'];
type Input = Parameters<typeof runToolContract<FindStations>>[1];

await keepPlaceIndex();

/** The tool of a process that has just started. */
async function startTool(env: Readonly<Record<string, string>> = {}): Promise<FindStations> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import('@/mcp-server/tools/definitions/find-stations.tool.js')).findStations;
}
afterEach(() => {
  vi.unstubAllEnvs();
});

interface Lists extends ClimateLists {
  readonly catalogue?: Answer;
  readonly pairs?: Answer;
  readonly reports?: Answer;
}

/** Answers for every list. Those a warm tool still has are not asked for. */
function serve({ catalogue, pairs, reports, ...climate }: Lists = {}): void {
  dwd.answer(CLIMATE, ...times(8, climateAnswer(climate)));
  dwd.answer(CATALOGUE, catalogue ?? (() => catalogueAnswer()));
  dwd.answer(STATION_LIST, ...times(2, pairs ?? (() => stationListAnswer(PAIRS))));
  dwd.answer(REPORT_FOLDER, reports ?? (() => reportsAnswer()));
  dwd.answer(dailySolarStationListFile(), () =>
    dailySolarStationListAnswer([['03987', '19451231', '20261130', 'Potsdam', 'Brandenburg']]),
  );
  for (const group of ['FX', 'TF'] as const) {
    dwd.answer(stationDescriptionFile(group), () =>
      stationDescriptionAnswer([
        ['01443', '19900701', '20261223', 'Freiburg', 'Baden-Württemberg', 'Frei'],
      ]),
    );
    dwd.answer(pastFolder(group), () =>
      pastListing(group, [pastFileName(group, '01443', '19900701')]),
    );
    dwd.answer(recentFolder(group), () => recentListing(group, [recentFileName(group, '01443')]));
  }
}

/** Answers of the climate server in which one list goes its own way. */
const except =
  (list: ClimateList, answer: Answer): Answer =>
  (request) => {
    if (listAsked(new URL(request.url)) !== list) return climateAnswer()(request);
    return typeof answer === 'function' ? answer(request) : answer;
  };

async function run(tool: FindStations, input: Input) {
  const { content, isError, structuredContent } = await runToolContract(tool, input);
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: structuredContent as Record<string, any>, isError, text, trailer };
}

/** An answer of the warm tool. */
async function find(input: Input) {
  serve();
  const result = await run(warm, input);
  expect(result.isError, result.text).toBeFalsy();
  return result;
}

const idsOf = ({ data }: { data: Record<string, unknown> }) =>
  (data.stations as { id: string }[]).map(({ id }) => id);

async function errorOf(input: Input, tool = warm) {
  serve();
  const { data, isError, text } = await run(tool, input);
  expect(isError, text).toBe(true);
  const { code, data: details, message } = data.error;
  // Both surfaces name the error. The text has the names to send back in code spans.
  expect(text.replaceAll('`', '')).toContain(message);
  expect(text).toContain(`(reason ${details.reason})`);
  return { code, details, message, reason: details.reason };
}

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';

const ABSENT = 'not available';
const without = <T extends object>(values: T): Partial<T> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ABSENT)) as Partial<T>;

const COLUMNS: Readonly<Record<string, string>> = {
  Active: 'active',
  'Distance (km)': 'distance_km',
  Element: 'element',
  'Elevation (m)': 'elevation_m',
  First: 'first',
  'Forecast id': 'forecast_id',
  From: 'from',
  'Has current report': 'has_current_report',
  'Has forecast': 'has_forecast',
  Id: 'id',
  Interval: 'interval',
  Last: 'last',
  Latitude: 'latitude',
  Longitude: 'longitude',
  Meaning: 'meaning',
  Measures: 'measures',
  Name: 'name',
  State: 'state',
  To: 'to',
};
const PLACE_FACTS: Readonly<Record<string, string>> = {
  'Also matches': 'also_matches',
  District: 'district',
  Kind: 'kind',
  Latitude: 'latitude',
  Longitude: 'longitude',
  'Matched by': 'matched_by',
  Name: 'name',
  Sent: 'input',
  State: 'state',
};

const listIn = (text: string, none: string, separator: string): string[] =>
  text === none ? [] : text.split(separator);

/** The result that the text says, with every value as text. What the text gives as not available is left out. */
function readBack(text: string, trailer: string) {
  const [blocks = [], [quote] = []] = readMarkdown([text, /^>.*$/m.exec(trailer)?.[0] ?? '']);
  type Row = Record<string, unknown>;
  const stations: Row[] = [];
  const result: Row = { attribution: [], stations };
  const ofStation = (id: unknown) => stations.find((station) => station.id === id) ?? {};
  let heading = '';
  let site: Row = {};
  for (const block of blocks) {
    const [, part, id] = /^(Inventory|Sites) of (.*)$/.exec(heading) ?? [];
    if (block.kind === 'heading') heading = block.text;
    else if (block.kind === 'code') site.site_description = block.text;
    else if (block.kind === 'list') {
      if (heading === 'Credits') result.attribution = block.items.map((item) => item.text);
      else if (heading === 'Place') {
        result.resolved = without(
          Object.fromEntries(
            block.items.map(({ label = '', text: value }) => [
              PLACE_FACTS[label] ?? label,
              label === 'Also matches' ? listIn(value, 'nothing else', '; ') : value,
            ]),
          ),
        );
      }
    } else if (block.kind === 'table') {
      const rows: Row[] = block.rows.map((cells) =>
        without(
          Object.fromEntries(
            cells.map((cell, at) => [COLUMNS[block.header[at] ?? ''] ?? block.header[at], cell]),
          ),
        ),
      );
      if (part === 'Inventory') ofStation(id).inventory = rows;
      else if (part === 'Sites') ofStation(id).history = rows;
      else if (heading === 'Coverage') {
        for (const { id: owner, ...span } of rows) (ofStation(owner).coverage as Row[]).push(span);
      } else {
        for (const { measures, ...row } of rows) {
          const elements = listIn(String(measures), 'none of these', ', ');
          stations.push({ ...row, coverage: [], measures: elements });
        }
      }
    } else if (block.kind === 'paragraph') {
      const [, from] = /^Site from (.*), as DWD describes it:$/.exec(block.text) ?? [];
      if (from) site = (ofStation(id).history as Row[]).find((row) => row.from === from) ?? {};
      else if (block.label === 'Next offset') result.next_offset = block.text;
      else if (part === 'Inventory') ofStation(id).inventory = [];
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

/** The text holds every field of the structured content, and nothing else. */
function expectSameInText({ data, text, trailer }: Awaited<ReturnType<typeof run>>): void {
  expect(readBack(text, trailer)).toEqual(asText(data));
}

const DAY = { interval: 'day' } as const;

describe('stations around a town', () => {
  it('come nearest first, with what they measure and since when', async () => {
    const result = await find({ place: 'Freiburg im Breisgau' });
    expect(result.data).toEqual({
      attribution: [DATA_CREDIT, PLACES_CREDIT],
      resolved: {
        also_matches: [],
        district: 'Freiburg im Breisgau',
        input: 'Freiburg im Breisgau',
        kind: 'municipality',
        latitude: 47.9948,
        longitude: 7.8499,
        matched_by: 'name',
        name: 'Freiburg im Breisgau',
        state: 'Baden-Württemberg',
      },
      stations: [
        {
          active: false,
          coverage: [
            { ...DAY, element: 'temperature', first: '1947-01-01', last: '1985-06-30' },
            { ...DAY, element: 'precipitation', first: '1931-01-01', last: '1985-06-30' },
          ],
          distance_km: 2.1,
          elevation_m: 255,
          has_current_report: false,
          has_forecast: false,
          id: 'cdc:1447',
          latitude: 48.013,
          longitude: 7.8588,
          measures: ['temperature', 'precipitation'],
          name: 'Freiburg im Breisgau-Herdern',
          state: 'Baden-Württemberg',
        },
        {
          active: true,
          coverage: [
            { ...DAY, element: 'temperature', first: '1874-01-01', last: '2026-12-23' },
            { ...DAY, element: 'precipitation', first: '1874-01-01', last: '2026-12-23' },
          ],
          distance_km: 3.4,
          elevation_m: 236.46,
          forecast_id: 'mosmix:10803',
          has_current_report: true,
          has_forecast: true,
          id: 'cdc:1443',
          latitude: 48.0232,
          longitude: 7.8343,
          measures: ['temperature', 'precipitation'],
          name: 'Freiburg',
          state: 'Baden-Württemberg',
        },
        {
          active: true,
          coverage: [
            { ...DAY, element: 'temperature', first: '1990-10-01', last: '2026-12-23' },
            { ...DAY, element: 'precipitation', first: '1990-10-01', last: '2026-12-23' },
          ],
          distance_km: 11.6,
          elevation_m: 445,
          forecast_id: 'mosmix:Q811',
          has_current_report: true,
          has_forecast: true,
          id: 'cdc:757',
          latitude: 47.9625,
          longitude: 7.9983,
          measures: ['temperature', 'precipitation'],
          name: 'Buchenbach',
          state: 'Baden-Württemberg',
        },
        {
          active: true,
          coverage: [
            { ...DAY, element: 'temperature', first: '1945-01-01', last: '2026-12-23' },
            { ...DAY, element: 'precipitation', first: '1941-01-01', last: '2026-12-23' },
          ],
          distance_km: 17.6,
          elevation_m: 1486.07,
          forecast_id: 'mosmix:10908',
          has_current_report: true,
          has_forecast: true,
          id: 'cdc:1346',
          latitude: 47.8748,
          longitude: 8.0038,
          measures: ['temperature', 'precipitation'],
          name: 'Feldberg/Schwarzwald',
          state: 'Baden-Württemberg',
        },
      ],
      totalCount: 4,
    });
    expectSameInText(result);
  });

  it('lie within the radius sent', async () => {
    const around = async (radius_km: number) =>
      idsOf(await find({ place: 'Freiburg im Breisgau', radius_km }));
    // Buchenbach is 11.62 km away.
    expect(await around(11.6)).toEqual(['cdc:1447', 'cdc:1443']);
    expect(await around(11.7)).toEqual(['cdc:1447', 'cdc:1443', 'cdc:757']);
  });

  it('are found around coordinates too, with the credit of a city quarter', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['708311002,Freiburg-Ost mit Schwarzwald'] }));
    const { data } = await find({ latitude: 47.995, longitude: 7.85, radius_km: 5 });
    expect(data.stations.map((row: Record<string, unknown>) => [row.id, row.distance_km])).toEqual([
      ['cdc:1447', 2.1],
      ['cdc:1443', 3.3],
    ]);
    expect(data.resolved).toMatchObject({
      latitude: 47.995,
      longitude: 7.85,
      matched_by: 'coordinates',
    });
    expect(data.attribution).toEqual([
      DATA_CREDIT,
      PLACES_CREDIT,
      '© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)',
    ]);
  });
});

describe('a name in query', () => {
  it.each(['!!!', ', Bayern', '---, Bayern, Deutschland', '\u0301'])(
    'rejects a wordless query %j',
    async (query) => {
      expect(await errorOf({ query, state: 'BY' })).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'query_without_words',
        details: { recovery: { hint: expect.stringContaining('Freiburg') } },
      });
    },
  );
  it.each([
    'Muskau, Bad',
    'Bad Muskau',
    '„Bad Muskau“',
    'BAD MUSKAU',
    'Muskau',
    ' Muskau\u00a0Bad ',
  ])('%j finds Muskau, Bad', async (query) => {
    const { data } = await find({ query });
    expect(data.stations.map(({ name }: { name: string }) => name)).toEqual(['Muskau, Bad']);
    expect(data).not.toHaveProperty('resolved');
    expect(data.stations[0]).not.toHaveProperty('distance_km');
  });

  it('narrows the stations around a place', async () => {
    expect(idsOf(await find({ place: 'Freiburg im Breisgau', query: 'Freiburg' }))).toEqual([
      'cdc:1447',
      'cdc:1443',
    ]);
  });

  it('lists those that still report first', async () => {
    expect(idsOf(await find({ query: 'Freiburg' }))).toEqual(['cdc:1443', 'cdc:1447']);
  });

  it('leaves out state and boundary credit for a station at sea', async () => {
    const result = await find({ query: 'Deutsche Bucht' });
    expect(result.data).toEqual({
      attribution: [DATA_CREDIT],
      stations: [
        {
          active: false,
          coverage: [{ ...DAY, element: 'temperature', first: '1998-01-01', last: '2026-05-09' }],
          elevation_m: 0,
          forecast_id: 'mosmix:10007',
          has_current_report: true,
          has_forecast: true,
          id: 'cdc:954',
          latitude: 54.1796,
          longitude: 7.4587,
          measures: ['temperature'],
          name: 'UFS Deutsche Bucht',
        },
      ],
      totalCount: 1,
    });
    expectSameInText(result);
  });
});

describe('a state', () => {
  it.each(['Bayern', 'Bavaria', 'BY', 'bayern '])('is read from %j', async (state) => {
    expect(idsOf(await find({ state }))).toEqual(['cdc:1550', 'cdc:4104', 'cdc:5792']);
  });

  it('may be sent as place, and has then no distances', async () => {
    const result = await find({ place: 'Bavaria' });
    expect(idsOf(result)).toEqual(['cdc:1550', 'cdc:4104', 'cdc:5792']);
    expect(result.data.resolved).toMatchObject({ kind: 'state', name: 'Bayern' });
    expect(result.data.stations[0]).not.toHaveProperty('distance_km');
    expectSameInText(result);
  });

  it('may be sent twice, but not two of them', async () => {
    expect(idsOf(await find({ place: 'Bayern', state: 'BY' }))).toHaveLength(3);
    expect(await errorOf({ place: 'Bayern', state: 'Hessen' })).toMatchObject({
      message: 'place is Bayern, but state is Hessen.',
      reason: 'location_conflict',
    });
  });

  it('narrows the stations around a town', async () => {
    const near = { place: 'Garmisch-Partenkirchen', radius_km: 60 };
    expect(idsOf(await find(near))).toEqual(['cdc:1550', 'cdc:5792', 'cdc:6288']);
    expect(idsOf(await find({ ...near, state: 'BY' }))).toEqual(['cdc:1550', 'cdc:5792']);
  });
});

describe('one station by its id', () => {
  it('keeps a station with no hourly series when no reporting or date filter is set', async () => {
    const result = await find({ interval: 'hour', station_id: 'cdc:10803' });
    expect(result.data.stations).toMatchObject([{ coverage: [], active: false }]);
    expect(result.data.notice).toContain('no values');
    expectSameInText(result);
  });

  it.each([{ active_only: true }, { data_before: '1900' }, { data_after: '2025' }])(
    'requires coverage for %j',
    async (filter) => {
      const result = await find({ interval: 'hour', station_id: 'cdc:10803', ...filter });
      expect(result.data).toMatchObject({ stations: [], totalCount: 0 });
      expect(result.data.notice).toContain('no values');
      expect(result.data.notice).not.toContain('meets');
      expectSameInText(result);
    },
  );

  it('explains station_id precedence only beyond the unrounded radius on a returned page', async () => {
    dwd.answer(
      MAPS,
      ...times(4, cellsAnswer({ Gemeinden: ['708311002,Freiburg-Ost mit Schwarzwald'] })),
    );
    const point = { latitude: 48.1232, longitude: 7.8343, station_id: 'cdc:1443' };
    const km =
      2 *
      6371.0088 *
      Math.asin(Math.abs(Math.sin(((48.0232 - point.latitude) * (Math.PI / 180)) / 2)));
    for (const radius_km of [km, 12]) {
      expect((await find({ ...point, radius_km })).data.notice).toBeUndefined();
    }
    const outside = await find({ ...point, radius_km: 11.1, element: 'temperature' });
    expect(outside.data.stations[0].distance_km).toBe(11.1);
    expect(outside.data.notice).toContain('station_id');
    expect(outside.data.notice).toContain('radius_km');
    expectSameInText(outside);
    const past = await find({ ...point, radius_km: 1, offset: 1 });
    expect(past.data.notice).not.toContain('radius_km');
  });

  it('explains the default radius for a distant station', async () => {
    const far = await find({ place: 'Kiel', station_id: 'cdc:1443' });
    expect(far.data.notice).toContain('718.4 km');
    expectSameInText(far);
  });
  it.each(['cdc:1443', 'CDC:01443', '1443', '01443', 'mosmix:10803'])(
    '%s is Freiburg',
    async (station_id) => {
      expect(idsOf(await find({ station_id }))).toEqual(['cdc:1443']);
    },
  );

  it('lists everything it measures in the interval, ended series too', async () => {
    const { data } = await find({ station_id: 'e897' });
    expect(data.stations[0]).toMatchObject({ id: 'cdc:2039', name: 'Harzburg, Bad' });
    const day = await find({ station_id: 'cdc:757' });
    expect(day.data.stations[0]).toMatchObject({
      active: true,
      coverage: [
        { ...DAY, element: 'temperature', first: '1990-10-01', last: '2026-12-23' },
        { ...DAY, element: 'precipitation', first: '1990-10-01', last: '2026-12-23' },
        { ...DAY, element: 'snow_depth', first: '1990-10-01', last: '2026-12-23' },
        { ...DAY, element: 'sunshine', first: '1990-10-01', last: '2020-11-01' },
      ],
      measures: ['temperature', 'precipitation', 'snow_depth', 'sunshine'],
    });
    const month = await find({ interval: 'month', station_id: 'cdc:757' });
    expect(month.data.stations[0].coverage).toEqual([
      { element: 'temperature', first: '1990-10', interval: 'month', last: '2026-11' },
    ]);
  });

  it('is found though it measures neither temperature nor rain', async () => {
    const { data } = await find({ station_id: 'cdc:10510' });
    expect(data.stations[0]).toMatchObject({
      forecast_id: 'mosmix:Q375',
      has_current_report: false,
      has_forecast: true,
      measures: ['wind_speed'],
    });
  });

  it('is found though nothing is left of its record', async () => {
    const result = await find({ include: ['inventory'], station_id: 'cdc:10803' });
    expect(result.data).toMatchObject({
      notice: "DWD lists no values of this server's elements for the interval day at this station.",
      stations: [{ active: false, coverage: [], id: 'cdc:10803', inventory: [], measures: [] }],
      totalCount: 1,
    });
    expectSameInText(result);
  });

  it('is found however far from the place it is, with the distance', async () => {
    const { data } = await find({ place: 'Kiel', radius_km: 1, station_id: 'cdc:1443' });
    expect(data.stations).toMatchObject([{ distance_km: 718.4, id: 'cdc:1443' }]);
  });

  it('has to meet the filters', async () => {
    const { data } = await find({ data_before: '1980', station_id: 'cdc:757' });
    expect(data.stations).toEqual([]);
    expect(data.notice).toBe(
      'No station matches. One without the data_before filter is Buchenbach (cdc:757).',
    );
  });
});

describe('an element', () => {
  it('leaves out stations that do not measure it, under any of its names', async () => {
    const near = { place: 'Garmisch-Partenkirchen', radius_km: 60 };
    expect(idsOf(await find({ ...near, element: 'temperature' }))).toEqual([
      'cdc:1550',
      'cdc:5792',
    ]);
    for (const element of ['precipitation', 'Niederschlag', 'Precipitation'] as const) {
      const result = await find({ ...near, element: element as 'precipitation' });
      expect(result.data.stations.map(({ measures }: { measures: string[] }) => measures)).toEqual([
        ['precipitation'],
        ['precipitation'],
        ['precipitation'],
      ]);
    }
  });

  it('decides with active_only who still reports', async () => {
    const zugspitze = { query: 'Zugspitze' };
    const isActive = async (input: Input) => (await find(input)).data.stations[0]?.active;
    expect(await isActive(zugspitze)).toBe(true);
    expect(await isActive({ ...zugspitze, element: 'precipitation' })).toBe(false);
    expect(idsOf(await find({ ...zugspitze, active_only: true }))).toEqual(['cdc:5792']);
    expect(
      idsOf(await find({ ...zugspitze, active_only: true, element: 'precipitation' })),
    ).toEqual([]);
  });

  it('is searched in the interval sent', async () => {
    const { data } = await find({ element: 'wind_speed', interval: 'hour', state: 'BW' });
    expect(data.stations).toMatchObject([
      {
        coverage: [
          {
            element: 'wind_speed',
            first: '2009-01-01T00:00:00Z',
            interval: 'hour',
            last: '2026-12-23T23:00:00Z',
          },
        ],
        id: 'cdc:10510',
      },
    ]);
  });

  it('finds stations measuring archive-only hourly wind_gust_max and vapor_pressure and lists them in inventory and bare station_id', async () => {
    const gust = await find({ element: 'wind_gust_max', interval: 'hour', state: 'BW' });
    expect(gust.data.stations).toMatchObject([
      {
        active: true,
        coverage: [
          {
            element: 'wind_gust_max',
            first: '1990-07-01T00:00:00Z',
            interval: 'hour',
            last: '2026-12-23T23:00:00Z',
          },
        ],
        id: 'cdc:1443',
        measures: ['wind_gust_max'],
      },
    ]);
    expectSameInText(gust);

    const bare = await find({ interval: 'hour', station_id: 'cdc:1443' });
    expect(bare.data.stations[0].measures).toEqual(['wind_gust_max', 'vapor_pressure']);
    expectSameInText(bare);

    const withInv = await find({ include: ['inventory'], station_id: 'cdc:1443' });
    expect(
      withInv.data.stations[0].inventory.map(
        ({ element, interval }: Record<string, string>) => `${element} ${interval}`,
      ),
    ).toEqual([
      'temperature day',
      'precipitation day',
      'wind_gust_max hour',
      'vapor_pressure hour',
    ]);
    expectSameInText(withInv);

    const vapor = await find({ element: 'vapor_pressure', interval: 'hour', state: 'BW' });
    expect(vapor.data.stations[0]).toMatchObject({
      id: 'cdc:1443',
      measures: ['vapor_pressure'],
    });
    expectSameInText(vapor);
  });

  it('deduplicates daily global_radiation across daily solar files and WFS RAD-G, keeps monthly-lagged stations active, and populates bare station_id and inventory', async () => {
    const tool = await startTool();
    const series: SeriesRow[] = [
      ['1443', 'P1D_T2M', '1874-01-01T00:00:00', '2026-12-23T00:00:00'],
      ['1443', 'PT10M_RAD-G', '2008-10-21T00:00:00', '2026-12-23T23:50:00'],
      ['757', 'PT10M_RAD-G', '2015-05-01T00:00:00', '2026-12-23T23:50:00'],
    ];
    const sites: SiteRow[] = [
      ['1443', 'Freiburg', '2006-11-23', '2026-12-31', '7.8343', '48.0232', '236.46'],
      ['757', 'Buchenbach', '1990-10-01', '2026-12-31', '7.9983', '47.9625', '445'],
      ['7365', 'Bochum', '2009-01-01', '2026-12-31', '7.85', '48.10', '130'],
    ];
    dwd.answer(CLIMATE, ...times(8, climateAnswer({ series, sites })));
    dwd.answer(CATALOGUE, () => catalogueAnswer());
    dwd.answer(STATION_LIST, ...times(2, () => stationListAnswer(PAIRS)));
    dwd.answer(REPORT_FOLDER, () => reportsAnswer());
    dwd.answer(dailySolarStationListFile(), () =>
      dailySolarStationListAnswer([
        ['01443', '19730101', '20150131', 'Freiburg', 'Baden-Württemberg'],
        ['07365', '20090101', '20261130', 'Bochum', 'Baden-Württemberg'],
      ]),
    );
    for (const group of ['FX', 'TF'] as const) {
      dwd.answer(stationDescriptionFile(group), () =>
        stationDescriptionAnswer([
          ['01443', '19900701', '20261223', 'Freiburg', 'Baden-Württemberg', 'Frei'],
        ]),
      );
      dwd.answer(pastFolder(group), () =>
        pastListing(group, [pastFileName(group, '01443', '19900701')]),
      );
      dwd.answer(recentFolder(group), () => recentListing(group, [recentFileName(group, '01443')]));
    }

    // All three stations are deduplicated and active (including monthly-lagged daily-solar-only Bochum cdc:7365).
    const found = await run(tool, {
      active_only: true,
      element: 'global_radiation',
      interval: 'day',
      state: 'BW',
    });
    expect(found.isError, found.text).toBeFalsy();
    expect(found.data.stations.map(({ id }: { id: string }) => id)).toEqual([
      'cdc:7365',
      'cdc:757',
      'cdc:1443',
    ]);
    expect(found.data.stations.find(({ id }: { id: string }) => id === 'cdc:1443')).toMatchObject({
      active: true,
      coverage: [
        { element: 'global_radiation', first: '1973-01-01', interval: 'day', last: '2026-12-23' },
      ],
    });
    // reportingDays must never leak into tool output.
    const bochum = found.data.stations.find(({ id }: { id: string }) => id === 'cdc:7365');
    expect(bochum.active).toBe(true);
    expect(bochum.coverage).toEqual([
      { element: 'global_radiation', first: '2009-01-01', interval: 'day', last: '2026-11-30' },
    ]);
    expectSameInText(found);

    // Bare station_id (default interval: day) includes daily global_radiation cleanly.
    const bare = await run(tool, { station_id: 'cdc:1443' });
    expect(bare.isError, bare.text).toBeFalsy();
    expect(bare.data.stations[0].measures).toEqual(['temperature', 'global_radiation']);
    expect(bare.data.stations[0].coverage).toContainEqual({
      element: 'global_radiation',
      first: '1973-01-01',
      interval: 'day',
      last: '2026-12-23',
    });
    expectSameInText(bare);

    // include: ['inventory'] includes both 10min and day global_radiation in element-table order.
    const withInv = await run(tool, { include: ['inventory'], station_id: 'cdc:1443' });
    expect(withInv.isError, withInv.text).toBeFalsy();
    expect(
      withInv.data.stations[0].inventory.map(
        ({ element, interval }: Record<string, string>) => `${element} ${interval}`,
      ),
    ).toEqual([
      'temperature day',
      'global_radiation 10min',
      'global_radiation day',
      'wind_gust_max hour',
      'vapor_pressure hour',
    ]);
    expectSameInText(withInv);
  });

  it('reports daily global_radiation unavailability cleanly on bare station_id when daily solar list fails', async () => {
    const tool = await startTool();
    dwd.answer(CLIMATE, ...times(8, climateAnswer()));
    dwd.answer(CATALOGUE, () => catalogueAnswer());
    dwd.answer(STATION_LIST, ...times(2, () => stationListAnswer(PAIRS)));
    dwd.answer(REPORT_FOLDER, () => reportsAnswer());
    dwd.answer(dailySolarStationListFile(), htmlPage(504));
    const result = await run(tool, { station_id: 'cdc:1443' });
    expect(result.isError, result.text).toBeFalsy();
    expect(result.data.notice).toBe(
      "Daily coverage is incomplete because DWD's files could not be checked for global_radiation.",
    );
    expectSameInText(result);
  });

  it.each([
    { include: ['inventory'], state: 'BW' },
    { interval: 'hour', station_id: 'cdc:1443' },
    { active_only: true, interval: 'hour', station_id: 'cdc:10803' },
    { interval: 'hour', station_id: 'cdc:10803' },
    { element: 'wind_gust_max', interval: 'hour', station_id: 'cdc:1443' },
  ])('reports one unavailable hourly archive for %j', async (input) => {
    const tool = await startTool();
    dwd.answer(stationDescriptionFile('FX'), htmlPage(504));
    serve();
    const result = await run(tool, input);
    const { data } = result;
    if ('element' in input) {
      expect(data.error.data.reason).toBe('upstream_unavailable');
      expect(result.text).toContain('upstream_unavailable');
      return;
    }
    expect(data.notice.split('wind_gust_max')).toHaveLength(2);
    expect(data.notice).not.toContain('vapor_pressure');
    expect(data.notice).not.toContain('no values');
    if ('active_only' in input) {
      expect(data.totalCount).toBe(0);
      expect(data.notice).toContain('could be confirmed');
    } else if ('state' in input) {
      expect(data.stations).toHaveLength(4);
    } else if (input.station_id === 'cdc:1443') {
      expect(data.stations[0].measures).toEqual(['vapor_pressure']);
    } else {
      expect(data.stations[0].coverage).toEqual([]);
    }
    expectSameInText(result);
  });

  it('still returns WFS inventory when opendata.dwd.de archive listings fail', async () => {
    const tool = await startTool();
    dwd.answer(CLIMATE, ...times(8, climateAnswer()));
    dwd.answer(CATALOGUE, () => catalogueAnswer());
    dwd.answer(STATION_LIST, ...times(2, () => stationListAnswer(PAIRS)));
    dwd.answer(REPORT_FOLDER, () => reportsAnswer());
    dwd.answer(dailySolarStationListFile(), htmlPage(504));
    for (const group of ['FX', 'TF'] as const) {
      dwd.answer(stationDescriptionFile(group), htmlPage(504));
      dwd.answer(pastFolder(group), htmlPage(504));
      dwd.answer(recentFolder(group), htmlPage(504));
    }
    const { data, isError } = await run(tool, { include: ['inventory'], station_id: 'cdc:1443' });
    expect(isError).toBeFalsy();
    expect(data.notice).toContain('global_radiation, wind_gust_max and vapor_pressure');
    expect(
      data.stations[0].inventory.map(
        ({ element, interval }: Record<string, string>) => `${element} ${interval}`,
      ),
    ).toEqual(['temperature day', 'precipitation day']);
  });
});

describe('the dates of a record', () => {
  const inBaden = async (input: Input) =>
    idsOf(await find({ element: 'temperature', state: 'BW', ...input }));

  it('begin on or before data_before', async () => {
    // Feldberg begins on 1945-01-01, Herdern on 1947-01-01, Buchenbach on 1990-10-01.
    expect(await inBaden({ data_before: '1945-01-01' })).toEqual(['cdc:1346', 'cdc:1443']);
    expect(await inBaden({ data_before: '1944-12-31' })).toEqual(['cdc:1443']);
  });

  it('end on or after data_after', async () => {
    // Herdern ends on 1985-06-30.
    expect(await inBaden({ data_after: '1985-06-30' })).toContain('cdc:1447');
    expect(await inBaden({ data_after: '1985-07-01' })).toEqual([
      'cdc:757',
      'cdc:1346',
      'cdc:1443',
    ]);
  });

  it('are met by any day of a month or year sent', async () => {
    expect(await inBaden({ data_before: '1990' })).toContain('cdc:757');
    expect(await inBaden({ data_before: '1989' })).not.toContain('cdc:757');
    expect(await inBaden({ data_before: '1990-10' })).toContain('cdc:757');
    expect(await inBaden({ data_before: '1990-09' })).not.toContain('cdc:757');
    expect(await inBaden({ data_after: '1985-06' })).toContain('cdc:1447');
    expect(await inBaden({ data_after: '1985-07' })).not.toContain('cdc:1447');
    expect(await inBaden({ data_after: '1985' })).toContain('cdc:1447');
    expect(await inBaden({ data_after: '1986' })).not.toContain('cdc:1447');
  });

  it('count together, also with who still reports', async () => {
    const both = { data_after: '1980', data_before: '1950' };
    expect(await inBaden(both)).toEqual(['cdc:1346', 'cdc:1443', 'cdc:1447']);
    expect(await inBaden({ ...both, active_only: true })).toEqual(['cdc:1346', 'cdc:1443']);
  });
});

describe('a name with its state behind a comma', () => {
  it.each([
    'Buchenbach, Baden-Württemberg',
    'Buchenbach, BW',
    'Buchenbach , Baden-Wuerttemberg',
    'Buchenbach, Baden-Württemberg, Germany',
    'Buchenbach, Deutschland',
  ])('is found: %s', async (query) => {
    expect(idsOf(await find({ query }))).toEqual(['cdc:757']);
  });

  it('is searched in that state only', async () => {
    const { data } = await find({ query: 'Buchenbach, Hessen' });
    expect(data.notice).toBe(
      'No station matches. One without the state filter is Buchenbach (cdc:757, Baden-Württemberg).',
    );
  });

  it('may not go with another state', async () => {
    expect(await errorOf({ query: 'Buchenbach, Bayern', state: 'Hessen' })).toMatchObject({
      message: 'The state in query is Bayern, but state is Hessen.',
      reason: 'location_conflict',
    });
  });
});

describe('when no station matches', () => {
  const noticeOf = async (input: Input) => {
    const result = await find(input);
    expect(result.data).toMatchObject({ stations: [], totalCount: 0 });
    return result.data.notice;
  };
  const near = { place: 'Freiburg im Breisgau' };

  it('names the nearest one beyond the radius', async () => {
    const result = await find({ place: 'Kiel' });
    expect(result.data).toMatchObject({
      notice:
        'No station matches. The nearest one without the radius_km filter is Helgoland (cdc:2115), 146.8 km away.',
      stations: [],
      totalCount: 0,
    });
    expectSameInText(result);
  });

  it('names the one that a date rules out', async () => {
    expect(await noticeOf({ ...near, data_before: '1800' })).toBe(
      'No station matches. The nearest one without the data_before filter is Freiburg im Breisgau-Herdern (cdc:1447), 2.1 km away.',
    );
    expect(await noticeOf({ ...near, data_after: '2027' })).toBe(
      'No station matches. The nearest one without the data_after filter is Freiburg im Breisgau-Herdern (cdc:1447), 2.1 km away.',
    );
    expect(await noticeOf({ data_after: '1986', data_before: '1800', query: 'Freiburg' })).toBe(
      'No station matches. One without the data_before filter is Freiburg (cdc:1443).',
    );
  });

  it('names one that no longer reports', async () => {
    expect(await noticeOf({ active_only: true, query: 'Herdern' })).toBe(
      'No station matches. One without the active_only filter is Freiburg im Breisgau-Herdern (cdc:1447).',
    );
  });

  it('names one that measures something else', async () => {
    expect(await noticeOf({ element: 'wind_speed', query: 'Buchenbach' })).toBe(
      'No station matches. One without the element filter is Buchenbach (cdc:757).',
    );
  });

  it('names the filters that have to go together', async () => {
    expect(await noticeOf({ data_after: '2027', data_before: '1800', query: 'Buchenbach' })).toBe(
      'No station matches. One without the data_before and data_after filters is Buchenbach (cdc:757).',
    );
  });

  it('names one that measures neither temperature nor rain', async () => {
    expect(await noticeOf({ query: 'Winterbach' })).toBe(
      'No station matches. Winterbach/Remstal (cdc:10510) meets the other filters, but has no values of temperature or precipitation for the interval day.',
    );
  });

  it('names the element that the one asked for never measured', async () => {
    expect(await noticeOf({ element: 'snow_depth', station_id: 'cdc:10510' })).toBe(
      'No station matches. Winterbach/Remstal (cdc:10510) meets the other filters, but has no values of snow_depth for the interval day.',
    );
  });

  it('names one in another state, and which', async () => {
    const elsewhere = 'No station matches. One without the state filter is';
    expect(await noticeOf({ query: 'Buchenbach', state: 'Hessen' })).toBe(
      `${elsewhere} Buchenbach (cdc:757, Baden-Württemberg).`,
    );
    expect(await noticeOf({ state: 'Bayern', station_id: 'cdc:1443' })).toBe(
      `${elsewhere} Freiburg (cdc:1443, Baden-Württemberg).`,
    );
    expect(await noticeOf({ place: 'Hessen', query: 'Buchenbach' })).toBe(
      'No station matches. One without the place filter is Buchenbach (cdc:757, Baden-Württemberg).',
    );
  });

  it('names one farther away than any radius reaches as one without the place', async () => {
    expect(await noticeOf({ place: 'Kiel', query: 'Buchenbach' })).toMatch(
      /^No station matches\. The nearest one without the place filter is Buchenbach \(cdc:757\), 7\d\d(\.\d)? km away\.$/,
    );
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['708311002,Freiburg-Ost mit Schwarzwald'] }));
    expect(await noticeOf({ latitude: 47.995, longitude: 7.85, query: 'Helgoland' })).toContain(
      'without the latitude and longitude filter is Helgoland (cdc:2115), ',
    );
    expect(await noticeOf({ place: 'Kiel', query: 'Buchenbach', radius_km: 300 })).toContain(
      'without the place filter is Buchenbach (cdc:757), ',
    );
  });

  it('says when no station has the name, whatever else was sent', async () => {
    const unknown = 'No station matches. No station has all the words of query in its name.';
    expect(await noticeOf({ query: 'Atlantis' })).toBe(unknown);
    expect(await noticeOf({ ...near, active_only: true, query: 'Atlantis', state: 'BW' })).toBe(
      unknown,
    );
    expect(await noticeOf({ query: 'Hamburg', station_id: 'cdc:1443' })).toBe(
      'No station matches. The station Freiburg (cdc:1443) does not have all the words of query in its name.',
    );
  });
});

describe('a page', () => {
  const BADEN = ['cdc:757', 'cdc:1346', 'cdc:1443', 'cdc:1447'];

  it('says where the next one begins, until the last', async () => {
    const first = await find({ limit: 3, state: 'BW' });
    expect(idsOf(first)).toEqual(BADEN.slice(0, 3));
    expect(first.data).toMatchObject({
      cap: 3,
      next_offset: 3,
      shown: 3,
      totalCount: 4,
      truncated: true,
    });
    expectSameInText(first);
    const last = await find({ limit: 3, offset: 3, state: 'BW' });
    expect(idsOf(last)).toEqual(BADEN.slice(3));
    expect(last.data.totalCount).toBe(4);
    for (const field of ['next_offset', 'truncated', 'shown', 'cap', 'notice']) {
      expect(last.data).not.toHaveProperty(field);
    }
  });

  it('that ends with the last station has no next one', async () => {
    expect((await find({ limit: 4, state: 'BW' })).data).not.toHaveProperty('next_offset');
  });

  it('past the end is empty and says how many there are', async () => {
    const result = await find({ offset: 4, state: 'BW' });
    expect(result.data).toMatchObject({
      notice: 'offset 4 is past the end: 4 stations match.',
      stations: [],
      totalCount: 4,
    });
    expect(result.data).not.toHaveProperty('next_offset');
    expectSameInText(result);
  });
});

describe('the cap of 200 stations', () => {
  const codes = Array.from({ length: 205 }, (_, index) => String(20_001 + index));
  const MANY: Lists = {
    series: [
      ...codes.map(
        (code): SeriesRow => [code, 'P1D_T2M', '1950-01-01T00:00:00', '2026-12-23T00:00:00'],
      ),
      ['20001', 'P1D_RR', '1950-01-01T00:00:00', '2026-12-23T00:00:00'],
    ],
    sites: codes.map(
      (code): SiteRow => [
        code,
        'Freiburg',
        '1950-01-01',
        '2026-12-31',
        '7.8343',
        '48.0232',
        '236.46',
      ],
    ),
  };

  it('is served in full, and a larger limit at it', async () => {
    const tool = await startTool();
    serve(MANY);
    const atCap = await run(tool, { limit: 200, state: 'BW' });
    expect(atCap.data.stations).toHaveLength(200);
    expect(atCap.data).toMatchObject({ cap: 200, next_offset: 200, shown: 200, totalCount: 205 });
    expect(atCap.data).not.toHaveProperty('notice');
    const above = await run(tool, { limit: 201, state: 'BW' });
    expect(above.data.stations).toHaveLength(200);
    expect(above.data).toMatchObject({
      cap: 200,
      next_offset: 200,
      notice: "limit 201 is above this tool's maximum of 200; 200 were returned.",
    });
    const rest = await run(tool, { limit: 5000, offset: 200, state: 'BW' });
    expect(rest.data.stations).toHaveLength(5);
    expect(rest.data.notice).toBe(
      "limit 5000 is above this tool's maximum of 200; 5 were returned.",
    );
  });

  it.each(['true', 'false'])('pages details with clamping %s', async (clamp) => {
    const tool = await startTool({ DWD_CLAMP_LIMITS: clamp });
    serve(MANY);
    const plain = await run(tool, { state: 'BW' });
    expect(plain.data).toMatchObject({ cap: 10, shown: 10, next_offset: 10 });
    for (const offset of [0, 5, 200, 205]) {
      const result = await run(tool, { include: ['history'], state: 'BW', offset });
      expect(result.data.totalCount).toBe(205);
      expect(result.data.notice).toContain('5');
      expect(result.data.stations).toHaveLength(offset === 205 ? 0 : 5);
      if (offset < 200) {
        expect(result.data).toMatchObject({
          cap: 5,
          shown: 5,
          truncated: true,
          next_offset: offset + 5,
        });
      } else {
        for (const key of ['cap', 'shown', 'truncated', 'next_offset'])
          expect(result.data).not.toHaveProperty(key);
      }
      expectSameInText(result);
    }
  });

  it.each(['true', 'false'])('pages details with explicit 10 and clamping %s', async (clamp) => {
    const tool = await startTool({ DWD_CLAMP_LIMITS: clamp });
    serve(MANY);
    const explicit = await run(tool, { include: ['inventory', 'history'], limit: 10, state: 'BW' });
    if (clamp === 'false') {
      expect(explicit.data.error.data).toMatchObject({
        reason: 'limit_too_large',
        maximum: 5,
        requested: 10,
      });
    } else {
      expect(explicit.data).toMatchObject({ cap: 5, shown: 5, next_offset: 5 });
      expect(explicit.data.notice).toContain('limit 10');
      expectSameInText(explicit);
    }
  });

  it.each([
    { state: 'BW' },
    { station_id: 'cdc:1443' },
    { state: 'BW', include: ['inventory', 'history'] },
  ])('refuses a limit above 200 before looking up %o in strict mode', async (input) => {
    const tool = await startTool({ DWD_CLAMP_LIMITS: 'false' });
    serve();
    const { data, isError, text } = await run(tool, { limit: 201, ...input });
    expect(isError).toBe(true);
    expect(text).toContain('limit_too_large');
    expect(dwd.sent).toHaveLength(0);
    expect(data.error.data).toMatchObject({
      maximum: 200,
      reason: 'limit_too_large',
      requested: 201,
    });
  });
});

describe('what include adds', () => {
  it('accepts repeated details in any spelling beyond the number of choices', async () => {
    const result = await find({
      include: ['history', ' HISTORY ', 'history'],
      station_id: 'cdc:4104',
    });
    expect(result.data.stations[0].history).toHaveLength(18);
    expectSameInText(result);
  });

  it('is served for several stations up to a limit of 5', async () => {
    const { data } = await find({ include: ['history'], limit: 5, state: 'BW' });
    expect(data.stations.map(({ history }: { history: unknown[] }) => history.length)).toEqual([
      1, 1, 8, 1,
    ]);
    const clamped = await find({ include: ['history'], limit: 6, state: 'BW' });
    expect(clamped.data.stations).toEqual(data.stations);
    expect(clamped.data.notice).toContain('maximum of 5');
    expectSameInText(clamped);
  });

  it('is served for one station whatever the limit', async () => {
    const { data } = await find({ include: ['history'], limit: 200, query: 'Regensburg' });
    expect(data.stations[0].history).toHaveLength(18);
  });

  it('is asked for the stations of the page alone, in one request each', async () => {
    await find({ include: ['inventory', 'history'], limit: 2, offset: 1, state: 'BW' });
    const ofStations = dwd.sent
      .map(({ url }) => url.searchParams.get('CQL_FILTER') ?? '')
      .filter((filter) => filter.includes('OBSERVING_FACILITY_CODE'));
    expect(ofStations.sort()).toEqual([
      "((LANGUAGE='de') AND (OBSERVING_FACILITY_TYPE='STATION')) AND (OBSERVING_FACILITY_CODE IN ('1346','1443'))",
      "(LANGUAGE='en') AND (OBSERVING_FACILITY_CODE IN ('1346','1443'))",
    ]);
  });

  it('is every site of a station, oldest first, with what DWD says of it', async () => {
    const result = await find({ include: ['history'], station_id: 'cdc:4104' });
    const { history } = result.data.stations[0];
    expect(history).toHaveLength(18);
    expect(history[0]).toEqual({
      elevation_m: 343,
      from: '1771-05-03',
      latitude: 49.0158,
      longitude: 12.093,
      site_description: 'Gelände der Reichsabtei St. Emmeran, ehemalig südlicher Ortsrand',
      to: '1773-12-31',
    });
    // DWD gives no text for this one in the rows used here.
    expect(history[2]).toEqual({
      elevation_m: 341,
      from: '1812-11-27',
      latitude: 49.0151,
      longitude: 12.0969,
      to: '1895-12-31',
    });
    expect(history[17]).toMatchObject({ from: '2006-12-20', to: '2026-12-31' });
    expect(history.map(({ from }: { from: string }) => from)).toEqual(
      history.map(({ from }: { from: string }) => from).toSorted(),
    );
    expectSameInText(result);
  });

  it('is every series of a station in every interval, with its meaning', async () => {
    const result = await find({
      element: 'temperature',
      include: ['inventory'],
      station_id: 'cdc:757',
    });
    const { coverage, inventory } = result.data.stations[0];
    expect(coverage).toHaveLength(1);
    expect(
      inventory.map(({ element, interval }: Record<string, string>) => `${element} ${interval}`),
    ).toEqual([
      'temperature day',
      'temperature month',
      'temperature year',
      'precipitation hour',
      'precipitation day',
      'snow_depth day',
      'sunshine day',
    ]);
    expect(inventory[0].meaning).toBe('mean air temperature of the day, 2 m above ground');
    expectSameInText(result);
  });
});

describe('a list that cannot be read', () => {
  const FREIBURG = { station_id: 'cdc:1443' };

  async function findWith(lists: Lists, input: Input = FREIBURG) {
    const tool = await startTool();
    serve(lists);
    return await run(tool, input);
  }

  it('leaves out the state', async () => {
    const result = await findWith({ down: ['outlines'] });
    expect(result.data.stations[0]).not.toHaveProperty('state');
    expect(result.data.stations[0]).toMatchObject({ has_current_report: true, has_forecast: true });
    expect(result.data.notice).toBe(
      "state is missing, because DWD's state boundaries could not be read.",
    );
    expect(result.data.attribution).toEqual([DATA_CREDIT]);
    expectSameInText(result);
  });

  it('fails the call when the state is a filter', async () => {
    const { data } = await findWith({ down: ['outlines'] }, { state: 'BW' });
    expect(data.error.data.reason).toBe('upstream_unavailable');
  });

  it.each([
    ['catalogue', { catalogue: htmlPage(504) }],
    ['synoptic list', { pairs: () => htmlPage(504) }],
  ] as const)('leaves out forecast and report without the %s', async (_, lists) => {
    const result = await findWith(lists);
    const [station] = result.data.stations;
    for (const field of ['forecast_id', 'has_forecast', 'has_current_report']) {
      expect(station).not.toHaveProperty(field);
    }
    expect(station.state).toBe('Baden-Württemberg');
    expect(result.data.notice).toBe(
      "forecast_id, has_forecast and has_current_report are missing, because DWD's lists of forecast points could not be read.",
    );
    expectSameInText(result);
  });

  it('leaves out the current report alone without the folder of reports', async () => {
    const result = await findWith({ reports: htmlPage(504) });
    const [station] = result.data.stations;
    expect(station).not.toHaveProperty('has_current_report');
    expect(station).toMatchObject({ forecast_id: 'mosmix:10803', has_forecast: true });
    expect(result.data.notice).toBe(
      "has_current_report is missing, because DWD's list of reporting stations could not be read.",
    );
    expectSameInText(result);
  });

  it('leaves out what include asked for', async () => {
    const input: Input = {
      element: 'temperature',
      include: ['inventory', 'history'],
      station_id: 'cdc:1443',
    };
    const result = await findWith({ down: ['own_series', 'site_texts'] }, input);
    const [station] = result.data.stations;
    expect(station).not.toHaveProperty('inventory');
    expect(station.history).toHaveLength(8);
    expect(station.history[7]).not.toHaveProperty('site_description');
    expect(result.data.notice).toBe(
      'inventory is missing, because DWD could not be read. site_description is missing, because DWD could not be read.',
    );
    expectSameInText(result);
  });

  it.each([
    ['locations', ['sites'], { state: 'BW' }],
    ['inventory', ['series'], { state: 'BW' }],
    ['series of the station', ['own_series'], FREIBURG],
  ] as const)('fails the call without the %s', async (_, down, input) => {
    const { data, isError } = await findWith({ down }, input);
    expect(isError).toBe(true);
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('fails the call with a changed layout as well', async () => {
    const { data } = await findWith(
      { series: [['757', 'P1D_T2M', 'soon', 'never']] },
      { state: 'BW' },
    );
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed' },
    });
  });
});

describe('a list that does not come', () => {
  const serveWithout = (list: ClimateList) => {
    dwd.answer(CLIMATE, ...times(6, except(list, never)));
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    dwd.answer(REPORT_FOLDER, reportsAnswer());
    dwd.answer(dailySolarStationListFile(), () =>
      dailySolarStationListAnswer([['03987', '19451231', '20261130', 'Potsdam', 'Brandenburg']]),
    );
  };
  const isAsked = (list: ClimateList) =>
    vi.waitFor(() => expect(dwd.sent.map(({ url }) => listAsked(url))).toContain(list));

  it('is waited for 30 s, then left out', async () => {
    const tool = await startTool();
    serveWithout('outlines');
    const call = track(run(tool, { station_id: 'cdc:1443' }));
    await isAsked('outlines');
    await pass(29_000);
    expect(call.status).toBe('pending');
    await pass(1_100);
    await vi.waitFor(() => expect(call.status).toBe('resolved'));
    expect(call.value?.data.notice).toBe(
      "state is missing, because DWD's state boundaries could not be read.",
    );
  });

  it('ends the call in a timeout when it is needed', async () => {
    const tool = await startTool();
    serveWithout('series');
    const call = track(run(tool, { query: 'Freiburg' }));
    await isAsked('series');
    await pass(30_100);
    await vi.waitFor(() => expect(call.status).toBe('resolved'));
    expect(call.value?.data.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'upstream_timeout' },
    });
  });

  it('ends the call as busy when too many requests wait for the same server', async () => {
    const tool = await startTool();
    const [{ getInventory }, { CLIMATE_INTERVALS, ELEMENT_NAMES, getClimateElement }] =
      await Promise.all([
        import('@/services/stations/inventory.js'),
        import('@/services/climate/elements.js'),
      ]);
    dwd.answer(CLIMATE, never, never);
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    dwd.answer(REPORT_FOLDER, reportsAnswer());
    // Two requests run and thirty wait on cdc.dwd.de.
    const series = ELEMENT_NAMES.flatMap((element) =>
      CLIMATE_INTERVALS.filter(
        (interval) => getClimateElement(element).layers[interval]?.property,
      ).map((interval) => ({ element, interval })),
    ).slice(0, 32);
    expect(series).toHaveLength(32);
    const waiting = series.map(({ element, interval }) =>
      track(getInventory(element, interval, startCall().deadline)),
    );
    await pass(0);
    expect(waiting.every(({ status }) => status === 'pending')).toBe(true);
    const { data } = await run(tool, { query: 'Freiburg' });
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      data: {
        reason: 'server_busy',
        recovery: {
          hint: 'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
        },
        retryAfter: expect.any(Number),
        retryable: true,
      },
    });
  });

  it('is given up when the caller cancels, which is no missing list', async () => {
    // Every other list is read before, so only the outlines can end the call.
    const input = { element: 'temperature', station_id: 'cdc:1443' } as const;
    const tool = await startTool();
    serve({ down: ['outlines'] });
    expect((await run(tool, input)).isError).toBeFalsy();
    const before = dwd.sent.length;

    const controller = new AbortController();
    const context = createMockContext({ errors: tool.errors, signal: controller.signal });
    dwd.answer(CLIMATE, never);
    const call = track(Promise.resolve(tool.handler(tool.input.parse(input), context)));
    await vi.waitFor(() => expect(dwd.sent).toHaveLength(before + 1));
    controller.abort();
    await vi.waitFor(() => expect(call.status).not.toBe('pending'));
    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(dwd.sent[before]?.request.signal.aborted).toBe(true);
  });
});

describe('a call that cannot be answered', () => {
  it.each<[string, Input]>([
    ['nothing', {}],
    ['blank texts', { place: ' ', query: '', state: '' }],
    ['filters alone', { active_only: true, element: 'temperature', radius_km: 50 }],
  ])('says nothing about which stations: %s', async (_, input) => {
    expect(await errorOf(input)).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      details: {
        recovery: {
          hint: 'Repeat the call with a place, coordinates, a station name in query, a state, or a station_id.',
        },
      },
      reason: 'search_too_open',
    });
  });

  it.each<[string, Input, keyof typeof JsonRpcErrorCode]>([
    ['location_conflict', { latitude: 48, longitude: 8, place: 'Kiel' }, 'ValidationError'],
    ['location_conflict', { latitude: 48 }, 'ValidationError'],
    ['location_conflict', { longitude: 8 }, 'ValidationError'],
    ['place_ambiguous', { place: 'Neustadt' }, 'ValidationError'],
    ['place_not_found', { place: 'Atlantis' }, 'NotFound'],
    ['place_too_broad', { place: 'Landkreis Harz' }, 'ValidationError'],
    ['station_not_found', { station_id: 'cdc:99999' }, 'NotFound'],
    ['station_not_found', { station_id: 'Freiburg' }, 'NotFound'],
    ['station_id_ambiguous', { station_id: '10510' }, 'ValidationError'],
    ['state_not_found', { state: 'Tirol' }, 'NotFound'],
    [
      'element_not_in_interval',
      { element: 'snow_depth', interval: 'hour', state: 'BY' },
      'ValidationError',
    ],
    ['invalid_date', { data_before: '2025-02-29', state: 'BY' }, 'ValidationError'],
    ['invalid_date', { data_after: 'recently', state: 'BY' }, 'ValidationError'],
  ])('ends in %s for %j', async (reason, input, code) => {
    expect(await errorOf(input)).toMatchObject({ code: JsonRpcErrorCode[code], reason });
  });

  it.each([
    'soil_moisture',
    'soil_moisture_sand',
    'potential_evapotranspiration',
    'frost_depth',
  ] as const)(
    'refuses observations-only %s at every interval with element_not_in_interval and 0 upstream requests',
    async (element) => {
      const fresh = await startTool();
      for (const interval of ['day', 'hour'] as const) {
        const result = await run(fresh, { element, interval, state: 'BW' });
        expect(result.isError).toBe(true);
        expect(result.data.error).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          data: {
            available: [],
            element,
            interval,
            reason: 'element_not_in_interval',
            recovery: { hint: 'Use dwd_get_observations for one station.' },
          },
        });
      }
      expect(dwd.sent).toEqual([]);
    },
  );

  it('ends in outside_germany for a point abroad', async () => {
    dwd.answer(MAPS, cellsAnswer({}));
    expect(await errorOf({ latitude: 47.38, longitude: 8.54 })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'outside_germany',
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ['radius_km', { radius_km: 0.9 }],
    ['radius_km', { radius_km: 300.1 }],
    ['limit', { limit: 0 }],
    ['offset', { offset: -1 }],
    ['include', { include: ['photos'] }],
    ['element', { element: 'fog' }],
    ['query', { query: 'x'.repeat(201) }],
  ])('is refused for %s in %j', async (field, input) => {
    const { data } = await run(warm, { state: 'BY', ...input } as Input);
    expect(data.error).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      message: expect.stringContaining(field),
    });
  });
});
