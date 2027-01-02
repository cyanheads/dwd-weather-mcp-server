/**
 * @fileoverview `dwd_get_station_climate` through its whole contract, with DWD's servers as the only fake: ranks within a
 * record, why a date has none, the years a record lacks, today's unchecked value beside the ranking, normals, and what is
 * left when one source fails. Freiburg's daily maxima are rows DWD served on 24 December 2026; ranks are counted by hand.
 * @module tests/tools/get-station-climate.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound, nowFile } from '../helpers/climate-files.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { cellsAnswer, MAPS } from '../helpers/fake-map.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  valuesAnswer,
} from '../helpers/measurement-server.js';
import {
  NORMALS,
  type NormalsMeasure,
  normalsAnswer,
  normalsFile,
} from '../helpers/normals-files.js';
import { publishedInput } from '../helpers/published-schema.js';
import { type ReadBlock, type ReadItem, readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import {
  CATALOGUE,
  CLIMATE,
  type ClimateLists,
  catalogueAnswer,
  listAsked,
  PAIRS,
  type SeriesRow,
  SITES,
  type SiteRow,
  times,
} from '../helpers/station-server.js';
import {
  measuredTenMinutes,
  newestTenMinutes,
  type TenMinuteValue,
  tenMinutes,
} from '../helpers/ten-minute-values.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();
await keepPlaceIndex();

type GetStationClimate =
  typeof import('@/mcp-server/tools/definitions/get-station-climate.tool.js')['getStationClimate'];
type Input = Parameters<typeof runToolContract<GetStationClimate>>[1];

/** Each test has the tool of a process that has just started. */
let tool: GetStationClimate;
async function startTool(): Promise<void> {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-station-climate.tool.js'))
    .getStationClimate;
}
beforeEach(startTool);
afterEach(() => {
  vi.unstubAllEnvs();
});

const STATIONS: readonly SiteRow[] = [
  ...SITES,
  ['3023', 'Lingen', '1950-12-01', '2020-12-31', '7.3081', '52.5181', '22'],
];
const NEWEST_DAY = '2026-12-23T00:00:00';
const TEN_MINUTES = ['2001-11-01T00:00:00', '2026-12-23T09:00:00'] as const;
const RECORDS: readonly SeriesRow[] = [
  ['1443', 'P1D_T2M_X', '1881-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_T2M_N', '1881-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_RR', '1874-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_RF', '1949-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_F_X', '1949-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1M_T2M_X', '1881-01-01T00:00:00', '2026-11-01T00:00:00'],
  ['1443', 'P1M_T2M_N', '1881-01-01T00:00:00', '2026-11-01T00:00:00'],
  ['1443', 'P1M_T2M', '2023-01-01T00:00:00', '2026-11-01T00:00:00'],
  ['1443', 'P1M_RR', '2023-01-01T00:00:00', '2026-11-01T00:00:00'],
  ['1443', 'P1M_SD_S', '2023-01-01T00:00:00', '2026-11-01T00:00:00'],
  ['1443', 'P1Y_T2M_X', '1881-01-01T00:00:00', '2025-01-01T00:00:00'],
  ['1443', 'P1Y_T2M', '1905-01-01T00:00:00', '2025-01-01T00:00:00'],
  ['1443', 'P1Y_RR', '1905-01-01T00:00:00', '2025-01-01T00:00:00'],
  ['1443', 'PT10M_T2M_X', ...TEN_MINUTES],
  ['1443', 'PT10M_T2M_N', ...TEN_MINUTES],
  ['1443', 'PT10M_F_X', ...TEN_MINUTES],
  ['1443', 'PT10M_RR', ...TEN_MINUTES],
  ['1346', 'P1D_T2M_X', '1945-01-01T00:00:00', NEWEST_DAY],
  ['1346', 'P1M_T2M', '1945-01-01T00:00:00', '2026-11-01T00:00:00'],
  // Freiburg-Herdern has ended.
  ['1447', 'P1D_T2M_X', '1947-01-01T00:00:00', '1985-06-30T00:00:00'],
  ['1447', 'P1M_T2M_X', '1947-01-01T00:00:00', '1985-06-01T00:00:00'],
  ['1447', 'P1Y_T2M_X', '1947-01-01T00:00:00', '1984-01-01T00:00:00'],
  // Neither Freiburg nor the Feldberg has fresh snow, and nobody near them has gusts by the year.
  ['757', 'P1D_SH-N', '1990-10-01T07:00:00', '2026-12-23T06:00:00'],
  ['2115', 'P1D_F', '1952-05-01T00:00:00', NEWEST_DAY],
  ['3023', 'P1D_T2M_X', '1951-01-01T00:00:00', '2016-12-31T00:00:00'],
];

const at = (stamp: string, value: number | string, codes: Partial<MeasuredRow> = {}) => ({
  code: '1443',
  stamp,
  value,
  ...codes,
});

/** Freiburg's 14 hottest days up to the end of 2026, its two best doubtful values, and some others. */
const DAILY_MAXIMA: readonly MeasuredRow[] = [
  at('2026-12-23', 7.2, { flag: 0, level: 1 }),
  at('2026-12-22', 7.1, { flag: 0, level: 1 }),
  at('2026-08-14', 37.9, { flag: 0, level: 3 }),
  at('2026-07-30', 39.6, { flag: 1, level: 7 }),
  at('2026-07-29', 37.9, { flag: 1, level: 7 }),
  at('2026-06-27', 39.7, { flag: 3, level: 9 }),
  at('2026-06-26', 38.5, { flag: 3, level: 9 }),
  at('2026-06-25', 38.1, { flag: 3, level: 9 }),
  at('2015-08-07', 38.2, { flag: 1, level: 9 }),
  at('2013-07-27', 38.3, { flag: 1, level: 9 }),
  at('2003-08-13', 40.2, { flag: 3, level: 3 }),
  at('2003-08-10', 38.1, { flag: 1, level: 3 }),
  at('2003-08-09', 38.4, { flag: 1, level: 3 }),
  at('2003-08-08', 38.7, { flag: 1, level: 3 }),
  at('1985-01-08', -11.6, { flag: 0, level: 10 }),
  at('1957-07-04', 37.9, { flag: 3, level: 5 }),
  at('1956-02-10', -13, { flag: 0, level: 5 }),
  at('1921-07-28', 38.5, { flag: 5, level: 1 }),
  at('1918-07-17', 39.4, { flag: 0, level: 1 }),
  at('1881-08-01', 36.5, { flag: 5, level: 1 }),
  at('1881-01-01', 1, { flag: 0, level: 1 }),
];
/** Of the rows above. */
const RANKED = 19;
const RECORD_NOTICE =
  'Ranks cover the values DWD published for Freiburg from 1881-01-01 to 2026-12-23, without 1882 to 1917, 1919 to 1920, 1922 to 1955, 1958 to 1984, 1986 to 2002, 2004 to 2012, 2014 and 2016 to 2025.';
const UNCHECKED = 'The newest values are not fully checked yet.';

/** The number of the month for each month from January 2023 to November 2026, with a few changes. */
const MONTHLY_MEANS: readonly MeasuredRow[] = [2023, 2024, 2025, 2026].flatMap((year) =>
  Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`)
    .filter((month) => !['2023-08', '2024-02', '2026-12'].includes(month))
    .map((month) => {
      const special: Partial<MeasuredRow> =
        {
          '2024-07': { value: 21.3 },
          '2025-06': { value: 21.3 },
          '2025-08': { flag: 5, level: 3, value: 30 },
          '2026-06': { value: 22.41 },
          '2026-11': { level: 1 },
        }[month] ?? {};
      return at(`${month}-01`, Number(month.slice(5)), { flag: 4, ...special });
    }),
);

interface World extends ClimateLists {
  /** What a file answers each time, by address, in place of the usual. */
  readonly files?: Readonly<Record<string, Answer>>;
  /**
   * Answers of the climate server that take the place of the usual ones, in turn, by what is asked for: a layer such as
   * `P1D_RR`, a series of the inventory such as `series P1D_RR`, or a list.
   */
  readonly instead?: Readonly<Record<string, readonly Answer[]>>;
  readonly values?: Measurements;
}

/** What a request to the climate server asks for, in the words of {@link World}. */
function askedFor(url: URL): string {
  const list = listAsked(url);
  const property = /OBSERVED_PROPERTY_CODE='OBS_DEU_([^']+)'/.exec(
    url.searchParams.get('CQL_FILTER') ?? '',
  )?.[1];
  if (list === undefined) {
    return (url.searchParams.get('typeNames') ?? '').replace('CDC:OBS_DEU_', '');
  }
  return property === undefined ? list : `${list} ${property}`;
}
/** Requests for 10-minute values or for the stations that have them. */
const askedForToday = () =>
  dwd.sent.filter(({ url }) => url.pathname.includes('/now/') || askedFor(url).includes('PT10M_'));

const NOW_FILES = ['extrema_temp', 'extrema_wind', 'nieder'] as const;
const FILE_OF_TODAY = nowFile('extrema_temp', '1443');
/** One of the three files of normals that go with the daily maximum. */
const HOT_DAYS = normalsFile('Heissetage', '1991-2020');

const reply = (answer: Answer, request: Request): Promise<Response> | Response =>
  typeof answer === 'function' ? answer(request) : answer;

/** What DWD's servers answer now. */
let climate: Answer;
let served: ReadonlyMap<string, Answer>;

/**
 * Sets what DWD's servers answer from now on, also for a second time in a test. Without `files` the station has no file
 * of the last hours, and the normals are those of 1991-2020.
 */
function serve({ files = {}, instead = {}, values, ...lists }: World = {}): void {
  const left = new Map(Object.entries(instead).map(([what, answers]) => [what, [...answers]]));
  const usual = measurementAnswer(
    {
      P1D_T2M_X: DAILY_MAXIMA,
      P1M_T2M: MONTHLY_MEANS,
      PT10M_F_X: [],
      PT10M_RR: [],
      PT10M_T2M_N: [],
      PT10M_T2M_X: [],
      ...values,
    },
    { series: RECORDS, sites: STATIONS, ...lists },
  );
  climate = (request) => reply(left.get(askedFor(new URL(request.url)))?.shift() ?? usual, request);
  served = new Map<string, Answer>([
    ...NOW_FILES.map((group) => [nowFile(group, '1443'), () => notFound()] as const),
    ...Object.entries(NORMALS).map(
      ([measure, rows]) =>
        [normalsFile(measure as NormalsMeasure, '1991-2020'), () => normalsAnswer(rows)] as const,
    ),
    ...Object.entries(files),
  ]);
  dwd.answer(CLIMATE, ...times(60, (request) => reply(climate, request)));
  for (const address of served.keys()) {
    dwd.answer(address, ...times(4, (request) => reply(served.get(address) ?? notFound, request)));
  }
}
const down = () => htmlPage(504);

async function call(input: Input, signal?: AbortSignal) {
  const { content, isError, structuredContent } = await runToolContract(tool, input, {
    ...(signal && { context: { signal } }),
  });
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: structuredContent as Record<string, any>, isError, text, trailer };
}

/** An answer. An error fails the test. */
async function get(input: Input) {
  const result = await call(input);
  expect(result.isError, result.text).toBeFalsy();
  return result;
}

async function errorOf(input: Input) {
  const { data, isError, text } = await call(input);
  expect(isError, text).toBe(true);
  const { code, data: details, message } = data.error;
  // Both surfaces name the error. The text has the names to send back in code spans.
  expect(text.replaceAll('`', '')).toContain(message);
  expect(text).toMatch(new RegExp(`\\(reason ${details.reason}[ )]`));
  return { code, details, message, reason: details.reason };
}

const FREIBURG = { station_id: 'cdc:1443' };
const HERDERN = { station_id: 'cdc:1447' };
const MONTHLY = { ...FREIBURG, element: 'temperature', period: 'month' } as const;

/** Rank, date and value of each row. */
const rowsOf = ({ ranking }: Record<string, any>): [number, string, number][] =>
  ranking.map(({ date, rank, value }: Record<string, any>) => [rank, date, value]);
const datesOf = (values: Record<string, any>[]): string[] => values.map(({ date }) => date);

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';

