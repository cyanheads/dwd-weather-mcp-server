/**
 * @fileoverview `dwd_rank_stations` through its whole contract: which period is ranked, the notices that say what a list
 * lacks, every declared error, and the text of a result read back against its structured content. Stations and values are
 * real where they have a name; rows were served on 24 December 2026.
 * @module tests/tools/rank-stations.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { csvAnswer, htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  measurementQueries,
  valuesAnswer,
} from '../helpers/measurement-server.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import {
  area,
  box,
  CLIMATE,
  type ClimateLists,
  climateAnswer,
  listAsked,
  SERIES,
  type SeriesRow,
  SITES,
  type SiteRow,
  STATE_AREAS,
  times,
} from '../helpers/station-server.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

const NOTICE =
  'DWD names -37.8 °C at Wolnzach-Hüll on 1929-02-12 as the lowest temperature ever measured in its network (as of November 2025). Its daily data for that station starts in 1936, so the value is not in this list: https://www.dwd.de/DE/wetter/thema_des_tages/2025/11/20.html';

const STATIONS: readonly SiteRow[] = [
  ...SITES,
  ['2360', 'Hüll', '1926-07-01', '1978-04-30', '11.6769', '48.6018', '438'],
  ['3730', 'Oberstdorf', '1910-01-01', '2026-12-31', '10.2759', '47.3984', '806'],
];
const RECORDS: readonly SeriesRow[] = [
  ['2360', 'P1D_T2M_N', '1936-01-01T00:00:00', '1978-04-30T00:00:00'],
  ['5792', 'P1D_T2M_N', '1900-08-01T00:00:00', '2026-12-23T00:00:00'],
];
const HEADER =
  'FID,SDO_GUID,SDO_CODE,SDO_NAME,ZEITSTEMPEL,ZEITINTERVALL,WERT,EINHEIT,QUALITAET_BYTE,QUALITAET_NIVEAU';
/** The best rows of each request, by a part of its filter. Any other request finds nothing. */
const VALUES = new Map([
  [
    '<=-31',
    [
      'OBS_DEU_P1D_T2M_N.1,812300790503,5317,Waldsassen,1956-02-10T00:00:00,P1D,-36.3,°C,3,5',
      'OBS_DEU_P1D_T2M_N.2,812300593959,5792,Zugspitze,1940-02-14T00:00:00,P1D,-35.6,°C,3,5',
    ],
  ],
  [
    'BETWEEN1929-02-12T',
    ['OBS_DEU_P1D_T2M_N.3,812300857831,3730,Oberstdorf,1929-02-12T00:00:00,P1D,-30.7,°C,3,1'],
  ],
]);

const lists = climateAnswer({ series: RECORDS, sites: STATIONS });
const answer: Answer = (request) => {
  const url = new URL(request.url);
  if (listAsked(url)) return typeof lists === 'function' ? lists(request) : lists;
  const filter = (url.searchParams.get('CQL_FILTER') ?? '').replaceAll(' ', '');
  const found = [...VALUES].find(([part]) => filter.includes(part));
  return csvAnswer(HEADER, ...(found?.[1] ?? []));
};

/** Each test starts with nothing kept. */
let rankStations: typeof import('@/mcp-server/tools/definitions/rank-stations.tool.js')['rankStations'];
beforeEach(async () => {
  vi.resetModules();
  ({ rankStations } = await import('@/mcp-server/tools/definitions/rank-stations.tool.js'));
});

type Input = z.input<(typeof rankStations)['input']>;

const rank = async (input: Input) => {
  const { content, isError, structuredContent } = await runToolContract(rankStations, input);
  expect(isError, JSON.stringify(content)).toBeFalsy();
  const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  return { structuredContent, text };
};
const told = { notice: expect.stringContaining(NOTICE) };

describe('the lowest temperature DWD names, which its daily data lacks', () => {
  beforeEach(() => {
    dwd.answer(CLIMATE, ...times(40, answer));
  });

  it('is told beside the ranking of the whole record, in both forms of the result', async () => {
    const { structuredContent, text } = await rank({
      all_time: true,
      element: 'temperature_min',
      order: 'lowest',
    });
    expect(structuredContent).toMatchObject({
      ...told,
      ranking: [
        { rank: 1, date: '1956-02-10', station: { id: 'cdc:5317' }, value: -36.3 },
        { rank: 2, date: '1940-02-14', station: { id: 'cdc:5792' }, value: -35.6 },
      ],
    });
    expect(text).toContain('Wolnzach-Hüll on 1929-02-12');
  });

  it('is told beside the stations that have a value for its day', async () => {
    const { structuredContent } = await rank({
      date: '1929-02-12',
      element: 'temperature_min',
      order: 'lowest',
    });
    expect(structuredContent).toMatchObject({
      ...told,
      ranking: [{ rank: 1, date: '1929-02-12', station: { id: 'cdc:3730' }, value: -30.7 }],
    });
  });

  it.each([
    ['a period with its day', { start: '1929-02-01', end: '1929-02-28' }],
    ['every February', { all_time: true, month: 2 }],
    ['its state', { date: '1929-02-12', state: 'Bavaria' }],
  ])('is told for %s', async (_, period) => {
    const input = { ...period, element: 'temperature_min', order: 'lowest' } as const;
    expect((await rank(input)).structuredContent).toMatchObject(told);
  });

  it.each([
    ['the highest minimum', { date: '1929-02-12', element: 'temperature_min', order: 'highest' }],
    ['another element', { date: '1929-02-12', element: 'temperature_max', order: 'lowest' }],
    ['the day after', { date: '1929-02-13', element: 'temperature_min', order: 'lowest' }],
    ['every January', { all_time: true, element: 'temperature_min', month: 1, order: 'lowest' }],
    ['monthly means', { date: '1929-02', element: 'temperature_min', order: 'lowest' }],
    [
      'another state',
      { date: '1929-02-12', element: 'temperature_min', order: 'lowest', state: 'Saxony' },
    ],
  ] as const)('is not told for %s', async (_, input) => {
    const { structuredContent, text } = await rank(input);
    expect(JSON.stringify(structuredContent)).not.toContain('Hüll');
    expect(text).not.toContain('Hüll');
  });
});

const DATA =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACES = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const LINGEN =
  "DWD withdrew the 42.6 °C reported at Lingen (cdc:3023) on 2019-07-25 and that station's data from 2017 on, because plants east of the site had made it read too high, so it is not in this record. dwd_list_reference with topic quality has the details. DWD's announcement: https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html";
const MOUNTAINS = 'Mountain stations are included; elevation_m shows them.';
const NOTHING = 'No station has a value to rank for this request.';

/** With the stations of 25 July 2019 and of the wettest July days. */
const MORE_SITES: readonly SiteRow[] = [
  ...SITES,
  ['205', 'Aschau-Stein', '2005-05-01', '2026-12-31', '12.2982', '47.7275', '681'],
  ['2968', 'Köln-Stammheim', '2008-07-24', '2024-09-05', '6.9777', '50.9894', '43'],
  ['3023', 'Lingen', '1990-09-01', '2023-01-03', '7.3081', '52.5181', '21.84'],
  ['5064', 'Tönisvorst', '2004-04-07', '2026-12-31', '6.4437', '51.2897', '37'],
  ['13670', 'Duisburg-Baerl', '2007-02-01', '2026-12-31', '6.7018', '51.5088', '24'],
];
const LISTS: ClimateLists = {
  outlines: { ...STATE_AREAS, NW: area(box(50.4, 5.9, 51.55, 9)) },
  series: [
    ...SERIES,
    ['205', 'P1D_RR', '1946-05-01T00:00:00', '2026-12-23T00:00:00'],
    ['205', 'P1M_RR', '1946-05-01T00:00:00', '2026-11-01T00:00:00'],
    ['1443', 'P1Y_RR', '1874-01-01T00:00:00', '2025-01-01T00:00:00'],
    ['1443', 'P1D_T2M_X', '1874-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['1443', 'P1M_T2M_X', '1874-01-01T00:00:00', '2026-11-01T00:00:00'],
    ['1443', 'P1Y_T2M_X', '1874-01-01T00:00:00', '2025-01-01T00:00:00'],
    ['1443', 'P1D_T2M_N', '1874-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['1443', 'P1M_T2M_N', '1874-01-01T00:00:00', '2026-11-01T00:00:00'],
    ['5792', 'P1D_F_X', '1937-01-01T00:00:00', '2026-12-23T00:00:00'],
  ],
  sites: MORE_SITES,
};

const NAMES = new Map(MORE_SITES.map(([code, name]) => [code, name]));
/** A row of a station, with its real name when the list has it. */
const row = (
  code: number | string,
  value: number,
  stamp = '2019-07-25',
  { flag = 3, level = 10 }: { flag?: number | string; level?: number | string } = {},
): MeasuredRow => ({
  code: String(code),
  flag,
  level,
  name: NAMES.get(String(code)) ?? `Station ${code}`,
  stamp,
  value,
});
/** Values of a station on days in a row, each one lower than the last. */
const daysOf = (code: number, first: string, count: number, best: number): MeasuredRow[] =>
  Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.parse(first) + index * 86_400_000).toISOString();
    return row(code, best - index, date.slice(0, 10));
  });

/** Answers for as many requests as a test may send. */
const serve = (measurements: Measurements, changed: ClimateLists = {}): void =>
  dwd.answer(CLIMATE, ...times(40, measurementAnswer(measurements, { ...LISTS, ...changed })));

