/**
 * @fileoverview `dwd_compare_stations` through its whole contract, with DWD's servers as the only fake: which stations
 * are listed, the value of each at each time, how long a silent one was silent, and the text of a result read back
 * against its structured content. The rain is that of the flood on the Ahr in July 2021, as served in December 2026.
 * @module tests/tools/compare-stations.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StageRequest } from '@/services/canvas/staged-tables.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { cellsAnswer, MAPS } from '../helpers/fake-map.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  parametersOf,
  seededRandom,
  valuesAnswer,
} from '../helpers/measurement-server.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import {
  area,
  box,
  CATALOGUE,
  CLIMATE,
  type ClimateLists,
  catalogueAnswer,
  type DefinitionRow,
  listAsked,
  PAIRS,
  type SeriesRow,
  SITES,
  type SiteRow,
  STATE_AREAS,
  times,
} from '../helpers/station-server.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();
await keepPlaceIndex();

type CompareStations =
  typeof import('@/mcp-server/tools/definitions/compare-stations.tool.js')['compareStations'];
type Input = Parameters<typeof runToolContract<CompareStations>>[1];

/** Each test has the tool of a process that has just started. */
let tool: CompareStations;
beforeEach(async () => {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/compare-stations.tool.js')).compareStations;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

/** Gauges around Ahrbrück. Andernach is the only one more than 25 km away. */
const AHR_SITES: readonly SiteRow[] = [
  ['161', 'Andernach', '2011-07-12', '2026-12-31', '7.4202', '50.4237', '75.01'],
  ['105', 'Ahrbrück', '1962-04-30', '2009-12-31', '6.9944', '50.522', '205'],
  ['105', 'Ahrbrück', '2011-06-01', '2026-12-31', '6.9711', '50.4844', '195'],
  ['6327', 'Sinzig', '1988-11-08', '2026-12-31', '7.2554', '50.5539', '60'],
  ['14313', 'Kaltenborn-Hochacht', '1996-11-28', '2014-10-19', '6.9913', '50.394', '568'],
  ['14313', 'Kaltenborn-Hochacht', '2014-10-20', '2026-12-31', '6.9918', '50.3941', '568'],
  ['3490', 'Neuenahr, Bad-Ahrweiler', '2004-09-01', '2026-12-31', '7.0853', '50.5346', '111'],
  ['4219', 'Rodder', '1996-04-01', '2026-12-31', '6.8568', '50.3965', '512'],
  ['15827', 'Adenau (Kempenich)', '2012-03-08', '2022-11-01', '7.0938', '50.4367', '594'],
];
const AHR_SERIES: readonly SeriesRow[] = [
  ['105', 'P1D_RR', '1941-01-01T00:00:00', '2026-12-22T00:00:00'],
  ['161', 'P1D_RR', '1897-05-08T00:00:00', '2026-12-23T00:00:00'],
  ['3490', 'P1D_RR', '1931-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['4219', 'P1D_RR', '1969-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['6327', 'P1D_RR', '2009-09-01T00:00:00', '2026-12-23T00:00:00'],
  ['14313', 'P1D_RR', '1961-01-01T00:00:00', '2026-12-18T00:00:00'],
  ['15827', 'P1D_RR', '2021-01-01T00:00:00', '2022-10-16T00:00:00'],
];
const GERMANY_WITH_AHR = {
  ...STATE_AREAS,
  NW: area(box(50.66, 5.9, 51.5, 9)),
  RP: area(box(49.9, 6.1, 50.65, 8.4)),
};

const REPORTS =
  'Niederschlagsdaten aus Niederschlagsroutine nach 01.04.2001 Terminwert und Tagessummen generiert aus SYNOP-Meldung des 06 UTC Termins';
const GAUGES =
  'Niederschlagsdaten aus Niederschlagsroutine des DWD mit Nst(k)  und ANKONDA-Stationen (1 Termin 06 UTC und Tagessummen)';
const OLD_ROUTINE =
  'Niederschlagsdaten aus Niederschlagsroutine des DWD oder Vorgängerdienste bis Einrichtung Nst(A) oder Nst(k) (1 Termin ca 7 MOZ und Tagessummen)';
const FROM_SIX = '06:00 - 06 FT. UTC (05:51-05:50 FT.UTC)';
const LEGAL_TIME = 'NBL:07:00-07:00 FT. GZ (bis 1990)  sonst 07:30 - 07:30 FT. GZ';
const AHR_DEFINITIONS: readonly DefinitionRow[] = [
  ['105', 'P1D_RR', '2005-01-01', '2026-12-18', GAUGES, '05:51 - 05:50 FT. UTC'],
  ['14313', 'P1D_RR', '2005-01-01', '2026-12-18', GAUGES, '05:51 - 05:50 FT. UTC'],
  ['3490', 'P1D_RR', '2004-09-01', '2026-12-22', REPORTS, FROM_SIX],
  ['4219', 'P1D_RR', '2004-10-01', '2026-12-22', REPORTS, FROM_SIX],
  ['6327', 'P1D_RR', '2009-09-01', '2026-12-22', REPORTS, FROM_SIX],
  ['15827', 'P1D_RR', '2021-01-01', '2022-10-16', REPORTS, FROM_SIX],
];

/** One value for each time, `undefined` where DWD has no row, or the same value for all. */
const rowsOf = (
  code: string,
  stamps: readonly string[],
  values: number | readonly (number | undefined)[],
): MeasuredRow[] =>
  stamps.flatMap((stamp, index) => {
    const value = typeof values === 'number' ? values : values[index];
    return value === undefined ? [] : [{ code, stamp, value }];
  });
/** Days in a row, each `YYYY-MM-DD`. */
const daysFrom = (first: string, count: number): string[] =>
  Array.from({ length: count }, (_, day) =>
    new Date(Date.parse(first) + day * 86_400_000).toISOString().slice(0, 10),
  );

const FLOOD_DAYS = daysFrom('2021-07-12', 6);
const _ = undefined;
/** The days of the flood, the day before it, and the day on which each gauge that had failed was back. */
const AHR_VALUES: readonly MeasuredRow[] = [
  ...rowsOf('105', FLOOD_DAYS, [9.6, 13.9, _, _, _, _]),
  ...rowsOf('3490', FLOOD_DAYS, [8.2, 16.1, 66.2, _, _, _]),
  ...rowsOf('6327', FLOOD_DAYS, [7.1, 11.8, _, _, _, _]),
  ...rowsOf('4219', FLOOD_DAYS, [13, 11.5, _, 1.1, 0.8, 0]),
  ...rowsOf('14313', FLOOD_DAYS, [9.4, 8.7, 82.1, 4, 0.1, 0]),
  ...rowsOf('15827', FLOOD_DAYS, [6.6, 9.1, 82.4, 4.3, 0.7, 0]),
  ...rowsOf('161', FLOOD_DAYS, [2.9, 4.4, 26.1, 0, 0, 0]),
  ...rowsOf('105', ['2021-07-11', '2021-11-30', '2021-12-01'], [0.2, 7.8, 5.1]),
  ...rowsOf('3490', ['2021-07-11', '2021-11-11', '2021-11-12'], [0, 0, 0]),
  ...rowsOf('6327', ['2021-07-11', '2022-03-21', '2022-03-22'], [0.2, 0, 0]),
].map((row) => ({ ...row, flag: row.stamp === '2021-07-14' ? 3 : 1, level: 9 }));

interface World extends ClimateLists {
  /** Answers that take the place of the usual ones, in turn, by what {@link askedFor} says. `undefined` is a usual one. */
  readonly instead?: Readonly<Record<string, readonly (Answer | undefined)[]>>;
  readonly values?: Measurements;
}

/** What a request to the climate server reads: a list, or a layer such as `P1D_RR`. */
async function askedFor(request: Request): Promise<string> {
  const parameters = await parametersOf(request);
  const layer = (parameters.get('typeNames') ?? '').replace('CDC:OBS_DEU_', '');
  return listAsked(new URL(`https://${CLIMATE}?${parameters}`)) ?? layer;
}
/** What was asked of the climate server so far. */
const asked = async (): Promise<string[]> =>
  (await Promise.all(dwd.sent.map(({ request }) => askedFor(request)))).toSorted();

const usual = ({ values = { P1D_RR: AHR_VALUES }, ...lists }: World = {}) =>
  measurementAnswer(values, {
    definitions: AHR_DEFINITIONS,
    outlines: GERMANY_WITH_AHR,
    random: seededRandom(16),
    series: AHR_SERIES,
    sites: AHR_SITES,
    ...lists,
  });

function serve({ instead = {}, ...world }: World = {}, count = 40): void {
  const left = new Map(Object.entries(instead).map(([what, answers]) => [what, [...answers]]));
  const answer = usual(world);
  dwd.answer(
    CLIMATE,
    ...times(count, async (request) => {
      const own = left.get(await askedFor(request))?.shift() ?? answer;
      return typeof own === 'function' ? own(request) : own;
    }),
  );
}
const down: Answer = () => htmlPage(504);

/** What the tests read of a result. */
interface Result {
  readonly attribution: string[];
  readonly cap?: number;
  readonly day_definitions: { from: string; station_ids: string[]; text: string; to: string }[];
  readonly interval: string;
  readonly next_offset?: number;
  readonly notice?: string;
  readonly shown?: number;
  readonly stations: {
    distance_km?: number;
    elevation_m: number;
    gaps: { from?: string; missing: number; open: boolean; to?: string }[];
    id: string;
    latitude: number;
    longitude: number;
    missing: number;
    name: string;
    quality: { flag?: number; level?: number; time: string }[];
    state?: string;
    total?: number;
    values: (number | null)[];
  }[];
  readonly stations_outside_record: number;
  readonly stations_total: number;
  readonly stations_with_missing: number;
  readonly table?: { name: string };
  readonly times: string[];
  readonly totalCount?: number;
  readonly truncated?: boolean;
}

async function call(input: Input, signal?: AbortSignal) {
  const { content, isError, structuredContent } = await runToolContract(tool, input, {
    ...(signal && { context: { signal } }),
  });
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: structuredContent as unknown, isError, text, trailer };
}

/** An answer. An error fails the test. */
async function get(input: Input) {
  const result = await call(input);
  expect(result.isError, result.text).toBeFalsy();
  return { ...result, data: result.data as Result };
}
const read = async (input: Input): Promise<Result> => (await get(input)).data;
const idsOf = ({ stations }: Result): string[] => stations.map(({ id }) => id);

const FLOOD = { element: 'precipitation', end: '2021-07-17', start: '2021-07-12' } as const;
const AROUND = { ...FLOOD, place: 'Ahrbrück', radius_km: 25 } as const;

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const RAIN_DAY =
  'A rain day dated the 12th runs from 06:00 UTC on the 12th to 06:00 UTC on the 13th.';
const missingAt = (count: number, all: number) =>
  `${count} of ${all} stations have missing values in this period; missing is not zero.`;

describe('the rain of the flood on the Ahr', () => {
  const site = (latitude: number, longitude: number, elevation_m: number, distance_km: number) => ({
    distance_km,
    elevation_m,
    latitude,
    longitude,
    quality: [],
    state: 'Rheinland-Pfalz',
  });

  it('has the failed gauges in its list, with how long they were silent', async () => {
    serve();
    const { data } = await get(AROUND);
    expect(data).toEqual({
      attribution: [DATA_CREDIT, PLACES_CREDIT],
      day_definitions: [
        {
          covers: '06:00 UTC to 06:00 UTC on the day after (exactly 05:51 to 05:50)',
          from: '2021-07-12',
          station_ids: ['cdc:3490', 'cdc:15827', 'cdc:4219', 'cdc:6327'],
          text: `${REPORTS}\n${FROM_SIX}`,
          to: '2021-07-17',
        },
        {
          covers: '05:51 UTC to 05:50 UTC on the day after',
          from: '2021-07-12',
          station_ids: ['cdc:105', 'cdc:14313'],
          text: `${GAUGES}\n05:51 - 05:50 FT. UTC`,
          to: '2021-07-17',
        },
      ],
      element: 'precipitation',
      interval: 'day',
      meaning: 'precipitation total of the day',
      notice: `${missingAt(4, 6)} ${RAIN_DAY}`,
      resolved: {
        also_matches: [],
        district: 'Ahrweiler',
        input: 'Ahrbrück',
        kind: 'municipality',
        latitude: 50.4838,
        longitude: 6.9845,
        matched_by: 'name',
        name: 'Ahrbrück',
        state: 'Rheinland-Pfalz',
      },
      stations: [
        {
          ...site(50.4844, 6.9711, 195, 1),
          gaps: [{ from: '2021-07-14', missing: 4, open: false, to: '2021-11-29' }],
          id: 'cdc:105',
          missing: 4,
          name: 'Ahrbrück',
          values: [9.6, 13.9, null, null, null, null],
        },
        {
          ...site(50.5346, 7.0853, 111, 9.1),
          gaps: [{ from: '2021-07-15', missing: 3, open: false, to: '2021-11-10' }],
          id: 'cdc:3490',
          missing: 3,
          name: 'Neuenahr, Bad-Ahrweiler',
          values: [8.2, 16.1, 66.2, null, null, null],
        },
        {
          ...site(50.4367, 7.0938, 594, 9.3),
          gaps: [],
          id: 'cdc:15827',
          missing: 0,
          name: 'Adenau (Kempenich)',
          total: 103.1,
          values: [6.6, 9.1, 82.4, 4.3, 0.7, 0],
        },
        {
          ...site(50.3941, 6.9918, 568, 10),
          gaps: [],
          id: 'cdc:14313',
          missing: 0,
          name: 'Kaltenborn-Hochacht',
          total: 104.3,
          values: [9.4, 8.7, 82.1, 4, 0.1, 0],
        },
        {
          ...site(50.3965, 6.8568, 512, 13.3),
          gaps: [{ from: '2021-07-14', missing: 1, open: false, to: '2021-07-14' }],
          id: 'cdc:4219',
          missing: 1,
          name: 'Rodder',
          values: [13, 11.5, null, 1.1, 0.8, 0],
        },
        {
          ...site(50.5539, 7.2554, 60, 20.7),
          gaps: [{ from: '2021-07-14', missing: 4, open: false, to: '2022-03-20' }],
          id: 'cdc:6327',
          missing: 4,
          name: 'Sinzig',
          values: [7.1, 11.8, null, null, null, null],
        },
      ],
      stations_outside_record: 0,
      stations_total: 6,
      stations_with_missing: 4,
      times: FLOOD_DAYS,
      totalCount: 6,
      unit: 'mm',
    });
  });

  it('lists a gauge that sent nothing at all in the period', async () => {
    serve();
    const { stations } = await read({ ...AROUND, start: '2021-07-14' });
    expect(stations[0]).toMatchObject({
      gaps: [{ from: '2021-07-14', missing: 4, open: false, to: '2021-11-29' }],
      id: 'cdc:105',
      missing: 4,
      values: [null, null, null, null],
    });
    expect(stations[0]).not.toHaveProperty('total');
  });

  it('is found from coordinates as from the name', async () => {
    serve();
    dwd.answer(MAPS, ...times(4, cellsAnswer({ Gemeinden: ['807131002,Gemeinde Ahrbrück'] })));
    const { place: _name, ...rest } = AROUND;
    const result = await read({ ...rest, latitude: 50.4838, longitude: 6.9845 });
    expect(idsOf(result)).toEqual([
      'cdc:105',
      'cdc:3490',
      'cdc:15827',
      'cdc:14313',
      'cdc:4219',
      'cdc:6327',
    ]);
    expect(result).toMatchObject({ resolved: { matched_by: 'coordinates' } });
  });

  it('puts a gauge where it stood then', async () => {
    serve({
      values: { P1D_RR: rowsOf('105', ['2005-07-01'], [3.2]) },
    });
    const day = { end: '2005-07-01', start: '2005-07-01' };
    const { stations } = await read({ ...AROUND, ...day, radius_km: 5 });
    // Today it stands 1 km from the centre, at a height of 195 m.
    expect(stations).toMatchObject([
      { distance_km: 4.3, elevation_m: 205, id: 'cdc:105', latitude: 50.522, longitude: 6.9944 },
    ]);
  });
});

describe('a change of site during the comparison', () => {
  it.each([{ ...AROUND }, { ...FLOOD, state: 'RP' }, { ...FLOOD, station_ids: ['cdc:105'] }])(
    'keeps both conflicting reports without asserting a move for %o',
    async (input) => {
      serve({
        sites: [
          ['105', 'Ahrbrück', '2011-06-01', '2026-12-31', '7.1', '51', '270'],
          ['105', 'Ahrbrück', '2021-07-13', '2021-07-15', '6.9711', '50.4844', '195'],
        ],
        series: AHR_SERIES.filter(([code]) => code === '105'),
        values: { P1D_RR: rowsOf('105', FLOOD_DAYS, [1, 2, 3, 4, 5, 6]) },
      });
      const listed = 'station_ids' in input;
      const { data, text, trailer } = await get(input);
      expect(data.stations).toMatchObject([
        { id: 'cdc:105', elevation_m: listed ? 270 : 195, values: [1, 2, 3, 4, 5, 6] },
      ]);
      expect(text).toContain('50.4844');
      expect(text).toContain('270');
      for (const surface of [data.notice, trailer]) {
        expect(surface).toContain('overlap');
        expect(surface).toContain('2021-07-13 to 2021-07-15');
        expect(surface).not.toContain('moved');
        if (listed) expect(surface).not.toContain('outside');
        else expect(surface).toContain('2021-07-12 and 2021-07-16 to 2021-07-17');
      }
      const day = await get({ ...input, start: '2021-07-14', end: '2021-07-14' });
      expect(day.data.stations).toMatchObject([{ values: [3] }]);
      for (const surface of [day.data.notice, day.trailer]) {
        expect(surface).toContain('overlap');
        expect(surface).toContain('2021-07-14');
        expect(surface).not.toMatch(/moved|outside/);
      }
    },
  );

  it.each([{ ...AROUND }, { ...FLOOD, state: 'RP' }, { ...FLOOD, station_ids: ['cdc:105'] }])(
    'reports both a real move and dated overlaps alongside outside-area dates for %o',
    async (input) => {
      serve({
        sites: [
          ['105', 'Ahrbrück', '2011-06-01', '2021-07-15', '6.9711', '50.4844', '195'],
          ['105', 'Ahrbrück', '2021-07-13', '2021-07-14', '6.972', '50.485', '198'],
          ['105', 'Ahrbrück', '2021-07-16', '2026-12-31', '7.1', '51', '270'],
        ],
        series: AHR_SERIES.filter(([code]) => code === '105'),
        values: { P1D_RR: rowsOf('105', FLOOD_DAYS, [1, 2, 3, 4, 5, 6]) },
      });
      const listed = 'station_ids' in input;
      const { data, trailer } = await get(input);
      for (const surface of [data.notice, trailer]) {
        expect(surface).toContain('Ahrbrück (cdc:105) moved during this period.');
        expect(surface).toContain('overlap');
        expect(surface).toContain('2021-07-13 to 2021-07-14');
        if (listed) expect(surface).not.toContain('outside');
        else expect(surface).toContain('2021-07-16 to 2021-07-17');
      }
    },
  );

  it.each([{ ...AROUND }, { ...FLOOD, state: 'RP' }, { ...FLOOD, station_ids: ['cdc:105'] }])(
    'keeps every reading and identifies both locations for %o',
    async (input) => {
      serve({
        sites: [
          ['105', 'Ahrbrück', '2011-06-01', '2021-07-14', '6.9711', '50.4844', '195'],
          ['105', 'Ahrbrück', '2021-07-15', '2026-12-31', '7.1', '51', '270'],
        ],
        series: AHR_SERIES.filter(([code]) => code === '105'),
        values: { P1D_RR: rowsOf('105', FLOOD_DAYS, [1, 2, 3, 4, 5, 6]) },
      });
      const { data, text, trailer } = await get(input);
      const first = { latitude: 50.4844, longitude: 6.9711, elevation_m: 195 };
      const last = { latitude: 51, longitude: 7.1, elevation_m: 270 };
      const listed = 'station_ids' in input;
      expect(data.stations).toMatchObject([
        {
          ...(listed ? last : first),
          state: listed ? 'Nordrhein-Westfalen' : 'Rheinland-Pfalz',
          relocations: [
            { ...first, from: '2011-06-01', to: '2021-07-14' },
            { ...last, from: '2021-07-15', to: '2026-12-31' },
          ],
          values: [1, 2, 3, 4, 5, 6],
        },
      ]);
      if ('place' in input) expect(data.stations[0]?.distance_km).toBe(1);
      for (const surface of [data.notice, trailer]) {
        expect(surface).toContain('Ahrbrück');
        expect(surface).toContain('moved');
        if (listed) expect(surface).not.toContain('outside');
        else expect(surface).toContain('2021-07-15 to 2021-07-17');
      }
      expect(text).toContain('2011-06-01');
      expect(text).toContain('2026-12-31');
      expect(text).toContain('50.4844');
      expect(text).toContain('270');
    },
  );

  it('ignores a new description of the same site', async () => {
    serve({
      sites: [
        ['105', 'Ahrbrück', '2011-06-01', '2021-07-14', '6.9711', '50.4844', '195'],
        ['105', 'Ahrbrück', '2021-07-15', '2026-12-31', '6.9711', '50.4844', '195'],
      ],
      series: AHR_SERIES.filter(([code]) => code === '105'),
      values: { P1D_RR: rowsOf('105', FLOOD_DAYS, 1) },
    });
    const { data, text } = await get(AROUND);
    expect(data.stations).toMatchObject([{ id: 'cdc:105', elevation_m: 195, total: 6 }]);
    expect(data.stations[0]).not.toHaveProperty('relocations');
    expect(data.notice ?? '').not.toContain('moved');
    expect(text).not.toContain('### Locations of');
  });
});

/** A series of some stations from one time to another. */
const recordsOf = (
  property: string,
  [first, last]: readonly [string, string],
  ...codes: readonly string[]
): SeriesRow[] => codes.map((code) => [code, property, first, last]);
const listOf = (...codes: readonly string[]) => ({
  station_ids: codes.map((code) => `cdc:${code}`),
});

/** Every hour from one to another in UTC, each `YYYY-MM-DDTHH:00:00`. */
function hoursFrom(first: string, last: string): string[] {
  const start = Date.parse(`${first}:00:00Z`);
  const count = (Date.parse(`${last}:00:00Z`) - start) / 3_600_000 + 1;
  return Array.from({ length: count }, (_none, hour) =>
    new Date(start + hour * 3_600_000).toISOString().slice(0, 19),
  );
}

describe('each value stands at its station and time', () => {
  /** A value that tells its station and its time. Two stations have the times in turn, with one day in five left out. */
  function worldOf(property: string, stamps: readonly string[], span: readonly [string, string]) {
    const isLeftOut = (code: string, index: number) => (index + Number(code)) % 5 === 0;
    const expected = (code: string) =>
      stamps.map((_stamp, index) => (isLeftOut(code, index) ? null : Number(code) * 1000 + index));
    const rows = ['105', '3490', '6327'].flatMap((code) =>
      rowsOf(
        code,
        stamps,
        expected(code).map((value) => value ?? undefined),
      ),
    );
    const world: World = {
      series: recordsOf(property, span, '105', '3490', '6327'),
      values: { [property]: rows },
    };
    return { expected, world };
  }
  const ALL_DAYS = ['1941-01-01T00:00:00', '2026-12-23T00:00:00'] as const;
  const ALL_HOURS = ['1995-09-01T00:00:00', '2026-12-23T23:00:00'] as const;
  const monthsFrom = (year: number, count: number) =>
    Array.from({ length: count }, (_none, index) =>
      new Date(Date.UTC(year, index)).toISOString().slice(0, 7),
    );

  it.each<{
    end: string;
    interval: 'day' | 'hour' | 'month' | 'year';
    property: string;
    span: readonly [string, string];
    stamps: readonly string[];
    start: string;
    times: readonly string[];
    title: string;
  }>([
    {
      end: '2024-03-02',
      interval: 'day',
      property: 'P1D_RR',
      span: ALL_DAYS,
      stamps: daysFrom('2024-02-27', 5),
      start: '2024-02-27',
      times: ['2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01', '2024-03-02'],
      title: 'days with the 29th of February',
    },
    {
      end: '2026-03-29',
      interval: 'hour',
      property: 'PT1H_RR',
      span: ALL_HOURS,
      stamps: hoursFrom('2026-03-29T00', '2026-03-29T22'),
      start: '2026-03-29',
      times: hoursFrom('2026-03-29T00', '2026-03-29T22').map((time) => `${time}Z`),
      title: 'the 23 hours of the last Sunday of March',
    },
    {
      end: '2026-10-25',
      interval: 'hour',
      property: 'PT1H_RR',
      span: ALL_HOURS,
      stamps: hoursFrom('2026-10-24T23', '2026-10-25T23'),
      start: '2026-10-25',
      times: hoursFrom('2026-10-24T23', '2026-10-25T23').map((time) => `${time}Z`),
      title: 'the 25 hours of the last Sunday of October',
    },
    {
      end: '2021-02',
      interval: 'month',
      property: 'P1M_RR',
      span: ['1941-01-01T00:00:00', '2026-11-01T00:00:00'],
      stamps: monthsFrom(2020, 14).map((month) => `${month}-01`),
      start: '2020-01',
      times: monthsFrom(2020, 14),
      title: 'months over the turn of a year',
    },
    {
      end: '2003',
      interval: 'year',
      property: 'P1Y_RR',
      span: ['1941-01-01T00:00:00', '2025-01-01T00:00:00'],
      stamps: ['1998', '1999', '2000', '2001', '2002', '2003'].map((year) => `${year}-01-01`),
      start: '1998',
      times: ['1998', '1999', '2000', '2001', '2002', '2003'],
      title: 'years over the turn of a century',
    },
  ])('for $title', async ({ end, interval, property, span, stamps, start, times: all }) => {
    const { expected, world } = worldOf(property, stamps, span);
    serve(world);
    const input = { element: 'precipitation', end, interval, start } as const;
    const result = await read({ ...input, ...listOf('6327', '105', '3490') });
    expect(result.times).toEqual(all);
    expect(result.stations.map(({ id, values }) => [id, values])).toEqual([
      ['cdc:6327', expected('6327')],
      ['cdc:105', expected('105')],
      ['cdc:3490', expected('3490')],
    ]);
    for (const { gaps, missing, values } of result.stations) {
      expect(missing).toBe(values.filter((value) => value === null).length);
      expect(gaps.reduce((count, gap) => count + gap.missing, 0)).toBe(missing);
    }
    expect(result.stations_with_missing).toBe(3);
  });

  it('in km/h for wind', async () => {
    serve({
      series: recordsOf('P1D_F_X', ALL_DAYS, '105'),
      values: { P1D_F_X: rowsOf('105', FLOOD_DAYS, [10, 0, 12.3, 1.5, 2, 3]) },
    });
    const result = await read({ ...FLOOD, element: 'wind_gust_max', ...listOf('105') });
    expect(result).toMatchObject({
      stations: [{ missing: 0, values: [36, 0, 44.3, 5.4, 7.2, 10.8] }],
      unit: 'km/h',
    });
  });
});

describe('the order of the stations', () => {
  it('is the one they were sent in, each once and however the id is written', async () => {
    serve();
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    const station_ids = ['cdc:6327', '105', ' ', 'CDC:00105', 'cdc:4219', 'cdc:6327', 'cdc:3490'];
    const result = await read({ ...FLOOD, station_ids });
    expect(idsOf(result)).toEqual(['cdc:6327', 'cdc:105', 'cdc:4219', 'cdc:3490']);
    expect(result.stations_total).toBe(4);
    expect(result.stations.every((station) => !('distance_km' in station))).toBe(true);
    expect(result).not.toHaveProperty('resolved');
    // Their state comes from the boundaries, so these are credited.
    expect(result.attribution).toEqual([DATA_CREDIT, PLACES_CREDIT]);
  });

  it('is that of the names in a state', async () => {
    serve();
    const result = await read({ ...FLOOD, state: 'Rhineland-Palatinate' });
    expect(result.stations.map(({ name }) => name)).toEqual([
      'Adenau (Kempenich)',
      'Ahrbrück',
      'Andernach',
      'Kaltenborn-Hochacht',
      'Neuenahr, Bad-Ahrweiler',
      'Rodder',
      'Sinzig',
    ]);
    expect(result.stations.every((station) => !('distance_km' in station))).toBe(true);
    expect(result).not.toHaveProperty('resolved');
  });
});

describe('a page of the stations', () => {
  const PAGES = [
    { ids: ['cdc:105', 'cdc:3490'], next_offset: 2, offset: 0 },
    { ids: ['cdc:15827', 'cdc:14313'], next_offset: 4, offset: 2 },
    { ids: ['cdc:4219', 'cdc:6327'], next_offset: undefined, offset: 4 },
  ];

  it.each([
    ['a circle', AROUND],
    ['a list', { ...FLOOD, ...listOf('105', '3490', '15827', '14313', '4219', '6327') }],
  ])('has its own rows and definitions, and the counts of all: %s', async (_title, input) => {
    serve();
    for (const { ids, next_offset, offset } of PAGES) {
      const result = await read({ ...input, limit: 2, offset });
      expect(idsOf(result)).toEqual(ids);
      expect(result.next_offset).toBe(next_offset);
      expect(result.day_definitions.flatMap(({ station_ids }) => station_ids).toSorted()).toEqual(
        ids.toSorted(),
      );
      expect(result).toMatchObject({
        stations_total: 6,
        stations_with_missing: 4,
        totalCount: 6,
        ...(next_offset !== undefined && { cap: 2, shown: 2, truncated: true }),
      });
      if (next_offset === undefined) expect(result).not.toHaveProperty('truncated');
      expect(result.notice).toContain(missingAt(4, 6));
    }
  });

  it('asks only for its own gap ends and definitions after the first', async () => {
    serve();
    await read({ ...AROUND, limit: 2 });
    // The values of all six, and the end of the gaps of two.
    expect(await asked()).toEqual([
      'P1D_RR',
      'P1D_RR',
      'definitions',
      'outlines',
      'series',
      'sites',
    ]);
    const before = dwd.sent.length;
    await read({ ...AROUND, limit: 2, offset: 2 });
    const second = await Promise.all(
      dwd.sent.slice(before).map(({ request }) => askedFor(request)),
    );
    // Neither of its stations has a gap.
    expect(second).toEqual(['definitions']);
    await read({ ...AROUND, limit: 2, offset: 4 });
    const third = await Promise.all(
      dwd.sent.slice(before + 1).map(async ({ request }) => {
        const filter = (await parametersOf(request)).get('CQL_FILTER') ?? '';
        return `${await askedFor(request)} ${/IN \((.*?)\)/.exec(filter)?.[1]}`;
      }),
    );
    expect(third.toSorted()).toEqual(["P1D_RR '6327'", "definitions '4219','6327'"]);
  });

  it.each([
    ['at the end', 6],
    ['far past it', 500],
  ])('is empty for an offset %s, and says how many there are', async (_title, offset) => {
    serve();
    const { data, text } = await get({ ...AROUND, offset });
    expect(data).toMatchObject({
      day_definitions: [],
      stations: [],
      stations_total: 6,
      stations_with_missing: 4,
      times: FLOOD_DAYS,
    });
    expect(data).not.toHaveProperty('next_offset');
    expect(data.notice).toBe(
      `offset ${offset} is past the end: the selection has 6 stations. ${missingAt(4, 6)}`,
    );
    expect(text).toContain('No station on this page.');
    expect((await asked()).filter((what) => what === 'definitions')).toEqual([]);
  });

  /** So many stations with a value on one day, half a kilometre apart to the north of Ahrbrück. */
  const crowd = (count: number): World => {
    const codes = Array.from({ length: count }, (_none, index) => String(20_000 + index));
    return {
      definitions: [],
      series: recordsOf('P1D_RR', ['1941-01-01T00:00:00', '2026-12-23T00:00:00'], ...codes),
      sites: codes.map((code, index) => {
        const latitude = (50.4838 + index * 0.0005).toFixed(4);
        return [code, `Ort ${code}`, '1941-01-01', '2026-12-31', '6.9845', latitude, '200'];
      }),
      values: { P1D_RR: codes.flatMap((code) => rowsOf(code, ['2021-07-14'], [1])) },
    };
  };
  const ONE_DAY = { ...AROUND, end: '2021-07-14', start: '2021-07-14' };

  it('pages only the first 100 distinct stations and leaves later ids unchecked', async () => {
    vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
    serve(crowd(101));
    const ids = Array.from({ length: 100 }, (_, i) => `cdc:${20_000 + i}`);
    const input = {
      ...FLOOD,
      start: '2021-07-14',
      end: '2021-07-14',
      station_ids: [' CDC:20000 ', '', ...ids, ' ', 'cdc:20100', 'bad!', '10510'],
      limit: 2,
    };
    const { data, trailer } = await get({ ...input, offset: 98 });
    expect(idsOf(data)).toEqual(['cdc:20098', 'cdc:20099']);
    expect(data.stations_total).toBe(100);
    expect(data).not.toHaveProperty('next_offset');
    for (const word of ['unchecked', 'cdc:20100', 'bad', '10510']) {
      expect(data.notice).toContain(word);
      expect(trailer).toContain(word);
    }
    expect(await read({ ...input, offset: 100 })).toMatchObject({
      stations: [],
      stations_total: 100,
    });
    expect((await read({ ...input, station_ids: [...ids, ' '] })).notice).toBeUndefined();
  });

  it('counts padded aliases once across 1,000 inputs', async () => {
    serve();
    const station_ids = [...Array(997).fill('cdc:105'), 'CDC:00105', ' ', 'cdc:3490'];
    const result = await read({ ...FLOOD, station_ids });
    expect(idsOf(result)).toEqual(['cdc:105', 'cdc:3490']);
    expect(result.notice).not.toContain('unchecked');
  });

  it('has 25 rows when no limit is sent', async () => {
    serve(crowd(26));
    const result = await read(ONE_DAY);
    expect(result.stations).toHaveLength(25);
    expect(result).toMatchObject({ cap: 25, next_offset: 25, shown: 25, stations_total: 26 });
    expect(result).not.toHaveProperty('notice');
  });

  it('has at most 100 rows, with a word on it', async () => {
    serve(crowd(101));
    const capped = await read({ ...ONE_DAY, limit: 5000 });
    expect(capped.stations).toHaveLength(100);
    expect(capped).toMatchObject({ cap: 100, next_offset: 100, shown: 100, stations_total: 101 });
    expect(capped.notice).toBe(
      "limit 5000 is above this tool's maximum of 100; 100 were returned.",
    );
    const last = await read({ ...ONE_DAY, limit: 100, offset: 100 });
    expect(idsOf(last)).toEqual(['cdc:20100']);
    expect(last).not.toHaveProperty('notice');
  });
});

describe('a period that reaches beyond the newest value', () => {
  const ADDS = 'DWD adds daily values between about 08:45 and 10:00 UTC';
  const PAIR = listOf('105', '3490');
  const newest: World = {
    values: {
      P1D_RR: [
        ...rowsOf('105', daysFrom('2026-12-19', 5), [1, 2, 3, _, _]),
        ...rowsOf('3490', daysFrom('2026-12-19', 5), [4, 5, 6, 7, 8]),
      ],
    },
  };

  it('ends at the newest value of all stations, which none of them misses', async () => {
    serve(newest);
    const input = { ...PAIR, element: 'precipitation', end: 'today', start: '2026-12-20' } as const;
    const result = await read(input);
    expect(result.times).toEqual(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
    expect(result.stations).toMatchObject([
      { gaps: [{ from: '2026-12-22', missing: 2, open: true }], values: [2, 3, null, null] },
      { gaps: [], missing: 0, total: 26, values: [5, 6, 7, 8] },
    ]);
    expect(result.stations[0]?.gaps[0]).not.toHaveProperty('to');
    expect(result.notice).toContain(
      `The newest value is 2026-12-23, and later times are left out; ${ADDS}.`,
    );
  });

  it('goes by a value that is newer than the inventory', async () => {
    const series = recordsOf(
      'P1D_RR',
      ['1941-01-01T00:00:00', '2026-12-22T00:00:00'],
      '105',
      '3490',
    );
    serve({ ...newest, series });
    const input = { element: 'precipitation', end: '2026-12-23', start: '2026-12-21' } as const;
    const result = await read({ ...PAIR, ...input });
    expect(result.times).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
    expect(result.stations[1]?.values).toEqual([6, 7, 8]);
    expect(result.notice).not.toContain('The newest value');
  });

  it('goes by a value of a station that is not in the list', async () => {
    // Every other gauge of Germany has one for the 23rd, so the two have a gap there.
    serve({ values: { P1D_RR: rowsOf('105', daysFrom('2026-12-20', 3), [1, 2, 3]) } });
    const input = { element: 'precipitation', end: '2026-12-31', start: '2026-12-20' } as const;
    const result = await read({ ...listOf('105'), ...input });
    expect(result.times).toEqual(['2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23']);
    expect(result.stations[0]).toMatchObject({ missing: 1, values: [1, 2, 3, null] });
  });

  it.each([
    ['a circle', AROUND, 5],
    ['a list', { ...FLOOD, ...PAIR }, 2],
  ])('has no station when nothing of it is published: %s', async (_title, input, count) => {
    serve(newest);
    const { data, text } = await get({ ...input, end: '2026-12-31', start: '2026-12-24' });
    expect(data).toMatchObject({
      day_definitions: [],
      stations: [],
      stations_total: 0,
      stations_with_missing: 0,
      times: [],
      totalCount: 0,
    });
    // Adenau's record ended in 2022.
    expect(data.stations_outside_record).toBe(count === 5 ? 6 : count);
    expect(data.notice).toBe(
      `No value is published for this period yet; DWD's inventory, which can be some hours old, ends at 2026-12-23. ${ADDS}.`,
    );
    expect(text).toContain('**Times:** none');
  });

  it.each([
    ['month', 'P1M_RR', '2026-10', '2026-12', '2026-11', ['2026-10', '2026-11']],
    ['year', 'P1Y_RR', '2024', '2026', '2025', ['2024', '2025']],
  ] as const)('ends at the last whole %s', async (interval, property, start, end, last, all) => {
    const stamp = `${last}-01-01`.slice(0, 10);
    const stamps = all.map((time) => `${time}-01-01`.slice(0, 10));
    serve({
      series: recordsOf(property, ['1941-01-01T00:00:00', `${stamp}T00:00:00`], '105'),
      values: { [property]: rowsOf('105', stamps, [80, 90]) },
    });
    const input = { element: 'precipitation', end, interval, start } as const;
    const result = await read({ ...listOf('105'), ...input });
    expect(result.times).toEqual(all);
    expect(result.stations).toMatchObject([{ missing: 0, total: 170, values: [80, 90] }]);
    expect(result.notice).toBe(
      `The newest value is ${last}, and later times are left out; DWD adds a ${interval} after it has ended.`,
    );
  });

  it('ends at the newest hour', async () => {
    const hours = hoursFrom('2026-12-22T23', '2026-12-23T23');
    serve({
      series: recordsOf('PT1H_RR', ['1995-09-01T00:00:00', '2026-12-23T23:00:00'], '105'),
      values: { PT1H_RR: rowsOf('105', hours, 0) },
    });
    const input = { element: 'precipitation', interval: 'hour' } as const;
    const result = await read({
      ...listOf('105'),
      ...input,
      end: '2026-12-24',
      start: '2026-12-23T12:00',
    });
    expect([result.times[0], result.times.at(-1)]).toEqual([
      '2026-12-23T11:00:00Z',
      '2026-12-23T23:00:00Z',
    ]);
    expect(result.stations).toMatchObject([{ missing: 0, total: 0 }]);
    expect(result.notice).toBe(
      'The newest value is 2026-12-23T23:00:00Z, and later times are left out; DWD adds hourly values between about 08:45 and 10:00 UTC.',
    );
  });
});

describe('hours of sunshine', () => {
  const SUN = { element: 'sunshine', interval: 'hour' } as const;
  const NIGHTS =
    'DWD has sunshine for the hours that end at 21:00 to 02:00 UTC only since October 2026; such an hour without a value is null here and not counted as missing.';
  const worldOf = (rows: readonly MeasuredRow[], definitions: readonly DefinitionRow[] = []) => ({
    definitions,
    series: recordsOf('PT1H_SD', ['1951-01-01T03:00:00', '2026-12-23T23:00:00'], '105', '3490'),
    values: { PT1H_SD: rows },
  });
  /** The 24 hours of a German summer day, from 23 UTC of the evening before. */
  const SUMMER_DAY = hoursFrom('2021-07-13T23', '2021-07-14T22');

  it('lack their nights before October 2026 without missing them', async () => {
    const minutes = SUMMER_DAY.map((stamp) => {
      const hour = Number(stamp.slice(11, 13));
      return hour < 3 || hour > 20 ? undefined : hour === 12 ? 60 : hour === 13 ? 30 : 0;
    });
    serve(worldOf(rowsOf('105', SUMMER_DAY, minutes)));
    const day = { end: '2021-07-14', start: '2021-07-14' };
    const { data, text } = await get({ ...SUN, ...day, ...listOf('105') });
    const [station] = data.stations;
    expect(data.times).toHaveLength(24);
    expect(station).toMatchObject({ gaps: [], missing: 0, total: 1.5 });
    expect(data.times.filter((_time, at) => station?.values[at] === null)).toEqual([
      '2021-07-13T23:00:00Z',
      '2021-07-14T00:00:00Z',
      '2021-07-14T01:00:00Z',
      '2021-07-14T02:00:00Z',
      '2021-07-14T21:00:00Z',
      '2021-07-14T22:00:00Z',
    ]);
    expect(station?.values.filter((value) => value === 0)).toHaveLength(16);
    expect(data.notice).toBe(NIGHTS);
    expect(text.match(/\| night \|/g)).toHaveLength(6);
    expect(text).not.toContain('| missing |');
  });

  it('have their nights since then', async () => {
    const hours = hoursFrom('2026-12-13T23', '2026-12-14T23').slice(1);
    serve(worldOf(rowsOf('105', hours, 6)));
    const day = { end: '2026-12-14', start: '2026-12-14' };
    const result = await read({ ...SUN, ...day, ...listOf('105') });
    expect(result.times).toEqual(hours.map((hour) => `${hour}Z`));
    expect(result.stations).toMatchObject([
      { missing: 0, total: 2.4, values: Array(24).fill(0.1) },
    ]);
    expect(result).not.toHaveProperty('notice');
  });

  it('miss the evening hour although the night after it has values', async () => {
    const hours = hoursFrom('2026-12-13T23', '2026-12-14T23').slice(1);
    const minutes = hours.map((hour) => (hour.endsWith('T20:00:00') ? undefined : 0));
    const nextDay = rowsOf('105', hoursFrom('2026-12-15T00', '2026-12-15T23'), 0);
    serve(worldOf([...rowsOf('105', hours, minutes), ...nextDay]));
    const day = { end: '2026-12-14', start: '2026-12-14' };
    const { data, text } = await get({ ...SUN, ...day, ...listOf('105') });
    const at = '2026-12-14T20:00:00Z';
    expect(data.stations).toMatchObject([
      { gaps: [{ from: at, missing: 1, open: false, to: at }], missing: 1 },
    ]);
    expect(data.stations[0]?.values.indexOf(null)).toBe(20);
    expect(data.stations[0]).not.toHaveProperty('total');
    expect(text.match(/\| missing \|/g)).toHaveLength(1);
    expect(text).not.toContain('| night |');
  });

  it('count 18 hours to a day of which some are there', async () => {
    serve(
      worldOf([
        ...rowsOf('105', hoursFrom('2021-07-13T03', '2021-07-13T20'), 0),
        ...rowsOf('105', hoursFrom('2021-07-14T08', '2021-07-14T12'), 60),
        ...rowsOf('105', hoursFrom('2021-07-15T06', '2021-07-15T20'), 0),
      ]),
    );
    const day = { end: '2021-07-14', start: '2021-07-14' };
    const { stations } = await read({ ...SUN, ...day, ...listOf('105') });
    expect(stations).toMatchObject([
      {
        gaps: [
          { from: '2021-07-14T03:00:00Z', missing: 5, to: '2021-07-14T07:00:00Z' },
          { from: '2021-07-14T13:00:00Z', missing: 8, to: '2021-07-15T05:00:00Z' },
        ],
        missing: 13,
      },
    ]);
  });

  it('have nothing to miss in a period of the night', async () => {
    serve(worldOf(rowsOf('105', SUMMER_DAY, [])));
    const night = { end: '2021-07-14T04:00', start: '2021-07-14T01:00' };
    const { data, text } = await get({ ...SUN, ...night, ...listOf('105') });
    expect(data.stations).toMatchObject([
      { gaps: [], missing: 0, values: [null, null, null, null] },
    ]);
    expect(data.stations[0]).not.toHaveProperty('total');
    expect(data.stations_with_missing).toBe(0);
    expect(text.match(/\| night \|/g)).toHaveLength(4);
  });

  it('say which are in true solar time', async () => {
    const definitions: readonly DefinitionRow[] = [
      ['105', 'PT1H_SD', '2002-08-01', '2002-08-31', 'Campbell-Stokes', 'Stundenwerte in WOZ'],
      ['105', 'PT1H_SD', '2002-09-01', '2026-12-22', 'SYNOP', 'Stundenwerte in UTC'],
      ['3490', 'PT1H_SD', '2001-04-01', '2026-12-22', 'SYNOP', 'Stundenwerte in UTC'],
    ];
    const hours = hoursFrom('2002-08-29T22', '2002-09-03T22');
    serve(worldOf([...rowsOf('105', hours, 0), ...rowsOf('3490', hours, 0)], definitions));
    const both = { ...SUN, ...listOf('3490', '105') };
    const across = await read({ ...both, end: '2002-09-02', start: '2002-08-30' });
    expect(across.notice).toBe(
      'At 1 of the stations shown, hours of sunshine up to 2002-08-31 are stamped in true solar time, 25 to 60 minutes ahead of UTC.',
    );
    // What a day covers says nothing about an hour.
    expect(across.day_definitions).toEqual([]);
    const after = await read({ ...both, end: '2002-09-02', start: '2002-09-02' });
    expect(after).not.toHaveProperty('notice');
    const other = await read({ ...both, end: '2002-09-02', limit: 1, start: '2002-08-30' });
    expect(other).not.toHaveProperty('notice');
  });

  it('say when it is not known which clock they follow', async () => {
    const hours = hoursFrom('2002-08-29T22', '2002-09-03T22');
    serve({ ...worldOf(rowsOf('105', hours, 0), []), instead: { definitions: [down] } });
    const result = await read({ ...SUN, ...listOf('105'), end: '2002-09-02', start: '2002-08-30' });
    expect(result.notice).toBe(
      "Whether hours of sunshine are stamped in true solar time is not known, because DWD's definitions could not be read.",
    );
  });
});

describe('the sum of the values', () => {
  const THREE = { end: '2021-02-03', start: '2021-02-01' };
  const DAYS = daysFrom('2021-02-01', 3);
  const sumOf = async (
    input: Pick<Input, 'element' | 'interval'>,
    property: string,
    values: readonly (number | undefined)[],
    unit?: string,
  ) => {
    const rows = rowsOf('105', DAYS, values);
    const span = ['1941-01-01T00:00:00', '2026-12-23T00:00:00'] as const;
    serve({
      series: recordsOf(property, span, '105'),
      values: { [property]: rows },
      ...(unit !== undefined && {
        instead: { [property]: [() => valuesAnswer(property, rows, unit)] },
      }),
    });
    return (await read({ ...THREE, ...input, ...listOf('105') })).stations[0]?.total;
  };

  it.each([
    ['precipitation', 'P1D_RR', [0.1, 0.2, 0.3], 0.6],
    ['precipitation', 'P1D_RR', [1.1, 2.2, 4.4], 7.7],
    ['precipitation', 'P1D_RR', [0, 0, 0], 0],
    ['sunshine', 'P1D_SD', [4.35, 0.7, 0.1], 5.15],
    ['fresh_snow', 'P1D_SH-N', [3, 0, 12], 15],
  ] as const)('is exact for %s: %s %j', async (element, property, values, total) => {
    expect(await sumOf({ element }, property, values)).toBe(total);
  });

  it.each([
    ['precipitation', 'P1D_RR'],
    ['sunshine', 'P1D_SD'],
    ['fresh_snow', 'P1D_SH-N'],
  ] as const)('is left out for %s when a value is missing', async (element, property) => {
    expect(await sumOf({ element }, property, [1, undefined, 2])).toBeUndefined();
  });

  it.each([
    ['temperature', 'P1D_T2M'],
    ['temperature_max', 'P1D_T2M_X'],
    ['snow_depth', 'P1D_SH'],
    ['snow_water_equivalent', 'P1D_WA-SH'],
    ['wind_gust_max', 'P1D_F_X'],
    ['cloud_cover', 'P1D_N'],
    ['humidity', 'P1D_RF'],
  ] as const)('makes no sense for %s', async (element, property) => {
    expect(await sumOf({ element }, property, [1, 2, 3])).toBeUndefined();
  });
});

describe('the quality of the values', () => {
  const DOUBTFUL: World = {
    values: {
      P1D_RR: [
        { code: '105', flag: 1, level: 9, stamp: '2021-07-12', value: 9.6 },
        { code: '161', flag: 5, level: 7, stamp: '2021-07-13', value: 4.4 },
        { code: '105', flag: 5, level: 7, stamp: '2021-07-13', value: 13.9 },
        { code: '105', flag: '-999', level: 3, stamp: '2021-07-14', value: 0 },
        { code: '105', flag: '', level: '', stamp: '2021-07-15', value: 0 },
        { code: '105', flag: 7, level: '', stamp: '2021-07-16', value: 1 },
        { code: '105', flag: 9, level: 4, stamp: '2021-07-17', value: 0 },
      ],
    },
  };
  const OBJECTED = { flag: 5, level: 7, time: '2021-07-13' };
  const FORMALLY = { flag: 7, time: '2021-07-16' };

  it('keeps repeated flag zero once and leaves the off-page station’s levels out', async () => {
    serve({
      values: {
        P1D_RR: [
          ...rowsOf('105', FLOOD_DAYS, 0).map((row) => ({ ...row, flag: 0, level: '' })),
          ...rowsOf('161', FLOOD_DAYS, 1),
        ],
      },
    });
    const input = { ...FLOOD, ...listOf('105', '161'), limit: 1, quality: 'all' as const };
    const first = await get(input);
    expect(first.data).toMatchObject({
      quality_legend: { flags: [{ code: 0, text: 'not flagged' }], levels: [] },
    });
    expect(first.text.match(/not flagged/g)).toHaveLength(1);
    const second = await get({ ...input, offset: 1 });
    expect(second.data).toMatchObject({
      quality_legend: {
        flags: [{ code: 3, text: 'confirmed, objection rejected' }],
        levels: [{ code: 10, text: 'check finished, all corrections finished' }],
      },
    });
    expect(second.text).not.toContain('not flagged');
  });

  it('explains each kind of code once across the stations on the page', async () => {
    serve(DOUBTFUL);
    const input = { ...FLOOD, ...listOf('105', '161') };
    const { data, text } = await get(input);
    expect(data.stations.map(({ quality }) => quality)).toEqual([[OBJECTED, FORMALLY], [OBJECTED]]);
    expect(data).toMatchObject({
      quality_legend: {
        flags: [
          { code: 5, text: 'objected to' },
          { code: 7, text: 'formally objected to' },
        ],
        levels: [{ code: 7, text: 'second check done, before correction' }],
      },
    });
    expect(text.match(/second check done, before correction/g)).toHaveLength(1);
    const beyond = await get({ ...input, offset: 2 });
    expect(beyond.data).not.toHaveProperty('quality_legend');
    expect(beyond.text).not.toContain('Quality legend');
  });

  it('is told for the doubtful ones, whose values stay in the list', async () => {
    serve(DOUBTFUL);
    const { stations } = await read({ ...FLOOD, ...listOf('105') });
    expect(stations[0]?.quality).toEqual([OBJECTED, FORMALLY]);
    expect(stations[0]).toMatchObject({ total: 24.5, values: [9.6, 13.9, 0, 0, 1, 0] });
  });

  it('is told for all that have any on request', async () => {
    serve(DOUBTFUL);
    const data = await read({ ...FLOOD, ...listOf('105'), quality: 'all' });
    expect(data.stations[0]?.quality).toEqual([
      { flag: 1, level: 9, time: '2021-07-12' },
      OBJECTED,
      { level: 3, time: '2021-07-14' },
      FORMALLY,
      { flag: 9, level: 4, time: '2021-07-17' },
    ]);
    expect(data).toMatchObject({
      quality_legend: {
        flags: [
          {
            code: 1,
            text: 'no objections; whether the value was checked can only be told from the level',
          },
          { code: 5, text: 'objected to' },
          { code: 7, text: 'formally objected to' },
          { code: 9, text: 'not explained by DWD' },
        ],
        levels: [
          { code: 9, text: 'not all parameters corrected' },
          { code: 7, text: 'second check done, before correction' },
          { code: 3, text: 'automatic check and correction' },
          { code: 4, text: 'not explained by DWD' },
        ],
      },
    });
  });
});

describe('the sentence on the day of rain', () => {
  const ONE_GAUGE = { element: 'precipitation', ...listOf('3490') } as const;
  /** The day of the period is not among the values, so the sentence on missing ones comes first. */
  const sentenceOf = async (start: string, input: Partial<Input> = {}) => {
    serve();
    const { notice = '' } = await read({ ...ONE_GAUGE, end: start, start, ...input });
    return /A rain day .*/.exec(notice)?.[0];
  };

  it.each([
    ['2021-06-01', '1st', '2nd'],
    ['2021-06-02', '2nd', '3rd'],
    ['2021-06-03', '3rd', '4th'],
    ['2021-06-10', '10th', '11th'],
    ['2021-06-11', '11th', '12th'],
    ['2021-06-12', '12th', '13th'],
    ['2021-06-13', '13th', '14th'],
    ['2021-06-20', '20th', '21st'],
    ['2021-06-21', '21st', '22nd'],
    ['2021-06-22', '22nd', '23rd'],
    ['2021-06-23', '23rd', '24th'],
    ['2021-06-30', '30th', '1st'],
    ['2021-08-30', '30th', '31st'],
    ['2021-08-31', '31st', '1st'],
    ['2021-02-28', '28th', '1st'],
    ['2024-02-28', '28th', '29th'],
  ])('for %s names the %s and the %s', async (date, day, next) => {
    expect(await sentenceOf(date)).toBe(
      `A rain day dated the ${day} runs from 06:00 UTC on the ${day} to 06:00 UTC on the ${next}.`,
    );
  });

  it('is not there when the day began at another hour at one of them', async () => {
    const definitions = [
      ...AHR_DEFINITIONS,
      ['3490', 'P1D_RR', '1931-01-01', '2004-08-31', OLD_ROUTINE, LEGAL_TIME],
      ['4219', 'P1D_RR', '2004-08-01', '2004-09-30', REPORTS, FROM_SIX],
    ] as const satisfies readonly DefinitionRow[];
    const day = { element: 'precipitation', end: '2004-08-31', start: '2004-08-31' } as const;
    serve({ definitions });
    const both = await read({ ...day, ...listOf('4219', '3490') });
    expect(both.day_definitions).toHaveLength(2);
    expect(both.notice).not.toContain('A rain day');
    const one = await read({ ...day, ...listOf('4219') });
    expect(one.notice).toContain('A rain day dated the 31st');
  });

  it('is not there without a definition, or for hours', async () => {
    serve({
      definitions: [],
      series: [
        ...AHR_SERIES,
        ...recordsOf('PT1H_RR', ['1995-09-01T00:00:00', '2026-12-23T23:00:00'], '3490'),
      ],
      values: { P1D_RR: AHR_VALUES, PT1H_RR: [] },
    });
    const day = { ...ONE_GAUGE, end: '2021-07-14', start: '2021-07-14' };
    const undefinedDay = await read(day);
    expect(undefinedDay).toMatchObject({ day_definitions: [], stations: [{ values: [66.2] }] });
    expect(undefinedDay).not.toHaveProperty('notice');
    const { notice } = await read({ ...day, interval: 'hour' });
    expect(notice).not.toContain('A rain day');
    // Nobody asks what a day covers for values of an hour.
    expect((await asked()).filter((what) => what === 'definitions')).toHaveLength(1);
  });
});

describe('what DWD says against its own values', () => {
  const FAULTY =
    'Im Zeitraum 1.3.2021 - 30.9.2021 fehlerbehaftete einzelne Messwerte durch Geraeteproblem.';
  const REMARKED: readonly DefinitionRow[] = [
    ['3490', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX, FAULTY],
    ['6327', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX, FAULTY],
    ['4219', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX],
  ];

  it('is pointed out for the stations with a remark on the period', async () => {
    serve({ definitions: REMARKED });
    const { notice, stations } = await read(AROUND);
    const nameOf = (id: string) => stations.find((one) => one.id === id)?.name;
    expect(notice).toContain(
      `DWD has a remark on precipitation at ${nameOf('cdc:3490')} (cdc:3490) and ${nameOf('cdc:6327')} (cdc:6327) that may concern this period; it follows "Considerations:" in day_definitions.`,
    );
  });

  it('is left alone where the remark is about other months', async () => {
    serve({ definitions: REMARKED, values: { P1D_RR: [] } });
    const later = await read({ ...AROUND, end: '2022-07-17', start: '2022-07-12' });
    expect(later.notice).not.toContain('remark');
  });

  it('is said of a total that holds a value it objected to', async () => {
    const twoDays = ['2021-07-12', '2021-07-13'];
    const objected = rowsOf('3490', twoDays, [10, 197.1]).map((row) =>
      row.value === 197.1 ? { ...row, flag: 7 } : row,
    );
    serve({ values: { P1D_RR: [...objected, ...rowsOf('6327', twoDays, [1, 2])] } });
    const days = { ...FLOOD, end: '2021-07-13' };
    const { notice, stations } = await read({ ...days, ...listOf('3490', '6327') });
    expect(stations.map(({ total }) => total)).toEqual([207.1, 3]);
    expect(notice).toContain(
      `The total of ${stations[0]?.name} (cdc:3490) includes values DWD objected to; quality marks them.`,
    );
  });
});

describe('a station whose record does not reach the period', () => {
  it('is left out and counted in a circle', async () => {
    // Adenau's gauge was taken down in October 2022, 16 days before this.
    serve({ values: { P1D_RR: [] } });
    const days = { end: '2022-11-02', start: '2022-11-01' };
    const result = await read({ ...AROUND, ...days });
    expect(idsOf(result)).not.toContain('cdc:15827');
    expect(result).toMatchObject({ stations_outside_record: 1, stations_total: 5 });
    expect(result.notice).not.toContain('Left out');
    // Ten days after its last value it is still in the list, with a gap that has no end.
    const soon = await read({ ...AROUND, end: '2022-10-27', start: '2022-10-26' });
    expect(soon).toMatchObject({ stations_outside_record: 0, stations_total: 6 });
    const adenau = soon.stations.find(({ id }) => id === 'cdc:15827');
    expect(adenau?.gaps).toEqual([{ from: '2022-10-17', missing: 2, open: true }]);
  });

  it('is named with its record in a list', async () => {
    serve({ sites: [...AHR_SITES, ...SITES], values: { P1D_RR: [] } });
    const result = await read({
      ...listOf('15827', '105', '10510'),
      element: 'precipitation',
      end: '2022-11-02',
      start: '2022-11-01',
    });
    expect(idsOf(result)).toEqual(['cdc:105']);
    expect(result).toMatchObject({ stations_outside_record: 2, stations_total: 1 });
    expect(result.notice).toContain(
      'Left out, because their record of precipitation does not reach this period: Adenau (Kempenich) (cdc:15827, record 2021-01-01 to 2022-10-16); Winterbach/Remstal (cdc:10510, never measured it).',
    );
  });

  it('is named with the years it was closed, where it stood at another site before and after', async () => {
    const sites: SiteRow[] = [
      ['5791', 'Zülpich-Enzen', '1947-07-01', '2002-03-31', '6.6945', '50.6575', '185'],
      ['5791', 'Zülpich-Enzen', '2022-03-10', '2026-12-31', '6.7045', '50.6675', '189.2'],
    ];
    serve({
      series: [...AHR_SERIES, ['5791', 'P1D_RR', '1931-01-01T00:00:00', '2026-12-23T00:00:00']],
      sites: [...AHR_SITES, ...sites],
      values: { P1D_RR: [] },
    });
    const day = { element: 'precipitation', end: '2021-07-14', start: '2021-07-14' } as const;
    const result = await read({ ...listOf('5791'), ...day });
    expect(result).toMatchObject({ stations: [], stations_outside_record: 1, stations_total: 0 });
    expect(result.notice).toContain(
      'Left out, because their record of precipitation does not reach this period: Zülpich-Enzen (cdc:5791, closed 2002-04-01 to 2022-03-09).',
    );
  });

  it('leaves the nearest one outside the circle when there is no other', async () => {
    serve({ series: AHR_SERIES.filter(([code]) => ['161', '15827'].includes(code)) });
    const input = { ...AROUND, end: '2020-07-17', start: '2020-07-12' };
    const { data, text } = await get(input);
    expect(data).toMatchObject({
      attribution: [DATA_CREDIT, PLACES_CREDIT],
      day_definitions: [],
      stations: [],
      stations_outside_record: 1,
      stations_total: 0,
      times: daysFrom('2020-07-12', 6),
    });
    expect(data.notice).toBe(
      'No station within 25 km measured precipitation in this period; the nearest is Andernach (cdc:161), 31.6 km away.',
    );
    expect(text).toContain('No station on this page.');
  });

  it('leaves nothing to name when no station of Germany has the period', async () => {
    serve();
    const input = { ...AROUND, end: '1890-07-17', start: '1890-07-12' };
    expect((await read(input)).notice).toBe(
      'No station within 25 km measured precipitation in this period.',
    );
    const { place: _name, radius_km: _km, ...days } = input;
    expect((await read({ ...days, state: 'BE' })).notice).toBe(
      'No station in Berlin measured precipitation in this period.',
    );
  });
});

/**
 * DWD has rain from Unterwössen for 1951 to 2002, but no row for it in its list of stations, in any language. The same
 * is true of five other gauges.
 */
describe('a station that DWD gives no place for', () => {
  const PLACES =
    "DWD's list of stations gives no location for cdc:5171, so whether it is in this state is not known, and it is left out.";
  const bavaria: World = {
    definitions: [],
    series: [
      ['205', 'P1D_RR', '1946-05-01T00:00:00', '2026-12-23T00:00:00'],
      ['1550', 'P1D_RR', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
      ['5171', 'P1D_RR', '1951-01-01T00:00:00', '2002-10-16T00:00:00'],
    ],
    sites: [
      ['205', 'Aschau-Stein', '1946-05-01', '2026-12-31', '12.2982', '47.7275', '681'],
      ['1550', 'Garmisch-Partenkirchen', '1936-01-01', '2026-12-31', '11.0621', '47.483', '719.25'],
    ],
    values: {
      P1D_RR: [
        ...rowsOf('205', daysFrom('1954-07-07', 3), [80, 260, 95]),
        ...rowsOf('1550', daysFrom('1954-07-07', 3), [40, 90, 30]),
        ...rowsOf('5171', daysFrom('1954-07-07', 3), [70, 136.3, 60]),
      ],
    },
  };
  const WET_DAYS = { element: 'precipitation', end: '1954-07-09', start: '1954-07-07' } as const;

  it('is named beside the stations of the state', async () => {
    serve(bavaria);
    const result = await read({ ...WET_DAYS, state: 'Bavaria' });
    expect(result.stations.map(({ id, total }) => [id, total])).toEqual([
      ['cdc:205', 435],
      ['cdc:1550', 160],
    ]);
    expect(result.notice).toBe(PLACES);
    expect(result.stations_outside_record).toBe(0);
  });

  it.each([
    ['a period outside its record', { end: '2010-07-09', start: '2010-07-07', state: 'BY' }],
    ['a list', listOf('205')],
    ['a circle', { place: 'Garmisch-Partenkirchen' }],
  ])('is not named for %s', async (_title, input) => {
    serve(bavaria);
    expect((await read({ ...WET_DAYS, ...input })).notice ?? '').not.toContain('no location');
  });
});

describe('the values withdrawn at Lingen', () => {
  const LINGEN =
    "DWD withdrew the 42.6 °C reported at Lingen (cdc:3023) on 2019-07-25 and that station's data from 2017 on, because plants east of the site had made it read too high, so it is not in this record. dwd_list_reference with topic quality has the details. DWD's announcement: https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html";
  const world: World = {
    definitions: [],
    series: [
      ['3023', 'P1D_T2M_X', '1951-01-01T00:00:00', '2016-12-31T00:00:00'],
      ['13670', 'P1D_T2M_X', '2007-02-01T00:00:00', '2026-12-23T00:00:00'],
    ],
    sites: [
      ['3023', 'Lingen', '1990-09-01', '2023-01-03', '7.3081', '52.5181', '21.84'],
      ['13670', 'Duisburg-Baerl', '2007-02-01', '2026-12-31', '6.7018', '51.5088', '24'],
    ],
    values: {
      P1D_T2M_X: [
        ...rowsOf('13670', ['2019-07-25', '2016-07-25'], [41.2, 28]),
        ...rowsOf('3023', ['2016-07-25', '2016-12-31'], [27.1, 4]),
      ],
    },
  };
  const HOT = { element: 'temperature_max', end: '2019-07-25', start: '2019-07-25' } as const;

  it('are not served, and the notice says why', async () => {
    serve(world);
    const { data, text } = await get({ ...HOT, ...listOf('3023', '13670') });
    expect(data.stations).toMatchObject([{ id: 'cdc:13670', values: [41.2] }]);
    expect(data.stations_outside_record).toBe(1);
    expect(data.notice).toBe(
      `Left out, because their record of temperature_max does not reach this period: Lingen (cdc:3023, record 1951-01-01 to 2016-12-31). ${LINGEN}`,
    );
    expect(text).not.toContain('42.6');
  });

  it('are explained for the station alone and for a circle around it', async () => {
    serve(world);
    const alone = await read({ ...HOT, ...listOf('3023') });
    expect(alone).toMatchObject({ stations: [], stations_outside_record: 1, stations_total: 0 });
    expect(alone.notice?.endsWith(LINGEN)).toBe(true);
    const circle = await read({ ...HOT, place: 'Lingen (Ems)', radius_km: 10 });
    expect(circle).toMatchObject({ stations: [], stations_outside_record: 1 });
    expect(circle.notice?.endsWith(LINGEN)).toBe(true);
  });

  it('are named beside the values of a period that begins before them', async () => {
    serve(world);
    const result = await read({
      ...listOf('3023'),
      element: 'temperature_max',
      end: '2017-01-02',
      start: '2016-12-31',
    });
    expect(result.stations).toMatchObject([
      { gaps: [{ from: '2017-01-01', missing: 2, open: true }], values: [4, null, null] },
    ]);
    expect(result.notice?.endsWith(LINGEN)).toBe(true);
  });

  it('are no matter for a period before them, or for other stations', async () => {
    serve(world);
    const before = { ...HOT, end: '2016-07-25', start: '2016-07-25' };
    expect(await read({ ...before, ...listOf('3023') })).not.toHaveProperty('notice');
    expect(await read({ ...HOT, ...listOf('13670') })).not.toHaveProperty('notice');
  });
});

describe('the notice of means', () => {
  it.each([
    ['temperature_max', 'P1M_T2M_X', 'maxima, not the highest'],
    ['temperature_min', 'P1M_T2M_N', 'minima, not the lowest'],
  ] as const)('says what a monthly %s is', async (element, property, words) => {
    serve({
      series: recordsOf(property, ['1941-01-01T00:00:00', '2026-11-01T00:00:00'], '105'),
      values: { [property]: rowsOf('105', ['2021-07-01'], [20]) },
    });
    const input = { element, end: '2021-07', interval: 'month', start: '2021-07' } as const;
    expect((await read({ ...listOf('105'), ...input })).notice).toBe(
      `Values are means of the daily ${words} temperature.`,
    );
  });
});

describe('a part that DWD does not deliver', () => {
  it('is left out when it is what the days cover', async () => {
    serve({ instead: { definitions: [down] } });
    const result = await read(AROUND);
    expect(result).toMatchObject({ day_definitions: [], stations_total: 6 });
    expect(result.notice).toBe(
      `${missingAt(4, 6)} day_definitions is empty, because DWD's definitions could not be read.`,
    );
  });

  it('is left out when it is the state of the stations', async () => {
    serve({ down: ['outlines'] });
    const result = await read({ ...FLOOD, ...listOf('105', '14313') });
    expect(result.stations.every((station) => !('state' in station))).toBe(true);
    expect(result.notice).toBe(
      `1 of 2 stations has missing values in this period; missing is not zero. ${RAIN_DAY} state is missing, because DWD's state boundaries could not be read.`,
    );
    // Nothing of the boundaries is in the result.
    expect(result.attribution).toEqual([DATA_CREDIT]);
  });

  it('leaves the gaps without their ends when it is the values around the period', async () => {
    serve({ instead: { P1D_RR: [undefined, down, down] } });
    const { notice, stations } = await read({ ...AROUND, start: '2021-07-14' });
    const [ahrbrueck, neuenahr, , , rodder] = stations;
    expect(ahrbrueck?.gaps).toEqual([{ missing: 4, open: false }]);
    expect(neuenahr?.gaps).toEqual([{ from: '2021-07-15', missing: 3, open: false }]);
    expect(rodder?.gaps).toEqual([{ missing: 1, open: false, to: '2021-07-14' }]);
    expect(notice).toContain(
      'DWD did not give the values before and after the period, so gaps that reach beyond it lack their from or to.',
    );
  });

  it.each([
    ['the list of stations', { down: ['sites'] }, AROUND],
    ['the inventory', { down: ['series'] }, AROUND],
    ['the values', { instead: { P1D_RR: [down] } }, AROUND],
    ['the boundaries of a state', { down: ['outlines'] }, { ...FLOOD, state: 'RP' }],
  ] as const)('ends the call when it is %s', async (_title, world, input) => {
    serve(world);
    expect(await errorOf(input)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'upstream_unavailable',
    });
  });
});

/** The error of a call as a client gets it, which has to say the same in both places. */
async function errorOf(input: Input) {
  const { data, isError, text } = await call(input);
  expect(isError, text).toBe(true);
  const { error } = data as {
    error: {
      code: number;
      data: { reason: string; recovery: { hint: string }; retryAfter?: number };
      message: string;
    };
  };
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)/g, '').replaceAll('`', '');
  expect(plain).toContain(error.message);
  expect(plain).toContain(error.data.recovery.hint);
  return {
    code: error.code,
    hint: error.data.recovery.hint,
    message: error.message,
    reason: error.data.reason,
  };
}

describe('a call that cannot be answered', () => {
  const { NotFound, ValidationError } = JsonRpcErrorCode;
  const IDS = listOf('105');
  const POINT = { latitude: 50.4838, longitude: 6.9845 };

  it.each<[string, Partial<Input>, string]>([
    ['no selection', {}, 'No place'],
    ['blank ones', { place: ' ', state: '', station_ids: [' ', ''] }, 'No place'],
    ['an empty list', { station_ids: [] }, 'No place'],
    ['a radius alone', { radius_km: 20 }, 'No place'],
    ['a place and a state', { place: 'Ahrbrück', state: 'RP' }, 'More than one'],
    ['a place and a list', { place: 'Ahrbrück', ...IDS }, 'More than one'],
    ['coordinates and a state', { ...POINT, state: 'RP' }, 'More than one'],
    ['coordinates and a list', { ...POINT, ...IDS }, 'More than one'],
    ['a state and a list', { state: 'RP', ...IDS }, 'More than one'],
    ['all of them', { place: 'Ahrbrück', state: 'RP', ...IDS }, 'More than one'],
  ])('has %s', async (_title, input, message) => {
    const error = await errorOf({ ...FLOOD, ...input });
    expect(error).toMatchObject({
      code: ValidationError,
      hint: 'Send one of these: a place or coordinates with radius_km, a state, or station_ids from dwd_find_stations.',
      reason: 'station_selection',
    });
    expect(error.message.startsWith(message)).toBe(true);
    expect(dwd.sent).toEqual([]);
  });

  it.each<[string, Partial<Input>]>([
    ['an empty list beside a state', { state: 'RP', station_ids: [] }],
    ['a blank state beside a list', { state: ' ', ...IDS }],
    ['a blank place beside a list', { place: '', ...IDS }],
  ])('is not one with %s', async (_title, input) => {
    serve();
    expect(idsOf(await read({ ...FLOOD, ...input }))).toContain('cdc:105');
  });

  it.each([
    ['10min', 'PT10M_RR', '2026-10-25', '2026-10-25', 150],
    ['10min', 'PT10M_RR', '2026-12-20T18:00', '2026-12-21T18:00', 145],
    ['day', 'P1D_RR', '2021-06-01', '2021-08-31', 92],
    ['hour', 'PT1H_RR', '2026-12-01', '2026-12-07', 168],
    // Clocks went back on the last of these days.
    ['hour', 'PT1H_RR', '2026-10-19', '2026-10-25', 169],
    ['month', 'P1M_RR', '2011-01', '2020-12', 120],
    ['year', 'P1Y_RR', '1871', '2020', 150],
  ] as const)('is none for the longest %s series, %s', async (...row) => {
    const [interval, property, start, end, count] = row;
    serve({
      definitions: [],
      series: recordsOf(property, ['1850-01-01T00:00:00', '2026-12-23T23:50:00'], '105'),
      values: { [property]: [] },
    });
    const input = { element: 'precipitation', end, interval, start } as const;
    expect((await read({ ...IDS, ...input })).times).toHaveLength(count);
  });

  it.each([
    ['10min', '2026-12-20T18:00', '2026-12-21T19:00', '24 hours', '10-minute'],
    ['10min', '2026-12-20', '2026-12-21', '24 hours', '10-minute'],
    ['day', '2021-06-01', '2021-09-01', '92 days', 'daily'],
    ['hour', '2026-12-01', '2026-12-08', '7 days', 'hourly'],
    ['hour', '2026-12-01', '2026-12-08T02:00', '7 days', 'hourly'],
    ['month', '2011-01', '2021-01', '120 months', 'monthly'],
    ['year', '1870', '2020', '150 years', 'yearly'],
  ] as const)('has too long a period: %s, %s to %s', async (interval, start, end, most, words) => {
    const error = await errorOf({ ...IDS, element: 'precipitation', end, interval, start });
    expect(error).toMatchObject({
      code: ValidationError,
      hint: 'Shorten the period to the length named in the message, or use dwd_get_observations for one station over a long period.',
      reason: 'period_too_long',
    });
    expect(error.message).toContain(` is longer than ${most}, the most for ${words} values.`);
    expect(dwd.sent).toEqual([]);
  });

  it.each<[string, string, number, Input]>([
    ['a place and coordinates', 'location_conflict', ValidationError, { ...AROUND, ...POINT }],
    ['one coordinate', 'location_conflict', ValidationError, { ...FLOOD, latitude: 50.5 }],
    ['a name of many towns', 'place_ambiguous', ValidationError, { ...FLOOD, place: 'Neustadt' }],
    ['a district', 'place_too_broad', ValidationError, { ...FLOOD, place: 'Landkreis Ahrweiler' }],
    ['no German state', 'state_not_found', NotFound, { ...FLOOD, state: 'Tirol' }],
    [
      'an element without hours',
      'element_not_in_interval',
      ValidationError,
      { ...FLOOD, ...IDS, element: 'snow_depth', interval: 'hour' },
    ],
    [
      'hourly wind_gust_max (archive-only)',
      'element_not_in_interval',
      ValidationError,
      { ...FLOOD, ...IDS, element: 'wind_gust_max', interval: 'hour' },
    ],
    [
      'hourly vapor_pressure (archive-only)',
      'element_not_in_interval',
      ValidationError,
      { ...FLOOD, ...IDS, element: 'vapor_pressure', interval: 'hour' },
    ],
    [
      'daily global_radiation (per-station-only)',
      'element_not_in_interval',
      ValidationError,
      { ...FLOOD, ...IDS, element: 'global_radiation', interval: 'day' },
    ],
    [
      'daily soil_moisture (observations-only)',
      'element_not_in_interval',
      ValidationError,
      { ...FLOOD, ...IDS, element: 'soil_moisture', interval: 'day' },
    ],
    [
      'a day that does not exist',
      'invalid_date',
      ValidationError,
      { ...FLOOD, ...IDS, end: '2021-02-29', start: '2021-02-01' },
    ],
    [
      'a start after the end',
      'invalid_date',
      ValidationError,
      { ...FLOOD, ...IDS, start: '2021-07-18' },
    ],
    [
      'no full hour',
      'invalid_date',
      ValidationError,
      { ...FLOOD, ...IDS, end: '2021-07-14T10:50', interval: 'hour', start: '2021-07-14T10:10' },
    ],
  ])('has %s: %s', async (_title, reason, code, input) => {
    dwd.answer(CLIMATE, ...times(3, usual()));
    expect(await errorOf(input)).toMatchObject({ code, reason });
  });

  it.each(['wind_gust_max', 'vapor_pressure'] as const)(
    'rejects archive-only hourly %s with element_not_in_interval and zero upstream requests',
    async (element) => {
      expect(await errorOf({ ...FLOOD, ...IDS, element, interval: 'hour' })).toMatchObject({
        code: ValidationError,
        reason: 'element_not_in_interval',
      });
      expect(dwd.sent).toEqual([]);
    },
  );

  it.each([
    'soil_moisture',
    'soil_moisture_sand',
    'potential_evapotranspiration',
    'frost_depth',
  ] as const)(
    'rejects daily soil element %s with element_not_in_interval and 0 upstream requests',
    async (element) => {
      expect(await errorOf({ ...FLOOD, ...IDS, element, interval: 'day' })).toMatchObject({
        code: ValidationError,
        reason: 'element_not_in_interval',
      });
      expect(dwd.sent).toEqual([]);
    },
  );

  it('says when hourly values end, where a period has none', async () => {
    const minutes = { end: '2021-07-14T10:50', start: '2021-07-14T10:10' };
    expect(await errorOf({ ...FLOOD, ...IDS, ...minutes, interval: 'hour' })).toMatchObject({
      message: 'No hourly value ends between start and end. They end on the full hour.',
    });
  });

  it('says when 10-minute values end, where a period has none (zero upstream requests)', async () => {
    const minutes = { end: '2026-12-20T10:09', start: '2026-12-20T10:01' };
    expect(await errorOf({ ...FLOOD, ...IDS, ...minutes, interval: '10min' })).toMatchObject({
      code: ValidationError,
      message:
        'No 10-minute value ends between start and end. They end every ten minutes, on the hour and at 10, 20, 30, 40 and 50 minutes past.',
      reason: 'invalid_date',
    });
    expect(dwd.sent).toEqual([]);
  });

  it('names a place that does not exist', async () => {
    serve();
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    expect(await errorOf({ ...FLOOD, place: 'Entenhausen' })).toMatchObject({
      code: NotFound,
      reason: 'place_not_found',
    });
  });

  it('has coordinates outside Germany', async () => {
    serve();
    dwd.answer(MAPS, ...times(4, cellsAnswer({})));
    expect(await errorOf({ ...FLOOD, latitude: 40, longitude: -20 })).toMatchObject({
      code: ValidationError,
      reason: 'outside_germany',
    });
  });

  it('names one station that does not exist among others', async () => {
    serve();
    const error = await errorOf({ ...FLOOD, ...listOf('105', '99999', '3490') });
    expect(error).toMatchObject({ code: NotFound, reason: 'station_not_found' });
    expect(error.message).toContain('99999');
  });

  it('has a number that is a climate station and another forecast point', async () => {
    serve({ sites: [...AHR_SITES, ...SITES] });
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    expect(await errorOf({ ...FLOOD, station_ids: ['10510'] })).toMatchObject({
      code: ValidationError,
      reason: 'station_id_ambiguous',
    });
  });

  it('has a limit above the maximum while such limits are not lowered', async () => {
    vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
    serve();
    const error = await errorOf({ ...AROUND, limit: 101 });
    expect(error).toMatchObject({ code: ValidationError, reason: 'limit_too_large' });
    expect(error.message).toBe("limit 101 is above this tool's maximum of 100.");
    expect((await read({ ...AROUND, limit: 100 })).stations).toHaveLength(6);
  });

  it('gets values in another unit', async () => {
    const inches = () => valuesAnswer('P1D_RR', rowsOf('105', FLOOD_DAYS, [1]), 'in');
    serve({ instead: { P1D_RR: [inches] } });
    expect(await errorOf(AROUND)).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      reason: 'upstream_changed',
    });
  });

  it.each<[string, Partial<Input>]>([
    ['radius_km', { radius_km: 0.9 }],
    ['radius_km', { radius_km: 150.1 }],
    ['limit', { limit: 0 }],
    ['limit', { limit: 2.5 }],
    ['offset', { offset: -1 }],
    ['station_ids', { station_ids: Array(1001).fill('cdc:105') }],
    ['station_ids', { station_ids: [`cdc:${'1'.repeat(200)}`] }],
    ['state', { state: 'x'.repeat(201) }],
    ['start', { start: '2'.repeat(201) }],
    ['interval', { interval: 'week' as 'day' }],
    ['quality', { quality: 'good' as 'all' }],
    ['element', { element: 'Föhn' as 'precipitation' }],
  ])('has a %s out of bounds: %o', async (field, input) => {
    const { data, isError } = await call({ ...FLOOD, ...IDS, ...input });
    expect(isError).toBe(true);
    expect(data).toMatchObject({
      error: {
        code: JsonRpcErrorCode.InvalidParams,
        data: { issues: [{ path: expect.arrayContaining([field]) }] },
      },
    });
    expect(dwd.sent).toEqual([]);
  });

  it.each<Partial<Input>>([
    { element: 'Niederschlag' as 'precipitation' },
    { element: 'PRECIPITATION' as 'precipitation' },
    { interval: 'Day' as 'day' },
    { interval: ' ' as 'day' },
    { quality: 'Doubtful' as 'doubtful' },
    { end: '17.07.2021', start: '12.7.2021' },
  ])('is none for another spelling: %o', async (input) => {
    serve();
    expect(await read({ ...FLOOD, ...IDS, ...input })).toMatchObject({
      element: 'precipitation',
      interval: 'day',
      times: FLOOD_DAYS,
    });
  });
});