describe('was 27 June 2026 a heat record for Freiburg?', () => {
  it('no: it is second to 2003, though first among the days of June', async () => {
    serve();
    const { data } = await get({ place: 'Freiburg im Breisgau', target: '2026-06-27' });
    expect(data.target).toEqual({
      date: '2026-06-27',
      difference_to_top: -0.5,
      of: RANKED,
      of_in_month: 3,
      rank: 2,
      rank_in_month: 1,
      status: 'ranked',
      value: 39.7,
    });
    expect(rowsOf(data)).toEqual([
      [1, '2003-08-13', 40.2],
      [2, '2026-06-27', 39.7],
      [3, '2026-07-30', 39.6],
      [4, '1918-07-17', 39.4],
      [5, '2003-08-08', 38.7],
      [6, '2026-06-26', 38.5],
      [7, '2003-08-09', 38.4],
      [8, '2013-07-27', 38.3],
      [9, '2015-08-07', 38.2],
      [10, '2003-08-10', 38.1],
    ]);
    expect(data).toMatchObject({
      doubtful: [{ date: '1921-07-28', quality_flag: 5, quality_level: 1, value: 38.5 }],
      doubtful_count: 1,
      element: 'temperature_max',
      meaning: 'highest air temperature of the day, 2 m above ground',
      next_offset: 10,
      order: 'highest',
      resolved: { kind: 'municipality', name: 'Freiburg im Breisgau' },
      station: { distance_km: 3.4, id: 'cdc:1443', name: 'Freiburg' },
      totalCount: RANKED,
      unit: '°C',
    });
    expect(data.notice).toBe(`${RECORD_NOTICE} ${UNCHECKED}`);
    expect(data).not.toHaveProperty('provisional');
    expect(data).not.toHaveProperty('anomaly');
    expect(data).not.toHaveProperty('value_test');
  });

  it('is not answered from anything but the published record', async () => {
    serve();
    await get({ ...FREIBURG, target: '2026-06-27' });
    expect(askedForToday()).toEqual([]);
    const measured = dwd.sent.filter(({ url }) => askedFor(url).startsWith('P1D_'));
    expect(measured.map(({ url }) => url.searchParams.get('CQL_FILTER'))).toEqual([
      "SDO_CODE='1443'",
    ]);
  });

  it('discloses overlapping locations in the station history with clipped dates', async () => {
    serve({
      sites: [
        ...STATIONS,
        ['1443', 'Freiburg', '1991-09-01', '1992-06-30', '7.85', '48', '269'],
        ['1443', 'Freiburg', '2001-04-01', '2001-05-15', '7.851', '48.001', '269'],
      ],
    });
    const { data, trailer } = await get(FREIBURG);
    expect(data.relocations).toHaveLength(10);
    for (const surface of [data.notice, trailer]) {
      expect(surface).toContain('overlap');
      expect(surface).toContain('1991-09-01 to 1992-06-30 and 2001-04-01 to 2001-05-15');
    }
  });

  it('shows where the station has stood since the record began', async () => {
    serve();
    const { data } = await get(FREIBURG);
    expect(data.relocations.map(({ from, to }: Record<string, any>) => [from, to])).toEqual([
      ['1868-01-01', '1939-10-10'],
      ['1939-10-11', '1946-10-07'],
      ['1946-10-08', '1949-04-30'],
      ['1949-05-01', '1958-08-17'],
      ['1958-08-18', '1967-11-16'],
      ['1967-11-17', '1988-11-22'],
      ['1988-11-23', '2006-11-22'],
      ['2006-11-23', '2026-12-31'],
    ]);
  });
});

it('a month is returned whole, with its difference from the normal', async () => {
  serve();
  const { data } = await get({ ...MONTHLY, limit: 3, target: '2025-06' });
  const checked = { quality_flag: 4, quality_level: 10 };
  expect(data).toEqual({
    anomaly: { against: 'June 1991-2020: 18.3 °C', difference: 3, unit: 'K' },
    attribution: [DATA_CREDIT, PLACES_CREDIT],
    cap: 3,
    coverage: {
      expected: 47,
      first: '2023-01',
      gap_count: 2,
      gaps: [
        { from: '2023-08', missing: 1, to: '2023-08' },
        { from: '2024-02', missing: 1, to: '2024-02' },
      ],
      last: '2026-11',
      present: 45,
      years_incomplete_count: 2,
      years_without_data: [],
    },
    doubtful: [{ date: '2025-08', quality_flag: 5, quality_level: 3, value: 30 }],
    doubtful_count: 1,
    element: 'temperature',
    meaning: 'mean air temperature of the month, 2 m above ground',
    next_offset: 3,
    normals: [
      {
        basis: 'calculated from homogenised values',
        basis_code: 51,
        measure: 'mean temperature',
        months: [2.5, 3.5, 7, 10.8, 14.9, 18.3, 20.1, 19.7, 15.4, 10.9, 6.1, 3.4],
        reference_period: '1991-2020',
        unit: '°C',
        year: 11,
      },
    ],
    notice: `Ranks cover the values DWD published for Freiburg from 2023-01 to 2026-11. ${UNCHECKED}`,
    order: 'highest',
    ranking: [
      { ...checked, date: '2026-06', rank: 1, value: 22.41 },
      { ...checked, date: '2024-07', rank: 2, value: 21.3 },
      { ...checked, date: '2025-06', rank: 2, value: 21.3 },
    ],
    relocations: [],
    shown: 3,
    station: {
      alternatives: [
        {
          distance_km: 20.8,
          elevation_m: 1486.07,
          first: '1945-01',
          id: 'cdc:1346',
          last: '2026-11',
          name: 'Feldberg/Schwarzwald',
        },
      ],
      chosen_because: 'This station was requested.',
      elevation_m: 236.46,
      id: 'cdc:1443',
      latitude: 48.0232,
      longitude: 7.8343,
      name: 'Freiburg',
      state: 'Baden-Württemberg',
    },
    target: {
      date: '2025-06',
      difference_to_top: -1.11,
      of: 44,
      of_in_month: 4,
      rank: 2,
      rank_in_month: 2,
      status: 'ranked',
      value: 21.3,
    },
    totalCount: 44,
    truncated: true,
    unit: '°C',
  });
});

describe('pages', () => {
  it('follow on each other without a row lost or twice', async () => {
    serve();
    const rows: unknown[] = [];
    const doubtful: string[] = [];
    const sizes: number[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const { data } = await get({ ...FREIBURG, limit: 6, offset, target: '1881-01-01' });
      expect(data.totalCount).toBe(RANKED);
      // What target is does not depend on the page.
      expect(data.target).toMatchObject({ rank: 17, rank_in_month: 1 });
      expect(data.truncated).toBe(data.next_offset === undefined ? undefined : true);
      if (data.next_offset !== undefined) {
        expect(data).toMatchObject({ cap: 6, next_offset: offset + 6, shown: 6 });
      }
      sizes.push(data.ranking.length);
      rows.push(...rowsOf(data).map(([rank]) => rank));
      doubtful.push(...datesOf(data.doubtful));
      expect(data.doubtful_count).toBe(data.doubtful.length);
      offset = data.next_offset;
    }
    expect(sizes).toEqual([6, 6, 6, 1]);
    expect(rows).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 12, 15, 16, 17, 18, 19]);
    expect(doubtful).toEqual(['1921-07-28', '1881-08-01']);
  });

  it('end without a next one when the last row is the last of the page', async () => {
    serve();
    const { data } = await get({ ...FREIBURG, limit: 9, offset: 10 });
    expect(rowsOf(data).at(-1)).toEqual([19, '1956-02-10', -13]);
    for (const field of ['next_offset', 'truncated', 'shown', 'cap']) {
      expect(data).not.toHaveProperty(field);
    }
  });

  it.each([RANKED, 5000])('are empty at offset %i, past the end', async (offset) => {
    serve();
    const { data, text } = await get({ ...FREIBURG, offset, target: '2026-06-27' });
    expect(data.notice).toBe(
      `offset ${offset} is past the end: the ranking has 19 rows. ${UNCHECKED}`,
    );
    expect(data).toMatchObject({ ranking: [], target: { rank: 2 }, totalCount: RANKED });
    expect(data).not.toHaveProperty('next_offset');
    expect(text).toContain('No value on this page.');
  });

  describe('at the maximum', () => {
    /** 0.1, 0.2 and so on, the last one on 23 December 2026. */
    const run = (count: number): World => {
      const rows = Array.from({ length: count }, (_, back) => {
        const date = new Date(Date.UTC(2026, 11, 23 - back)).toISOString().slice(0, 10);
        return at(date, (count - back) / 10);
      });
      const first = `${rows.at(-1)?.stamp}T00:00:00`;
      return { series: [['1443', 'P1D_RF', first, NEWEST_DAY]], values: { P1D_RF: rows } };
    };
    const HUMIDITY = { ...FREIBURG, element: 'humidity' } as const;

    it('hold 100 rows', async () => {
      serve(run(100));
      const { data } = await get({ ...HUMIDITY, limit: 100 });
      expect(data.ranking).toHaveLength(100);
      expect(data).not.toHaveProperty('next_offset');
    });

    it('serve a larger limit as 100, with a word on it', async () => {
      serve(run(101));
      const most = await get({ ...HUMIDITY, limit: 100 });
      expect(most.data).toMatchObject({ cap: 100, next_offset: 100, shown: 100, totalCount: 101 });
      expect(most.data.notice).not.toContain('maximum');
      const more = await get({ ...HUMIDITY, limit: 101 });
      expect(more.data).toMatchObject({ cap: 100, next_offset: 100, shown: 100 });
      expect(more.data.notice).toContain(
        "limit 101 is above this tool's maximum of 100; 100 were returned.",
      );
      expect(more.data.ranking).toEqual(most.data.ranking);
      const last = await get({ ...HUMIDITY, limit: 5000, offset: 100 });
      expect(rowsOf(last.data)).toEqual([[101, '2026-09-14', 0.1]]);
      expect(last.data.notice).toContain(
        "limit 5000 is above this tool's maximum of 100; 1 were returned.",
      );
    });

    it('refuse more than 100 when limits are not clamped', async () => {
      vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
      await startTool();
      serve(run(101));
      expect((await get({ ...HUMIDITY, limit: 100 })).data.ranking).toHaveLength(100);
      const error = await errorOf({ ...HUMIDITY, limit: 101 });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'limit_too_large',
      });
      expect(error.message).toContain('100');
    });
  });
});

describe('the lowest first', () => {
  it('has rank 1 for the coldest day and a difference above 0 for any other', async () => {
    serve();
    const { data } = await get({ ...FREIBURG, limit: 2, order: 'lowest', target: '1881-01-01' });
    expect(rowsOf(data)).toEqual([
      [1, '1956-02-10', -13],
      [2, '1985-01-08', -11.6],
    ]);
    expect(data.target).toMatchObject({ difference_to_top: 14, rank: 3, rank_in_month: 2 });
    expect(data.order).toBe('lowest');
    expect(data.doubtful_count).toBe(0);
  });

  it('is a difference of 0 for the first', async () => {
    serve();
    const coldest = await get({ ...FREIBURG, order: 'lowest', target: '1956-02-10' });
    expect(coldest.data.target).toMatchObject({ difference_to_top: 0, rank: 1 });
    const hottest = await get({ ...FREIBURG, target: '2003-08-13' });
    expect(hottest.data.target).toMatchObject({ difference_to_top: 0, rank: 1 });
  });
});

describe('a value of the caller', () => {
  it.each([
    ['ties with the second', {}, 39.7, 2],
    ['beats all', {}, 41, 1],
    ['is worse than all', {}, -20, 20],
    ['is 0', {}, 0, 18],
    ['is ranked from below', { order: 'lowest' }, -12, 2],
    ['ties with three', {}, 37.9, 12],
  ] as const)('that %s is given its rank and changes nothing', async (_, input, value, rank) => {
    serve();
    const plain = await get({ ...FREIBURG, ...input });
    const { data } = await get({ ...FREIBURG, ...input, value });
    expect(data).toEqual({ ...plain.data, value_test: { of: RANKED, value, would_rank: rank } });
  });

  it('is compared with the values of one calendar month when that is asked for', async () => {
    serve();
    const { data } = await get({ ...FREIBURG, month: 6, value: 38.2 });
    expect(data.value_test).toEqual({ of: 3, value: 38.2, would_rank: 3 });
  });

  it('is in km/h for gusts, as the ranking is', async () => {
    // 41.5 m/s is 149.4 km/h, and 30 m/s is 108 km/h.
    serve({ values: { P1D_F_X: [at('1999-12-26', 41.5), at('2026-12-23', 30)] } });
    const { data } = await get({ ...FREIBURG, element: 'wind_gust_max', value: 120 });
    expect(data).toMatchObject({ unit: 'km/h', value_test: { of: 2, would_rank: 2 } });
    expect(rowsOf(data)).toEqual([
      [1, '1999-12-26', 149.4],
      [2, '2026-12-23', 108],
    ]);
  });
});