/** Values of 25 July 2019 as served, not in the order of a ranking. */
const HOT_DAY = [
  row(5792, 15.1, '2019-07-25', { flag: 1, level: 9 }),
  row(13670, 41.2),
  row(2968, 41.1, '2019-07-25', { level: 9 }),
  row(1346, 26.7, '2019-07-25', { flag: 1, level: 9 }),
  row(3426, 34.6, '2019-07-25', { flag: 1 }),
  row(5064, 41.2),
  row(954, 23.9, '2019-07-25', { flag: 0, level: 3 }),
  row(1443, 37.4, '2019-07-25', { flag: 1, level: 9 }),
];

/** What the tests below read of a result. */
interface Result {
  readonly attribution: string[];
  readonly complete_down_to?: number;
  readonly doubtful: { station: { id: string }; value: number }[];
  readonly doubtful_count: number;
  readonly next_offset?: number;
  readonly notice?: string;
  readonly period: { end?: string; interval: string; month?: number; start?: string };
  readonly provisional?: { as_of: string; is_day_over: boolean };
  readonly ranking: {
    date: string;
    missing?: number;
    rank: number;
    station: { elevation_m?: number; id: string; name: string; state?: string };
    value: number;
  }[];
  readonly stations_reporting?: number;
}
const read = async (input: Input) => (await rank(input)).structuredContent as unknown as Result;
const idsOf = ({ ranking }: Result) => ranking.map(({ station }) => station.id.slice(4));

describe('a ranking of one day', () => {
  const JULY_25 = { date: '2019-07-25', element: 'temperature_max' } as const;

  it('is returned whole, with the notice about the withdrawn value', async () => {
    serve({ P1D_T2M_X: HOT_DAY });
    const { structuredContent } = await rank({ ...JULY_25, limit: 3 });
    const state = 'Nordrhein-Westfalen';
    const measured = { date: '2019-07-25', quality_flag: 3 };
    expect(structuredContent).toEqual({
      attribution: [DATA, PLACES],
      cap: 3,
      computed_at: '2026-12-24T10:00:00+01:00',
      doubtful: [],
      doubtful_count: 0,
      element: 'temperature_max',
      meaning: 'highest air temperature of the day, 2 m above ground',
      next_offset: 3,
      notice: LINGEN,
      order: 'highest',
      period: { end: '2019-07-25', interval: 'day', start: '2019-07-25' },
      ranking: [
        {
          ...measured,
          quality_level: 10,
          rank: 1,
          station: { elevation_m: 24, id: 'cdc:13670', name: 'Duisburg-Baerl', state },
          value: 41.2,
        },
        {
          ...measured,
          quality_level: 10,
          rank: 1,
          station: { elevation_m: 37, id: 'cdc:5064', name: 'Tönisvorst', state },
          value: 41.2,
        },
        {
          ...measured,
          quality_level: 9,
          rank: 3,
          station: { elevation_m: 43, id: 'cdc:2968', name: 'Köln-Stammheim', state },
          value: 41.1,
        },
      ],
      shown: 3,
      stations_reporting: 8,
      totalCount: 8,
      truncated: true,
      unit: '°C',
    });
  });

  it('gives every station once when next_offset is followed to the end', async () => {
    serve({ P1D_T2M_X: HOT_DAY });
    const pages: Result[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page = await read({ ...JULY_25, limit: 3, offset });
      pages.push(page);
      offset = page.next_offset;
    }
    expect(pages.map(idsOf)).toEqual([
      ['13670', '5064', '2968'],
      ['1443', '3426', '1346'],
      ['954', '5792'],
    ]);
    const ranks = pages.flatMap(({ ranking }) => ranking.map((station) => station.rank));
    expect(ranks).toEqual([1, 1, 3, 4, 5, 6, 7, 8]);
    expect(pages.at(-1)).not.toHaveProperty('truncated');
  });

  it('leaves out the state of a station at sea', async () => {
    serve({ P1D_T2M_X: HOT_DAY });
    const { ranking } = await read({ ...JULY_25, offset: 6 });
    expect(ranking[0]?.station).toEqual({
      elevation_m: 0,
      id: 'cdc:954',
      name: 'UFS Deutsche Bucht',
    });
  });

  it('lists at most 20 doubtful values and counts them all', async () => {
    const flagged = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        row(100 + index, 40 - index, '2019-07-25', { flag: 5 }),
      );
    serve({ P1D_RR: flagged(21), P1D_T2M_X: flagged(20) });
    const many = await read({ ...JULY_25, element: 'precipitation' });
    expect(many.doubtful_count).toBe(21);
    expect(many.doubtful.map(({ value }) => value)).toEqual(
      Array.from({ length: 20 }, (_, index) => 40 - index),
    );
    const few = await read(JULY_25);
    expect(few.doubtful_count).toBe(20);
    expect(few.doubtful).toHaveLength(20);
  });
});

it('gives wind in km/h, also where the list ends and where DWD objected', async () => {
  serve({
    P1D_F_X: [
      row(5792, 93, '1985-06-12'),
      row(5467, 73.6, '1990-02-27'),
      row(2349, 60.5, '1994-11-15', { flag: 5, level: 7 }),
      row(722, 73, '1984-11-24'),
    ],
  });
  const result = await read({ all_time: true, element: 'wind_gust_max' });
  expect(result.ranking.map(({ value }) => value)).toEqual([334.8, 265, 262.8]);
  expect(result).toMatchObject({ complete_down_to: 162, unit: 'km/h' });
  expect(result.notice).toBe(`The list is complete down to 162 km/h and ends there. ${MOUNTAINS}`);
  const all = await read({ all_time: true, element: 'wind_gust_max', limit: 4 });
  expect(all.doubtful.map(({ value }) => value)).toEqual([217.8]);
});

describe('the period', () => {
  /** A value on each day that a wrong reading of an input would bring in. */
  const DAYS = [
    '2018-12-31',
    '2019-01-01',
    '2019-07-24',
    '2019-07-25',
    '2019-07-26',
    '2019-12-31',
    '2020-01-01',
  ];
  const on = (dates: readonly string[]) => dates.map((date, index) => row(index + 1, 9, date));
  const measurements: Measurements = {
    P1D_RR: on([...DAYS, '2026-12-22', '2026-12-23']),
    P1M_RR: on(['2019-06-01', '2019-07-01', '2019-08-01']),
    P1Y_RR: on(['2018-01-01', '2019-01-01', '2020-01-01']),
  };
  const LATEST = ['2026-12-23'];
  const JULY_25 = ['2019-07-25'];
  const IN_JULY = DAYS.slice(2, 5);

  it.each([
    ['is the latest day with values by default', {}, 'day', '2026-12-23', '2026-12-23', LATEST],
    ['is also that when date is blank', { date: ' ' }, 'day', '2026-12-23', '2026-12-23', LATEST],
    ['may be a day', { date: '2019-07-25' }, 'day', '2019-07-25', '2019-07-25', JULY_25],
    ['may be a day in German', { date: '25.7.2019' }, 'day', '2019-07-25', '2019-07-25', JULY_25],
    ['may be yesterday', { date: 'Yesterday' }, 'day', '2026-12-23', '2026-12-23', LATEST],
    ['may be a month', { date: '2019-07' }, 'month', '2019-07', '2019-07', ['2019-07']],
    ['may be a year', { date: '2019' }, 'year', '2019', '2019', ['2019']],
    [
      'may have a start and an end',
      { end: '2019-07-26', start: '2019-07-24' },
      'day',
      '2019-07-24',
      '2019-07-26',
      IN_JULY,
    ],
    [
      'may start and end on one day',
      { end: '2019-07-25', start: '2019-07-25' },
      'day',
      '2019-07-25',
      '2019-07-25',
      JULY_25,
    ],
    [
      'may start and end with a month, whose daily values are ranked',
      { end: '2019-07', start: '2019-07' },
      'day',
      '2019-07-01',
      '2019-07-31',
      IN_JULY,
    ],
    [
      'may start and end with a year',
      { end: '2019', start: '2019' },
      'day',
      '2019-01-01',
      '2019-12-31',
      DAYS.slice(1, 6),
    ],
  ])('%s', async (_, input, interval, start, end, dates) => {
    serve(measurements);
    const result = await read({ ...input, element: 'precipitation' });
    expect(result.period).toEqual({ end, interval, start });
    expect(result.ranking.map(({ date }) => date)).toEqual(dates);
  });

  it.each([
    ['a leap year', '2020-01-01', '2020-12-31', ['2020-01-01']],
    ['a year and a day', '2019-01-01', '2020-01-01', DAYS.slice(1)],
  ])('may have 366 days: %s', async (_, start, end, dates) => {
    serve(measurements);
    const result = await read({ element: 'precipitation', end, start });
    expect(result.period).toEqual({ end, interval: 'day', start });
    expect(result.ranking.map(({ date }) => date)).toEqual(dates);
  });

  it('of the whole record goes from the first to the last day of the inventory', async () => {
    serve({ P1D_RR: [row(205, 260, '1954-07-08')] });
    const all = await read({ all_time: true, element: 'precipitation' });
    expect(all.period).toEqual({ end: '2026-12-23', interval: 'day', start: '1874-01-01' });
    expect(all).not.toHaveProperty('stations_reporting');
    const july = await read({ all_time: true, element: 'precipitation', month: 7 });
    expect(july.period).toEqual({
      end: '2026-12-23',
      interval: 'day',
      month: 7,
      start: '1874-01-01',
    });
  });

  it('of the whole record of a state goes from its own first day', async () => {
    serve({ P1D_RR: [row(205, 260, '1954-07-08')] });
    const bavaria = await read({ all_time: true, element: 'precipitation', state: 'BY' });
    // Regensburg has the longest rain record of the stations there.
    expect(bavaria.period).toEqual({ end: '2026-12-23', interval: 'day', start: '1879-01-01' });
    expect(idsOf(bavaria)).toEqual(['205']);
  });

  it('of every February holds the 29th', async () => {
    serve({ P1D_T2M_X: [row(1443, 22, '1960-02-29'), row(1443, 25, '1960-03-01')] });
    const result = await read({ all_time: true, element: 'temperature_max', month: 2 });
    expect(result.ranking).toMatchObject([{ date: '1960-02-29', value: 22 }]);
  });
});