describe('a call that DWD keeps waiting', () => {
  const late =
    (ms: number, answer: (request: Request) => Promise<Response>): Answer =>
    async (request) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      return answer(request);
    };
  /**
   * Lets started work go on until so many requests have gone out. The fake clock stands still, the event loop turns, and
   * on a busy machine it turns many times before a file has been read.
   */
  async function untilSent(count: number): Promise<void> {
    for (let turn = 0; turn < 100_000 && dwd.sent.length < count; turn++) {
      await pass(0);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(dwd.sent).toHaveLength(count);
  }
  const TIMEOUT = {
    settledAtMs: undefined as number | undefined,
    status: 'resolved',
    value: { code: JsonRpcErrorCode.Timeout, reason: 'upstream_timeout' },
  };

  it('ends after 30 seconds for one answer', async () => {
    serve({ instead: { P1D_RR: [never] } });
    const waiting = track(errorOf(AROUND));
    // Three lists, the values and the definitions.
    await untilSent(5);
    await pass(30_000);
    expect(waiting).toMatchObject({ ...TIMEOUT, settledAtMs: 30_000 });
  });

  it('ends after 45 seconds in all', async () => {
    serve({ instead: { P1D_RR: [never], series: [late(20_000, usual())] } });
    const waiting = track(errorOf(AROUND));
    await untilSent(3);
    await pass(20_000);
    await untilSent(5);
    await pass(25_000);
    expect(waiting).toMatchObject({ ...TIMEOUT, settledAtMs: 45_000 });
  });

  it('finds the values when it is repeated', async () => {
    serve({ instead: { P1D_RR: [late(40_000, usual())] } });
    const first = track(errorOf(AROUND));
    await untilSent(5);
    await pass(30_000);
    expect(first).toMatchObject({ ...TIMEOUT, settledAtMs: 30_000 });
    const second = track(read(AROUND));
    await untilSent(6);
    await pass(10_000);
    // The values are not asked for again, only the end of the gaps.
    await untilSent(7);
    await vi.waitFor(() => expect(second.status).toBe('resolved'));
    expect(second.value?.stations).toHaveLength(6);
    expect((await asked()).filter((what) => what === 'P1D_RR')).toHaveLength(2);
  });

  it('is turned away when two requests run and thirty wait', async () => {
    const property = 'P1M_RR';
    serve(
      {
        instead: { [property]: [undefined, ...Array<Answer>(44).fill(never)] },
        series: recordsOf(property, ['1941-01-01T00:00:00', '2026-11-01T00:00:00'], '105'),
        values: { [property]: rowsOf('105', ['1960-01-01'], [1]) },
      },
      60,
    );
    const january = (year: number): Input => ({
      ...listOf('105'),
      element: 'precipitation',
      end: `${year}-01`,
      interval: 'month',
      start: `${year}-01`,
    });
    // The lists are there for all after a first call.
    await read(january(1960));
    const caller = new AbortController();
    const calls = Array.from({ length: 44 }, (_none, more) =>
      track(call(january(1961 + more), caller.signal)),
    );
    const refused = () => calls.filter(({ status }) => status === 'resolved');
    await vi.waitFor(() => expect(refused()).toHaveLength(44 - 32));
    for (const { value } of refused()) {
      expect(value?.data).toMatchObject({
        error: {
          code: JsonRpcErrorCode.RateLimited,
          data: { reason: 'server_busy', retryAfter: expect.any(Number) },
        },
      });
    }
    caller.abort();
    await pass(1000);
  });

  it('is cancelled at DWD when the caller gives up', async () => {
    serve({ instead: { definitions: [never], P1D_RR: [never] } });
    const caller = new AbortController();
    const cancelled = track(call(AROUND, caller.signal));
    await untilSent(5);
    const open = dwd.sent.slice(-2);
    expect((await asked()).slice(0, 2)).toEqual(['P1D_RR', 'definitions']);
    expect(open.map(({ request }) => request.signal.aborted)).toEqual([false, false]);
    caller.abort();
    await vi.waitFor(() => expect(cancelled.status).toBe('resolved'));
    expect(open.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
    expect(cancelled.value?.data).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});

it('a SQL table that cannot be made leaves the result as it is, with a word on it', async () => {
  serve();
  const plain = await read(AROUND);
  const staged = await read({ ...AROUND, stage: true });
  expect(staged.notice?.startsWith(`${plain.notice} SQL tables are not available`)).toBe(true);
  expect({ ...staged, notice: plain.notice }).toEqual(plain);
});

/** The result that the text says, with every value as text. What the text gives as not available is left out. */
function readBack(blocks: readonly ReadBlock[], quote: ReadBlock | undefined, trailer: string) {
  type Fields = Record<string, any>;
  const sections = new Map<string, ReadBlock[]>();
  let section: ReadBlock[] = [];
  for (const block of blocks) {
    if (block.kind === 'heading') {
      section = [];
      sections.set(block.text.replace(/^Values .*/, 'Values'), section);
    } else section.push(block);
  }
  const isThere = ([, text]: readonly [string, string]) => text !== 'not available';
  const facts = (heading: string, names: Readonly<Record<string, string>>): Fields => {
    const list = sections.get(heading)?.find((block) => block.kind === 'list');
    const items = list?.items ?? [];
    return Object.fromEntries(
      items.map(({ label = '', text }) => [names[label] ?? label, text] as const).filter(isThere),
    );
  };
  const table = (heading: string, names: Readonly<Record<string, string>> = {}): Fields[] => {
    const found = sections.get(heading)?.find((block) => block.kind === 'table');
    return (found?.rows ?? []).map((cells) => {
      const entries = cells.map((cell, at): [string, string] => {
        const column = found?.header[at] ?? '';
        return [names[column.replace(/ \(.*/, '')] ?? column, cell];
      });
      return Object.fromEntries(entries.filter(isThere));
    });
  };
  const paragraph = (heading: string, label: string) =>
    sections
      .get(heading)
      ?.filter((block) => block.kind === 'paragraph')
      .find((block) => block.label === label)?.text;

  const { First, Last, ...result } = facts('Stations compared', {
    Element: 'element',
    'First time': 'First',
    Interval: 'interval',
    'Last time': 'Last',
    Meaning: 'meaning',
    Stations: 'stations_total',
    'Stations outside their record, left out': 'stations_outside_record',
    'Stations with missing values': 'stations_with_missing',
    Unit: 'unit',
  });
  if (sections.has('Place')) {
    const { also_matches, ...place } = facts('Place', {
      'Also matches': 'also_matches',
      District: 'district',
      Kind: 'kind',
      Latitude: 'latitude',
      Longitude: 'longitude',
      'Matched by': 'matched_by',
      Name: 'name',
      Sent: 'input',
      State: 'state',
    });
    result.resolved = {
      ...place,
      also_matches: also_matches === 'nothing else' ? [] : also_matches.split('; '),
    };
  }

  // Times go down or across. Either way a cell is found by its station and its time.
  const cells = new Map<string, string>();
  const rows = table('Values');
  const listed = paragraph('Values', 'Times');
  const isLong = rows[0] !== undefined && 'Time' in rows[0];
  for (const { Station, Time, ...others } of rows) {
    for (const [other, cell] of Object.entries(others)) {
      cells.set(isLong ? `${other} at ${Time}` : `${Station} at ${other}`, cell);
    }
  }
  const across = Object.keys(rows[0] ?? {}).filter((column) => column !== 'Station');
  result.times = listed?.split(', ').filter((time) => time !== 'none') ?? across;
  if (isLong) result.times = rows.map(({ Time }) => Time);
  expect([First, Last]).toEqual([result.times.at(0), result.times.at(-1)]);

  const QUALITY = {
    Flag: 'flag',
    Level: 'level',
    Time: 'time',
  };
  const GAP = { From: 'from', Open: 'open', To: 'to', 'Values missing': 'missing' };
  const meanings = table('Quality legend', { Code: 'code', Meaning: 'text' });
  if (meanings.length) {
    result.quality_legend = {
      flags: meanings.filter(({ Kind }) => Kind === 'Flag').map(({ Kind, ...entry }) => entry),
      levels: meanings.filter(({ Kind }) => Kind === 'Level').map(({ Kind, ...entry }) => entry),
    };
  }
  const ofStation = (heading: string, names: Readonly<Record<string, string>>, title: string) =>
    table(heading, names)
      .filter(({ Station }) => Station === title)
      .map(({ Station: _title, ...fields }) => fields);
  result.stations = table('Stations', {
    Distance: 'distance_km',
    Elevation: 'elevation_m',
    Id: 'id',
    Latitude: 'latitude',
    Longitude: 'longitude',
    Missing: 'missing',
    State: 'state',
    Station: 'name',
    Total: 'total',
  }).map((station) => {
    const title = `${station.name} (${station.id})`;
    const shown = result.times.map((time: string) => cells.get(`${title} at ${time}`));
    // A missing value is told from an hour of the night, and neither from zero alone.
    const lost = shown.filter((cell: string) => cell === 'missing');
    expect(lost).toHaveLength(Number(station.missing));
    return {
      ...station,
      gaps: ofStation('Gaps', GAP, title),
      quality: ofStation('Quality of single values', QUALITY, title),
      values: shown.map((cell: string) => (/^(missing|night)$/.test(cell) ? 'null' : cell)),
    };
  });
  result.day_definitions = table('What a day covers', {
    'As DWD gives it': 'text',
    Covers: 'covers',
    From: 'from',
    Stations: 'station_ids',
    To: 'to',
  }).map((definition) => ({ ...definition, station_ids: definition.station_ids.split(', ') }));
  const next = paragraph('Quality of single values', 'Next offset');
  if (next !== undefined) result.next_offset = next;
  const credits = sections.get('Credits')?.find((block) => block.kind === 'list');
  result.attribution = credits?.items.map(({ text }) => text);
  if (quote && 'text' in quote) result.notice = quote.text;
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

describe('the text of a result', () => {
  /** Reads all texts at once, which takes one process of the parser. */
  async function expectSame(results: readonly Awaited<ReturnType<typeof get>>[]) {
    const quotes = results.map(({ trailer }) => /^>.*$/m.exec(trailer)?.[0] ?? '');
    const blocks = readMarkdown([...results.map(({ text }) => text), ...quotes]);
    for (const [index, { data, trailer }] of results.entries()) {
      const [quote] = blocks[results.length + index] ?? [];
      expect(readBack(blocks[index] ?? [], quote, trailer)).toEqual(asText(data));
    }
  }

  it('says all that the structured content does, with times across or down', async () => {
    serve();
    const wide = await get({ ...AROUND, quality: 'all' });
    const long = await get({ ...AROUND, limit: 3 });
    expect(wide.text).toContain('| Station | 2021-07-12 |');
    expect(long.text).toContain('| Time | Ahrbrück');
    await expectSame([
      wide,
      long,
      await get({ ...AROUND, limit: 2, offset: 2 }),
      await get({ ...AROUND, offset: 9 }),
      await get({ ...FLOOD, state: 'RP' }),
      await get({ ...FLOOD, ...listOf('161', '105') }),
      await get({ ...AROUND, end: '2027-01-02', start: '2026-12-29' }),
    ]);
  });

  it('says it for awkward names, remarks, doubtful values and a gap without ends', async () => {
    const remark =
      'Im Zeitraum 1.3.2021 - 30.9.2021 fehlerbehaftete Messwerte.<a href="https://opendata.dwd.de/climate_environment/CDC/help/Hinweis_Raine_Firmwareproblem_2021.txt">Weitere Erläuterungen:Hinweis</a>';
    const [andernach, ...others] = AHR_SITES;
    if (!andernach) throw new Error('There is no first station.');
    serve({
      definitions: [
        ['161', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, 'Tagessumme | *neu*', remark],
        ...AHR_DEFINITIONS,
      ],
      series: AHR_SERIES.map(([code, property, first, last]) => [
        code,
        property,
        code === '161' ? '2021-07-15T00:00:00' : first,
        code === '4219' ? '2021-07-14T00:00:00' : last,
      ]),
      sites: [['161', 'Berg | *Tal* [1]', ...andernach.slice(2)] as unknown as SiteRow, ...others],
      values: {
        P1D_RR: [
          { code: '161', flag: 5, level: '', stamp: '2021-07-16', value: 0 },
          { code: '161', flag: 7, level: 1, stamp: '2021-07-17', value: 1.5 },
          { code: '4219', flag: '-999', level: 9, stamp: '2021-07-12', value: 0 },
        ],
      },
    });
    const input = { ...FLOOD, ...listOf('161', '4219', '105') };
    const result = await get(input);
    expect(result.data.stations.map(({ gaps }) => gaps)).toEqual([
      [{ missing: 4, open: false, to: '2021-07-15' }],
      [{ from: '2021-07-13', missing: 5, open: true }],
      [{ missing: 6, open: true }],
    ]);
    await expectSame([result, await get({ ...input, quality: 'all', stage: true })]);
  });

  it('says it for hours of sunshine, where night, missing and zero differ', async () => {
    const stamps = hoursFrom('2021-07-13T23', '2021-07-14T22');
    const minutes = stamps.map((stamp) => {
      const hour = Number(stamp.slice(11, 13));
      const isThere = hour >= 3 && hour <= 20 && hour !== 9;
      return isThere ? (hour < 6 ? 0 : 20) : undefined;
    });
    serve({
      definitions: [],
      series: recordsOf('PT1H_SD', ['1951-01-01T03:00:00', '2026-12-23T23:00:00'], '105', '3490'),
      values: { PT1H_SD: [...rowsOf('105', stamps, minutes), ...rowsOf('3490', stamps, [])] },
    });
    const day = { end: '2021-07-14', start: '2021-07-14' };
    const input = { ...day, element: 'sunshine', interval: 'hour' } as const;
    const result = await get({ ...input, ...listOf('105', '3490') });
    const row = (time: string) =>
      result.text.split('\n').find((line) => line.startsWith(`| ${time}`)) ?? '';
    expect(row('2021-07-14T02').endsWith('| night | night |')).toBe(true);
    expect(row('2021-07-14T03').endsWith('| 0 | missing |')).toBe(true);
    expect(row('2021-07-14T09').endsWith('| missing | missing |')).toBe(true);
    expect(row('2021-07-14T10').endsWith('| 0.33 | missing |')).toBe(true);
    await expectSame([result]);
  });

  it('says it for 10-minute values, including quality flags, notices and unpublished periods', async () => {
    const stamps = ['2026-12-23T23:40:00', '2026-12-23T23:50:00', '2026-12-24T00:00:00'];
    serve({
      definitions: [],
      series: recordsOf('PT10M_RR', ['2001-11-01T00:00:00', '2026-12-22T23:50:00'], '105', '3490'),
      values: {
        PT10M_RR: [
          { code: '105', flag: 11, level: 2, stamp: '2026-12-23T23:40:00', value: 0 },
          { code: '105', flag: 11, level: 2, stamp: '2026-12-23T23:50:00', value: 0.4 },
          { code: '105', flag: 11, level: 2, stamp: '2026-12-24T00:00:00', value: 0.2 },
          { code: '3490', flag: 5, level: 2, stamp: '2026-12-23T23:40:00', value: 1.5 },
        ],
      },
    });
    const recent = await get({
      ...listOf('105', '3490'),
      element: 'precipitation',
      end: '2026-12-24T00:00Z',
      interval: '10min',
      quality: 'all',
      start: '2026-12-23T23:40Z',
    });
    expect(recent.data.times).toEqual(stamps.map((stamp) => `${stamp}Z`));
    expect(recent.data.stations[0]).toMatchObject({
      missing: 0,
      total: 0.6,
      values: [0, 0.4, 0.2],
    });

    const unpublished = await get({
      ...listOf('105'),
      element: 'precipitation',
      end: '2026-12-24T08:00Z',
      interval: '10min',
      start: '2026-12-24T06:00Z',
    });
    expect(unpublished.data).toMatchObject({ stations: [], times: [] });
    await expectSame([recent, unpublished]);
  });
});

describe('10-minute comparisons', () => {
  const FLAGS_NOTICE =
    'DWD does not explain some quality flags of 10-minute values, so doubtful ones may not be picked out.';
  const DAILY_ONLY_NOTICE =
    'Gauges read once a day (daily-only) have no 10-minute values and are not included.';
  const TEN_SPAN = ['2001-11-01T00:00:00', '2026-12-23T23:50:00'] as const;

  const tenMinStamps = (first: string, count: number): string[] => {
    const start = Date.parse(`${first}Z`);
    return Array.from({ length: count }, (_none, index) =>
      new Date(start + index * 600_000).toISOString().slice(0, 19),
    );
  };

  it.each([
    ['temperature', 'PT10M_T2M', '°C', 4.5, 4.5, false],
    ['temperature_max', 'PT10M_T2M_X', '°C', 5.1, 5.1, false],
    ['temperature_min', 'PT10M_T2M_N', '°C', 3.9, 3.9, false],
    ['ground_temperature_min', 'PT10M_T5CM_N', '°C', 1.2, 1.2, false],
    ['precipitation', 'PT10M_RR', 'mm', 0.3, 0.3, true],
    ['sunshine', 'PT10M_SD', 'h', 0.167, 0.167, true],
    ['wind_speed', 'PT10M_F', 'km/h', 5, 18, false],
    ['wind_gust_max', 'PT10M_F_X', 'km/h', 10, 36, false],
    ['wind_direction', 'PT10M_D', '°', 240, 240, false],
    ['humidity', 'PT10M_RF', '%', 82, 82, false],
    ['dew_point', 'PT10M_TD', '°C', 2.1, 2.1, false],
    ['pressure_station', 'PT10M_PP', 'hPa', 985.4, 985.4, false],
  ] as const)(
    'supports all 12 10-minute elements: %s (%s)',
    async (element, property, unit, raw, served, summed) => {
      const stamps = tenMinStamps('2026-12-10T10:00:00', 2);
      serve({
        series: recordsOf(property, TEN_SPAN, '105'),
        values: {
          [property]: stamps.map((stamp) => ({
            code: '105',
            flag: 11,
            level: 2,
            stamp,
            value: raw,
          })),
        },
      });
      const result = await read({
        ...listOf('105'),
        element,
        end: '2026-12-10T10:10Z',
        interval: '10min',
        start: '2026-12-10T10:00Z',
      });
      expect(result).toMatchObject({
        day_definitions: [],
        element,
        interval: '10min',
        times: ['2026-12-10T10:00:00Z', '2026-12-10T10:10:00Z'],
        unit,
      });
      expect(result.stations[0]?.values).toEqual([served, served]);
      if (summed) {
        expect(result.stations[0]?.total).toBe(Number((served * 2).toFixed(3)));
      } else {
        expect(result.stations[0]).not.toHaveProperty('total');
      }
      expect(result.notice).toContain(FLAGS_NOTICE);
      // Historical (>48h old): no unchecked/recent notice.
      expect(result.notice).not.toContain('unchecked');
      if (element === 'precipitation') expect(result.notice).toContain(DAILY_ONLY_NOTICE);
      else expect(result.notice).not.toContain('daily-only');
      // Never fetches day_definitions or solar-time definitions for 10min.
      expect((await asked()).filter((what) => what === 'definitions')).toEqual([]);
    },
  );

  it.each([
    'snow_depth',
    'fresh_snow',
    'snow_water_equivalent',
    'wind_force',
    'vapor_pressure',
    'pressure_sea_level',
    'cloud_cover',
    'soil_temperature_5cm',
    'soil_temperature_10cm',
    'soil_temperature_20cm',
    'soil_temperature_50cm',
    'soil_temperature_100cm',
    'global_radiation',
    'soil_moisture',
    'soil_moisture_sand',
    'potential_evapotranspiration',
    'frost_depth',
  ] as const)(
    'rejects %s in interval 10min with element_not_in_interval and 0 upstream requests',
    async (element) => {
      const error = await errorOf({
        ...listOf('105'),
        element,
        end: '2026-12-20T12:00Z',
        interval: '10min',
        start: '2026-12-20T10:00Z',
      });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'element_not_in_interval',
      });
      expect(dwd.sent).toEqual([]);
    },
  );

  it.each([
    ['circle by place', { place: 'Ahrbrück', radius_km: 25 }],
    ['state', { state: 'RP' }],
    ['station_ids', listOf('105', '3490')],
  ] as const)(
    'works across %s selection and normalizes 10min interval spellings',
    async (_, sel) => {
      const stamps = tenMinStamps('2026-12-10T10:00:00', 3);
      serve({
        series: recordsOf('PT10M_RR', TEN_SPAN, '105', '3490'),
        values: {
          PT10M_RR: [
            ...rowsOf('105', stamps, [0.1, 0.2, 0.3]),
            ...rowsOf('3490', stamps, [1, 0, 0]),
          ],
        },
      });
      const result = await read({
        ...sel,
        element: 'precipitation',
        end: '2026-12-10T10:20Z',
        interval: '10 min' as '10min',
        start: '2026-12-10T10:00Z',
      });
      expect(result.interval).toBe('10min');
      expect(result.stations).toHaveLength(2);
      expect(result.times).toEqual(stamps.map((stamp) => `${stamp}Z`));
      expect(result.notice).toContain(DAILY_ONLY_NOTICE);
      expect(result.notice).toContain(FLAGS_NOTICE);
    },
  );

  it('keeps 10-minute sunshine at night as real values and counts missing nights as missing', async () => {
    // 00:00..00:30 UTC is night; live PT10M_SD emits 0 for night rows, so missing must NOT become night.
    const stamps = tenMinStamps('2026-12-10T00:00:00', 4);
    serve({
      series: recordsOf('PT10M_SD', TEN_SPAN, '105'),
      values: {
        PT10M_SD: [
          { code: '105', flag: 11, level: 2, stamp: stamps[0] ?? '', value: 0 },
          { code: '105', flag: 11, level: 2, stamp: stamps[2] ?? '', value: 0 },
          { code: '105', flag: 11, level: 2, stamp: stamps[3] ?? '', value: 0 },
        ],
      },
    });
    const { data, text } = await get({
      ...listOf('105'),
      element: 'sunshine',
      end: '2026-12-10T00:30Z',
      interval: '10min',
      start: '2026-12-10T00:00Z',
    });
    expect(data.stations[0]).toMatchObject({
      gaps: [{ from: '2026-12-10T00:10:00Z', missing: 1, open: false, to: '2026-12-10T00:10:00Z' }],
      missing: 1,
      values: [0, null, 0, 0],
    });
    expect(text).toContain('| missing |');
    expect(text).not.toContain('| night |');
    expect(data.notice).not.toContain('21:00 to 02:00');
    expect((await asked()).filter((what) => what === 'definitions')).toEqual([]);
  });

  it('does not truncate recent 10-minute values behind a lagging inventory and emits recent notice', async () => {
    // Fake clock: 2026-12-24T09:00:00Z. Inventory lags >28h at 2026-12-22T23:50:00Z.
    const stamps = tenMinStamps('2026-12-24T05:00:00', 4);
    serve({
      series: recordsOf('PT10M_T2M', ['2001-11-01T00:00:00', '2026-12-22T23:50:00'], '105'),
      values: {
        PT10M_T2M: stamps.map((stamp, index) => ({
          code: '105',
          flag: 11,
          level: 2,
          stamp,
          value: 2 + index,
        })),
      },
    });
    const result = await read({
      ...listOf('105'),
      element: 'temperature',
      end: '2026-12-24T05:30Z',
      interval: '10min',
      quality: 'all',
      start: '2026-12-24T05:00Z',
    });
    expect(result.times).toEqual(stamps.map((stamp) => `${stamp}Z`));
    expect(result.stations[0]?.values).toEqual([2, 3, 4, 5]);
    expect(result).toMatchObject({
      quality_legend: {
        flags: [{ code: 11, text: 'not explained by DWD' }],
        levels: [{ code: 2, text: 'checked with individually defined criteria' }],
      },
    });
    expect(result.notice).toContain('unchecked');
    expect(result.notice).toContain('2026-12-24T05:30:00Z');
    expect(result.notice).toContain('dwd_get_observations');
    expect(result.notice).toContain(FLAGS_NOTICE);
    expect(result.notice).not.toContain('later times are left out');
  });

  it('uses dedicated 10min unpublished wording for partial and empty recent windows', async () => {
    // Fake clock: 2026-12-24T09:00:00Z. Inventory lags at 2026-12-22T23:50:00Z.
    const partialStamps = tenMinStamps('2026-12-24T05:00:00', 3);
    serve({
      series: recordsOf('PT10M_RR', ['2001-11-01T00:00:00', '2026-12-22T23:50:00'], '105', '3490'),
      values: {
        PT10M_RR: [
          ...rowsOf('105', partialStamps, [0.1, 0.2, 0.3]),
          ...rowsOf('3490', partialStamps.slice(0, 2), [0.5, 0.5]),
        ],
      },
    });
    // Partial: asked up to 09:00Z (now), WFS ends at 05:20Z. Station 3490 misses 05:20Z -> open: true without wasted after probe!
    const partial = await read({
      ...listOf('105', '3490'),
      element: 'precipitation',
      end: '2026-12-24T09:00Z',
      interval: '10min',
      start: '2026-12-24T05:00Z',
    });
    expect(partial.times).toEqual(partialStamps.map((stamp) => `${stamp}Z`));
    expect(partial.stations[1]?.gaps).toEqual([
      { from: '2026-12-24T05:20:00Z', missing: 1, open: true },
    ]);
    expect(partial.notice).toContain(
      "The newest 10-minute value on DWD's map server is 2026-12-24T05:20:00Z, and later times are left out; the newest values are unchecked and lag behind real time, and dwd_get_observations with interval 10min has newer values for a single station.",
    );
    expect(partial.notice).not.toContain('adds a 10min');
    // Only 1 PT10M_RR fetch (the main set; no redundant after-period gap probe because asked.to >= now!).
    expect((await asked()).filter((what) => what === 'PT10M_RR')).toHaveLength(1);

    // Completely unpublished (like live 2027-01-01/02 when WFS stops at 2026-12-31T23:50Z).
    const empty = await read({
      ...listOf('105'),
      element: 'precipitation',
      end: '2026-12-24T09:00Z',
      interval: '10min',
      start: '2026-12-24T06:00Z',
    });
    expect(empty).toMatchObject({
      stations: [],
      stations_outside_record: 1,
      stations_total: 0,
      times: [],
    });
    expect(empty.notice).toContain(
      "No 10-minute value is published on DWD's map server for this period yet; DWD's inventory, which can be more than a day old, ends at 2026-12-22T23:50:00Z. For a single station, dwd_get_observations with interval 10min has newer unchecked values.",
    );
    expect(empty.notice).not.toContain('adds a 10min');
  });

  it('keeps historical all-outage 10-minute windows complete using inventory newest', async () => {
    serve({
      series: recordsOf('PT10M_RR', TEN_SPAN, '105', '3490'),
      values: { PT10M_RR: [] },
    });
    const result = await read({
      ...listOf('105', '3490'),
      element: 'precipitation',
      end: '2021-07-14T12:20Z',
      interval: '10min',
      start: '2021-07-14T12:00Z',
    });
    expect(result.times).toEqual([
      '2021-07-14T12:00:00Z',
      '2021-07-14T12:10:00Z',
      '2021-07-14T12:20:00Z',
    ]);
    expect(result.stations).toHaveLength(2);
    expect(result.stations_with_missing).toBe(2);
    expect(result.stations[0]?.values).toEqual([null, null, null]);
  });

  it('stages 10-minute rows with accurate 10-minute time and site column descriptions', async () => {
    const stamps = tenMinStamps('2026-12-10T23:50:00', 3); // crosses UTC midnight
    serve({
      series: recordsOf('PT10M_RR', TEN_SPAN, '105'),
      values: {
        PT10M_RR: [
          { code: '105', flag: 11, level: 2, stamp: stamps[0] ?? '', value: 0.1 },
          { code: '105', flag: 11, level: 2, stamp: stamps[1] ?? '', value: 0.2 },
        ],
      },
    });
    const accessor = await import('@/services/canvas/canvas-accessor.js');
    let captured:
      | {
          columns: readonly { description?: string; name: string; type: string; unit?: string }[];
          rowCount: number;
          rows: Record<string, unknown>[];
          title: string;
        }
      | undefined;
    vi.spyOn(accessor, 'getSqlTables').mockReturnValue({
      queries: {} as never,
      tables: {
        stage: async (_ctx: unknown, req: StageRequest) => {
          captured = {
            columns: req.columns,
            rowCount: req.rowCount,
            rows: [...req.rows],
            title: req.title,
          };
          return {
            columns: req.columns,
            expiresAt: '2026-12-24T10:00:00Z',
            name: 'dwd_compare_10min_1',
            rowCount: req.rowCount,
            source: req.title,
          };
        },
      } as never,
    });

    const { data, text } = await get({
      ...listOf('105'),
      element: 'precipitation',
      end: '2026-12-11T00:10Z',
      interval: '10min',
      stage: true,
      start: '2026-12-10T23:50Z',
    });
    expect(captured).toBeDefined();
    expect(captured?.title).toBe(
      '10-minute precipitation at 1 station, 2026-12-10T23:50:00Z to 2026-12-11T00:10:00Z',
    );
    expect(captured?.columns.find(({ name }) => name === 'time')).toEqual({
      description: 'End of the 10-minute interval, in UTC.',
      name: 'time',
      type: 'TIMESTAMP',
    });
    expect(captured?.columns.find(({ name }) => name === 'latitude')?.description).toContain(
      '10-minute interval',
    );
    expect(captured?.rowCount).toBe(3);
    expect(captured?.rows).toEqual([
      expect.objectContaining({
        flag: 11,
        level: 2,
        station_id: 'cdc:105',
        time: new Date('2026-12-10T23:50:00Z'),
        value: 0.1,
      }),
      expect.objectContaining({
        flag: 11,
        level: 2,
        station_id: 'cdc:105',
        time: new Date('2026-12-11T00:00:00Z'),
        value: 0.2,
      }),
      expect.objectContaining({
        flag: null,
        level: null,
        station_id: 'cdc:105',
        time: new Date('2026-12-11T00:10:00Z'),
        value: null,
      }),
    ]);
    expect(data.table?.name).toBe('dwd_compare_10min_1');
    expect(text).toContain('dwd_compare_10min_1');
  });

  it('reuses cached 10-minute values across pages and handles offset past the end', async () => {
    const stamps = tenMinStamps('2026-12-10T10:00:00', 2);
    serve({
      series: recordsOf('PT10M_T2M', TEN_SPAN, '105', '3490', '6327'),
      values: {
        PT10M_T2M: [
          ...rowsOf('105', stamps, [3.1, 3.2]),
          ...rowsOf('3490', stamps, [4.1, 4.2]),
          ...rowsOf('6327', stamps, [5.1, 5.2]),
        ],
      },
    });
    const base = {
      ...listOf('105', '3490', '6327'),
      element: 'temperature' as const,
      end: '2026-12-10T10:10Z',
      interval: '10min' as const,
      limit: 2,
      start: '2026-12-10T10:00Z',
    };
    const p1 = await read(base);
    expect(idsOf(p1)).toEqual(['cdc:105', 'cdc:3490']);
    expect(p1.next_offset).toBe(2);
    const p2 = await read({ ...base, offset: 2 });
    expect(idsOf(p2)).toEqual(['cdc:6327']);
    expect(p2).not.toHaveProperty('next_offset');
    const past = await read({ ...base, offset: 10 });
    expect(past.stations).toEqual([]);
    expect(past.notice).toContain('offset 10 is past the end: the selection has 3 stations.');
    // Only 1 PT10M_T2M fetch across all three pages.
    expect((await asked()).filter((what) => what === 'PT10M_T2M')).toHaveLength(1);
  });

  it('preserves relocation move, overlap and outside-area notices in 10-minute comparisons', async () => {
    // 2021-07-13T23:50Z..2021-07-15T00:10Z = 147 steps (<=150), spanning 3 UTC dates (13, 14, 15).
    const stamps = tenMinStamps('2021-07-13T23:50:00', 147);
    serve({
      series: recordsOf('PT10M_RR', TEN_SPAN, '105'),
      sites: [
        ['105', 'Ahrbrück', '2011-06-01', '2021-07-14', '6.9711', '50.4844', '195'],
        ['105', 'Ahrbrück', '2021-07-14', '2021-07-14', '6.972', '50.485', '198'],
        ['105', 'Ahrbrück', '2021-07-15', '2026-12-31', '7.1', '51', '270'],
      ],
      values: { PT10M_RR: rowsOf('105', stamps, 0.1) },
    });
    const { data, trailer } = await get({
      element: 'precipitation',
      end: '2021-07-15T00:10Z',
      interval: '10min',
      place: 'Ahrbrück',
      radius_km: 25,
      start: '2021-07-13T23:50Z',
    });
    for (const surface of [data.notice, trailer]) {
      expect(surface).toContain('Ahrbrück (cdc:105) moved during this period.');
      expect(surface).toContain('overlap');
      expect(surface).toContain('2021-07-14');
      expect(surface).toContain('outside the selected area');
      expect(surface).toContain('2021-07-15');
      expect(surface).toContain(DAILY_ONLY_NOTICE);
      expect(surface).toContain(FLAGS_NOTICE);
    }
  });
});