describe('one calendar month', () => {
  it('is ranked alone, with its own doubtful values and its own missing years', async () => {
    serve({
      values: {
        P1D_T2M_X: [
          ...DAILY_MAXIMA,
          at('1930-07-01', 39, { flag: 7, level: 1 }),
          at('1881-07-20', 30, { flag: 0, level: 1 }),
        ],
      },
    });
    const { data } = await get({ ...FREIBURG, month: 7, target: '2026-07-29' });
    expect(rowsOf(data)).toEqual([
      [1, '2026-07-30', 39.6],
      [2, '1918-07-17', 39.4],
      [3, '2013-07-27', 38.3],
      [4, '1957-07-04', 37.9],
      [4, '2026-07-29', 37.9],
      [6, '1881-07-20', 30],
    ]);
    expect(data.target).toEqual({
      date: '2026-07-29',
      difference_to_top: -1.7,
      of: 6,
      of_in_month: 6,
      rank: 4,
      rank_in_month: 4,
      status: 'ranked',
      value: 37.9,
    });
    expect(datesOf(data.doubtful)).toEqual(['1930-07-01', '1921-07-28']);
    // 2003 and 2015 have values, but none in July. The others have some days of July and not all.
    expect(data.coverage.years_without_data).toEqual(expect.arrayContaining([1882, 2003, 2015]));
    const present = [1881, 1918, 1921, 1930, 1957, 2013, 2026];
    expect(data.coverage.years_without_data).toHaveLength(146 - present.length);
    expect(data.coverage.years_incomplete_count).toBe(present.length);
    expect(data.notice).toContain(
      'Ranks cover the July values DWD published for Freiburg from 1881-01-01 to 2026-12-23, without 1882 to 1917, 1919 to 1920, 1922 to 1929, 1931 to 1956, 1958 to 2012 and 2014 to 2025.',
    );
  });

  it('is ranked among monthly values, where a year may lack just that one', async () => {
    serve();
    const { data } = await get({ ...MONTHLY, month: 8, order: 'lowest' });
    expect(rowsOf(data)).toEqual([
      [1, '2024-08', 8],
      [1, '2026-08', 8],
    ]);
    // August 2025 has a value, although it is doubtful.
    expect(data.coverage).toMatchObject({ years_incomplete_count: 0, years_without_data: [2023] });
    expect(data.notice).toBe(
      `Ranks cover the August values DWD published for Freiburg from 2023-01 to 2026-11, without 2023. ${UNCHECKED}`,
    );
  });
});

describe('the years a record covers', () => {
  const yearly = (years: readonly number[]): World => ({
    values: { P1Y_T2M: years.map((year) => at(`${year}-01-01`, (year % 100) / 10)) },
  });
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) => from + index);
  const YEARLY = { ...FREIBURG, element: 'temperature', period: 'year' } as const;

  it.each([
    ['none is missing', [], '.'],
    ['one is', [1914], ', without 1914.'],
    ['two in a row are', [1914, 1915], ', without 1914 to 1915.'],
    ['two apart are', [1914, 1916], ', without 1914 and 1916.'],
    [
      'several runs are',
      [1914, ...range(1922, 1948), 1960],
      ', without 1914, 1922 to 1948 and 1960.',
    ],
  ])('are named when %s', async (_, missing, ending) => {
    const covered = range(1905, 2025).filter((year) => !missing.includes(year));
    serve(yearly(covered));
    const { data } = await get(YEARLY);
    expect(data.coverage).toMatchObject({
      expected: 121,
      first: '1905',
      last: '2025',
      present: covered.length,
      years_incomplete_count: 0,
      years_without_data: missing,
    });
    expect(data.notice).toBe(
      `Ranks cover the values DWD published for Freiburg from 1905 to 2025${ending}`,
    );
  });

  it('are counted as incomplete for days, but not for what lies outside the record', async () => {
    /** Every day from 10 May 2023 to 23 December 2026, but for all of 2024 and one day of 2025. */
    const days: MeasuredRow[] = [];
    for (let ms = Date.UTC(2023, 4, 10); ms <= Date.UTC(2026, 11, 23); ms += 86_400_000) {
      const date = new Date(ms).toISOString().slice(0, 10);
      if (!date.startsWith('2024') && date !== '2025-03-01') days.push(at(date, 50));
    }
    serve({
      series: [['1443', 'P1D_RF', '2023-05-10T00:00:00', NEWEST_DAY]],
      values: { P1D_RF: days },
    });
    const { data } = await get({ ...FREIBURG, element: 'humidity' });
    expect(data.coverage).toMatchObject({
      gap_count: 2,
      gaps: [
        { from: '2024-01-01', missing: 366, to: '2024-12-31' },
        { from: '2025-03-01', missing: 1, to: '2025-03-01' },
      ],
      years_incomplete_count: 1,
      years_without_data: [2024],
    });
  });
});

/** Values of Freiburg and of Herdern, whose record has ended, for every status of a target. */
const STATUS_VALUES: Measurements = {
  P1D_T2M_X: [
    ...DAILY_MAXIMA,
    at('1947-01-01', 1, { code: '1447' }),
    at('1985-06-30', 24, { code: '1447' }),
  ],
  P1M_T2M_X: [
    at('1881-01-01', 2),
    at('1921-07-01', 30, { flag: 5 }),
    at('2003-08-01', 33.1),
    at('2026-11-01', 8.3),
    at('1947-01-01', 1, { code: '1447' }),
    at('1985-06-01', 20, { code: '1447' }),
  ],
  P1Y_T2M_X: [
    at('1881-01-01', 14),
    at('1921-01-01', 17, { flag: 7 }),
    at('2003-01-01', 18.1),
    at('2025-01-01', 17),
    at('1947-01-01', 14, { code: '1447' }),
    at('1984-01-01', 15, { code: '1447' }),
  ],
};

/** Period, station, target, what it is and what is said about it. */
const STATUSES = [
  ['day', FREIBURG, '2003-08-13', { of: 19, rank: 1, status: 'ranked', value: 40.2 }, ''],
  [
    'day',
    FREIBURG,
    '1921-07-28',
    { status: 'doubtful', value: 38.5 },
    'DWD objected to the value of 1921-07-28 (quality flag 5), so it has no rank.',
  ],
  [
    'day',
    FREIBURG,
    '1930-07-01',
    { status: 'gap' },
    'The record has no values from 1921-07-29 to 1956-02-09.',
  ],
  [
    'day',
    FREIBURG,
    '2026-12-24',
    { status: 'not_published_yet' },
    'The newest value is 2026-12-23; DWD adds daily values between about 08:45 and 10:00 UTC, and dwd_get_observations with interval 10min already covers today.',
  ],
  [
    'day',
    FREIBURG,
    '1880-12-31',
    { status: 'before_record_start' },
    'The record starts on 1881-01-01.',
  ],
  ['day', HERDERN, '1985-07-01', { status: 'record_ended' }, 'The record ended on 1985-06-30.'],
  ['month', FREIBURG, '2003-08', { of: 3, rank: 1, status: 'ranked', value: 33.1 }, ''],
  [
    'month',
    FREIBURG,
    '1921-07',
    { status: 'doubtful', value: 30 },
    'DWD objected to the value of 1921-07 (quality flag 5), so it has no rank.',
  ],
  [
    'month',
    FREIBURG,
    '1930-07',
    { status: 'gap' },
    'The record has no values from 1921-08 to 2003-07.',
  ],
  [
    'month',
    FREIBURG,
    '2026-12',
    { status: 'not_published_yet' },
    'The newest value is 2026-11; DWD adds a month after it has ended.',
  ],
  [
    'month',
    FREIBURG,
    '1880-12',
    { status: 'before_record_start' },
    'The record starts on 1881-01.',
  ],
  ['month', HERDERN, '1985-07', { status: 'record_ended' }, 'The record ended on 1985-06.'],
  ['year', FREIBURG, '2003', { of: 3, rank: 1, status: 'ranked', value: 18.1 }, ''],
  [
    'year',
    FREIBURG,
    '1921',
    { status: 'doubtful', value: 17 },
    'DWD objected to the value of 1921 (quality flag 7), so it has no rank.',
  ],
  ['year', FREIBURG, '1930', { status: 'gap' }, 'The record has no values from 1922 to 2002.'],
  [
    'year',
    FREIBURG,
    '2026',
    { status: 'not_published_yet' },
    'The newest value is 2025; DWD adds a year after it has ended.',
  ],
  ['year', FREIBURG, '1880', { status: 'before_record_start' }, 'The record starts on 1881.'],
  ['year', HERDERN, '1985', { status: 'record_ended' }, 'The record ended on 1984.'],
] as const;

describe('what a target is', () => {
  it.each(STATUSES)(
    '%s, %j, %s: %j, with the inventory and without it',
    async (period, station, target, expected, sentence) => {
      const property = { day: 'P1D_T2M_X', month: 'P1M_T2M_X', year: 'P1Y_T2M_X' }[period];
      serve({ values: STATUS_VALUES });
      const known = await get({ ...station, period, target });
      const extra =
        expected.status !== 'ranked'
          ? {}
          : {
              difference_to_top: 0,
              // Six sound days of August, and one August.
              ...(period !== 'year' && {
                of_in_month: period === 'day' ? 6 : 1,
                rank_in_month: 1,
              }),
            };
      expect(known.data.target).toEqual({ date: target, ...expected, ...extra });
      if (sentence) expect(known.data.notice).toContain(sentence);
      else expect(known.data.notice).not.toMatch(/objected|no values from|newest value is|ended/);

      // The first and last value of the record then stand in for those of the inventory.
      await startTool();
      serve({ instead: { [`series ${property}`]: [down] }, values: STATUS_VALUES });
      const { data } = await get({ ...station, period, target });
      expect(data.target).toEqual(known.data.target);
      expect(data.coverage).toEqual(known.data.coverage);
      expect(data.station.alternatives).toEqual([]);
      if (sentence) expect(data.notice).toContain(sentence);
    },
  );
});

describe('values DWD objected to', () => {
  /** 45 °C on the 1st, 44 °C on the 2nd and so on, all of them flagged. */
  const flagged = (count: number): MeasuredRow[] =>
    Array.from({ length: count }, (_, index) =>
      at(`1882-07-${String(index + 1).padStart(2, '0')}`, 45 - index / 10, { flag: 7, level: 1 }),
    );

  it('are listed up to 20 on a page, the best ones, and all are counted', async () => {
    serve({ values: { P1D_T2M_X: [...flagged(21), ...DAILY_MAXIMA] } });
    const { data } = await get({ ...FREIBURG, target: '2003-08-13' });
    // The 21 and the one of 1921.
    expect(data.doubtful_count).toBe(22);
    expect(data.doubtful).toHaveLength(20);
    expect(data.doubtful[0]).toEqual({
      date: '1882-07-01',
      quality_flag: 7,
      quality_level: 1,
      value: 45,
    });
    expect(data.doubtful.at(-1)).toMatchObject({ date: '1882-07-20', value: 43.1 });
    expect(data.target.rank).toBe(1);
  });

  it('are on the last page when they are worse than every ranked value', async () => {
    serve({
      values: { P1D_T2M_X: [...DAILY_MAXIMA, at('1929-02-12', -40, { flag: 5, level: '' })] },
    });
    const first = await get(FREIBURG);
    expect(datesOf(first.data.doubtful)).not.toContain('1929-02-12');
    const last = await get({ ...FREIBURG, limit: 9, offset: 10 });
    // One without a level says so by leaving it out.
    expect(last.data.doubtful).toEqual([
      { date: '1881-08-01', quality_flag: 5, quality_level: 1, value: 36.5 },
      { date: '1929-02-12', quality_flag: 5, value: -40 },
    ]);
  });

  it('leave a record that has nothing else without a ranking', async () => {
    serve({ values: { P1D_T2M_X: flagged(2) } });
    const { data } = await get({ ...FREIBURG, target: '1882-07-02', value: 20 });
    expect(data).toMatchObject({
      doubtful_count: 2,
      ranking: [],
      target: { date: '1882-07-02', status: 'doubtful', value: 44.9 },
      totalCount: 0,
      value_test: { of: 0, value: 20, would_rank: 1 },
    });
    expect(datesOf(data.doubtful)).toEqual(['1882-07-01', '1882-07-02']);
    expect(data.notice).toContain('Freiburg has no value to rank for this request.');
    expect(data.notice).not.toContain('Ranks cover');
  });
});