describe('the notice of a ranking', () => {
  const unpublished = (date: string, layer: string, latest: string) =>
    `Values for ${date} are not published yet; the latest ${layer} is ${latest}.`;

  it.each([
    [
      'today (empty 10-minute layer)',
      { date: 'today', element: 'precipitation' },
      `${unpublished('2026-12-24', 'day', '2026-12-23')} DWD has no 10-minute values for 2026-12-24 yet.`,
    ],
    [
      'today (non-provisional element)',
      { date: 'today', element: 'temperature' },
      unpublished('2026-12-24', 'day', '2026-12-23'),
    ],
    ['this month', { date: '2026-12' }, unpublished('2026-12', 'month', '2026-11')],
    ['this year', { date: '2026' }, unpublished('2026', 'year', '2025')],
    [
      'a range that runs past the latest day',
      { end: '2026-12-31', start: '2026-12-20' },
      unpublished('2026-12-31', 'day', '2026-12-23'),
    ],
    ['a range that ends on the latest day', { end: '2026-12-23', start: '2026-12-20' }, undefined],
    ['a day before all records', { date: '1750-01-01' }, NOTHING],
  ])('about publication for %s', async (_, input, notice) => {
    serve({
      P1D_RR: [row(205, 9, '2026-12-22')],
      P1D_T2M: [],
      P1M_RR: [],
      P1Y_RR: [],
      PT10M_RR: [],
    });
    expect((await read({ element: 'precipitation', ...input })).notice).toBe(notice);
  });

  it('says that an offset is past the end, and how long the list is', async () => {
    serve({ P1D_T2M_X: HOT_DAY });
    const input = { date: '2019-07-25', element: 'temperature_max', order: 'lowest' } as const;
    const result = await read({ ...input, offset: 8 });
    expect(result).toMatchObject({ ranking: [], totalCount: 8 });
    expect(result.notice).toBe('offset 8 is past the end: the list has 8 rows.');
    expect(result).not.toHaveProperty('next_offset');
    expect((await read({ ...input, offset: 7 })).notice).toBeUndefined();
  });

  it('says where the list ends on its last page and after it', async () => {
    serve({
      P1D_RR: [
        row(5779, 312, '2002-08-12'),
        row(2633, 280.6, '2002-08-12'),
        row(2882, 267.3, '2002-08-12'),
        row(205, 260, '1954-07-08'),
      ],
    });
    const input = { all_time: true, element: 'precipitation', limit: 2 } as const;
    const first = await read(input);
    expect(first).toMatchObject({ complete_down_to: 180, next_offset: 2, totalCount: 4 });
    expect(first.notice).toBeUndefined();
    const ends = 'The list is complete down to 180 mm and ends there.';
    const last = await read({ ...input, offset: 2 });
    expect(last.notice).toBe(ends);
    expect(last).not.toHaveProperty('next_offset');
    const past = await read({ ...input, offset: 4 });
    expect(past.notice).toBe(`offset 4 is past the end: the list has 4 rows. ${ends}`);
  });

  it('does not deny values that lie beyond the end of the list', async () => {
    // Helgoland has had snow, but never a metre of it, and the list ends at one metre.
    serve(
      { P1D_SH: [row(2115, 30, '1979-02-15T07:00:00')] },
      { series: [['2115', 'P1D_SH', '1952-05-01T07:00:00', '2026-12-23T06:00:00']] },
    );
    const result = await read({ all_time: true, element: 'snow_depth', state: 'SH' });
    expect(result).toMatchObject({ complete_down_to: 100, ranking: [] });
    expect(result.notice).toBe(
      'No station has a value of 100 cm or higher, and the list ends there.',
    );
  });

  it('says that equal values may be missing', async () => {
    serve({ P1D_RR: Array.from({ length: 4000 }, (_, index) => row(index + 1, 0)) });
    const day = { end: '2019-07-25', start: '2019-07-25' };
    const result = await read({ ...day, element: 'precipitation', order: 'lowest' });
    expect(result).toMatchObject({ complete_down_to: 0, next_offset: 10 });
    expect(result.notice).toBe('The list may lack other stations with 0 mm.');
    expect(result).not.toHaveProperty('totalCount');
  });

  describe('when DWD fails before the list is long enough', () => {
    const YEAR = { element: 'precipitation', end: '2018-12-31', start: '2018-01-01' } as const;
    /** The first answer of 400 rows holds two of the three stations. */
    const values = measurementAnswer(
      {
        P1D_RR: [
          ...daysOf(1443, '2018-01-01', 250, 900),
          ...daysOf(1346, '2018-01-01', 250, 600),
          ...daysOf(757, '2018-01-01', 250, 300),
        ],
      },
      LISTS,
    );
    /** Every request for values after the first gets the page of DWD's gateway. */
    const failing = (): Answer[] => {
      let asked = 0;
      return times(8, (request) => {
        const isList = listAsked(new URL(request.url)) !== undefined;
        const answered = isList || asked++ === 0 ? values : htmlPage(504);
        return typeof answered === 'function' ? answered(request) : answered;
      });
    };

    it('says so, and that a repeated call goes further', async () => {
      dwd.answer(CLIMATE, ...failing());
      const result = await read(YEAR);
      expect(idsOf(result)).toEqual(['1443', '1346']);
      expect(result.notice).toBe(
        'DWD stopped answering before this page was full; repeat the call to go further. The list is complete down to 452 mm.',
      );
      expect(result).not.toHaveProperty('totalCount');
    });

    it('does not call a page short that has all the rows asked for', async () => {
      // The second request only looks for a further page, so its failure leaves this one whole.
      dwd.answer(CLIMATE, ...failing());
      const result = await read({ ...YEAR, limit: 2 });
      expect(result.ranking).toHaveLength(2);
      expect(result).toMatchObject({ next_offset: 2 });
      expect(result).not.toHaveProperty('totalCount');
      expect(result).not.toHaveProperty('notice');
    });
  });

  describe('when stations may repeat', () => {
    it('reports a failed refresh only when its cached rows supply the ranking', async () => {
      const date = '2025-07-25';
      const rows = Array.from({ length: 460 }, (_, i) =>
        row(i + 1, 500 - i, date, { flag: i < 30 ? 7 : 3 }),
      );
      const answer = measurementAnswer({ P1D_RR: rows }, LISTS);
      const counts: string[] = [];
      dwd.answer(
        CLIMATE,
        ...times(20, (request) => {
          const count = new URL(request.url).searchParams.get('count');
          if (count) counts.push(count);
          if (count === '400' && counts.length > 1) return htmlPage(500);
          return answer(request);
        }),
      );
      const ask = (offset: number) =>
        rank({
          element: 'precipitation',
          start: date,
          end: date,
          repeat_stations: true,
          limit: 100,
          offset,
        });
      await ask(0);
      vi.setSystemTime(new Date('2026-12-24T10:20:00Z'));
      const fresh = await ask(290);
      expect(counts).toEqual(['400', '400', '5000']);
      expect(fresh.structuredContent).toMatchObject({
        computed_at: '2026-12-24T11:20:00+01:00',
        ranking: expect.objectContaining({ length: 100 }),
      });
      expect(fresh.structuredContent).not.toMatchObject({
        notice: expect.stringContaining('refresh failed'),
      });
      expect(fresh.text).not.toContain('refresh failed');
      const stale = await ask(0);
      expect(stale.structuredContent).toMatchObject({
        notice: expect.stringContaining('09:00:00Z'),
      });
      expect(stale.text).toContain('09:00:00Z');
    });

    const input = {
      element: 'precipitation',
      end: '2019-07-26',
      repeat_stations: true,
      start: '2019-07-22',
    } as const;
    const days = (code: number, count: number, best: number) =>
      daysOf(code, '2019-07-22', count, best);

    it('continues past an exactly full page without reporting the cutoff as the end', async () => {
      const rows = Array.from({ length: 468 }, (_, i) =>
        row(i + 1, i < 100 ? 2 : i === 100 ? 1 : 0, '2019-07-25', { flag: i === 100 ? 7 : 3 }),
      );
      serve({ P1D_RR: rows });
      const first = await rank({ ...input, limit: 100 });
      expect(first.structuredContent).toMatchObject({
        truncated: true,
        next_offset: 100,
        doubtful_count: 0,
        shown: 100,
        cap: 100,
      });
      expect(first.structuredContent).not.toHaveProperty('totalCount');
      expect(first.structuredContent).not.toHaveProperty('notice');
      expect(first.text).toContain('Next offset');
      expect(first.text).not.toContain('ends there');
      const second = await read({ ...input, offset: 100, limit: 100 });
      expect(second).toMatchObject({ totalCount: 467, next_offset: 200, doubtful_count: 1 });
      expect(second.ranking[0]?.rank).toBe(101);
      const last = await read({ ...input, offset: 400, limit: 100 });
      expect(last.ranking).toHaveLength(67);
      expect(last).toMatchObject({ totalCount: 467 });
      expect(last).not.toHaveProperty('next_offset');
      expect(last).not.toHaveProperty('complete_down_to');
      expect(await read({ ...input, offset: 467 })).toMatchObject({ ranking: [], totalCount: 467 });
    });

    it.each([false, true])('stops at the 5000-row cap, all tied: %s', async (tied) => {
      serve({ P1D_RR: Array.from({ length: 5100 }, (_, i) => row(i + 1, tied ? 0 : 5100 - i)) });
      const last = await rank({ ...input, limit: 100, offset: 4900 });
      const notice = tied ? 'may lack other stations' : 'and ends there';
      expect(last.structuredContent).toMatchObject({
        complete_down_to: tied ? 0 : 102,
        notice: expect.stringContaining(notice),
      });
      expect(last.text).toContain(notice);
      expect(last.structuredContent).toMatchObject({
        ranking: expect.objectContaining({ length: tied ? 100 : 99 }),
      });
      expect(last.structuredContent).not.toHaveProperty('next_offset');
      if (tied) expect(last.structuredContent).not.toHaveProperty('totalCount');
      else expect(last.structuredContent).toMatchObject({ totalCount: 4999 });
      const past = await read({ ...input, offset: 5000 });
      expect(past.ranking).toEqual([]);
      expect(past).not.toHaveProperty('next_offset');
    });

    it('reports a capped tie even when all readings are doubtful', async () => {
      serve({
        P1D_RR: Array.from({ length: 5001 }, (_, i) => row(i + 1, 0, '2019-07-25', { flag: 5 })),
      });
      const result = await read(input);
      expect(result).toMatchObject({ complete_down_to: 0, ranking: [], doubtful_count: 5000 });
      expect(result.doubtful).toHaveLength(20);
      expect(result.notice).toContain('may lack other stations');
      expect(result.notice).not.toContain('No station has a value');
    });

    it('says that one station holds more than half of the page', async () => {
      serve({ P1D_RR: [...days(205, 3, 90), ...days(1346, 1, 50), ...days(1443, 1, 40)] });
      expect((await read(input)).notice).toBe(
        'Aschau-Stein holds 3 of these 5 rows; leave out repeat_stations to see each station once.',
      );
    });

    it('says nothing when it holds half, or the only row', async () => {
      serve({ P1D_RR: [...days(205, 2, 90), ...days(1346, 1, 50), ...days(1443, 1, 40)] });
      expect((await read(input)).notice).toBeUndefined();
      expect((await read({ ...input, limit: 1 })).notice).toBeUndefined();
    });

    it('does not count two stations of one name as one', async () => {
      // DWD lists two gauges called Döbeln, 1003 and 6153. Neither holds more than half of the five rows.
      const named = [...days(1003, 2, 90), ...days(6153, 1, 80)];
      serve({
        P1D_RR: [
          ...named.map((value) => ({ ...value, name: 'Döbeln' })),
          ...days(1346, 1, 50),
          ...days(1443, 1, 40),
        ],
      });
      expect((await read(input)).notice).toBeUndefined();
    });
  });

  it('names mountains for minima, on a page that has rows', async () => {
    serve({ P1D_T2M_N: [row(5792, -20)] });
    const input = { date: '2019-07-25', element: 'temperature_min', order: 'lowest' } as const;
    expect((await read(input)).notice).toBe(MOUNTAINS);
    expect((await read({ ...input, offset: 1 })).notice).not.toContain(MOUNTAINS);
  });

  it.each([
    ['temperature_max', 'P1M_T2M_X', '2018-07', 'maxima, not the highest'],
    ['temperature_max', 'P1Y_T2M_X', '2018', 'maxima, not the highest'],
    ['temperature_min', 'P1M_T2M_N', '2018-07', 'minima, not the lowest'],
  ] as const)('explains what the mean is in %s, layer %s', async (element, layer, date, words) => {
    serve({ [layer]: [row(1443, 20, `${date}-01-01`.slice(0, 10))] });
    const { notice } = await read({ date, element });
    const mountains = element === 'temperature_min' ? `${MOUNTAINS} ` : '';
    expect(notice).toBe(`${mountains}Values are means of the daily ${words} temperature.`);
  });

  describe('about the value withdrawn at Lingen', () => {
    const measurements: Measurements = {
      P1D_T2M: [row(1443, 28)],
      P1D_T2M_X: HOT_DAY,
      P1M_T2M_X: [row(1443, 28.2, '2019-07-01')],
      P1Y_T2M_X: [row(1443, 17.4, '2019-01-01')],
    };

    it.each([
      ['its day', { date: '2019-07-25' }],
      ['its month', { date: '2019-07' }],
      ['its year', { date: '2019' }],
      ['a range that ends with it', { end: '2019-07-25', start: '2019-07-01' }],
      ['a range that starts with it', { end: '2019-07-31', start: '2019-07-25' }],
      ['the whole record', { all_time: true }],
      ['every July', { all_time: true, month: 7 }],
      ['its state', { date: '2019-07-25', state: 'Lower Saxony' }],
    ])('is there for %s', async (_, period) => {
      serve(measurements);
      const { notice } = await read({ ...period, element: 'temperature_max' });
      expect(notice?.endsWith(LINGEN)).toBe(true);
    });

    it.each([
      ['the day before', { date: '2019-07-24' }],
      ['a range that ends before it', { end: '2019-07-24', start: '2019-07-01' }],
      ['a range that starts after it', { end: '2019-07-31', start: '2019-07-26' }],
      ['every June', { all_time: true, month: 6 }],
      ['another state', { date: '2019-07-25', state: 'NW' }],
      ['the lowest maxima', { date: '2019-07-25', order: 'lowest' }],
      ['the lowest maxima of the record', { all_time: true, order: 'lowest' }],
      ['another element', { date: '2019-07-25', element: 'temperature' }],
    ] as const)('is not there for %s', async (_, period) => {
      serve(measurements);
      const { notice } = await read({ element: 'temperature_max', ...period });
      expect(notice ?? '').not.toContain('Lingen');
    });
  });

  it('about a limit above the maximum comes first, and the page has 100 rows', async () => {
    const values = Array.from({ length: 101 }, (_, index) => row(index + 1, index / 10));
    serve({ P1D_T2M_X: values });
    const input = { date: '2019-07-25', element: 'temperature_max' } as const;
    const capped = await read({ ...input, limit: 5000 });
    expect(capped.ranking).toHaveLength(100);
    expect(capped).toMatchObject({ cap: 100, next_offset: 100, shown: 100, totalCount: 101 });
    expect(capped.notice).toBe(
      `limit 5000 is above this tool's maximum of 100; 100 were returned. ${LINGEN}`,
    );
    const largest = await read({ ...input, limit: 100 });
    expect(largest.ranking).toHaveLength(100);
    expect(largest.notice).toBe(LINGEN);
  });
});

describe('a state', () => {
  const idsIn = async (state: string) => {
    serve({ P1D_T2M_X: HOT_DAY });
    return idsOf(await read({ date: '2019-07-25', element: 'temperature_max', state }));
  };

  it.each([
    'Baden-Württemberg',
    'Baden-Württemberg'.normalize('NFD'),
    'Baden–Württemberg',
    'baden wuerttemberg',
    'bw',
    'DE-BW',
    ' Land Baden-Württemberg ',
    '„Baden-Württemberg“',
    '“Baden‑Württemberg”',
    'Baden-Württemberg, Germany',
  ])('is found as %j', async (state) => {
    expect(await idsIn(state)).toEqual(['1443', '1346']);
  });

  it.each([
    ['Bavaria', ['5792']],
    ['North Rhine-Westphalia', ['13670', '5064', '2968']],
  ])('is found by its English name: %s', async (state, ids) => {
    expect(await idsIn(state)).toEqual(ids);
  });

  it('that is blank means all of Germany', async () => {
    expect(await idsIn('  ')).toHaveLength(8);
  });

  /**
   * A wet July day in Bavaria. DWD has rain from Unterwössen for 1951 to 2002, but no row for it in its list of stations,
   * in any language. The same is true of five other rain gauges.
   */
  const WET_JULY: Measurements = {
    P1D_RR: [
      row(205, 260, '1954-07-08'),
      { ...row(5171, 136.3, '1954-07-08'), name: 'Unterwössen-Hinterwössen' },
      row(1550, 90, '1954-07-08'),
    ],
  };
  const series: readonly SeriesRow[] = [
    ['205', 'P1D_RR', '1946-05-01T00:00:00', '2026-12-23T00:00:00'],
    ['1550', 'P1D_RR', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['5171', 'P1D_RR', '1951-01-01T00:00:00', '2002-10-16T00:00:00'],
  ];

  it('is left out for a station that is missing from the list of stations', async () => {
    serve(WET_JULY, { series });
    const { ranking } = await read({ date: '1954-07-08', element: 'precipitation' });
    expect(ranking[1]).toMatchObject({ rank: 2, value: 136.3 });
    expect(ranking[1]?.station).toEqual({ id: 'cdc:5171', name: 'Unterwössen-Hinterwössen' });
  });

  it('is no reason for a note outside its record, or without a state', async () => {
    serve(WET_JULY, { series });
    const input = { element: 'precipitation', end: '2010-07-31', start: '2010-07-01' } as const;
    expect((await read({ ...input, state: 'BY' })).notice).not.toContain('no location');
    const all = await read({ date: '1954-07-08', element: 'precipitation' });
    expect(all.notice ?? '').not.toContain('no location');
  });

  describe.each([
    ['a day', { date: '1954-07-08' }],
    ['a range', { end: '1954-07-31', start: '1954-07-01' }],
    ['the whole record', { all_time: true, month: 7 }],
  ])('for %s', (_, period) => {
    it('names the station with values whose state cannot be told', async () => {
      serve(WET_JULY, { series });
      const { notice } = await read({ ...period, element: 'precipitation', state: 'BY' });
      expect(notice).toContain(
        "DWD's list of stations gives no location for cdc:5171, so whether it is in this state is not known, and it is left out.",
      );
    });

    it('ranks the stations known to lie in it', async () => {
      serve(WET_JULY, { series });
      const result = await read({ ...period, element: 'precipitation', state: 'BY' });
      expect(idsOf(result).filter((id) => id !== '5171')).toEqual(['205', '1550']);
    });
  });
});

describe('a list of DWD that cannot be read', () => {
  const GUSTS = { date: '2019-07-25', element: 'wind_gust_max' } as const;
  const measurements: Measurements = { P1D_F_X: [row(5792, 40)] };

  it('leaves state and height out when it is that of the stations', async () => {
    serve(measurements, { down: ['sites'] });
    const { attribution, notice, ranking } = await read(GUSTS);
    expect(ranking[0]?.station).toEqual({ id: 'cdc:5792', name: 'Zugspitze' });
    expect(notice).toBe(
      "state and elevation_m are missing, because DWD's list of stations could not be read.",
    );
    expect(attribution).toEqual([DATA]);
  });

  it('leaves the state out when it is that of the boundaries', async () => {
    serve(measurements, { down: ['outlines'] });
    const { attribution, notice, ranking } = await read(GUSTS);
    expect(ranking[0]?.station).toEqual({ elevation_m: 2956, id: 'cdc:5792', name: 'Zugspitze' });
    expect(notice).toBe(
      `${MOUNTAINS} state is missing, because DWD's state boundaries could not be read.`,
    );
    expect(attribution).toEqual([DATA]);
  });

  it('leaves start and end of the whole record out when it is the inventory', async () => {
    serve({ P1D_F_X: [row(5792, 93)] }, { down: ['series'] });
    const { notice, period } = await read({ all_time: true, element: 'wind_gust_max' });
    expect(period).toEqual({ interval: 'day' });
    expect(notice).toContain(
      "The start and end of the record are missing, because DWD's inventory could not be read.",
    );
  });

  it.each(['sites', 'outlines'] as const)('ends a call with a state: %s', async (list) => {
    serve(measurements, { down: [list] });
    const error = await errorOf({ ...GUSTS, state: 'BY' });
    expect(error.data.reason).toBe('upstream_unavailable');
  });
});

/** The error of a call as a client gets it, which has to say the same in both places. */
async function errorOf(input: Input) {
  const { content, isError, structuredContent } = await runToolContract(rankStations, input);
  expect(isError).toBe(true);
  const { error } = structuredContent as {
    error: {
      code: number;
      data: { reason: string; recovery: { hint: string }; retryAfter?: number };
      message: string;
    };
  };
  const text = content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  // Without the backslashes that keep a text from being read as Markdown.
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)/g, '');
  expect(plain).toContain(error.message);
  expect(plain).toContain(error.data.recovery.hint);
  return error;
}
const declared = (reason: string, code: JsonRpcErrorCode, hint: string) => ({
  code,
  data: { reason, recovery: { hint } },
});