describe('the day so far', () => {
  /** The morning up to 08:10, with one higher value. */
  const morning = (value: number): TenMinuteValue[] =>
    tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00', {
      other: { '2026-12-24T04:00': value },
    });
  const withToday = (values: readonly TenMinuteValue[]): World => ({
    files: { [FILE_OF_TODAY]: () => newestTenMinutes('extrema_temp', values) },
  });
  /** The inventory and the record end the day before yesterday, as they do until about 10:00 in Germany. */
  const BEFORE_UPDATE: World = {
    series: RECORDS.map(([code, property, first, last]) => [
      code,
      property,
      first,
      last === NEWEST_DAY ? '2026-12-22T00:00:00' : last,
    ]),
    values: { P1D_T2M_X: DAILY_MAXIMA.filter(({ stamp }) => stamp !== '2026-12-23') },
  };
  const NEXT_MORNING = 'DWD publishes the daily value the next morning.';

  it('stands beside the ranking and never in it, even when it beats all', async () => {
    serve();
    const without = await get(FREIBURG);
    expect(without.data).not.toHaveProperty('provisional');
    await startTool();
    serve(withToday(morning(41)));
    const { data } = await get(FREIBURG);
    expect(data).toEqual({
      ...without.data,
      notice: `${RECORD_NOTICE} The value for 2026-12-24 comes from unchecked 10-minute data (the day is not over); ${NEXT_MORNING} ${UNCHECKED}`,
      provisional: {
        as_of: '2026-12-24T08:10:00Z',
        date: '2026-12-24',
        day_complete: false,
        of: RANKED,
        value: 41,
        would_rank: 1,
      },
    });
  });

  it('is the answer for a target of today, which has no rank of its own', async () => {
    serve(withToday(morning(7.2)));
    const { data } = await get({ ...FREIBURG, target: 'today', value: 7.3 });
    expect(data.target).toEqual({ date: '2026-12-24', status: 'not_published_yet' });
    // As high as 23 December, which is 15th.
    expect(data.provisional).toMatchObject({ value: 7.2, would_rank: 15 });
    expect(data.value_test).toMatchObject({ would_rank: 15 });
  });

  it('is ranked from below for the lowest of a day', async () => {
    serve({
      ...withToday(morning(-3)),
      values: { P1D_T2M_N: [at('1956-02-10', -21.7), at('1985-01-08', -17), at('2026-12-23', 2)] },
    });
    const { data } = await get({ ...FREIBURG, element: 'temperature_min', order: 'lowest' });
    expect(data.provisional).toMatchObject({ of: 3, value: -3, would_rank: 3 });
  });

  it('is in km/h for gusts', async () => {
    const file = nowFile('extrema_wind', '1443');
    serve({
      files: { [file]: () => newestTenMinutes('extrema_wind', morning(21.3)) },
      values: { P1D_F_X: [at('1999-12-26', 41.5), at('2026-12-23', 20)] },
    });
    const { data } = await get({ ...FREIBURG, element: 'wind_gust_max' });
    // 21.3 m/s is 76.68 km/h.
    expect(data.provisional).toMatchObject({ value: 76.7, would_rank: 2 });
  });

  it('is there for yesterday until DWD publishes it, complete once it has 144 values', async () => {
    const whole = tenMinutes('2026-12-22T00:00:00', '2026-12-23T23:50:00', {
      other: { '2026-12-22T12:00': 30, '2026-12-23T14:00': 8 },
    });
    serve({
      ...BEFORE_UPDATE,
      values: { ...BEFORE_UPDATE.values, PT10M_T2M_X: measuredTenMinutes(whole) },
    });
    const { data } = await get({ ...FREIBURG, target: 'yesterday' });
    expect(data.target).toEqual({ date: '2026-12-23', status: 'not_published_yet' });
    expect(data.provisional).toEqual({
      as_of: '2026-12-23T23:50:00Z',
      date: '2026-12-23',
      day_complete: true,
      of: RANKED - 1,
      value: 8,
      would_rank: 15,
    });
    expect(data.notice).toContain(
      `The value for 2026-12-23 comes from unchecked 10-minute data; ${NEXT_MORNING}`,
    );
    expect(data.coverage.last).toBe('2026-12-22');
  });

  it('is not complete with 143 of 144 values, and says how many are missing', async () => {
    const lacksOne = tenMinutes('2026-12-23T00:00:00', '2026-12-23T23:50:00', {
      other: { '2026-12-23T03:20': null },
    });
    serve({
      ...BEFORE_UPDATE,
      values: { ...BEFORE_UPDATE.values, PT10M_T2M_X: measuredTenMinutes(lacksOne) },
    });
    const { data } = await get({ ...FREIBURG, target: '2026-12-23' });
    expect(data.provisional).toMatchObject({
      as_of: '2026-12-23T23:50:00Z',
      day_complete: false,
    });
    expect(data.notice).toContain(
      `The value for 2026-12-23 comes from unchecked 10-minute data (values missing: 1); ${NEXT_MORNING}`,
    );
  });

  it('says how many values are missing before its newest one while it runs', async () => {
    const holes = { '2026-12-24T02:10': null, '2026-12-24T02:20': null, '2026-12-24T04:00': null };
    serve(withToday(tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00', { other: holes })));
    const { data } = await get(FREIBURG);
    expect(data.provisional).toMatchObject({ as_of: '2026-12-24T08:10:00Z', day_complete: false });
    expect(data.notice).toContain(
      '10-minute data (the day is not over; values missing so far: 3); DWD',
    );
  });

  it('gives way to the published value when DWD adds it between two readings', async () => {
    const other = { '2026-12-23T14:00': 9 };
    const day = tenMinutes('2026-12-23T00:00:00', '2026-12-23T23:50:00', { other });
    // The record is a few minutes newer than the inventory.
    serve({
      ...BEFORE_UPDATE,
      values: { P1D_T2M_X: DAILY_MAXIMA, PT10M_T2M_X: measuredTenMinutes(day) },
    });
    const { data } = await get({ ...FREIBURG, target: '2026-12-23' });
    expect(data.target).toMatchObject({ rank: 15, status: 'ranked', value: 7.2 });
    expect(data).not.toHaveProperty('provisional');
    expect(data.coverage.last).toBe('2026-12-23');
    expect(data.notice).toBe(`${RECORD_NOTICE} ${UNCHECKED}`);
  });

  it('of rain is that of the day before until 06:00 UTC, also at the turn of a year', async () => {
    vi.setSystemTime('2027-01-01T05:30:00Z');
    const last = '2026-12-30T00:00:00';
    const rain = tenMinutes('2026-12-31T00:00:00', '2027-01-01T04:40:00', {
      other: { '2026-12-31T05:50': 60, '2026-12-31T06:00': 1.12, '2027-01-01T01:00': 2.23 },
      usual: 0,
    });
    serve({
      files: { [nowFile('nieder', '1443')]: () => newestTenMinutes('nieder', rain) },
      series: [
        ['1443', 'P1D_RR', '1874-01-01T00:00:00', last],
        ['1443', 'PT10M_RR', '2001-11-01T00:00:00', '2026-12-30T19:00:00'],
      ],
      values: { P1D_RR: [at('1874-01-01', 0), at('2026-12-28', 5), at('2026-12-30', 3.4)] },
    });
    const RAIN = { ...FREIBURG, element: 'precipitation' } as const;
    const now = await get(RAIN);
    // 3.35 mm, and a half is rounded up.
    const expected = {
      as_of: '2027-01-01T04:40:00Z',
      date: '2026-12-31',
      day_complete: false,
      value: 3.4,
    };
    expect(now.data.provisional).toEqual({ ...expected, of: 3, would_rank: 2 });
    expect((await get({ ...RAIN, target: '31.12.2026' })).data.provisional).toMatchObject(expected);
    // It belongs to December and to no day of January.
    expect((await get({ ...RAIN, month: 12 })).data.provisional).toMatchObject({ of: 2 });
    expect((await get({ ...RAIN, month: 1 })).data).not.toHaveProperty('provisional');
    const today = await get({ ...RAIN, target: 'today' });
    expect(today.data.target).toEqual({ date: '2027-01-01', status: 'not_published_yet' });
    expect(today.data).not.toHaveProperty('provisional');
  });

  it('is counted from midnight UTC, an hour after the day has begun in Germany', async () => {
    vi.setSystemTime('2026-12-23T23:30:00Z');
    const evening = tenMinutes('2026-12-23T00:00:00', '2026-12-23T22:40:00');
    serve({ ...BEFORE_UPDATE, ...withToday(evening) });
    const today = await get({ ...FREIBURG, target: 'today' });
    expect(today.data.target).toEqual({ date: '2026-12-24', status: 'not_published_yet' });
    expect(today.data).not.toHaveProperty('provisional');
    const yesterday = await get({ ...FREIBURG, target: 'yesterday' });
    expect(yesterday.data.provisional).toMatchObject({
      as_of: '2026-12-23T22:40:00Z',
      date: '2026-12-23',
      day_complete: false,
    });
    expect(yesterday.data.notice).toContain('10-minute data (the day is not over); DWD');
  });

  it('is none before the first value of the day, when the file is still that of yesterday', async () => {
    vi.setSystemTime('2026-12-24T00:20:00Z');
    serve(withToday(tenMinutes('2026-12-23T00:00:00', '2026-12-23T23:20:00')));
    const { data } = await get({ ...FREIBURG, target: '2026-12-24' });
    expect(data).not.toHaveProperty('provisional');
    expect(data.target.status).toBe('not_published_yet');
    expect(data.notice).toContain('The newest value is 2026-12-23');
  });

  it('leaves out values DWD objected to', async () => {
    const values = tenMinutes('2026-12-23T00:00:00', '2026-12-23T23:50:00', {
      other: { '2026-12-23T12:00': 45, '2026-12-23T13:00': 9.5 },
    });
    serve({
      ...BEFORE_UPDATE,
      values: {
        ...BEFORE_UPDATE.values,
        PT10M_T2M_X: measuredTenMinutes(values, { '2026-12-23T12:00': 5 }),
      },
    });
    const { data } = await get({ ...FREIBURG, target: '2026-12-23' });
    expect(data.provisional).toMatchObject({ day_complete: false, value: 9.5 });
  });

  it.each<[string, Input]>([
    ['tomorrow', { ...FREIBURG, target: 'tomorrow' }],
    ['a day of the record', { ...FREIBURG, target: '1930-07-01' }],
    ['the newest day of the record', { ...FREIBURG, target: '2026-12-23' }],
    ['another month than this', { ...FREIBURG, month: 7 }],
    ['months', MONTHLY],
    ['a station that has ended', HERDERN],
    ['an element without one', { ...FREIBURG, element: 'humidity' }],
  ])('is not looked for with %s', async (_, input) => {
    serve({
      values: {
        P1D_RF: [at('2026-12-23', 80)],
        P1D_T2M_X: [...DAILY_MAXIMA, at('1985-06-30', 24, { code: '1447' })],
      },
    });
    const { data } = await get(input);
    expect(data).not.toHaveProperty('provisional');
    expect(askedForToday()).toEqual([]);
  });
});

describe('normals', () => {
  it('count days for the daily maximum, and are no measure for a target', async () => {
    serve({ values: STATUS_VALUES });
    const { data } = await get({ ...FREIBURG, period: 'year', target: '2003' });
    expect(data.normals.map(({ measure, year }: any) => [measure, year])).toEqual([
      ['summer days, with a maximum of 25 °C or more', 65.6],
      ['hot days, with a maximum of 30 °C or more', 18.5],
      ['ice days, with a maximum below 0 °C', 9],
    ]);
    expect(data.target.status).toBe('ranked');
    expect(data).not.toHaveProperty('anomaly');
  });

  it('give a total its share of the usual amount, for a month and for a year', async () => {
    serve({
      values: {
        P1M_RR: [at('2023-01-01', 10), at('2026-06-01', 33.2), at('2026-11-01', 60)],
        P1Y_RR: [at('1905-01-01', 900), at('2025-01-01', 1200)],
      },
    });
    const RAIN = { ...FREIBURG, element: 'precipitation' } as const;
    const month = await get({ ...RAIN, period: 'month', target: '2026-06' });
    // 33.2 of 89.8 mm.
    expect(month.data.anomaly).toEqual({
      against: 'June 1991-2020: 89.8 mm',
      difference: -56.6,
      percent_of_normal: 37,
      unit: 'mm',
    });
    const year = await get({ ...RAIN, period: 'year', target: '2025' });
    expect(year.data.anomaly).toEqual({
      against: 'year 1991-2020: 886.5 mm',
      difference: 313.5,
      percent_of_normal: 135,
      unit: 'mm',
    });
  });

  it('are those of the reference period asked for', async () => {
    const row = '1443;1961-1990;51;1;2.5;6;9.6;13.8;17;19.1;18.5;15.3;10.3;5;2;10;';
    serve({ files: { [normalsFile('Temperatur', '1961-1990')]: () => normalsAnswer([row]) } });
    const { data } = await get({ ...MONTHLY, reference_period: '1961-1990', target: '2026-06' });
    expect(data.anomaly).toEqual({
      against: 'June 1961-1990: 17 °C',
      difference: 5.4,
      unit: 'K',
    });
  });

  it.each([
    ['the doubtful August of 2025', '2025-08'],
    ['a month without a value', '2024-02'],
    ['a month not yet published', '2026-12'],
  ])('are compared with no value for %s', async (_, target) => {
    serve();
    const { data } = await get({ ...MONTHLY, target });
    expect(data).not.toHaveProperty('anomaly');
    expect(data.normals).toHaveLength(1);
  });

  it('are compared with no day', async () => {
    serve({
      series: [['1443', 'P1D_T2M', '1874-01-01T00:00:00', NEWEST_DAY]],
      values: { P1D_T2M: [at('2026-06-27', 31)] },
    });
    const { data } = await get({ ...FREIBURG, element: 'temperature', target: '2026-06-27' });
    expect(data.target.status).toBe('ranked');
    expect(data).not.toHaveProperty('anomaly');
  });

  it('that DWD does not publish for a station or an element are missed with a word on it', async () => {
    serve({ values: { P1D_RF: [at('2026-12-23', 80)], ...STATUS_VALUES } });
    const station = await get(HERDERN);
    expect(station.data.normals).toEqual([]);
    expect(station.data.notice).toContain(
      'DWD publishes no temperature_max normals for this station and period.',
    );
    const element = await get({ ...FREIBURG, element: 'humidity' });
    expect(element.data.normals).toEqual([]);
    expect(element.data.notice).toContain(
      'DWD publishes no humidity normals for this station and period.',
    );
    expect(element.text).toContain('### Normals\n\nNone.');
  });
});

describe('the notice says', () => {
  const RAIN = { ...FREIBURG, element: 'precipitation' } as const;
  const DRY = 'Most days have 0 mm, so a lowest ranking says little.';

  it('that a ranking of the driest days says little, and nothing of the kind for months', async () => {
    serve({ values: { P1D_RR: [at('2026-12-23', 0)], P1M_RR: [at('2026-11-01', 4)] } });
    expect((await get({ ...RAIN, order: 'lowest' })).data.notice).toContain(DRY);
    expect((await get(RAIN)).data.notice).not.toContain(DRY);
    const months = await get({ ...RAIN, order: 'lowest', period: 'month' });
    expect(months.data.notice).not.toContain(DRY);
  });

  it.each([
    ['temperature_max', 'Values are means of the daily maxima, not the highest temperature.'],
    ['temperature_min', 'Values are means of the daily minima, not the lowest temperature.'],
  ] as const)('that monthly values of %s are means', async (element, sentence) => {
    serve({ values: { P1M_T2M_N: [at('2026-11-01', 3)], P1M_T2M_X: [at('2026-11-01', 8)] } });
    expect((await get({ ...FREIBURG, element, period: 'month' })).data.notice).toContain(sentence);
  });

  it.each([
    [1, true],
    [5, true],
    [7, false],
    [10, false],
    ['', false],
  ])('whether the newest value has been checked twice, with level %s: %s', async (level, says) => {
    serve({
      values: { P1D_T2M_X: [at('1956-02-10', -13, { level: 5 }), at('2026-12-23', 7, { level })] },
    });
    expect((await get(FREIBURG)).data.notice.includes(UNCHECKED)).toBe(says);
  });

  it('nothing about checks for a record that has ended', async () => {
    serve({ values: { P1D_T2M_X: [at('1985-06-30', 24, { code: '1447', level: 1 })] } });
    expect((await get(HERDERN)).data.notice).not.toContain(UNCHECKED);
  });

  it('that DWD withdrew a value at Lingen, which is in no ranking', async () => {
    const WITHDRAWN =
      "DWD withdrew the 42.6 °C reported at Lingen (cdc:3023) on 2019-07-25 and that station's data from 2017 on, because plants east of the site had made it read too high, so it is not in this record. dwd_list_reference with topic quality has the details. DWD's announcement: https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html";
    const lingen = { code: '3023' };
    serve({
      values: { P1D_T2M_X: [at('2003-08-07', 38.4, lingen), at('2016-12-31', 3, lingen)] },
    });
    const { data } = await get({ station_id: 'cdc:3023', target: '2019-07-25' });
    expect(data.target).toEqual({ date: '2019-07-25', status: 'record_ended' });
    expect(data.notice).toContain('The record ended on 2016-12-31.');
    // It ends in an address, so nothing may follow.
    expect(data.notice.endsWith(` ${WITHDRAWN}`)).toBe(true);
    expect(rowsOf(data)).toEqual([
      [1, '2003-08-07', 38.4],
      [2, '2016-12-31', 3],
    ]);
    expect(askedForToday()).toEqual([]);
  });

  it('that DWD names a lower temperature at Hüll than its daily data has', async () => {
    const NAMED =
      'DWD names -37.8 °C at Wolnzach-Hüll on 1929-02-12 as the lowest temperature ever measured in its network (as of November 2025). Its daily data for that station starts in 1936, so the value is not in this list: https://www.dwd.de/DE/wetter/thema_des_tages/2025/11/20.html';
    serve({
      series: [...RECORDS, ['2360', 'P1D_T2M_N', '1936-01-01T00:00:00', '1978-04-30T00:00:00']],
      sites: [
        ...STATIONS,
        ['2360', 'Hüll', '1926-07-01', '1978-04-30', '11.6769', '48.6018', '438'],
      ],
      values: { P1D_T2M_N: [at('1956-02-10', -30.1, { code: '2360' })] },
    });
    const HULL = { element: 'temperature_min', station_id: 'cdc:2360' } as const;
    const lowest = await get({ ...HULL, order: 'lowest', target: '1929-02-12' });
    expect(lowest.data.target).toEqual({ date: '1929-02-12', status: 'before_record_start' });
    expect(lowest.data.notice.endsWith(` ${NAMED}`)).toBe(true);
    const warmest = await get({ ...HULL, order: 'highest' });
    expect(warmest.data.notice).not.toContain('DWD names');
  });
});