describe('a call that cannot be answered', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const RANGE = { end: '2019-07-02', start: '2019-07-01' };
  it.each([
    ['a date with a range', { ...RANGE, date: '2019' }, 'More than one of'],
    ['a date with a start', { date: '2019', start: '2019-07-01' }, 'More than one of'],
    ['a date with the whole record', { all_time: true, date: '2019' }, 'More than one of'],
    ['a range with the whole record', { ...RANGE, all_time: true }, 'More than one of'],
    ['a start alone', { start: '2019-07-01' }, 'start was sent without end.'],
    ['an end alone', { end: '2019-07-01', start: '' }, 'end was sent without start.'],
    ['a month alone', { month: 7 }, 'month was sent without all_time.'],
    ['a month with a date', { date: '2019', month: 7 }, 'month was sent without all_time.'],
  ])('has %s', async (_, input, message) => {
    const error = await errorOf({ ...input, element: 'temperature_max' });
    expect(error).toMatchObject(
      declared(
        'period_conflict',
        JsonRpcErrorCode.ValidationError,
        'Send one of date, start with end, or all_time. Add month only to all_time; for one month of one year send date as YYYY-MM.',
      ),
    );
    expect(error.message).toContain(message);
    expect(dwd.sent).toEqual([]);
  });

  it.each([
    ['2020-01-01', '2021-01-01', 367],
    ['2019-01-01', '2020-01-02', 367],
    ['2019', '2020', 731],
  ])('has more than 366 days: %s to %s', async (start, end, days) => {
    const error = await errorOf({ element: 'temperature_max', end, start });
    expect(error).toMatchObject(
      declared(
        'period_too_long',
        JsonRpcErrorCode.ValidationError,
        'Ask for at most 366 days, or set all_time to true for the whole record.',
      ),
    );
    expect(error.message).toContain(`is ${days} days.`);
    expect(dwd.sent).toEqual([]);
  });

  it.each([
    { element: 'sunshine' },
    { element: 'precipitation', order: 'lowest' },
    { element: 'snow_depth', month: 1, order: 'lowest' },
    { element: 'wind_gust_max', order: 'lowest', state: 'BY' },
  ] as const)('asks for a whole record that is not ranked: %o', async (input) => {
    expect(await errorOf({ ...input, all_time: true })).toMatchObject(
      declared(
        'all_time_not_available',
        JsonRpcErrorCode.ValidationError,
        'All-time rankings exist for temperature, temperature_max and temperature_min in both orders, and for the highest precipitation, wind_gust_max and snow_depth. For others use start and end, or dwd_get_station_climate for one station.',
      ),
    );
    expect(dwd.sent).toEqual([]);
  });

  it.each([
    ['dew_point', 'dwd_compare_stations'],
    ['wind_force', 'YYYY-MM'],
    ['global_radiation', 'dwd_get_observations'],
    ['soil_moisture', 'dwd_get_observations'],
    ['soil_moisture_sand', 'dwd_get_observations'],
    ['potential_evapotranspiration', 'dwd_get_observations'],
    ['frost_depth', 'dwd_get_observations'],
  ] as const)('offers a usable alternative to an all-time ranking of %s', async (element, hint) => {
    const error = await errorOf({ all_time: true, element });
    expect(error.data.reason).toBe('all_time_not_available');
    expect(error.data.recovery.hint).toContain(hint);
    expect(error.data.recovery.hint).not.toContain('start and end');
    expect(dwd.sent).toEqual([]);
  });

  it.each(['Tirol', 'Freiburg', 'Bayernn', '?'])('names no German state: %s', async (state) => {
    const error = await errorOf({ date: '2019-07-25', element: 'temperature_max', state });
    expect(error).toMatchObject(
      declared(
        'state_not_found',
        JsonRpcErrorCode.NotFound,
        'Use a state name or code from dwd_list_reference with topic regions.',
      ),
    );
    expect(error.message).toBe(`"${state}" is not a German state.`);
    expect(dwd.sent).toEqual([]);
  });

  it.each([
    [{ date: '2019-07', element: 'wind_gust_max' }, ['day'], 'YYYY-MM-DD'],
    [{ date: '2019', element: 'snow_depth' }, ['day'], 'YYYY-MM-DD'],
    [{ date: '2026-10', element: 'wind_speed' }, ['day'], 'YYYY-MM-DD'],
    [{ element: 'wind_force' }, ['month', 'year'], 'YYYY-MM'],
    [
      { element: 'wind_direction', end: '2019-07-25', start: '2019-07-24' },
      [],
      'dwd_compare_stations',
    ],
    [{ element: 'dew_point' }, [], 'dwd_compare_stations'],
    [{ date: '2026-06-20', element: 'global_radiation' }, [], 'dwd_get_observations'],
    [{ element: 'global_radiation' }, [], 'dwd_get_observations'],
    [{ date: '2026-08-31', element: 'soil_moisture' }, [], 'dwd_get_observations'],
    [{ element: 'soil_moisture_sand' }, [], 'dwd_get_observations'],
    [{ date: '2026-08-31', element: 'potential_evapotranspiration' }, [], 'dwd_get_observations'],
    [{ element: 'frost_depth' }, [], 'dwd_get_observations'],
  ] as const)(
    'asks for values that the element does not have: %o',
    async (input, available, hint) => {
      const error = await errorOf(input);
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        data: {
          available,
          reason: 'element_not_in_interval',
          recovery: { hint: expect.stringContaining(hint) },
        },
      });
      expect(error.message).not.toMatch(/10min|hour/);
      if (!available.length && hint !== 'dwd_get_observations')
        expect(error).toMatchObject({
          data: {
            recovery: {
              hint: expect.stringContaining('interval "hour" with dwd_get_observations'),
            },
          },
        });
      if (hint === 'dwd_get_observations') {
        expect(error.data.recovery.hint).not.toContain('dwd_compare_stations');
      }
      expect(dwd.sent).toEqual([]);
    },
  );

  it.each([
    { date: '2019-02-29' },
    { date: 'last summer' },
    { end: '2019-07-24', start: '2019-07-25' },
  ])('has a date that cannot be used: %o', async (input) => {
    expect(await errorOf({ ...input, element: 'temperature_max' })).toMatchObject(
      declared(
        'invalid_date',
        JsonRpcErrorCode.ValidationError,
        'Correct the date as the message says. Dates are YYYY-MM-DD, YYYY-MM or YYYY; a time such as 2026-07-01T17:00 is German time, and 2026-07-01T15:00Z is UTC.',
      ),
    );
  });

  it('has a limit above the maximum while such limits are not lowered', async () => {
    vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
    serve({ P1D_T2M_X: HOT_DAY });
    const input = { date: '2019-07-25', element: 'temperature_max' } as const;
    const error = await errorOf({ ...input, limit: 101 });
    expect(error).toMatchObject(
      declared(
        'limit_too_large',
        JsonRpcErrorCode.ValidationError,
        'Repeat the call with a value at or below the maximum named in the message.',
      ),
    );
    expect(error.message).toBe("limit 101 is above this tool's maximum of 100.");
    expect((await read({ ...input, limit: 100 })).ranking).toHaveLength(8);
  });

  it.each([
    { limit: 0 },
    { limit: 2.5 },
    { month: 0 },
    { month: 13 },
    { offset: -1 },
    { state: 'x'.repeat(201) },
  ])('has an input out of bounds: %o', async (input) => {
    await expect(rank({ ...input, element: 'temperature_max' })).rejects.toThrow();
    expect(dwd.sent).toEqual([]);
  });
});