describe('the station', () => {
  it('is the one asked for, also beside a place, which gives its distance', async () => {
    serve();
    const { data } = await get({ place: 'Freiburg im Breisgau', station_id: 'cdc:1346' });
    expect(data.station).toMatchObject({
      chosen_because: 'This station was requested.',
      distance_km: expect.any(Number),
      id: 'cdc:1346',
    });
    expect(data.station.alternatives[0]).toMatchObject({ id: 'cdc:1443' });
    expect(data.resolved.name).toBe('Freiburg im Breisgau');
  });

  it('is the nearest one with a long record for coordinates', async () => {
    serve();
    dwd.answer(MAPS, ...times(4, cellsAnswer({ Gemeinden: ['808311000,Stadt Freiburg'] })));
    const { data } = await get({ latitude: 47.995, longitude: 7.85 });
    // 3.14 km to the north and 1.17 km to the west.
    expect(data.station).toMatchObject({ distance_km: 3.3, id: 'cdc:1443' });
    expect(data.station.chosen_because).not.toContain('requested');
  });

  it('is another one where the nearest never measured the element', async () => {
    serve({
      values: { 'P1D_SH-N': [at('2026-12-23T06:00:00', 4, { code: '757' })] },
    });
    const { data } = await get({ element: 'fresh_snow', place: 'Freiburg im Breisgau' });
    expect(data.station).toMatchObject({ id: 'cdc:757', name: 'Buchenbach' });
    // Snow is stamped at 06:00 and belongs to its day.
    expect(rowsOf(data)).toEqual([[1, '2026-12-23', 4]]);
  });

  it('that never measured the element is no answer, but the nearest that does is named', async () => {
    serve();
    const error = await errorOf({ ...FREIBURG, element: 'fresh_snow' });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      details: {
        element: 'fresh_snow',
        nearest_station_id: 'cdc:757',
        recovery: {
          hint: 'Use the station named in the message, or call dwd_find_stations with this element and place.',
        },
        station_id: 'cdc:1443',
      },
      reason: 'element_not_measured',
    });
    expect(error.message).toContain('Buchenbach (cdc:757)');
    expect(error.message).toContain('1990-10-01');
    // Its values would have been empty and look like a gap.
    expect(dwd.sent.map(({ url }) => askedFor(url))).not.toContain('P1D_SH-N');
  });

  it('that never measured the element is no answer when nobody near it does either', async () => {
    serve();
    const error = await errorOf({ ...FREIBURG, element: 'wind_speed' });
    expect(error.reason).toBe('element_not_measured');
    expect(error.details).not.toHaveProperty('nearest_station_id');
    expect(error.message).toContain('100 km');
  });

  it('that never measured the element is not known as such without the inventory', async () => {
    serve({ instead: { 'series P1D_SH-N': [down] }, values: { 'P1D_SH-N': [] } });
    const error = await errorOf({ ...FREIBURG, element: 'fresh_snow' });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'upstream_unavailable',
    });
    expect(error.message).toContain('inventory');
  });

  describe('when the place has an ended long record', () => {
    const ENDED_SITES: readonly SiteRow[] = [
      ...STATIONS,
      ['722', 'Brocken', '1938-01-01', '2026-12-31', '10.6183', '51.7986', '1134.68'],
      ['1734', 'Grainau-Eibsee', '1970-01-01', '2026-12-31', '10.9963', '47.456', '1008'],
      ['2522', 'Karlsruhe', '1876-01-01', '2008-10-31', '8.3627', '49.0382', '112'],
      ['2925', 'Leinefelde', '1956-01-01', '2026-12-31', '10.3125', '51.3932', '356'],
      ['4177', 'Rheinstetten', '1948-01-01', '2026-12-31', '8.3301', '48.9726', '116'],
      ['5480', 'Westerland', '1950-01-01', '2010-12-31', '8.3081', '54.9078', '10'],
      ['3032', 'List auf Sylt', '1937-01-01', '2026-12-31', '8.4126', '55.011', '26'],
      ['7370', 'Waldmünchen', '2006-12-11', '2026-12-31', '12.6838', '49.391', '498'],
    ];
    const ENDED_SERIES: readonly SeriesRow[] = [
      ...RECORDS,
      ['5792', 'P1D_SH', '1901-01-01T07:00:00', '2026-02-01T07:00:00'],
      ['1734', 'P1D_SH', '1970-01-01T07:00:00', '2026-12-23T07:00:00'],
      ['722', 'P1D_SD', '1938-01-01T00:00:00', '2025-09-16T00:00:00'],
      ['2925', 'P1D_SD', '1956-01-01T00:00:00', NEWEST_DAY],
      ['2522', 'P1D_T2M_X', '1876-01-01T00:00:00', '2008-10-31T00:00:00'],
      ['4177', 'P1D_T2M_X', '1948-01-01T00:00:00', NEWEST_DAY],
      ['4104', 'P1D_SD', '1947-12-01T00:00:00', '2026-04-22T00:00:00'],
      ['7370', 'P1D_SD', '2006-12-11T00:00:00', NEWEST_DAY],
      ['5480', 'P1D_SH', '1950-01-01T07:00:00', '2010-12-31T07:00:00'],
      ['3032', 'P1D_SH', '1951-01-01T07:00:00', '2026-12-23T07:00:00'],
      ['5792', 'P1M_SD_S', '1901-01-01T00:00:00', '2025-09-01T00:00:00'],
      ['1734', 'P1M_SD_S', '1970-01-01T00:00:00', '2026-11-01T00:00:00'],
      ['5792', 'P1Y_SD_S', '1901-01-01T00:00:00', '2023-01-01T00:00:00'],
      ['1734', 'P1Y_SD_S', '1970-01-01T00:00:00', '2025-01-01T00:00:00'],
    ];
    const ENDED_VALUES: Measurements = {
      P1D_SD: [
        at('1969-06-15', 16.6, { code: '722', level: 1 }),
        at('2025-09-16', 5.2, { code: '722', level: 1 }),
        at('2026-06-21', 15.8, { code: '7370', level: 1 }),
        at('2026-12-23', 1.2, { code: '7370', level: 1 }),
      ],
      P1D_SH: [
        at('1944-04-20', 780, { code: '5792', level: 5 }),
        at('1980-04-26', 650, { code: '5792', level: 5 }),
        at('2026-02-01', 210, { code: '5792', level: 1 }),
        at('2026-12-20', 42, { code: '1734', level: 1 }),
        at('2026-12-23', 38, { code: '1734', level: 1 }),
        at('1979-02-15', 55, { code: '3032', level: 5 }),
        at('2026-12-23', 0, { code: '3032', level: 1 }),
      ],
      P1D_T2M_X: [
        ...DAILY_MAXIMA,
        at('2015-08-07', 40.3, { code: '4177', level: 9 }),
        at('2026-12-23', 6.4, { code: '4177', level: 1 }),
      ],
      P1M_SD_S: [
        at('2003-08-01', 280, { code: '5792', level: 1 }),
        at('2025-09-01', 140, { code: '5792', level: 1 }),
        at('2025-10-01', 120, { code: '1734', level: 1 }),
        at('2026-11-01', 80, { code: '1734', level: 1 }),
      ],
      P1Y_SD_S: [
        at('2003-01-01', 2100, { code: '5792', level: 1 }),
        at('2023-01-01', 1800, { code: '5792', level: 1 }),
        at('2024-01-01', 1750, { code: '1734', level: 1 }),
        at('2025-01-01', 1760, { code: '1734', level: 1 }),
      ],
    };
    const serveEnded = () => {
      serve({ series: ENDED_SERIES, sites: ENDED_SITES, values: ENDED_VALUES });
      dwd.answer(STATION_LIST, ...times(4, () => stationListAnswer()));
    };

    it('uses the synoptic station itself for Zugspitze snow_depth, with reporting alternatives and end-date notice', async () => {
      serveEnded();
      dwd.answer(
        MAPS,
        ...times(4, cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] })),
      );
      const { data, text, trailer } = await get({ element: 'snow_depth', place: 'Zugspitze' });
      expect(data.station).toMatchObject({
        chosen_because:
          'This is the station named as the place; its daily snow_depth record ended on 2026-02-01.',
        id: 'cdc:5792',
        name: 'Zugspitze',
      });
      expect(data.station.alternatives.map(({ id }: Record<string, any>) => id)).toEqual([
        'cdc:1734',
      ]);
      expect(rowsOf(data)[0]).toEqual([1, '1944-04-20', 780]);
      expect(data).not.toHaveProperty('provisional');
      expect(askedForToday()).toEqual([]);
      expect(data.notice).not.toContain(UNCHECKED);
      expect(data.notice).toContain(
        'The daily snow_depth record of Zugspitze (cdc:5792) ended on 2026-02-01; dates after that are not covered.',
      );
      expect(text).toContain('cdc:5792');
      expect(text).toContain('780');
      expect(trailer).toContain('ended on 2026-02-01');
    });

    it('uses Zugspitze for a target on or before the end date, and keeps Grainau-Eibsee with a notice after it', async () => {
      serveEnded();
      dwd.answer(
        MAPS,
        ...times(4, cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] })),
      );
      const before = await get({ element: 'snow_depth', place: 'Zugspitze', target: '1980-04-26' });
      expect(before.data.station.id).toBe('cdc:5792');
      expect(before.data.target).toMatchObject({
        date: '1980-04-26',
        rank: 2,
        status: 'ranked',
        value: 650,
      });

      const after = await get({ element: 'snow_depth', place: 'Zugspitze', target: '2026-12-20' });
      expect(after.data.station.id).toBe('cdc:1734');
      expect(after.data.target).toMatchObject({ date: '2026-12-20', status: 'ranked', value: 42 });
      expect(after.data.notice).toContain(
        'Zugspitze (cdc:5792) has an ended daily snow_depth record from 1901-01-01 to 2026-02-01; send station_id cdc:5792 to read it.',
      );
      expect(after.trailer).toContain('cdc:5792');
    });

    it('uses Brocken itself for daily sunshine when its own record ended', async () => {
      serveEnded();
      dwd.answer(MAPS, ...times(4, cellsAnswer({ Gemeinden: ['815085370,Stadt Wernigerode'] })));
      const { data } = await get({ element: 'sunshine', place: 'Brocken' });
      expect(data.station.id).toBe('cdc:722');
      expect(rowsOf(data)[0]).toEqual([1, '1969-06-15', 16.6]);
      expect(data.notice).toContain(
        'The daily sunshine record of Brocken (cdc:722) ended on 2025-09-16; dates after that are not covered.',
      );
    });

    it('applies the target boundary across month and year periods too', async () => {
      serveEnded();
      dwd.answer(
        MAPS,
        ...times(6, cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] })),
      );
      expect(
        (await get({ element: 'sunshine', period: 'month', place: 'Zugspitze', target: '2025-09' }))
          .data.station.id,
      ).toBe('cdc:5792');
      const afterMonth = await get({
        element: 'sunshine',
        period: 'month',
        place: 'Zugspitze',
        target: '2025-10',
      });
      expect(afterMonth.data.station.id).toBe('cdc:1734');
      expect(afterMonth.data.notice).toContain('Zugspitze (cdc:5792)');

      expect(
        (await get({ element: 'sunshine', period: 'year', place: 'Zugspitze', target: '2023' }))
          .data.station.id,
      ).toBe('cdc:5792');
      const afterYear = await get({
        element: 'sunshine',
        period: 'year',
        place: 'Zugspitze',
        target: '2024',
      });
      expect(afterYear.data.station.id).toBe('cdc:1734');
      expect(afterYear.data.notice).toContain('Zugspitze (cdc:5792)');
    });

    it('keeps the reporting station for a town and names the nearer ended record in notice', async () => {
      serveEnded();
      const karlsruhe = await get({ element: 'temperature_max', place: 'Karlsruhe' });
      expect(karlsruhe.data.station.id).toBe('cdc:4177');
      expect(karlsruhe.data.notice).toContain(
        'Karlsruhe (cdc:2522) has an ended daily temperature_max record from 1876-01-01 to 2008-10-31; send station_id cdc:2522 to read it.',
      );
      expect(karlsruhe.trailer).toContain('cdc:2522');

      const regensburg = await get({ element: 'sunshine', place: 'Regensburg' });
      expect(regensburg.data.station.id).toBe('cdc:7370');
      expect(regensburg.data.notice).toContain(
        'Regensburg (cdc:4104) has an ended daily sunshine record from 1947-12-01 to 2026-04-22; send station_id cdc:4104 to read it.',
      );
    });

    it('never switches for a climate-station village, and follows the town notice rule instead', async () => {
      serveEnded();
      dwd.answer(MAPS, ...times(4, cellsAnswer({ Gemeinden: ['801054168,Gemeinde Sylt'] })));
      const { data } = await get({ element: 'snow_depth', place: 'Westerland' });
      expect(data.station.id).toBe('cdc:3032');
      expect(data.notice).toContain(
        'Westerland (cdc:5480) has an ended daily snow_depth record from 1950-01-01 to 2010-12-31; send station_id cdc:5480 to read it.',
      );
    });
  });
});

describe('what people type', () => {
  const answered = async (input: Record<string, unknown>) => (await get(input as Input)).data;

  it.each([
    ['in German quotes', '„Freiburg im Breisgau“'],
    ['in capitals', 'FREIBURG IM BREISGAU'],
    ['with spaces around it', '  Freiburg im Breisgau\n'],
  ])('a place %s is the same place', async (_, place) => {
    serve();
    expect((await answered({ place, target: '2026-06-27' })).station.id).toBe('cdc:1443');
  });

  it('terms in other spellings mean the same', async () => {
    serve({ values: STATUS_VALUES });
    const plain = await answered({
      ...FREIBURG,
      element: 'temperature_max',
      order: 'lowest',
      period: 'month',
      reference_period: '1991-2020',
      target: '2003-08',
    });
    const typed = await answered({
      // The accent is a character of its own.
      element: 'Ho\u0308chsttemperatur',
      order: ' Lowest ',
      period: 'MONTH',
      reference_period: '1991–2020',
      station_id: ' CDC:1443 ',
      target: ' 2003-08 ',
    });
    expect(typed).toEqual(plain);
  });

  it('a blank target is one that was not sent', async () => {
    serve();
    expect(await answered({ ...FREIBURG, target: '  ' })).not.toHaveProperty('target');
  });

  it('a target may be written the German way', async () => {
    serve();
    const { target } = await answered({ ...FREIBURG, target: '27.6.2026' });
    expect(target).toMatchObject({ date: '2026-06-27', rank: 2 });
  });

  it('a target with dashes of another kind is refused with the reason', async () => {
    const error = await errorOf({ ...FREIBURG, target: '2026–06–27' });
    expect(error.reason).toBe('invalid_date');
    expect(error.message).toContain('2026–06–27');
  });
});

it('publishes its defaults, needs no single input and states no largest limit', () => {
  const { properties, required } = publishedInput(tool.input);
  expect(required).toBeUndefined();
  const defaults = Object.entries(properties).flatMap(([name, { default: value }]) =>
    value === undefined ? [] : [[name, value]],
  );
  expect(Object.fromEntries(defaults)).toEqual({
    element: 'temperature_max',
    limit: 10,
    offset: 0,
    order: 'highest',
    period: 'day',
    reference_period: '1991-2020',
  });
  expect(properties.limit).toMatchObject({ minimum: 1, type: 'integer' });
  expect(properties.limit).not.toHaveProperty('maximum');
  expect(properties.month).toMatchObject({ maximum: 12, minimum: 1 });
});

describe('inputs that contradict each other are refused before DWD is asked', () => {
  const MISMATCH = {
    code: JsonRpcErrorCode.ValidationError,
    details: {
      recovery: {
        hint: 'Match target to period: YYYY-MM-DD for day, YYYY-MM for month, YYYY for year.',
      },
    },
    reason: 'target_period_mismatch',
  };
  const CONFLICT = {
    code: JsonRpcErrorCode.ValidationError,
    details: {
      recovery: {
        hint: 'Leave out month, or use period day or month with a target in that month.',
      },
    },
    reason: 'month_conflict',
  };

  it.each<[string, Input]>([
    ['a month among days', { target: '2026-06' }],
    ['a year among days', { target: '2026' }],
    ['a time among days', { target: '2026-06-27T15:00' }],
    ['a day among months', { period: 'month', target: '2026-06-27' }],
    ['yesterday among months', { period: 'month', target: 'yesterday' }],
    ['a year among months', { period: 'month', target: '2026' }],
    ['a day among years', { period: 'year', target: '2026-06-27' }],
    ['a month among years', { period: 'year', target: '2026-06' }],
  ])('%s', async (_, input) => {
    expect(await errorOf({ ...FREIBURG, ...input })).toMatchObject(MISMATCH);
    expect(dwd.sent).toEqual([]);
  });

  it.each<[string, Input]>([
    ['a month of yearly values', { month: 6, period: 'year' }],
    ['a month of yearly values beside a target', { month: 6, period: 'year', target: '2025' }],
    ['a day in another month', { month: 1, target: '2026-06-27' }],
    ['a month that is another one', { month: 7, period: 'month', target: '2026-06' }],
    ['yesterday in another month', { month: 11, target: 'yesterday' }],
  ])('%s', async (_, input) => {
    expect(await errorOf({ ...FREIBURG, ...input })).toMatchObject(CONFLICT);
    expect(dwd.sent).toEqual([]);
  });

  it.each([0, 13, 6.5])('no month has the number %s', async (month) => {
    const { isError } = await call({ ...FREIBURG, month });
    expect(isError).toBe(true);
    expect(dwd.sent).toEqual([]);
  });
});

describe('a source DWD does not deliver', () => {
  const NORMALS_NOTICE = /normals could not be read/;

  it('leaves the ranking as it is when it is the normals', async () => {
    serve({ files: { [normalsFile('Temperatur', '1991-2020')]: down } });
    const { data } = await get({ ...MONTHLY, target: '2026-06' });
    expect(data.target).toMatchObject({ rank: 1, status: 'ranked' });
    expect(data.normals).toEqual([]);
    expect(data).not.toHaveProperty('anomaly');
    expect(data.notice).toMatch(NORMALS_NOTICE);
    // They may well exist.
    expect(data.notice).not.toContain('publishes no');
  });

  it('is told when it is one of three files of normals', async () => {
    serve({ files: { [HOT_DAYS]: notFound } });
    const { data } = await get({ ...FREIBURG, target: '2026-06-27' });
    expect(data.target.rank).toBe(2);
    expect(data.notice).toMatch(NORMALS_NOTICE);
  });

  it.each([
    ['the file of the last hours', { files: { [FILE_OF_TODAY]: down } }],
    ['the inventory of 10-minute values', { instead: { 'series PT10M_T2M_X': [down] } }],
    ['the map server with 10-minute values', { instead: { PT10M_T2M_X: [down] } }],
  ])('leaves out the day so far when it is %s, and says so', async (_, broken) => {
    serve(broken);
    const { data } = await get({ ...FREIBURG, target: 'today' });
    expect(data).not.toHaveProperty('provisional');
    expect(data.target).toEqual({ date: '2026-12-24', status: 'not_published_yet' });
    expect(rowsOf(data)[0]).toEqual([1, '2003-08-13', 40.2]);
    expect(data.notice).toMatch(/10-minute values of 2026-12-24 could not be read/);
  });

  it('says where the day so far ends when it is the file of the last hours', async () => {
    const until = tenMinutes('2026-12-24T00:00:00', '2026-12-24T05:50:00');
    serve({
      files: { [FILE_OF_TODAY]: down },
      values: { PT10M_T2M_X: measuredTenMinutes(until) },
    });
    const { data } = await get({ ...FREIBURG, target: 'today' });
    expect(data.provisional).toMatchObject({ as_of: '2026-12-24T05:50:00Z', day_complete: false });
    expect(data.notice).toMatch(/could not be read from DWD, so it ends at 2026-12-24T05:50:00Z\./);
  });

  it('takes the end of the record from its values when it is the inventory, for the day so far', async () => {
    const morning = tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00');
    serve({
      files: { [FILE_OF_TODAY]: () => newestTenMinutes('extrema_temp', morning) },
      instead: { 'series P1D_T2M_X': [down] },
    });
    const { data } = await get({ ...FREIBURG, target: 'today' });
    expect(data.target).toEqual({ date: '2026-12-24', status: 'not_published_yet' });
    expect(data.provisional).toMatchObject({ as_of: '2026-12-24T08:10:00Z', date: '2026-12-24' });
    expect(data.station.alternatives).toEqual([]);
    expect(data.notice).toContain(
      "No other stations are listed, because DWD's inventory could not be read.",
    );
    // The record has this day.
    const published = await get({ ...FREIBURG, target: '2026-12-23' });
    expect(published.data.target.status).toBe('ranked');
    expect(published.data).not.toHaveProperty('provisional');
  });

  it('is the state of the station when the outlines cannot be read', async () => {
    serve({ down: ['outlines'] });
    const { data } = await get({ ...FREIBURG, target: '2026-06-27' });
    expect(data.station).not.toHaveProperty('state');
    expect(data.notice).toContain(
      "state is missing, because DWD's state boundaries could not be read.",
    );
    // Nothing of the place data is in the result then.
    expect(data.attribution).toEqual([DATA_CREDIT]);
  });

  it('is an error when it is the record', async () => {
    serve({ instead: { P1D_T2M_X: [down] } });
    expect(await errorOf(FREIBURG)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'upstream_unavailable',
    });
  });

  it('is an error when a place needs the inventory to find its station', async () => {
    serve({ instead: { 'series P1D_T2M_X': [down] } });
    const error = await errorOf({ place: 'Freiburg im Breisgau' });
    expect(error.reason).toBe('upstream_unavailable');
  });

  it('is an error when it is the list of stations', async () => {
    serve({ down: ['sites'] });
    expect((await errorOf(FREIBURG)).reason).toBe('upstream_unavailable');
  });

  it('is an error when the record is empty and the inventory unknown', async () => {
    serve({ instead: { 'series P1D_T2M_X': [down] }, values: { P1D_T2M_X: [] } });
    expect((await errorOf({ ...FREIBURG, target: '1930-07-01' })).reason).toBe(
      'upstream_unavailable',
    );
  });

  it('is an empty ranking when the record is empty and the inventory lists it', async () => {
    serve({ values: { P1D_T2M_X: [] } });
    const { data } = await get({ ...FREIBURG, target: '2026-06-27' });
    expect(data).toMatchObject({
      coverage: { first: '1881-01-01', last: '2026-12-23', present: 0 },
      ranking: [],
      target: { status: 'gap' },
      totalCount: 0,
    });
  });
});

describe('a source that never answers', () => {
  /** The stations with 10-minute values, after 30 seconds. */
  const slowInventory: Answer = async (request) => {
    const usual = await measurementAnswer({}, { series: RECORDS, sites: STATIONS })(request);
    return reply(delayed(30_000, usual), request);
  };

  it.each<[string, World, RegExp]>([
    ['the normals', { files: { [HOT_DAYS]: never } }, /normals could not be read/],
    ['the file of the last hours', { files: { [FILE_OF_TODAY]: never } }, /10-minute/],
    [
      'the inventory of 10-minute values',
      { instead: { 'series PT10M_T2M_X': [never] } },
      /10-minute/,
    ],
    [
      'the file of the last hours after a slow inventory',
      {
        files: { [FILE_OF_TODAY]: never },
        instead: { 'series PT10M_T2M_X': [slowInventory] },
      },
      /10-minute/,
    ],
    ['the outlines of the states', { instead: { outlines: [never] } }, /Ranks cover/],
  ])('does not take the ranking with it: %s', async (_, world, sentence) => {
    serve(world);
    const waiting = track(get(FREIBURG));
    await pass(52_000);
    expect(waiting.status).toBe('resolved');
    expect(waiting.value?.data).toMatchObject({ totalCount: RANKED });
    expect(waiting.value?.data.notice).toMatch(sentence);
    await pass(60_000);
  });

  it('is a timeout after 52 seconds when it is the record, whose load the next call finds', async () => {
    const usual = valuesAnswer('P1D_T2M_X', DAILY_MAXIMA);
    serve({ instead: { P1D_T2M_X: [delayed(55_000, usual)] } });
    const late = track(errorOf(FREIBURG));
    await pass(49_000);
    expect(late.status).toBe('pending');
    await pass(3000);
    expect(late).toMatchObject({
      status: 'resolved',
      value: { code: JsonRpcErrorCode.Timeout, reason: 'upstream_timeout' },
    });
    await pass(5000);
    const before = dwd.sent.length;
    expect((await get({ ...FREIBURG, target: '2026-06-27' })).data.target.rank).toBe(2);
    expect(dwd.sent.slice(before).map(({ url }) => askedFor(url))).not.toContain('P1D_T2M_X');
  });
});