describe('a call that DWD does not answer', () => {
  const JULY_25 = { date: '2019-07-25', element: 'temperature_max' } as const;
  const lists = measurementAnswer({}, LISTS);
  /** The lists arrive, the values do not. */
  const valuesFail = (failure: Answer): Answer[] =>
    times(3, (request) => {
      const answered = listAsked(new URL(request.url)) ? lists : failure;
      return typeof answered === 'function' ? answered(request) : answered;
    });

  it('says so', async () => {
    dwd.answer(CLIMATE, ...valuesFail(() => htmlPage(504)));
    expect(await errorOf(JULY_25)).toMatchObject(
      declared(
        'upstream_unavailable',
        JsonRpcErrorCode.ServiceUnavailable,
        "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
      ),
    );
  });

  it('says that the answer has another layout', async () => {
    dwd.answer(CLIMATE, ...valuesFail(() => valuesAnswer('P1D_T2M_X', [row(1443, 310)], 'K')));
    expect(await errorOf(JULY_25)).toMatchObject(
      declared(
        'upstream_changed',
        JsonRpcErrorCode.SerializationError,
        "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
      ),
    );
  });

  it('ends after 50 seconds of waiting for one answer', async () => {
    dwd.answer(CLIMATE, ...valuesFail(never));
    const call = track(errorOf(JULY_25));
    await pass(49_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value).toMatchObject(
      declared(
        'upstream_timeout',
        JsonRpcErrorCode.Timeout,
        'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
      ),
    );
  });

  it('is turned away when two requests run and thirty wait', async () => {
    dwd.answer(CLIMATE, never, never);
    const days = Array.from({ length: 28 }, (_, index) => String(index + 1).padStart(2, '0'));
    const dates = ['2018-01', '2018-03'].flatMap((month) => days.map((day) => `${month}-${day}`));
    const calls = dates.map((date) => track(errorOf({ ...JULY_25, date })));
    await pass(100);
    const [turnedAway] = calls.filter(({ status }) => status === 'resolved');
    expect(turnedAway?.value).toMatchObject(
      declared(
        'server_busy',
        JsonRpcErrorCode.RateLimited,
        'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
      ),
    );
    expect(turnedAway?.value?.data.retryAfter).toBeGreaterThan(0);
    expect(calls.some(({ status }) => status === 'pending')).toBe(true);
  });

  it('is cancelled at DWD when the caller gives up', async () => {
    const caller = new AbortController();
    dwd.answer(CLIMATE, never, never);
    const options = { context: { signal: caller.signal } };
    const call = track(runToolContract(rankStations, JULY_25, options));
    await pass(100);
    expect(dwd.sent).toHaveLength(2);
    caller.abort();
    await pass(100);
    expect(call.status === 'rejected' || call.value?.isError).toBe(true);
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
  });
});

/** Everything a result says, read from its text alone. */
async function readBack(input: Input) {
  const { content, structuredContent } = await runToolContract(rankStations, input);
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  const lines = trailer.split('\n').filter(Boolean);
  const quote = lines.find((line) => line.startsWith('> '))?.slice(2);
  const [blocks = [], [spoken] = []] = readMarkdown([text, quote ?? '']);
  return {
    blocks,
    counts: lines.filter((line) => !line.startsWith('> ')),
    notice: spoken && 'text' in spoken ? spoken.text : undefined,
    structured: structuredContent as Record<string, unknown>,
  };
}