describe('a call that cannot be answered', () => {
  const { NotFound, ValidationError } = JsonRpcErrorCode;

  it.each<[string, string, Input]>([
    ['no place at all', 'location_missing', {}],
    ['a blank place', 'location_missing', { place: '  ' }],
    [
      'a place and coordinates',
      'location_conflict',
      { latitude: 48, longitude: 7.8, place: 'Köln' },
    ],
    ['one coordinate', 'location_conflict', { latitude: 48 }],
    ['a name many towns have', 'place_ambiguous', { place: 'Neustadt' }],
    ['a whole state', 'place_too_broad', { place: 'Bayern' }],
    [
      'an element without months',
      'element_not_in_interval',
      { ...FREIBURG, element: 'snow_depth', period: 'month' },
    ],
    ['an element without days', 'element_not_in_interval', { ...FREIBURG, element: 'dew_point' }],
    ['soil_moisture', 'element_not_in_interval', { ...FREIBURG, element: 'soil_moisture' }],
    [
      'soil_moisture_sand',
      'element_not_in_interval',
      { ...FREIBURG, element: 'soil_moisture_sand' },
    ],
    [
      'potential_evapotranspiration',
      'element_not_in_interval',
      { ...FREIBURG, element: 'potential_evapotranspiration' },
    ],
    ['frost_depth', 'element_not_in_interval', { ...FREIBURG, element: 'frost_depth' }],
    ['a day that does not exist', 'invalid_date', { ...FREIBURG, target: '2026-02-30' }],
    ['a word that is no date', 'invalid_date', { ...FREIBURG, target: 'gestern' }],
  ])('for %s is refused as %s, before DWD is asked', async (_, reason, input) => {
    expect(await errorOf(input)).toMatchObject({ code: ValidationError, reason });
    expect(dwd.sent).toEqual([]);
  });

  it('for a place that does not exist', async () => {
    dwd.answer(STATION_LIST, () => stationListAnswer(PAIRS));
    expect(await errorOf({ place: 'Entenhausen' })).toMatchObject({
      code: NotFound,
      reason: 'place_not_found',
    });
  });

  it('for coordinates outside Germany', async () => {
    dwd.answer(MAPS, ...times(4, cellsAnswer({})));
    expect(await errorOf({ latitude: 40, longitude: -20 })).toMatchObject({
      code: ValidationError,
      reason: 'outside_germany',
    });
  });

  it('for a station that does not exist', async () => {
    serve();
    expect(await errorOf({ station_id: 'cdc:99999' })).toMatchObject({
      code: NotFound,
      reason: 'station_not_found',
    });
  });

  it('for a number that is a climate station and another forecast point', async () => {
    serve();
    dwd.answer(CATALOGUE, () => catalogueAnswer());
    dwd.answer(STATION_LIST, () => stationListAnswer(PAIRS));
    expect(await errorOf({ station_id: '10510' })).toMatchObject({
      code: ValidationError,
      reason: 'station_id_ambiguous',
    });
  });

  it('for a place without a station near it', async () => {
    serve();
    expect(await errorOf({ element: 'wind_speed', place: 'Freiburg im Breisgau' })).toMatchObject({
      code: NotFound,
      reason: 'no_station_nearby',
    });
  });

  it('for values in another unit', async () => {
    const kelvin = valuesAnswer('P1D_T2M_X', [at('2026-12-23', 280)], 'K');
    serve({ instead: { P1D_T2M_X: [kelvin] } });
    expect(await errorOf(FREIBURG)).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      reason: 'upstream_changed',
    });
  });

  it('for too many calls at once, with the time to wait', async () => {
    const many = Array.from({ length: 45 }, (_, index) => String(20_000 + index));
    const [first = ''] = many;
    const value = valuesAnswer('P1D_RF', [at('2026-12-23', 80, { code: first })]);
    serve({
      instead: { P1D_RF: [value, ...Array<Answer>(44).fill(never)] },
      series: many.map((code) => [code, 'P1D_RF', '1949-01-01T00:00:00', NEWEST_DAY]),
      sites: many.map((code) => [
        code,
        `Station ${code}`,
        '1949-01-01',
        '2026-12-31',
        '7.8343',
        '48.0232',
        '236',
      ]),
    });
    const humidity = (code: string): Input => ({ element: 'humidity', station_id: `cdc:${code}` });
    // The lists are there for all after a first call.
    await get(humidity(first));
    const caller = new AbortController();
    const calls = many.slice(1).map((code) => track(call(humidity(code), caller.signal)));
    await pass(1000);
    const refused = calls.filter(({ status }) => status === 'resolved');
    // Two requests run at a time and thirty may wait.
    expect(refused).toHaveLength(44 - 32);
    for (const { value } of refused) {
      expect(value?.data.error).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'server_busy', retryAfter: expect.any(Number) },
      });
    }
    caller.abort();
    await pass(1000);
  });

  it('is cancelled at DWD when the caller gives up', async () => {
    serve({
      files: { [HOT_DAYS]: never },
      instead: { P1D_T2M_X: [never] },
    });
    const caller = new AbortController();
    const cancelled = track(call(FREIBURG, caller.signal));
    await pass(1000);
    const open = dwd.sent.filter(
      ({ url }) => askedFor(url) === 'P1D_T2M_X' || url.pathname.includes('Heissetage'),
    );
    expect(open).toHaveLength(2);
    expect(open.map(({ request }) => request.signal.aborted)).toEqual([false, false]);
    caller.abort();
    await pass(0);
    expect(open.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
    expect(cancelled.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });

  it('is cancelled too while only something that could be spared is missing', async () => {
    serve({ files: { [HOT_DAYS]: never } });
    const caller = new AbortController();
    const cancelled = track(call(FREIBURG, caller.signal));
    await pass(1000);
    expect(cancelled.status).toBe('pending');
    caller.abort();
    await pass(0);
    expect(cancelled.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

type Fields = Record<string, any>;
/** Headings and labels of the text, by the field each stands for. */
const COLUMNS: Readonly<Record<string, string>> = {
  Basis: 'basis',
  'Basis code': 'basis_code',
  Date: 'date',
  'Distance (km)': 'distance_km',
  'Elevation (m)': 'elevation_m',
  First: 'first',
  From: 'from',
  'Gap from': 'from',
  'Gap to': 'to',
  Id: 'id',
  Last: 'last',
  Latitude: 'latitude',
  Longitude: 'longitude',
  Measure: 'measure',
  Name: 'name',
  Period: 'reference_period',
  'Quality flag': 'quality_flag',
  'Quality level': 'quality_level',
  Rank: 'rank',
  To: 'to',
  Unit: 'unit',
  'Value (mm)': 'value',
  'Value (°C)': 'value',
  'Values missing': 'missing',
  Year: 'year',
};
const FACTS: Readonly<Record<string, string>> = {
  Against: 'against',
  'As of': 'as_of',
  'Chosen because': 'chosen_because',
  'Day complete': 'day_complete',
  Difference: 'difference',
  'Difference to rank 1': 'difference_to_top',
  Distance: 'distance_km',
  District: 'district',
  Element: 'element',
  Elevation: 'elevation_m',
  First: 'first',
  Gaps: 'gap_count',
  Id: 'id',
  'Incomplete years': 'years_incomplete_count',
  Kind: 'kind',
  Last: 'last',
  Latitude: 'latitude',
  Longitude: 'longitude',
  'Matched by': 'matched_by',
  Meaning: 'meaning',
  Name: 'name',
  'Percent of normal': 'percent_of_normal',
  Rank: 'rank',
  'Rank in its calendar month': 'rank_in_month',
  Sent: 'input',
  State: 'state',
  Status: 'status',
  Unit: 'unit',
  Value: 'value',
  'Values expected': 'expected',
  'Values present': 'present',
  'Values ranked': 'of',
  'Values ranked in that calendar month': 'of_in_month',
  'Would rank': 'would_rank',
};

/** The result that the text says, with every value as text. What the text gives as not available is left out. */
function readBack(blocks: readonly ReadBlock[], notice: string, trailer: string): Fields {
  const ABSENT = 'not available';
  const nameOf = (names: Readonly<Record<string, string>>, label: string): string => {
    const name = names[label];
    if (name === undefined) throw new Error(`The text has the unknown label ${label}.`);
    return name;
  };
  const facts = (items: readonly ReadItem[], own: Readonly<Record<string, string>> = {}): Fields =>
    Object.fromEntries(
      items
        .filter(({ text }) => text !== ABSENT)
        .map(({ label = '', text }) => [nameOf({ ...FACTS, ...own }, label), text]),
    );
  const cellsOf = (block: ReadBlock & { kind: 'table' }) =>
    block.rows.map((cells) =>
      cells.map((cell, index) => [block.header[index] ?? '', cell] as const),
    );
  const table = (block: ReadBlock & { kind: 'table' }): Fields[] =>
    cellsOf(block).map((cells) =>
      Object.fromEntries(
        cells
          .filter(([, cell]) => cell !== ABSENT)
          .map(([heading, cell]) => [nameOf(COLUMNS, heading), cell]),
      ),
    );
  /** Takes the unit off the fields named, which the structured content gives as bare numbers. */
  const bare = (fields: Fields, unit: string, ...names: readonly string[]): Fields => {
    for (const name of names) {
      if (fields[name] === undefined) continue;
      expect(fields[name].endsWith(` ${unit}`), `${name}: ${fields[name]}`).toBe(true);
      fields[name] = fields[name].slice(0, -unit.length - 1);
    }
    return fields;
  };

  const result: Fields = { doubtful: [], normals: [], notice, ranking: [], relocations: [] };
  let heading = '';
  for (const block of blocks) {
    if (block.kind === 'heading') {
      heading = block.text;
      continue;
    }
    const [, dated, date] = /^(Target|Provisional value of) (.+)$/.exec(heading) ?? [];
    if (block.kind === 'paragraph') {
      if (block.label === 'Next offset') result.next_offset = block.text;
      else if (block.label !== 'Other stations' && block.label !== undefined) {
        throw new Error(`Unexpected paragraph ${block.label}`);
      }
    } else if (block.kind === 'list') {
      const { items } = block;
      if (heading === 'Climate at a station') {
        const { order, ...fields } = facts(items, { 'Rank 1': 'order' });
        Object.assign(result, fields, bare({ order }, 'value', 'order'));
      } else if (heading === 'Place') {
        const { also_matches, ...place } = facts(items, { 'Also matches': 'also_matches' });
        const others = also_matches === 'nothing else' ? [] : also_matches.split('; ');
        result.resolved = { ...place, also_matches: others };
      } else if (heading === 'Station') {
        const { none: _none, ...fields } = facts(items, { 'Other stations': 'none' });
        result.station = { alternatives: [], ...fields };
        bare(result.station, 'km', 'distance_km');
        bare(result.station, 'm', 'elevation_m');
      } else if (dated === 'Target') {
        result.target = bare({ date, ...facts(items) }, result.unit, 'value', 'difference_to_top');
      } else if (dated) {
        result.provisional = bare({ date, ...facts(items) }, result.unit, 'value');
      } else if (heading === 'Value sent') {
        result.value_test = bare(facts(items), result.unit, 'value');
      } else if (heading === 'Doubtful values, not ranked') {
        Object.assign(result, facts(items, { Number: 'doubtful_count' }));
      } else if (heading === 'Coverage of the whole record') {
        const { years, ...fields } = facts(items, { 'Years without data': 'years' });
        result.coverage = { gaps: [], ...result.coverage, ...fields };
        if (years !== undefined) {
          // The text shortens years in a row to the first and the last.
          result.coverage.years_without_data = [
            ...years.matchAll(/(\d{4})(?: to (\d{4}))?/g),
          ].flatMap(([, from, to = from]) =>
            Array.from({ length: Number(to) - Number(from) + 1 }, (_, index) =>
              String(Number(from) + index),
            ),
          );
        }
      } else if (heading === 'Difference from normal') {
        const { difference, ...fields } = facts(items);
        const [, amount, unit] = /^(\S+) (\S+)$/.exec(difference) ?? [];
        result.anomaly = { ...fields, difference: amount, unit };
      } else if (heading === 'Credits') {
        result.attribution = items.map(({ text }) => text);
      } else throw new Error(`Unexpected list under ${heading}`);
    } else if (block.kind === 'table') {
      if (heading === 'Station') result.station.alternatives = table(block);
      else if (heading === 'Ranking') result.ranking = table(block);
      else if (heading === 'Doubtful values, not ranked') result.doubtful = table(block);
      else if (heading === 'Coverage of the whole record') result.coverage.gaps = table(block);
      else if (heading.startsWith('Locations')) result.relocations = table(block);
      else if (heading === 'Normals') {
        // The twelve months stand between the unit and the year.
        result.normals = cellsOf(block).map((cells) => ({
          ...Object.fromEntries(
            [...cells.slice(0, 3), ...cells.slice(15)].map(([label, cell]) => [
              nameOf(COLUMNS, label),
              cell,
            ]),
          ),
          months: cells.slice(3, 15).map(([, cell]) => cell),
        }));
        expect(block.header.slice(3, 15).join(' ')).toBe(
          'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec',
        );
      } else throw new Error(`Unexpected table under ${heading}`);
    }
  }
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
  const today = tenMinutes('2026-12-24T00:00:00', '2026-12-24T08:10:00');

  it('says all that the structured content does', async () => {
    serve({
      files: { [FILE_OF_TODAY]: () => newestTenMinutes('extrema_temp', today) },
      values: {
        ...STATUS_VALUES,
        P1M_RR: [
          at('2023-01-01', 10, { flag: '', level: '' }),
          at('2023-06-01', 500, { flag: 5, level: '' }),
          at('2026-06-01', 33.2),
          at('2026-11-01', 60, { flag: 4, level: 1 }),
        ],
      },
    });
    const RAIN = { ...FREIBURG, element: 'precipitation', period: 'month' } as const;
    const results = [
      await get({ limit: 7, place: 'Freiburg im Breisgau', target: 'today', value: -5 }),
      await get({ ...FREIBURG, limit: 7, month: 7, offset: 1, target: '2026-07-29' }),
      await get({ ...MONTHLY, target: '2026-06' }),
      await get({ ...RAIN, order: 'lowest', target: '2026-06' }),
      // Nothing on the page, no normals, no moves, no other station, and a target without a value.
      await get({ ...HERDERN, offset: 100, target: '1990-01-01' }),
      await get({ ...FREIBURG, target: '1921-07-28' }),
    ];
    const quotes = results.map(({ trailer }) => /^>.*$/m.exec(trailer)?.[0] ?? '');
    const read = readMarkdown([...results.map(({ text }) => text), ...quotes]);
    for (const [index, { data, trailer }] of results.entries()) {
      const [quote] = read[results.length + index] ?? [];
      const notice = quote && 'text' in quote ? quote.text : '';
      expect(readBack(read[index] ?? [], notice, trailer)).toEqual(asText(data));
    }
    // Together they have something of each kind to say.
    expect(results.map(({ data }) => data)).toMatchObject([
      {
        doubtful_count: 1,
        next_offset: 7,
        provisional: { day_complete: false },
        relocations: [{}, {}, {}, {}, {}, {}, {}, {}],
        resolved: {},
        value_test: { would_rank: 18 },
      },
      { target: { rank_in_month: 4 } },
      { anomaly: { difference: 4.1 } },
      { anomaly: { percent_of_normal: 37 }, doubtful: [{ value: 500 }] },
      { normals: [], ranking: [], target: { status: 'record_ended' } },
      { target: { status: 'doubtful', value: 38.5 } },
    ]);
  });

  it('says that nothing is missing when nothing is', async () => {
    serve({
      series: [['1443', 'P1Y_T2M', '2024-01-01T00:00:00', '2025-01-01T00:00:00']],
      values: { P1Y_T2M: [at('2024-01-01', 12.5), at('2025-01-01', 12.6)] },
    });
    const { data, text } = await get({ ...FREIBURG, element: 'temperature', period: 'year' });
    expect(data.coverage).toMatchObject({ gap_count: 0, gaps: [], years_without_data: [] });
    const lines = text.split('\n');
    expect(lines).toContain('- **Gaps:** 0');
    expect(lines).toContain('- **Years without data:** none');
    expect(lines).toContain('- **Incomplete years:** 0');
    expect(lines).toContain('The station did not move.');
  });
});