const NOT_AVAILABLE = 'not available';
/** An object without the fields that have no value. */
const present = (fields: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const toNumber = (cell = '') => (cell === NOT_AVAILABLE || cell === '' ? undefined : Number(cell));

/** Puts the structured content together again from the blocks of the text. */
function toStructured(blocks: readonly ReadBlock[], unit: string) {
  const lists = blocks.filter((block) => block.kind === 'list');
  const [facts, doubtfulCount, credits] = lists.map(({ items }) => items);
  const fact = new Map(facts?.map(({ label, text }) => [label, text]));
  const wanted = (label: string) => {
    const text = fact.get(label);
    return text === NOT_AVAILABLE ? undefined : text;
  };
  const tables = blocks.filter((block) => block.kind === 'table');
  const toRow = (header: readonly string[], cells: readonly string[]) => {
    const cell = (heading: string) => {
      const text = cells[header.indexOf(heading)];
      return text === NOT_AVAILABLE ? undefined : text;
    };
    return present({
      date: cell('Date'),
      missing: toNumber(cell('Missing')),
      quality_flag: toNumber(cell('Quality flag')),
      quality_level: toNumber(cell('Quality level')),
      rank: toNumber(cell('Rank')),
      station: present({
        elevation_m: toNumber(cell('Elevation (m)')),
        id: cell('Id'),
        name: cell('Station'),
        state: cell('State'),
      }),
      value: toNumber(cell(`Value (${unit})`)),
    });
  };
  const rowsOf = (isRanking: boolean) => {
    const table = tables.find(({ header }) => header.includes('Rank') === isRanking);
    return table?.rows.map((cells) => toRow(table.header, cells)) ?? [];
  };
  const next = blocks.find((block) => block.kind === 'paragraph' && block.label === 'Next offset');
  const end = wanted('Complete down to');
  const provisionalAsOf = wanted('Provisional as of');
  return present({
    attribution: credits?.map(({ text }) => text),
    complete_down_to: end === undefined ? undefined : Number(end.replace(` ${unit}`, '')),
    computed_at: wanted('Computed at'),
    doubtful: rowsOf(false),
    doubtful_count: Number(doubtfulCount?.[0]?.text),
    element: wanted('Element'),
    meaning: wanted('Meaning'),
    next_offset: next && 'text' in next ? Number(next.text) : undefined,
    order: wanted('Rank 1')?.replace(' value', ''),
    period: present({
      end: wanted('End'),
      interval: wanted('Interval'),
      month: toNumber(wanted('Only calendar month')),
      start: wanted('Start'),
    }),
    provisional:
      provisionalAsOf === undefined
        ? undefined
        : { as_of: provisionalAsOf, is_day_over: wanted('Day over') === 'true' },
    ranking: rowsOf(true),
    stations_reporting: toNumber(wanted('Stations reporting')),
    unit: wanted('Unit'),
  });
}

describe('the text of a ranking', () => {
  const AWKWARD: MeasuredRow[] = [
    { ...row(3426, 41.3), flag: '-999', level: '' },
    { ...row(1, 41), name: 'Berg | *Tal* [1]' },
    row(6288, 42, '2019-07-25', { flag: 7, level: 9 }),
    { ...row(2, 40.5), flag: 5, level: '' },
    row(954, 40),
    row(1443, 39),
  ];

  it.each<[string, Input, Measurements, ClimateLists]>([
    [
      'a page with doubtful values, stations without a state and rows without a flag',
      { date: '2019-07-25', element: 'temperature_max', limit: 3 },
      { P1D_T2M_X: AWKWARD },
      {},
    ],
    [
      'one calendar month of the whole record, with its end',
      { all_time: true, element: 'precipitation', month: 7 },
      { P1D_RR: [row(205, 260, '1954-07-08'), row(1346, 142.1, '1954-07-08')] },
      {},
    ],
    ['an empty page', { date: '2019-07-24', element: 'temperature_max' }, { P1D_T2M_X: [] }, {}],
    [
      'a whole record without start and end, in km/h',
      { all_time: true, element: 'wind_gust_max', repeat_stations: true },
      { P1D_F_X: daysOf(5792, '1985-06-12', 4, 93) },
      { down: ['series', 'sites'] },
    ],
  ])('holds all that the structured content holds: %s', async (_, input, measurements, changed) => {
    serve(measurements, changed);
    const { blocks, counts, notice, structured } = await readBack(input);
    const { cap, notice: told, shown, totalCount, truncated, ...rest } = structured;
    expect(toStructured(blocks, String(rest.unit))).toEqual(rest);
    expect(notice).toBe(told);
    expect(counts).toEqual([
      `**${totalCount} total**`,
      ...(truncated
        ? [`**truncated:** ${truncated}`, `**shown:** ${shown}`, `**cap:** ${cap}`]
        : []),
    ]);
  });

  it('says so when there is no row', async () => {
    serve({ P1D_T2M_X: [] });
    const { blocks } = await readBack({ date: '2019-07-24', element: 'temperature_max' });
    expect(blocks).toContainEqual({ kind: 'paragraph', text: 'No value on this page.' });
    expect(blocks.some(({ kind }) => kind === 'table')).toBe(false);
  });
});

describe('provisional rankings from 10-minute values', () => {
  const FLAGS_NOTICE =
    'DWD does not explain some quality flags of 10-minute values, so doubtful ones may not be picked out.';
  const PROVISIONAL_SITES: readonly SiteRow[] = [
    ...MORE_SITES,
    ['7325', 'Schneefernerhaus', '2000-01-01', '2026-12-31', '10.9794', '47.4165', '2650'],
    [
      '14138',
      'Falkenberg (Grenzschichtmessfeld)',
      '2000-01-01',
      '2026-12-31',
      '14.1222',
      '52.1665',
      '73',
    ],
  ];
  const PROVISIONAL_SERIES: readonly SeriesRow[] = [
    ...LISTS.series!,
    ['1346', 'P1D_T2M_X', '1945-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['1346', 'P1D_T2M_N', '1945-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['5792', 'P1D_T2M_X', '1900-08-01T00:00:00', '2026-12-23T00:00:00'],
    ['5792', 'P1D_T2M_N', '1900-08-01T00:00:00', '2026-12-23T00:00:00'],
    ['1443', 'P1D_F_X', '1950-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['1346', 'P1D_F_X', '1950-01-01T00:00:00', '2026-12-23T00:00:00'],
    // Lagging 9 days -> kept by isReporting (LATE_DAYS = 10).
    ['757', 'P1D_T2M_N', '1990-10-01T00:00:00', '2026-12-15T00:00:00'],
    // Ended daily series -> excluded even when 10-minute values exist.
    ['7325', 'P1D_T2M_N', '2000-01-01T00:00:00', '2015-12-29T00:00:00'],
    ['14138', 'P1D_T2M_N', '2000-01-01T00:00:00', '2015-12-31T00:00:00'],
  ];
  const PROVISIONAL_LISTS: ClimateLists = {
    series: PROVISIONAL_SERIES,
    sites: PROVISIONAL_SITES,
  };

  it('leaves published, omitted-date, and non-provisional rankings without a provisional block', async () => {
    serve(
      {
        P1D_T2M: [row(1443, 4.2, '2026-12-23')],
        P1D_T2M_X: [row(1443, 8.1, '2026-12-23')],
      },
      PROVISIONAL_LISTS,
    );
    const omitted = await read({ element: 'temperature_max' });
    expect(omitted).not.toHaveProperty('provisional');
    expect(omitted.ranking).toHaveLength(1);
    const publishedYesterday = await read({ date: 'yesterday', element: 'temperature_max' });
    expect(publishedYesterday).not.toHaveProperty('provisional');
    expect(publishedYesterday.ranking).toHaveLength(1);
    const nonProvisionalToday = await read({ date: 'today', element: 'temperature' });
    expect(nonProvisionalToday).not.toHaveProperty('provisional');
    expect(nonProvisionalToday.ranking).toEqual([]);
  });

  it('ranks an explicit unpublished day from 10-minute values, excludes ended daily series, and keeps lagging daily gauges', async () => {
    const stamps = Array.from({ length: 50 }, (_, slot) =>
      new Date(Date.parse('2026-12-24T00:00:00Z') + slot * 600_000).toISOString().slice(0, 19),
    );
    serve(
      {
        PT10M_T2M_N: [
          ...stamps.map((stamp, i) =>
            row(5792, i === 10 ? -15.6 : -12, stamp, { flag: 1, level: 1 }),
          ),
          // Feldberg: missing 2 steps
          ...stamps
            .slice(0, 48)
            .map((stamp, i) => row(1346, i === 5 ? -5.2 : -3, stamp, { flag: 1, level: 1 })),
          // Buchenbach (lagging 9d in daily inventory -> kept)
          ...stamps.map((stamp) => row(757, -2.0, stamp, { flag: 1, level: 1 })),
          // Schneefernerhaus & Falkenberg (ended daily -> must be excluded)
          ...stamps.map((stamp) => ({
            ...row(7325, -12.4, stamp, { flag: 1, level: 1 }),
            name: 'Schneefernerhaus',
          })),
          ...stamps.map((stamp) => ({
            ...row(14138, -9.0, stamp, { flag: 1, level: 1 }),
            name: 'Falkenberg (Grenzschichtmessfeld)',
          })),
        ],
      },
      PROVISIONAL_LISTS,
    );
    const { structuredContent, text } = await rank({
      date: 'today',
      element: 'TNK',
      order: 'lowest',
    });
    expect(structuredContent).toMatchObject({
      doubtful: [],
      doubtful_count: 0,
      element: 'temperature_min',
      order: 'lowest',
      period: { end: '2026-12-24', interval: 'day', start: '2026-12-24' },
      provisional: { as_of: '2026-12-24T08:10:00Z', is_day_over: false },
      ranking: [
        { date: '2026-12-24', rank: 1, station: { id: 'cdc:5792', state: 'Bayern' }, value: -15.6 },
        {
          date: '2026-12-24',
          missing: 2,
          rank: 2,
          station: { id: 'cdc:1346', state: 'Baden-Württemberg' },
          value: -5.2,
        },
        { date: '2026-12-24', rank: 3, station: { id: 'cdc:757' }, value: -2 },
      ],
      stations_reporting: 3,
      totalCount: 3,
    });
    const rows = (structuredContent as unknown as Result).ranking;
    expect(rows[0]).not.toHaveProperty('missing');
    expect(rows[0]).not.toHaveProperty('quality_flag');
    expect(rows[0]).not.toHaveProperty('quality_level');
    expect(rows.map((r) => r.station.id)).not.toContain('cdc:7325');
    expect(rows.map((r) => r.station.id)).not.toContain('cdc:14138');
    expect((structuredContent as unknown as Result).notice).toBe(
      `Values for 2026-12-24 come from unchecked 10-minute data (the day is not over; values up to 2026-12-24T08:10:00Z); DWD publishes daily values the next morning. ${FLAGS_NOTICE} ${MOUNTAINS}`,
    );
    expect(text).toContain('**Provisional as of:** 2026-12-24T08:10:00Z');
    expect(text).toContain('**Day over:** false');
  });

  it('ranks yesterday provisionally when daily values lag two days behind, and converts gusts to km/h', async () => {
    const laggedSeries: readonly SeriesRow[] = [
      ['5792', 'P1D_F_X', '1937-01-01T00:00:00', '2026-12-22T00:00:00'],
      ['1346', 'P1D_F_X', '1950-01-01T00:00:00', '2026-12-22T00:00:00'],
    ];
    const all144 = Array.from({ length: 144 }, (_, slot) =>
      new Date(Date.parse('2026-12-23T00:00:00Z') + slot * 600_000).toISOString().slice(0, 19),
    );
    serve(
      {
        PT10M_F_X: [
          ...all144.map((stamp, i) =>
            row(5792, i === 80 ? 21.3 : 10, stamp, { flag: 1, level: 1 }),
          ),
          ...all144
            .slice(0, 140)
            .map((stamp, i) => row(1346, i === 20 ? 15.0 : 8, stamp, { flag: 1, level: 1 })),
        ],
      },
      { series: laggedSeries, sites: PROVISIONAL_SITES },
    );
    const result = await read({ date: '23.12.2026', element: 'wind_gust_max' });
    expect(result.provisional).toEqual({ as_of: '2026-12-23T23:50:00Z', is_day_over: true });
    expect(result.ranking).toMatchObject([
      // 21.3 m/s -> 76.7 km/h, 0 missing (omitted)
      { date: '2026-12-23', rank: 1, station: { id: 'cdc:5792' }, value: 76.7 },
      // 15.0 m/s -> 54 km/h, 4 missing
      { date: '2026-12-23', missing: 4, rank: 2, station: { id: 'cdc:1346' }, value: 54 },
    ]);
    expect(result.ranking[0]).not.toHaveProperty('missing');
    expect(result.notice).toContain('unchecked 10-minute data (up to 2026-12-23T23:50:00Z)');
    expect(result.notice).toContain(FLAGS_NOTICE);
    expect(result.notice).toContain(MOUNTAINS);
  });

  it('adds precipitation window and manual-gauge notices and uses hundredths rounding', async () => {
    serve(
      {
        PT10M_RR: [
          row(205, 0.07, '2026-12-24T06:00:00', { flag: 1, level: 1 }),
          row(205, 0.08, '2026-12-24T06:10:00', { flag: 1, level: 1 }),
          row(205, 1.0, '2026-12-24T06:20:00', { flag: 1, level: 1 }),
          row(1443, 0.5, '2026-12-24T06:00:00', { flag: 1, level: 1 }),
        ],
      },
      PROVISIONAL_LISTS,
    );
    const result = await read({ date: 'today', element: 'RR' });
    expect(result.provisional).toEqual({ as_of: '2026-12-24T06:20:00Z', is_day_over: false });
    expect(result.ranking).toMatchObject([
      { rank: 1, station: { id: 'cdc:205' }, value: 1.2 },
      { missing: 2, rank: 2, station: { id: 'cdc:1443' }, value: 0.5 },
    ]);
    expect(result.notice).toContain(
      '06:00 to 06:00 UTC, and daily-only manual gauges are not included.',
    );
    expect(result.notice).toContain(FLAGS_NOTICE);
  });

  it('omits provisional without wasting WFS calls when date is past dayUnderWay', async () => {
    serve({ P1D_RR: [], P1D_T2M_X: [], PT10M_RR: [], PT10M_T2M_X: [] }, PROVISIONAL_LISTS);
    // Tomorrow at 09:00Z
    const tomorrow = await read({ date: 'tomorrow', element: 'temperature_max' });
    expect(tomorrow).not.toHaveProperty('provisional');
    expect(tomorrow).toMatchObject({ ranking: [], stations_reporting: 0 });
    expect(tomorrow.notice).toBe(
      'Values for 2026-12-25 are not published yet; the latest day is 2026-12-23. 2026-12-25 has not begun in UTC yet.',
    );
    expect(await measurementQueries(dwd.sent)).toEqual([]);

    // Precipitation on "today" at 04:30 UTC (before the 06:00 UTC rain day starts)
    vi.setSystemTime('2026-12-24T04:30:00Z');
    const earlyRain = await read({ date: 'today', element: 'precipitation' });
    expect(earlyRain).not.toHaveProperty('provisional');
    expect(earlyRain).toMatchObject({ ranking: [], stations_reporting: 0 });
    expect(earlyRain.notice).toContain('06:00 to 06:00 UTC, so 2026-12-24 has not begun yet.');
    expect(await measurementQueries(dwd.sent)).toEqual([]);
  });

  it('omits provisional without wasting WFS calls at summer midnight CEST before 00:00 UTC', async () => {
    vi.setSystemTime('2026-07-01T22:30:00Z');
    const summerLists: ClimateLists = {
      series: [['1443', 'P1D_T2M_X', '1874-01-01T00:00:00', '2026-06-30T00:00:00']],
      sites: PROVISIONAL_SITES,
    };
    serve({ P1D_T2M_X: [], PT10M_T2M_X: [] }, summerLists);
    const earlySummer = await read({ date: 'today', element: 'temperature_max' });
    expect(earlySummer).not.toHaveProperty('provisional');
    expect(earlySummer.period).toEqual({ end: '2026-07-02', interval: 'day', start: '2026-07-02' });
    expect(earlySummer.notice).toContain('2026-07-02 has not begun in UTC yet.');
    expect(await measurementQueries(dwd.sent)).toEqual([]);
  });

  it('degrades when sites/outlines fail without state, fails with state, and surfaces PT10M upstream errors', async () => {
    serve(
      { PT10M_T2M_X: [row(1443, 9.1, '2026-12-24T08:00:00', { flag: 1, level: 1 })] },
      { ...PROVISIONAL_LISTS, down: ['sites'] },
    );
    const noState = await read({ date: 'today', element: 'temperature_max' });
    expect(noState.provisional).toEqual({ as_of: '2026-12-24T08:00:00Z', is_day_over: false });
    expect(noState.ranking[0]?.station).toEqual({ id: 'cdc:1443', name: 'Freiburg' });
    expect(noState.notice).toContain('state and elevation_m are missing');
    const withStateError = await errorOf({
      date: 'today',
      element: 'temperature_max',
      state: 'BW',
    });
    expect(withStateError.data.reason).toBe('upstream_unavailable');
  });

  it('surfaces upstream_unavailable and upstream_changed when the 10-minute layer fails or changes layout', async () => {
    const listsOnly = measurementAnswer({}, { ...LISTS, ...PROVISIONAL_LISTS });
    dwd.answer(
      CLIMATE,
      ...times(10, (request) => {
        const url = new URL(request.url);
        if (listAsked(url)) return listsOnly(request);
        return url.searchParams.get('typeNames') === 'CDC:OBS_DEU_PT10M_T2M_X'
          ? htmlPage(504)
          : valuesAnswer('PT10M_T2M_N', [row(1443, 270, '2026-12-24T08:00:00')], 'K');
      }),
    );
    expect((await errorOf({ date: 'today', element: 'temperature_max' })).data.reason).toBe(
      'upstream_unavailable',
    );
    expect((await errorOf({ date: 'today', element: 'temperature_min' })).data.reason).toBe(
      'upstream_changed',
    );
  });

  it('serves stale provisional data with a refresh notice when a 10-minute refresh fails', async () => {
    let pt10mCalls = 0;
    const base = measurementAnswer(
      { PT10M_T2M_X: [row(1443, 9.2, '2026-12-24T08:00:00', { flag: 1, level: 1 })] },
      { ...LISTS, ...PROVISIONAL_LISTS },
    );
    dwd.answer(
      CLIMATE,
      ...times(20, (request) => {
        const typeNames = new URL(request.url).searchParams.get('typeNames');
        if (typeNames === 'CDC:OBS_DEU_PT10M_T2M_X' && pt10mCalls++ > 0) return htmlPage(504);
        return base(request);
      }),
    );
    const fresh = await read({ date: 'today', element: 'temperature_max' });
    expect(fresh.ranking[0]?.value).toBe(9.2);
    expect(fresh.notice).not.toContain('refresh failed');

    vi.advanceTimersByTime(11 * 60_000);
    const stale = await read({ date: 'today', element: 'temperature_max' });
    expect(stale.ranking[0]?.value).toBe(9.2);
    expect(stale.notice).toContain('refresh failed');
    expect(stale.notice).toContain('09:00:00Z');
  });

  it('starts the required PT10M fetch ahead of optional metadata on a cold provisional call', async () => {
    const sentTypes: string[] = [];
    const base = measurementAnswer(
      { PT10M_T2M_X: [row(1443, 9.2, '2026-12-24T08:00:00', { flag: 1, level: 1 })] },
      { ...LISTS, ...PROVISIONAL_LISTS },
    );
    dwd.answer(
      CLIMATE,
      ...times(10, (request) => {
        sentTypes.push(new URL(request.url).searchParams.get('typeNames') ?? '');
        return base(request);
      }),
    );
    const result = await read({ date: 'today', element: 'temperature_max' });
    expect(result.ranking).toHaveLength(1);
    // Daily inventory runs first; then PT10M_T2M_X enters the host queue ahead of sites & outlines.
    expect(sentTypes.slice(0, 2)).toEqual([
      'CDC:WMDR_REPORT_RESULTSETS_I18N',
      'CDC:OBS_DEU_PT10M_T2M_X',
    ]);
  });

  it('falls back to published rankDate without reading PT10M when daily inventory is unreadable on a recent date', async () => {
    serve(
      {
        P1D_T2M_X: [row(1443, 8.2, '2026-12-23')],
        PT10M_T2M_X: [row(7325, 20, '2026-12-23T12:00:00', { flag: 1, level: 1 })],
      },
      { down: ['series'], sites: PROVISIONAL_SITES },
    );
    const yesterday = await read({ date: 'yesterday', element: 'temperature_max' });
    expect(yesterday).not.toHaveProperty('provisional');
    expect(yesterday.ranking).toMatchObject([{ rank: 1, station: { id: 'cdc:1443' }, value: 8.2 }]);
    expect((await measurementQueries(dwd.sent)).map(({ layer }) => layer)).toEqual(['P1D_T2M_X']);
    // Daily inventory was only tried once (never retried after 504).
    const inventoryCalls = dwd.sent.filter(
      ({ request }) => listAsked(new URL(request.url)) === 'series',
    );
    expect(inventoryCalls).toHaveLength(1);
  });

  it('handles state filter with empty matches, offset past end, limit clamping, and zero extra requests across queries', async () => {
    serve(
      {
        PT10M_T2M_X: [
          row(1443, 10.2, '2026-12-24T08:00:00', { flag: 1, level: 1 }),
          row(1346, 6.4, '2026-12-24T08:00:00', { flag: 1, level: 1 }),
          row(5792, 1.1, '2026-12-24T08:00:00', { flag: 1, level: 1 }),
        ],
      },
      PROVISIONAL_LISTS,
    );

    const first = await read({ date: 'today', element: 'temperature_max', limit: 500 });
    expect(first.ranking).toHaveLength(3);
    expect(first.notice).toContain("limit 500 is above this tool's maximum of 100");

    // Different state with 0 matching stations still reports nationwide provisional metadata + empty notice.
    const emptyState = await read({ date: 'today', element: 'temperature_max', state: 'SN' });
    expect(emptyState.provisional).toEqual({ as_of: '2026-12-24T08:00:00Z', is_day_over: false });
    expect(emptyState).toMatchObject({ ranking: [], stations_reporting: 0 });
    expect(emptyState.notice).toContain(NOTHING);

    // Offset past end + reversed order + repeat_stations: all served from cache (1 PT10M request total).
    const pastEnd = await read({
      date: 'today',
      element: 'temperature_max',
      offset: 5,
      order: 'lowest',
      repeat_stations: true,
    });
    expect(pastEnd.ranking).toEqual([]);
    expect(pastEnd.notice).toContain('offset 5 is past the end: the list has 3 rows.');
    expect(await measurementQueries(dwd.sent)).toHaveLength(1);
  });

  it('keeps format() round-trip parity for provisional rankings with and without missing counts', async () => {
    const stamps = ['2026-12-24T00:00:00', '2026-12-24T00:10:00', '2026-12-24T00:20:00'];
    const all144 = Array.from({ length: 144 }, (_, slot) =>
      new Date(Date.parse('2026-12-23T00:00:00Z') + slot * 600_000).toISOString().slice(0, 19),
    );
    const laggedSeries: readonly SeriesRow[] = [
      ...PROVISIONAL_SERIES.filter(([, prop]) => prop !== 'P1D_F_X'),
      ['5792', 'P1D_F_X', '1937-01-01T00:00:00', '2026-12-22T00:00:00'],
    ];
    serve(
      {
        PT10M_T2M_X: [
          ...stamps.map((stamp) => row(1443, 10.5, stamp, { flag: 1, level: 1 })),
          row(1346, 7.2, stamps[0]!, { flag: 1, level: 1 }),
        ],
        PT10M_F_X: all144.map((stamp) => row(5792, 20.0, stamp, { flag: 1, level: 1 })),
        PT10M_RR: [],
      },
      { series: laggedSeries, sites: PROVISIONAL_SITES },
    );

    // 1. Provisional with mixed missing (0 omitted, 2 shown)
    for (const input of [
      { date: 'today', element: 'temperature_max' },
      { date: 'yesterday', element: 'wind_gust_max' },
      { date: 'today', element: 'precipitation' },
      { date: 'today', element: 'temperature_max', state: 'SN' },
    ] satisfies Input[]) {
      const { blocks, counts, notice, structured } = await readBack(input);
      const { cap, notice: told, shown, totalCount, truncated, ...rest } = structured;
      expect(toStructured(blocks, String(rest.unit))).toEqual(rest);
      expect(notice).toBe(told);
      expect(counts).toEqual([
        `**${totalCount} total**`,
        ...(truncated
          ? [`**truncated:** ${truncated}`, `**shown:** ${shown}`, `**cap:** ${cap}`]
          : []),
      ]);
    }
  });
});
