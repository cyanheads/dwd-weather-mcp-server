/**
 * @fileoverview `dwd_get_observations` through its whole contract, with DWD's servers as the only fake: which period is
 * served, why values are missing, what happens to parts DWD does not deliver, and the text of a result read back against
 * its structured content. Stations are real; expected figures are worked out by hand.
 * @module tests/tools/get-observations.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ArchiveStationRow,
  dailySolarArchive,
  dailySolarFile,
  dailySolarStationListAnswer,
  dailySolarStationListFile,
  hourlyArchive,
  type NowGroup,
  notFound,
  nowArchive,
  nowFile,
  pastFileName,
  pastFolder,
  pastListing,
  recentFile,
  recentFileName,
  recentFolder,
  recentListing,
  type SoilStationRow,
  soilDailyGzip,
  soilGzipAnswer,
  soilHistoricalFile,
  soilRecentFile,
  soilStationListAnswer,
  soilStationListFile,
  stationDescriptionAnswer,
  stationDescriptionFile,
  zipAnswer,
} from '../helpers/climate-files.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { cellsAnswer, MAPS } from '../helpers/fake-map.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  valuesAnswer,
} from '../helpers/measurement-server.js';
import { type ReadBlock, type ReadItem, readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import {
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
  times,
} from '../helpers/station-server.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';
import { watchDecoding } from '../helpers/watch-decoding.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();
await keepPlaceIndex();

type GetObservations =
  typeof import('@/mcp-server/tools/definitions/get-observations.tool.js')['getObservations'];
type Input = Parameters<typeof runToolContract<GetObservations>>[1];

/** Each test has the tool of a process that has just started. */
let tool: GetObservations;
async function startTool(): Promise<void> {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-observations.tool.js')).getObservations;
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
const RECORDS: readonly SeriesRow[] = [
  ['1443', 'P1D_T2M_X', '1881-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_T2M_N', '1881-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_RR', '1874-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_SH', '1874-01-01T07:00:00', '2026-12-23T06:00:00'],
  ['1443', 'P1D_F', '1949-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1D_RF', '1949-01-01T00:00:00', NEWEST_DAY],
  ['1443', 'P1M_T2M_X', '1881-01-01T00:00:00', '2026-11-01T00:00:00'],
  ['1443', 'P1Y_T2M_N', '1881-01-01T00:00:00', '2025-01-01T00:00:00'],
  ['1443', 'PT1H_T2M', '1951-01-01T00:00:00', '2026-12-23T23:00:00'],
  ['1443', 'PT1H_SD', '1951-01-01T03:00:00', '2026-12-23T23:00:00'],
  ['1443', 'PT10M_T2M', '2001-11-01T00:00:00', '2026-12-23T09:00:00'],
  ['1346', 'P1D_T2M_X', '1945-01-01T00:00:00', NEWEST_DAY],
  ['1346', 'P1D_RR', '1941-01-01T00:00:00', NEWEST_DAY],
  // Freiburg-Herdern has ended, and Feldberg has never had fresh snow.
  ['1447', 'P1D_T2M_X', '1947-01-01T00:00:00', '1985-06-30T00:00:00'],
  ['757', 'P1D_SH-N', '1990-10-01T07:00:00', '2026-12-23T06:00:00'],
  ['5792', 'P1D_SH', '1900-10-28T07:00:00', '2026-12-23T06:00:00'],
  ['5792', 'P1D_SH-N', '1937-11-01T07:00:00', '2026-12-23T06:00:00'],
  ['5792', 'PT1H_N', '1949-01-01T00:00:00', '2026-12-23T23:00:00'],
  ['3023', 'P1D_T2M_X', '1951-01-01T00:00:00', '2016-12-31T00:00:00'],
  ['3023', 'PT1H_T2M', '1951-01-01T00:00:00', '2016-12-31T23:00:00'],
  ['3023', 'PT10M_T2M_X', '2009-12-01T00:00:00', '2016-12-31T23:50:00'],
];

const OLD_ROUTINE =
  'Klimadaten aus Klimaroutine des DWD (3 Termine: um  07, 14, 21 MOZ, ab 01.01.1987 07:30,14:30,21:30 MEZ)';
const NEW_ROUTINE = 'Klimadaten aus der Klimaroutine nach 1.4.2001, generiert aus SYNOP-Meldungen';
const DEFINITIONS: readonly DefinitionRow[] = [
  [
    '1443',
    'P1D_T2M_X',
    '1949-05-01',
    '2001-03-31',
    OLD_ROUTINE,
    '21:30 VT. - 21:30 MEZ (bis 1986 MOZ)',
  ],
  ['1443', 'P1D_T2M_X', '2001-04-01', '2026-12-22', NEW_ROUTINE, '00:00 - 24:00 UTC gemessen'],
  ['1443', 'P1D_RR', '2001-04-01', '2026-12-22', 'Niederschlagsdaten', '05:51 - 05:50 FT. UTC'],
  ['1443', 'PT1H_SD', '1951-01-01', '2002-06-30', 'Campbell-Stokes', 'Stundenwerte in WOZ'],
  ['1443', 'PT1H_SD', '2002-07-01', '2026-12-22', 'SYNOP-Meldungen', 'Stundenwerte in UTC'],
];

const DAY_MS = 86_400_000;
const at = (stamp: string, value: number | string, codes: Partial<MeasuredRow> = {}) => ({
  code: '1443',
  stamp,
  value,
  ...codes,
});
/** A value for each day, 0.0 to 29.9 over and over. */
function daily(from: string, to: string, codes: Partial<MeasuredRow> = {}): MeasuredRow[] {
  const first = Date.parse(from);
  return Array.from({ length: (Date.parse(to) - first) / DAY_MS + 1 }, (_, day) =>
    at(new Date(first + day * DAY_MS).toISOString().slice(0, 10), (day % 300) / 10, codes),
  );
}
function clock(from: string, to: string, minutes: number, codes: Partial<MeasuredRow> = {}) {
  const rows: MeasuredRow[] = [];
  for (let ms = Date.parse(`${from}Z`); ms <= Date.parse(`${to}Z`); ms += minutes * 60_000) {
    rows.push(at(new Date(ms).toISOString().slice(0, 19), 5, codes));
  }
  return rows;
}

const MAXIMA = [
  ...daily('2026-10-01', '2026-12-19'),
  at('2026-12-20', 8.1),
  at('2026-12-21', 7.4, { flag: 5, level: 3 }),
  at('2026-12-23', 6.6),
];
const RAIN = [at('2026-12-20', 0), at('2026-12-22', 12.3), at('2026-12-23', 0.4)];

interface World extends ClimateLists {
  /**
   * Answers that take the place of the usual ones, in turn, by what is asked for: a layer such as `P1D_RR`, a series of
   * the inventory such as `series P1D_RR`, or a list.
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
/** What was asked of the climate server so far, in order. */
const asked = (): string[] =>
  dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de').map(({ url }) => askedFor(url));

function serve({ instead = {}, values, ...lists }: World = {}, count = 40): void {
  const left = new Map(Object.entries(instead).map(([what, answers]) => [what, [...answers]]));
  const usual = measurementAnswer(
    { P1D_RR: RAIN, P1D_T2M_X: MAXIMA, 'P1D_SH-N': [], ...values },
    { definitions: DEFINITIONS, series: RECORDS, sites: STATIONS, ...lists },
  );
  dwd.answer(
    CLIMATE,
    ...times(count, (request) => {
      const own = left.get(askedFor(new URL(request.url)))?.shift();
      if (own === undefined) return usual(request);
      return typeof own === 'function' ? own(request) : own;
    }),
  );
}
const down: Answer = () => htmlPage(504);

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
const MAXIMUM = { ...FREIBURG, elements: ['temperature_max'] };
const BOTH = { ...FREIBURG, elements: ['temperature_max', 'precipitation'] };

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';

describe('daily values of two elements', () => {
  it('stand at their day, with what is missing and what is doubtful', async () => {
    serve();
    const { data } = await get({ ...BOTH, end: '2026-12-22', start: '2026-12-20' });
    expect(data).toEqual({
      attribution: [DATA_CREDIT, PLACES_CREDIT],
      elements: [
        {
          coverage: {
            expected: 3,
            first: '1881-01-01',
            gap_count: 1,
            gaps: [{ from: '2026-12-22', missing: 1, to: '2026-12-22' }],
            last: '2026-12-23',
            present: 2,
          },
          day_definitions: [
            {
              covers: '00:00 to 24:00 UTC',
              from: '2001-04-01',
              text: `${NEW_ROUTINE}\n00:00 - 24:00 UTC gemessen`,
              to: '2026-12-22',
            },
          ],
          element: 'temperature_max',
          meaning: 'highest air temperature of the day, 2 m above ground',
          source: 'wfs',
          status: 'has_gaps',
          // Of the three days one is doubtful and one is missing.
          summary: {
            day_counts: [
              { days: 0, measure: 'summer days, with a maximum of 25 °C or more' },
              { days: 0, measure: 'hot days, with a maximum of 30 °C or more' },
              { days: 0, measure: 'ice days, with a maximum below 0 °C' },
            ],
            highest: { time: '2026-12-20', value: 8.1 },
            lowest: { time: '2026-12-20', value: 8.1 },
            mean: 8.1,
            values_doubtful: 1,
            values_expected: 3,
            values_used: 1,
          },
          unit: '°C',
        },
        {
          coverage: {
            expected: 3,
            first: '1874-01-01',
            gap_count: 1,
            gaps: [{ from: '2026-12-21', missing: 1, to: '2026-12-21' }],
            last: '2026-12-23',
            present: 2,
          },
          day_definitions: [
            {
              covers: '05:51 UTC to 05:50 UTC on the day after',
              from: '2001-04-01',
              text: 'Niederschlagsdaten\n05:51 - 05:50 FT. UTC',
              to: '2026-12-22',
            },
          ],
          element: 'precipitation',
          meaning: 'precipitation total of the day',
          source: 'wfs',
          status: 'has_gaps',
          summary: {
            day_counts: [
              { days: 1, measure: 'days with 0.1 mm or more' },
              { days: 1, measure: 'days with 10 mm or more' },
              { days: 0, measure: 'days with 20 mm or more' },
            ],
            highest: { time: '2026-12-22', value: 12.3 },
            lowest: { time: '2026-12-20', value: 0 },
            mean: 6.15,
            total: 12.3,
            values_doubtful: 0,
            values_expected: 3,
            values_used: 2,
          },
          unit: 'mm',
        },
      ],
      elements_not_read: [],
      period: { end: '2026-12-22', interval: 'day', start: '2026-12-20', timezone: 'date' },
      quality_legend: {
        flags: [{ code: 5, text: 'objected to' }],
        levels: [{ code: 3, text: 'automatic check and correction' }],
      },
      relocations: [],
      rows: [
        { time: '2026-12-20', values: { precipitation: 0, temperature_max: 8.1 } },
        {
          quality: {
            temperature_max: { flag: 5, level: 3 },
          },
          time: '2026-12-21',
          values: { temperature_max: 7.4 },
        },
        { time: '2026-12-22', values: { precipitation: 12.3 } },
      ],
      station: {
        alternatives: [
          {
            distance_km: 20.8,
            elevation_m: 1486.07,
            first: '1945-01-01',
            id: 'cdc:1346',
            last: '2026-12-23',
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
      totalCount: 3,
    });
  });

  it('are summed up over the whole month, whatever the page, and against all of its days', async () => {
    serve();
    const december = { ...BOTH, end: '2026-12-31', start: '2026-12-01' };
    const { data, text } = await get({ ...december, limit: 2 });
    expect(data.rows).toHaveLength(2);
    const [maximum, rain] = data.elements;
    // 6.1 to 7.9 on the first 19 days make 133.0; 8.1 and 6.6 follow. The 21st is doubtful, the 22nd missing.
    expect(maximum.summary).toMatchObject({
      highest: { time: '2026-12-20', value: 8.1 },
      lowest: { time: '2026-12-01', value: 6.1 },
      mean: 7.03,
      values_doubtful: 1,
      values_expected: 31,
      values_used: 21,
    });
    expect(maximum.summary).not.toHaveProperty('total');
    expect(rain.summary).toMatchObject({ total: 12.7, values_expected: 31, values_used: 3 });
    // The month is not over, though the record has no gap after its newest value.
    expect(rain.coverage.expected).toBe(23);
    expect(text).toContain(
      'These figures are partial: they rest on 3 of the 31 values the period should have.',
    );
    const next = await get({ ...december, limit: 2, offset: 2 });
    expect(next.data.elements).toEqual(data.elements);
  });

  it('have no summary without a value to sum up', async () => {
    serve();
    const { data } = await get({ ...MAXIMUM, end: '2026-12-22', start: '2026-12-21' });
    expect(data.rows).toHaveLength(1);
    expect(data.elements[0]).not.toHaveProperty('summary');
  });

  it('are asked for once each, and without a date', async () => {
    serve();
    await get({ ...BOTH, end: '2026-12-22', start: '2026-12-20' });
    await get({ ...BOTH, end: '2026-11-30', start: '2026-11-01' });
    const measured = dwd.sent.filter(({ url }) => askedFor(url).startsWith('P1D_'));
    expect(
      measured.map(({ url }) => [askedFor(url), url.searchParams.get('CQL_FILTER')]).toSorted(),
    ).toEqual([
      ['P1D_RR', "SDO_CODE='1443'"],
      ['P1D_T2M_X', "SDO_CODE='1443'"],
    ]);
  });

  it('are named as people name them, and an element sent twice counts once', async () => {
    serve();
    const { data } = await get({
      ...FREIBURG,
      // The second name has its accent as a letter of its own.
      elements: ['tmax', 'Ho\u0308chsttemperatur', 'RAIN'] as never,
      end: '22.12.2026',
      interval: ' Day ' as never,
      start: '20.12.2026',
    });
    expect(data.elements.map(({ element }: { element: string }) => element)).toEqual([
      'temperature_max',
      'precipitation',
    ]);
    expect(data.rows).toHaveLength(3);
  });
});

describe('the period', () => {
  const periodOf = async (input: Input) => {
    const { data } = await get(input);
    return [data.period.start, data.period.end, data.period.timezone];
  };

  it('is the newest 31 days, 24 months or 30 years when none is sent', async () => {
    serve({ values: { P1M_T2M_X: [at('2026-11-01', 8)], P1Y_T2M_N: [at('2025-01-01', 7)] } });
    expect(await periodOf(MAXIMUM)).toEqual(['2026-11-23', '2026-12-23', 'date']);
    expect(await periodOf({ ...MAXIMUM, interval: 'month' })).toEqual([
      '2024-12',
      '2026-11',
      'date',
    ]);
    const minimum = { ...FREIBURG, elements: ['temperature_min' as const] };
    expect(await periodOf({ ...minimum, interval: 'year' })).toEqual(['1996', '2025', 'date']);
  });

  it('is the newest 48 hours when none is sent', async () => {
    serve({ values: { PT1H_T2M: clock('2026-12-21T00:00:00', '2026-12-23T23:00:00', 60) } });
    const { data } = await get({ ...FREIBURG, elements: ['temperature'], interval: 'hour' });
    expect(data.period).toEqual({
      end: '2026-12-23T23:00:00Z',
      interval: 'hour',
      start: '2026-12-22T00:00:00Z',
      timezone: 'UTC',
    });
    expect(data).toMatchObject({
      elements: [{ coverage: { expected: 48, present: 48 }, status: 'complete' }],
      totalCount: 48,
    });
  });

  it('is that of a record that ended long ago when none is sent', async () => {
    serve({ values: { P1D_T2M_X: [at('1985-06-30', 24, { code: '1447' })] } });
    const { data } = await get({ elements: ['temperature_max'], station_id: 'cdc:1447' });
    expect(data.period).toMatchObject({ end: '1985-06-30', start: '1985-05-31' });
    expect(data.rows).toHaveLength(1);
  });

  it('runs from a start to the newest value, and up to an end for its usual length', async () => {
    serve();
    expect(await periodOf({ ...MAXIMUM, start: '2026-12-01' })).toEqual([
      '2026-12-01',
      '2026-12-23',
      'date',
    ]);
    expect(await periodOf({ ...MAXIMUM, end: '2019-07-25' })).toEqual([
      '2019-06-25',
      '2019-07-25',
      'date',
    ]);
    // A blank date is one that was not sent.
    expect(await periodOf({ ...MAXIMUM, end: ' ', start: '' })).toEqual([
      '2026-11-23',
      '2026-12-23',
      'date',
    ]);
  });

  it.each([
    ['2026-03-29', '2026-03-29T00:00:00Z', '2026-03-29T22:00:00Z', 23],
    ['2026-10-25', '2026-10-24T23:00:00Z', '2026-10-25T23:00:00Z', 25],
    ['2019-07-25', '2019-07-24T23:00:00Z', '2019-07-25T22:00:00Z', 24],
  ])('of hours on %s is the German day', async (date, start, end, hours) => {
    const day = Date.parse(date);
    const [from, to] = [-1, 2].map((days) => new Date(day + days * DAY_MS).toISOString());
    serve({ values: { PT1H_T2M: clock(from?.slice(0, 19) ?? '', to?.slice(0, 19) ?? '', 60) } });
    const { data } = await get({
      ...FREIBURG,
      elements: ['temperature'],
      end: date,
      interval: 'hour',
      start: date,
    });
    expect(data.period).toMatchObject({ end, start });
    expect(data.elements[0].coverage).toMatchObject({ expected: hours, present: hours });
    expect([data.rows[0].time, data.rows.at(-1).time, data.rows.length]).toEqual([
      start,
      end,
      hours,
    ]);
  });

  it('may have both ends as clock times, German ones unless they say otherwise', async () => {
    serve({ values: { PT1H_T2M: clock('2019-07-25T00:00:00', '2019-07-26T00:00:00', 60) } });
    const hours = { ...FREIBURG, elements: ['temperature' as const], interval: 'hour' as const };
    expect(
      await periodOf({ ...hours, end: '2019-07-25T16:00', start: '2019-07-25T14:30' }),
    ).toEqual(['2019-07-25T13:00:00Z', '2019-07-25T14:00:00Z', 'UTC']);
    expect(
      await periodOf({ ...hours, end: '2019-07-25T16:00Z', start: '2019-07-25T16:00+02:00' }),
    ).toEqual(['2019-07-25T14:00:00Z', '2019-07-25T16:00:00Z', 'UTC']);
  });
});

const TODAY_TAIL =
  'DWD adds daily values between about 08:45 and 10:00 UTC, and dwd_get_observations with interval 10min already covers today.';

describe('why values are missing', () => {
  const only = async (input: Input) => {
    const { data } = await get(input);
    const [element] = data.elements;
    return { data, element, notice: data.notice as string | undefined };
  };

  it('never measured, with the nearest station that has the element', async () => {
    serve();
    const { data, element, notice } = await only({ ...FREIBURG, elements: ['fresh_snow'] });
    expect(element).toEqual({
      element: 'fresh_snow',
      meaning: expect.any(String),
      nearest_station_with_element: {
        distance_km: 13.9,
        elevation_m: 445,
        first: '1990-10-01',
        id: 'cdc:757',
        last: '2026-12-23',
        name: 'Buchenbach',
      },
      source: 'wfs',
      status: 'not_measured',
      unit: 'cm',
    });
    expect(notice).toBe(
      'Freiburg has never measured fresh_snow; Buchenbach (cdc:757), 13.9 km away, has it from 1990-10-01 to 2026-12-23.',
    );
    expect(data.rows).toEqual([]);
    // Nobody needs to know what a day covers for values that don't exist.
    expect(asked()).not.toContain('definitions P1D_SH-N');
  });

  it('never measured: the station named is the nearest with a record in the period', async () => {
    serve();
    const { element } = await only({
      ...FREIBURG,
      elements: ['fresh_snow'],
      end: '1950-12-31',
      start: '1950-01-01',
    });
    expect(element).toMatchObject({
      nearest_station_with_element: { first: '1937-11-01', id: 'cdc:5792', name: 'Zugspitze' },
      status: 'not_measured',
    });
  });

  it('never measured, and no station has any in the period', async () => {
    serve();
    const { element, notice } = await only({
      ...FREIBURG,
      elements: ['fresh_snow'],
      end: '1900-12-31',
      start: '1900-01-01',
    });
    expect(element).not.toHaveProperty('nearest_station_with_element');
    expect(notice).toBe(
      'Freiburg has never measured fresh_snow, and no station has any for this period.',
    );
  });

  it('never measured by the hour, for a short period', async () => {
    serve({ values: { PT1H_N: [] } });
    const { element, notice } = await only({
      ...FREIBURG,
      elements: ['cloud_cover'],
      end: '2015-12-31',
      interval: 'hour',
      start: '2015-01-01',
    });
    expect(element.status).toBe('not_measured');
    expect(notice).toMatch(
      /^Freiburg has no hourly values of cloud_cover; Zugspitze \(cdc:5792\), [\d.]+ km away, has them from 1949-01-01T00:00:00Z to 2026-12-23T23:00:00Z\.$/,
    );
  });

  it('never measured by the hour, for a long period', async () => {
    serve({ values: { PT1H_N: [] } });
    const { element } = await only({
      ...FREIBURG,
      elements: ['cloud_cover'],
      end: '2019-12-31',
      interval: 'hour',
      start: '2015-01-01',
    });
    expect(element).toMatchObject({
      nearest_station_with_element: { id: 'cdc:5792' },
      status: 'not_measured',
    });
  });

  it('before the record starts', async () => {
    serve();
    const { data, element, notice } = await only({
      ...MAXIMUM,
      end: '1880-12-31',
      start: '1880-01-01',
    });
    expect(element).toMatchObject({
      coverage: { expected: 0, first: '1881-01-01', last: '2026-12-23', present: 0 },
      status: 'before_record_start',
    });
    expect(notice).toBe('The record starts on 1881-01-01.');
    expect(data).toMatchObject({ rows: [], totalCount: 0 });
  });

  it('after the record ended', async () => {
    serve({ values: { P1D_T2M_X: [at('1985-06-30', 24, { code: '1447' })] } });
    const { element, notice } = await only({
      elements: ['temperature_max'],
      end: '2020-12-31',
      start: '2020-01-01',
      station_id: 'cdc:1447',
    });
    expect(element).toMatchObject({
      coverage: { last: '1985-06-30' },
      status: 'record_ended',
    });
    expect(notice).toBe('The record ended on 1985-06-30.');
  });

  it.each([
    ['today', undefined, TODAY_TAIL],
    ['2026-12-24', '2026-12-24', TODAY_TAIL],
    // The 10-minute values of today are no help here.
    ['tomorrow', undefined, 'DWD adds daily values between about 08:45 and 10:00 UTC.'],
  ])('not published yet, asked with %s', async (start, end, tail) => {
    serve();
    const { data, element, notice } = await only({ ...MAXIMUM, start, ...(end && { end }) });
    expect(element.status).toBe('not_published_yet');
    expect(notice).toBe(`The newest value is 2026-12-23; ${tail}`);
    expect(data.rows).toEqual([]);
  });

  it('yesterday is there once DWD has published it', async () => {
    serve();
    const yesterday = { end: 'yesterday', start: 'yesterday' };
    const { data, element, notice } = await only({ ...MAXIMUM, ...yesterday });
    expect(element.status).toBe('complete');
    expect(data.rows).toEqual([{ time: '2026-12-23', values: { temperature_max: 6.6 } }]);
    expect(notice).toBeUndefined();
  });

  it('in a gap, named from its first to its last day', async () => {
    serve({
      values: { P1D_T2M_X: [at('1921-12-31', 9), at('1949-05-01', 20), at('2026-12-23', 6.6)] },
    });
    const { data, element, notice } = await only({
      elements: ['temperature_max'],
      end: '1930-07-01',
      place: 'Freiburg im Breisgau',
      start: '1930-07-01',
    });
    expect(data.station.id).toBe('cdc:1443');
    expect(element.status).toBe('gap');
    expect(notice).toBe('The record has no values from 1922-01-01 to 1949-04-30.');
  });

  it('beyond both ends of the record, whose part is served', async () => {
    serve({ values: { P1D_T2M_X: [at('1985-06-30', 24, { code: '1447' })] } });
    const { data, element, notice } = await only({
      elements: ['temperature_max'],
      end: '1990-12-31',
      start: '1940-01-01',
      station_id: 'cdc:1447',
    });
    // 1947 to 1984 has 38 years with 10 leap days, and 1985 has 181 days up to 30 June.
    expect(element.coverage).toMatchObject({ expected: 38 * 365 + 10 + 181, present: 1 });
    expect(element.status).toBe('has_gaps');
    expect(notice).toBe('The record starts on 1947-01-01. The record ended on 1985-06-30.');
    expect(data.rows).toHaveLength(1);
  });

  it('for one of two elements, which the sentence names', async () => {
    serve({ values: { P1D_RR: [at('1874-01-01', 2.5), ...RAIN] } });
    const { data, notice } = await only({ ...BOTH, end: '1880-06-30', start: '1880-06-01' });
    expect(data.elements.map(({ status }: { status: string }) => status)).toEqual([
      'before_record_start',
      'gap',
    ]);
    expect(notice).toBe(
      'temperature_max: The record starts on 1881-01-01. precipitation: The record has no values from 1874-01-02 to 2026-12-19.',
    );
  });

  it('snow stamped at 06:00 is that of its day, on the Zugspitze', async () => {
    serve({
      values: {
        P1D_SH: [
          at('2021-02-09T06:00:00', 270, { code: '5792' }),
          at('2021-02-10T06:00:00', 290, { code: '5792' }),
          at('2021-02-11T06:00:00', 285, { code: '5792' }),
        ],
      },
    });
    // The name is that of a station and of no town.
    dwd.answer(STATION_LIST, () => stationListAnswer(PAIRS));
    dwd.answer(
      MAPS,
      ...times(4, cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] })),
    );
    const { data, element } = await only({
      elements: ['snow_depth'],
      end: '2021-02-10',
      place: 'Zugspitze',
      start: '2021-02-10',
    });
    expect(data.rows).toEqual([{ time: '2021-02-10', values: { snow_depth: 290 } }]);
    expect(element).toMatchObject({ status: 'complete', unit: 'cm' });
  });
});

describe('a remark of DWD on the values', () => {
  const FAULTY: DefinitionRow = [
    '1443',
    'P1D_RR',
    '2001-04-01',
    '2026-12-22',
    'Niederschlagsdaten',
    '05:51 - 05:50 FT. UTC',
    'Im Zeitraum 1.3.2021 - 30.9.2021 fehlerbehaftete einzelne Messwerte durch Geraeteproblem.',
  ];
  const NOTICE =
    'DWD has a remark on the precipitation of this station that may concern this period; it follows "Considerations:" in day_definitions.';

  it.each([
    ['2021-07-14', true],
    ['2026-12-20', false],
  ])('is pointed out for the days it names: %s, %s', async (day, says) => {
    serve({ definitions: [FAULTY] });
    const { data } = await get({ ...FREIBURG, elements: ['precipitation'], end: day, start: day });
    expect(data.elements[0].day_definitions[0].text).toContain('Considerations: Im Zeitraum');
    expect((data.notice ?? '').includes(NOTICE)).toBe(says);
  });
});

describe('values DWD withdrew at Lingen', () => {
  const LINGEN = { elements: ['temperature_max' as const], station_id: 'cdc:3023' };
  const WITHDRAWN =
    "DWD withdrew the 42.6 °C reported at Lingen (cdc:3023) on 2019-07-25 and that station's data from 2017 on, because plants east of the site had made it read too high, so it is not in this record. dwd_list_reference with topic quality has the details. DWD's announcement: https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html";
  const HOT_DAY = { end: '2019-07-25', start: '2019-07-25' };

  it.each([
    ['day', '2016-12-31'],
    ['10min', '2016-12-31T23:50:00Z'],
  ] as const)('are not in values of interval %s, as the result says', async (interval, last) => {
    serve();
    const { data } = await get({ ...LINGEN, ...HOT_DAY, interval });
    expect(data).toMatchObject({
      elements: [{ coverage: { last }, status: 'record_ended' }],
      rows: [],
    });
    expect(data.notice).toContain(`The record ended on ${last}.`);
    expect(data.notice).toContain(WITHDRAWN);
    // No file of 10-minute values was opened.
    expect(new Set(dwd.sent.map(({ url }) => url.host))).toEqual(new Set(['cdc.dwd.de']));
  });

  it('are counted and left out of the archive files of hours', async () => {
    serve();
    serveHours('3023', [
      ['2016123123', 10, 1.5, 90],
      ['2017010100', 10, 1.4, 90],
      ['2019072515', 3, 42.3, 20],
    ]);
    const { data, text } = await get({
      elements: ['temperature'],
      end: '2019-12-31',
      interval: 'hour',
      start: '2015-01-01',
      station_id: 'cdc:3023',
    });
    expect(data.rows).toEqual([{ time: '2016-12-31T23:00:00Z', values: { temperature: 1.5 } }]);
    expect(data.elements[0]).toMatchObject({ rows_outside_record: 2, source: 'files' });
    expect(data.notice).toContain(WITHDRAWN);
    expect(text).not.toContain('42.3');
  });

  it('are no matter for a period before 2017, nor for another station', async () => {
    serve({ values: { P1D_T2M_X: [at('2016-12-31', 3, { code: '3023' }), ...MAXIMA] } });
    const before = await get({ ...LINGEN, end: '2016-12-31', start: '2016-12-31' });
    expect(before.data.rows).toHaveLength(1);
    expect(before.data).not.toHaveProperty('notice');
    const elsewhere = await get({ ...MAXIMUM, ...HOT_DAY });
    expect(elsewhere.data.notice).not.toContain('withdrew');
  });

  it('are named for the town, whose values come from another station', async () => {
    const near: SiteRow = [
      '15813',
      'Lingen-Baccum',
      '2017-11-01',
      '2026-12-31',
      '7.4',
      '52.5',
      '45',
    ];
    serve({
      series: [...RECORDS, ['15813', 'P1D_T2M_X', '2017-11-01T00:00:00', NEWEST_DAY]],
      sites: [...STATIONS, near],
      values: { P1D_T2M_X: [at('2019-07-25', 40.5, { code: '15813' })] },
    });
    const { data } = await get({
      elements: ['temperature_max'],
      place: 'Lingen (Ems)',
      ...HOT_DAY,
    });
    expect(data.station.id).toBe('cdc:15813');
    expect(data.rows).toEqual([{ time: '2019-07-25', values: { temperature_max: 40.5 } }]);
    expect(data.notice.endsWith(WITHDRAWN)).toBe(true);
    const dayBefore = { end: '2019-07-24', start: '2019-07-24' };
    const other = await get({ elements: ['temperature_max'], place: 'Lingen (Ems)', ...dayBefore });
    expect(other.data.notice ?? '').not.toContain('withdrew');
  });
});

type Rows = readonly (readonly (number | string)[])[];
/**
 * The two archives of a station's hourly temperatures, in UTC. Rows are `[stamp, level, temperature, humidity]`. Without
 * recent ones the station has no such file.
 */
function serveHours(station: string, past: Answer | Rows, recent?: Rows): void {
  const zipOf = (rows: Rows) =>
    zipAnswer(
      hourlyArchive({ clock: [{ column: 'TT_TU', from: '19510101' }], group: 'TU', rows, station }),
    );
  const name = pastFileName('TU', station);
  dwd.answer(pastFolder('TU'), pastListing('TU', [name]));
  dwd.answer(`${pastFolder('TU')}${name}`, Array.isArray(past) ? zipOf(past) : (past as Answer));
  dwd.answer(recentFile('TU', station), recent ? zipOf(recent) : notFound());
}
const nowAnswer = (group: NowGroup, rows: readonly (readonly (number | string)[])[]): Response =>
  zipAnswer(nowArchive({ group, rows, station: '1443' }));

describe('a part DWD does not deliver', () => {
  const PERIOD = { end: '2026-12-23', start: '2026-12-22' };

  it('is named, and the other element is served', async () => {
    serve({ instead: { P1D_T2M_X: [down] } });
    const { data } = await get({ ...BOTH, ...PERIOD });
    expect(data.elements_not_read).toEqual(['temperature_max']);
    expect(data.elements.map(({ element }: { element: string }) => element)).toEqual([
      'precipitation',
    ]);
    expect(data.rows).toEqual([
      { time: '2026-12-22', values: { precipitation: 12.3 } },
      { time: '2026-12-23', values: { precipitation: 0.4 } },
    ]);
    expect(data.notice).toBe('temperature_max could not be read from DWD.');
  });

  it('is named when it is late, after 50 seconds, and a second call asks for it alone', async () => {
    serve({ instead: { P1D_RR: [never] } });
    const first = track(get({ ...BOTH, ...PERIOD }));
    await pass(49_999);
    expect(first.status).toBe('pending');
    await pass(2001);
    expect(first.status).toBe('resolved');
    expect(first.settledAtMs).toBeLessThanOrEqual(52_000);
    expect(first.value?.data).toMatchObject({
      elements: [{ element: 'temperature_max', status: 'has_gaps' }],
      elements_not_read: ['precipitation'],
      notice:
        'DWD did not deliver precipitation in time; repeat the same call to get the rest, since finished parts are kept.',
      rows: [{ time: '2026-12-23', values: { temperature_max: 6.6 } }],
    });

    // By then the load that was left running has ended too.
    await pass(20_000);
    const before = asked().length;
    const { data } = await get({ ...BOTH, ...PERIOD });
    expect(data.elements_not_read).toEqual([]);
    expect(data.rows).toHaveLength(2);
    expect(asked().slice(before)).toEqual(['P1D_RR']);
  });

  it('is named when the time runs out while its archive is read, and the other element is served', async () => {
    serve({
      series: [...RECORDS, ['1443', 'PT1H_F', '1951-01-01T00:00:00', '2026-12-23T23:00:00']],
    });
    const wind = pastFileName('FF', '1443');
    dwd.answer(pastFolder('FF'), pastListing('FF', [wind]));
    dwd.answer(
      `${pastFolder('FF')}${wind}`,
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'F', from: '19510101' }],
          group: 'FF',
          rows: [['2020070112', 10, 5, 270]],
          station: '1443',
        }),
      ),
    );
    dwd.answer(recentFile('FF', '1443'), notFound());
    const hours = Array.from({ length: 10_000 }, (_, hour) => {
      const time = new Date(Date.UTC(2015, 0, 1, hour)).toISOString().slice(0, 13);
      return [time.replaceAll(/[-T]/g, ''), 10, 1.5, 80] as const;
    });
    serveHours('1443', hours);
    const LONG = {
      ...FREIBURG,
      elements: ['wind_speed', 'temperature'] as ('temperature' | 'wind_speed')[],
      end: '2025-12-31',
      interval: 'hour' as const,
      start: '2015-01-01',
    };
    const decoded = watchDecoding();
    const late = track(get(LONG));
    // Beyond the station lists and the wind, in the middle of the temperatures.
    await decoded.reaches(200_000);
    decoded.stop();
    await pass(52_000);
    await vi.waitFor(() => expect(late.status).toBe('resolved'));
    expect(late.value?.data).toMatchObject({
      elements: [{ element: 'wind_speed' }],
      elements_not_read: ['temperature'],
      rows: [{ time: '2020-07-01T12:00:00Z', values: { wind_speed: 18 } }],
    });
    expect(late.value?.data.notice).toContain(
      'DWD did not deliver temperature in time; repeat the same call to get the rest, since finished parts are kept.',
    );
    expect(late.value?.text).toContain('**Elements not read:** temperature');

    const requests = dwd.sent.length;
    const { data } = await get(LONG);
    expect(data).toMatchObject({ elements_not_read: [], totalCount: 10_001 });
    expect(dwd.sent).toHaveLength(requests);
  });

  it('is the whole answer when no element could be read', async () => {
    serve({ instead: { P1D_RR: [down], P1D_T2M_X: [down] } });
    expect(await errorOf({ ...BOTH, ...PERIOD })).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'upstream_unavailable',
    });
  });

  it('is the whole answer when every element is late', async () => {
    serve({ instead: { P1D_RR: [never], P1D_T2M_X: [never] } });
    const late = track(errorOf({ ...BOTH, ...PERIOD }));
    await pass(52_000);
    expect(late.status).toBe('resolved');
    const { Timeout } = JsonRpcErrorCode;
    expect(late.value).toMatchObject({ code: Timeout, reason: 'upstream_timeout' });
  });

  it('leaves the reason open when it is the inventory, and the rows are served', async () => {
    serve({ instead: { 'series P1D_T2M_X': [down] } });
    const { data } = await get({ ...MAXIMUM, ...PERIOD });
    const [element] = data.elements;
    expect(element.status).toBe('not_checked');
    expect(element).not.toHaveProperty('coverage');
    expect(data.rows).toEqual([{ time: '2026-12-23', values: { temperature_max: 6.6 } }]);
    expect(data.notice).toBe(
      "DWD's inventory could not be read, so it is not known whether values of temperature_max are missing. No other stations are listed, because DWD's inventory could not be read.",
    );
  });

  it('is an error when it is the inventory and there are no rows, so that none looks like a gap', async () => {
    serve({ instead: { 'series P1D_T2M_X': [down] } });
    const error = await errorOf({ ...MAXIMUM, end: '1930-07-01', start: '1930-07-01' });
    expect(error.reason).toBe('upstream_unavailable');
    expect(error.message).toContain('inventory');
  });

  it('is one element of two when it is the inventory of that one and there are no rows', async () => {
    serve({ instead: { 'series P1D_RR': [down] }, values: { P1D_RR: [] } });
    const { data } = await get({ ...BOTH, ...PERIOD });
    expect(data).toMatchObject({
      elements: [{ element: 'temperature_max', status: 'has_gaps' }],
      elements_not_read: ['precipitation'],
      notice: 'precipitation could not be read from DWD.',
    });
  });

  it('is an error for long periods of hours without the inventory, which alone tells withdrawn values', async () => {
    serve({ instead: { 'series PT1H_T2M': [down] } });
    const error = await errorOf({
      ...FREIBURG,
      elements: ['temperature'],
      end: '2020-12-31',
      interval: 'hour',
      start: '2015-01-01',
    });
    expect(error.reason).toBe('upstream_unavailable');
  });

  it('is an error when a place needs the inventory to find its station', async () => {
    serve({ instead: { 'series P1D_T2M_X': [down] } });
    const error = await errorOf({
      ...PERIOD,
      elements: ['temperature_max'],
      place: 'Freiburg im Breisgau',
    });
    expect(error.reason).toBe('upstream_unavailable');
  });

  it('is told when it is what a day covers', async () => {
    serve({ down: ['definitions'] });
    const { data } = await get({ ...BOTH, ...PERIOD });
    for (const element of data.elements) expect(element).not.toHaveProperty('day_definitions');
    expect(data.notice).toBe(
      'day_definitions is missing for temperature_max, precipitation, because DWD could not be read.',
    );
  });

  it('is the state of the station when the outlines cannot be read', async () => {
    serve({ down: ['outlines'] });
    const { data } = await get({ ...MAXIMUM, ...PERIOD });
    expect(data.station).not.toHaveProperty('state');
    expect(data.notice).toBe("state is missing, because DWD's state boundaries could not be read.");
    // Nothing of the place data is in the result then.
    expect(data.attribution).toEqual([DATA_CREDIT]);
  });

  it('is an error when it is one of two halves of an archive', async () => {
    serve();
    serveHours('1443', down, [['2026010112', 3, 1, 50]]);
    const error = await errorOf({
      ...FREIBURG,
      elements: ['temperature'],
      end: '2026-12-01',
      interval: 'hour',
      start: '2020-01-01',
    });
    expect(error.reason).toBe('upstream_unavailable');
  });
});

describe('10-minute values', () => {
  const TEN = { ...FREIBURG, elements: ['temperature' as const], interval: '10min' as const };
  const checked = clock('2026-12-22T00:00:00', '2026-12-24T05:50:00', 10, { flag: 11, level: 2 });
  const newest = () =>
    nowAnswer(
      'TU',
      Array.from({ length: 50 }, (_, row) => {
        const time = new Date(Date.UTC(2026, 11, 24) + row * 600_000).toISOString();
        return [time.slice(0, 16).replaceAll(/[-T:]/g, ''), 1001.4, 7.5, 4.5, 92, 4.1];
      }),
    );
  const FLAGS =
    'DWD does not explain some quality flags of 10-minute values, so doubtful ones may not be picked out.';

  it('are the last 6 hours when nothing is said, the unchecked ones marked', async () => {
    serve({ values: { PT10M_T2M: checked } });
    dwd.answer(nowFile('TU', '1443'), newest());
    const { data } = await get(TEN);
    expect(data.period).toEqual({
      end: '2026-12-24T08:10:00Z',
      interval: '10min',
      start: '2026-12-24T02:20:00Z',
      timezone: 'UTC',
    });
    expect(data.elements[0]).toMatchObject({
      coverage: {
        expected: 36,
        first: '2001-11-01T00:00:00Z',
        gap_count: 0,
        last: '2026-12-24T08:10:00Z',
        present: 36,
      },
      source: 'wfs_and_files',
      status: 'complete',
    });
    const rows = data.rows as { preliminary?: true; time: string; values: object }[];
    expect(rows).toHaveLength(36);
    expect(new Set(rows.map(({ time }) => time)).size).toBe(36);
    expect(rows.filter(({ preliminary }) => preliminary).map(({ time }) => time)).toEqual(
      rows.map(({ time }) => time).filter((time) => time >= '2026-12-24T06:00:00Z'),
    );
    expect(rows.at(-1)).toEqual({
      preliminary: true,
      time: '2026-12-24T08:10:00Z',
      values: { temperature: 7.5 },
    });
    expect(data.notice).toBe(FLAGS);
  });

  it('reach up to today when a start is sent, across the end of the inventory', async () => {
    serve({ values: { PT10M_T2M: checked } });
    dwd.answer(nowFile('TU', '1443'), newest());
    const { data } = await get({ ...TEN, limit: 1000, start: 'yesterday' });
    // From 00:10 in Germany yesterday to 08:10 UTC today.
    expect(data.period).toMatchObject({
      end: '2026-12-24T08:10:00Z',
      start: '2026-12-22T23:10:00Z',
    });
    expect(data.elements[0].coverage).toMatchObject({ expected: 199, gap_count: 0, present: 199 });
  });

  it('of the day clocks go back are 150', async () => {
    serve({ values: { PT10M_T2M: clock('2026-10-24T00:00:00', '2026-10-26T12:00:00', 10) } });
    const { data } = await get({ ...TEN, end: '2026-10-25', limit: 1000, start: '2026-10-25' });
    expect(data.rows).toHaveLength(150);
    expect(data.elements[0]).toMatchObject({
      coverage: { expected: 150 },
      source: 'wfs',
      status: 'complete',
    });
  });

  it('say so when the file with the last hours cannot be read', async () => {
    serve({ values: { PT10M_T2M: checked } });
    dwd.answer(nowFile('TU', '1443'), ...times(2, down));
    const { data } = await get({ ...TEN, end: 'today', start: 'today' });
    expect(data.rows.at(-1).time).toBe('2026-12-24T05:50:00Z');
    expect(data.notice).toContain(
      'The file with the last hours of temperature could not be read from DWD, so newer values may exist.',
    );
  });

  it('of 31 German days are served, those of a month with 25 hours on one day included', async () => {
    serve({ values: { PT10M_T2M: [at('2026-10-01T12:00:00', 9)] } });
    const { data } = await get({ ...TEN, end: '2026-10-31', start: '2026-10-01' });
    expect(data.elements[0].coverage.expected).toBe(31 * 144 + 6);
  });

  it('of 32 days are refused before anything is asked of DWD', async () => {
    expect(await errorOf({ ...TEN, end: '2026-12-01', start: '2026-10-31' })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      details: {
        recovery: {
          hint: 'Ask for at most 31 days of 10-minute values per call, or use interval hour or day for a longer period.',
        },
      },
      reason: 'period_too_long',
    });
    expect(dwd.sent).toEqual([]);
  });

  // The period runs to the newest value, here 31 December 2016, and not up to now.
  it('of 31 days up to the end of a record are served without an end', async () => {
    serve({
      values: { PT10M_T2M_X: [at('2016-12-31T12:00:00', 3, { code: '3023' })] },
    });
    const { data } = await get({
      elements: ['temperature_max'],
      interval: '10min',
      start: '2016-12-01',
      station_id: 'cdc:3023',
    });
    expect(data.rows).toHaveLength(1);
  });

  it('of 32 days up to the end of a record are too many', async () => {
    serve();
    const { data } = await call({
      elements: ['temperature_max'],
      interval: '10min',
      start: '2016-11-30',
      station_id: 'cdc:3023',
    });
    expect(data.error).toMatchObject({
      data: { reason: 'period_too_long' },
      message: '2016-11-29T23:10:00Z to 2016-12-31T23:50:00Z is longer than 31 days.',
    });
  });
});

describe('hours of long periods', () => {
  const LONG = {
    ...FREIBURG,
    elements: ['temperature' as const],
    end: '2025-12-31',
    interval: 'hour' as const,
    start: '2023-01-01',
  };

  it('come from the archive files, and the result says that they have no flags', async () => {
    serve();
    const past = [
      ['2023070112', 10, 20.5, 50],
      ['2025123123', 3, 2, 90],
    ];
    serveHours('1443', past, [['2025123123', 1, 2.4, 90]]);
    const { data } = await get({ ...LONG, quality: 'all' });
    expect(data.quality_legend).toEqual({
      flags: [],
      levels: [
        { code: 10, text: 'check finished, all corrections finished' },
        { code: 1, text: 'formal check only' },
      ],
    });
    expect(data.rows).toEqual([
      {
        quality: {
          temperature: { level: 10 },
        },
        time: '2023-07-01T12:00:00Z',
        values: { temperature: 20.5 },
      },
      {
        quality: { temperature: { level: 1 } },
        time: '2025-12-31T23:00:00Z',
        values: { temperature: 2.4 },
      },
    ]);
    expect(data.elements[0].source).toBe('files');
    expect(data.elements[0]).not.toHaveProperty('rows_outside_record');
    expect(data.notice).toBe(
      'Hours of a period longer than 366 days come from archive files, which have no quality flags, so doubtful values are not marked.',
    );
    expect(asked().filter((what) => what.startsWith('PT1H'))).toEqual([]);
  });

  // DWD has ten such series, the rain of the Brocken among them.
  it('come from the map server, flags included, where DWD keeps no archive files', async () => {
    serve({
      series: [['3023', 'PT1H_RR', '2003-10-27T06:00:00', '2026-12-24T07:00:00']],
      values: {
        PT1H_RR: [
          { code: '3023', stamp: '2023-06-22T17:00:00', value: 18.4 },
          { code: '3023', flag: 5, stamp: '2025-07-01T12:00:00', value: 3 },
        ],
      },
    });
    dwd.answer(pastFolder('RR'), pastListing('RR', [pastFileName('RR', '1443')]));
    dwd.answer(recentFile('RR', '3023'), notFound());
    const { data } = await get({ ...LONG, elements: ['precipitation'], station_id: 'cdc:3023' });
    expect(data.elements[0]).toMatchObject({ coverage: { present: 2 }, source: 'wfs' });
    expect(data.rows.map(({ values }: { values: object }) => values)).toEqual([
      { precipitation: 18.4 },
      { precipitation: 3 },
    ]);
    expect(data.rows[1].quality.precipitation).toMatchObject({ flag: 5 });
    expect(data.notice).not.toContain('archive files');
  });
});

describe('hourly gusts and vapour pressure from archive files', () => {
  const FX_LIST: readonly ArchiveStationRow[] = [
    ['01443', '19900701', '20261223', 'Freiburg', 'Baden-Württemberg', 'Frei'],
    ['00757', '19950101', '20261223', 'Buchenbach', 'Baden-Württemberg', 'Frei'],
    ['00706', '19900921', '19920602', 'Eschbach', 'Baden-Württemberg', 'Frei'],
  ];
  const TF_LIST: readonly ArchiveStationRow[] = [
    ['01443', '19750701', '20261223', 'Freiburg', 'Baden-Württemberg', 'Frei'],
    ['07325', '20110901', '20151231', 'Schneefernerhaus', 'Bayern', 'Frei'],
  ];
  const serveArchiveIndex = (
    group: 'FX' | 'TF',
    rows: readonly ArchiveStationRow[],
    pastIds: readonly string[],
    recentIds: readonly string[],
  ) => {
    dwd.answer(stationDescriptionFile(group), stationDescriptionAnswer(rows));
    dwd.answer(
      pastFolder(group),
      pastListing(
        group,
        pastIds.map((id) => pastFileName(group, id, '19900701')),
      ),
    );
    dwd.answer(
      recentFolder(group),
      recentListing(
        group,
        recentIds.map((id) => recentFileName(group, id)),
      ),
    );
  };

  it('serve short hourly wind_gust_max via akt.zip only with an accurate notice (never >366 days) and round-trip text', async () => {
    serve();
    serveArchiveIndex('FX', FX_LIST, ['01443'], ['01443', '00757']);
    dwd.answer(
      recentFile('FX', '1443'),
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'FX_911', from: '19900701', info: 'in UTC' }],
          group: 'FX',
          rows: [
            ['2025062200', 3, 4.4],
            ['2026122321', 1, -999],
            ['2026122322', 1, 10.0],
            ['2026122323', 3, 11.7],
          ],
          station: '1443',
        }),
      ),
    );
    const result = await get({
      elements: ['FX_911'],
      end: '2026-12-23T23:00Z',
      interval: 'hour',
      place: 'Freiburg im Breisgau',
      quality: 'all',
      start: '2026-12-23T21:00Z',
    });
    const { data, text, trailer } = result;
    expect(data.station.id).toBe('cdc:1443');
    expect(data.elements[0]).toMatchObject({
      coverage: { expected: 3, gap_count: 1, present: 2 },
      element: 'wind_gust_max',
      source: 'files',
      status: 'has_gaps',
      summary: { highest: { time: '2026-12-23T23:00:00Z', value: 42.1 }, values_used: 2 },
      unit: 'km/h',
    });
    expect(data.rows).toEqual([
      {
        quality: { wind_gust_max: { level: 1 } },
        time: '2026-12-23T22:00:00Z',
        values: { wind_gust_max: 36 },
      },
      {
        quality: {
          wind_gust_max: { level: 3 },
        },
        time: '2026-12-23T23:00:00Z',
        values: { wind_gust_max: 42.1 },
      },
    ]);
    expect(data.notice).toBe(
      'Hourly values of wind_gust_max come from archive files, which have no quality flags, so doubtful values are not marked.',
    );
    expect(data.notice).not.toContain('366');
    // No WFS measurement or inventory query, and no hist.zip download.
    expect(asked().filter((what) => what.startsWith('PT1H') || what.includes('series'))).toEqual(
      [],
    );
    expect(dwd.sent.map(({ url }) => url.pathname).filter((p) => p.endsWith('_hist.zip'))).toEqual(
      [],
    );
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('skips -99.9 rows in hourly vapor_pressure over a historical window and reports not_measured with source files', async () => {
    serve({
      sites: [
        ...STATIONS,
        ['7325', 'Schneefernerhaus', '2011-09-01', '2015-12-31', '10.9794', '47.4165', '2650'],
      ],
    });
    serveArchiveIndex('TF', TF_LIST, ['01443'], ['01443']);
    dwd.answer(
      recentFile('TF', '1443'),
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'VP_STD', from: '19750701', info: 'in UTC' }],
          group: 'TF',
          rows: [['2026122323', 3, 5.1, 7.3, 2.7, 1003.6, 4.0, 80.7, 1.0]],
          station: '1443',
        }),
      ),
    );
    dwd.answer(
      `${pastFolder('TF')}${pastFileName('TF', '1443', '19900701')}`,
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'VP_STD', from: '19750701', info: 'in UTC' }],
          group: 'TF',
          rows: [
            ['1977092721', 3, 5.1, 6.6, 2.7, 1003.6, 4.0, 80.7, 1.0],
            ['1977092722', 3, -99.9, -99.9, 2.7, 1003.6, 4.0, -99.9, 1.0],
            ['1977092723', 3, 5.2, 6.8, 2.8, 1003.7, 4.1, 81.0, 1.1],
          ],
          station: '1443',
        }),
      ),
    );
    const hist = await get({
      elements: ['VP_STD'],
      end: '1977-09-27T23:00Z',
      interval: 'hour',
      start: '1977-09-27T21:00Z',
      station_id: 'cdc:1443',
    });
    expect(hist.data.elements[0]).toMatchObject({
      coverage: { expected: 3, gap_count: 1, present: 2 },
      element: 'vapor_pressure',
      source: 'files',
      status: 'has_gaps',
      summary: { highest: { value: 6.8 }, lowest: { value: 6.6 }, values_used: 2 },
      unit: 'hPa',
    });
    expect(hist.data.rows).toEqual([
      { time: '1977-09-27T21:00:00Z', values: { vapor_pressure: 6.6 } },
      { time: '1977-09-27T23:00:00Z', values: { vapor_pressure: 6.8 } },
    ]);

    // Schneefernerhaus (Frei without zip) is excluded from TF inventory -> not_measured, source: files, nearest_station_with_element.
    const missing = await get({
      elements: ['vapor_pressure'],
      end: '2026-12-23T23:00Z',
      interval: 'hour',
      start: '2026-12-23T21:00Z',
      station_id: 'cdc:7325',
    });
    expect(missing.data.elements[0]).toMatchObject({
      element: 'vapor_pressure',
      nearest_station_with_element: { id: 'cdc:1443', name: 'Freiburg' },
      source: 'files',
      status: 'not_measured',
    });
    expect(missing.data.notice).not.toContain('archive files');
  });

  it('handles mixed WFS + archive-only hourly call over a short period with accurate per-element sources', async () => {
    serve({
      values: {
        PT1H_T2M: [at('2026-12-23T22:00:00', 5.2), at('2026-12-23T23:00:00', 4.9)],
      },
    });
    serveArchiveIndex('FX', FX_LIST, ['01443'], ['01443', '00757']);
    dwd.answer(
      recentFile('FX', '1443'),
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'FX_911', from: '19900701', info: 'in UTC' }],
          group: 'FX',
          rows: [
            ['2026122322', 3, 10.0],
            ['2026122323', 3, 11.7],
          ],
          station: '1443',
        }),
      ),
    );
    const { data } = await get({
      elements: ['temperature', 'wind_gust_max'],
      end: '2026-12-23T23:00Z',
      interval: 'hour',
      start: '2026-12-23T22:00Z',
      station_id: 'cdc:1443',
    });
    expect(
      data.elements.map(({ element, source }: Record<string, string>) => [element, source]),
    ).toEqual([
      ['temperature', 'wfs'],
      ['wind_gust_max', 'files'],
    ]);
    expect(data.rows).toEqual([
      { time: '2026-12-23T22:00:00Z', values: { temperature: 5.2, wind_gust_max: 36 } },
      { time: '2026-12-23T23:00:00Z', values: { temperature: 4.9, wind_gust_max: 42.1 } },
    ]);
    expect(data.notice).toBe(
      'Hourly values of wind_gust_max come from archive files, which have no quality flags, so doubtful values are not marked.',
    );
  });

  it('names both archive-only elements in the notice when requested together over a short window', async () => {
    serve();
    serveArchiveIndex('FX', FX_LIST, ['01443'], ['01443', '00757']);
    serveArchiveIndex('TF', TF_LIST, ['01443'], ['01443']);
    dwd.answer(
      recentFile('FX', '1443'),
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'FX_911', from: '19900701', info: 'in UTC' }],
          group: 'FX',
          rows: [['2026122323', 3, 10.0]],
          station: '1443',
        }),
      ),
    );
    dwd.answer(
      recentFile('TF', '1443'),
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'VP_STD', from: '19750701', info: 'in UTC' }],
          group: 'TF',
          rows: [['2026122323', 3, 5.1, 7.3, 2.7, 1003.6, 4.0, 80.7, 1.0]],
          station: '1443',
        }),
      ),
    );
    const { data } = await get({
      elements: ['wind_gust_max', 'vapor_pressure'],
      end: '2026-12-23T23:00Z',
      interval: 'hour',
      start: '2026-12-23T23:00Z',
      station_id: 'cdc:1443',
    });
    expect(data.rows).toEqual([
      { time: '2026-12-23T23:00:00Z', values: { vapor_pressure: 7.3, wind_gust_max: 36 } },
    ]);
    expect(data.notice).toBe(
      'Hourly values of wind_gust_max and vapor_pressure come from archive files, which have no quality flags, so doubtful values are not marked.',
    );
  });
});

describe('hours of sunshine', () => {
  it('are hours, with the nights left out and the last day in true solar time named', async () => {
    serve({
      values: {
        PT1H_SD: [
          ...clock('2002-06-30T03:00:00', '2002-06-30T20:00:00', 60).map((row, hour) => ({
            ...row,
            value: hour === 9 ? 45 : 60,
          })),
          ...clock('2002-07-01T03:00:00', '2002-07-01T13:00:00', 60),
        ],
      },
    });
    const { data } = await get({
      ...FREIBURG,
      elements: ['sunshine'],
      end: '2002-07-01',
      interval: 'hour',
      start: '2002-06-30',
    });
    expect(data.elements[0]).toMatchObject({
      coverage: {
        expected: 36,
        gaps: [{ from: '2002-07-01T14:00:00Z', missing: 7, to: '2002-07-01T20:00:00Z' }],
        present: 29,
      },
      status: 'has_gaps',
      unit: 'h',
    });
    expect(data.rows[9]).toEqual({ time: '2002-06-30T12:00:00Z', values: { sunshine: 0.75 } });
    expect(data.notice).toBe(
      'Hours of sunshine up to 2002-06-30 are stamped in true solar time, 25 to 60 minutes ahead of UTC.',
    );
  });

  it.each([
    [['definitions'] as const, true],
    [[] as const, false],
  ])('say when it is not known which clock they follow: %j', async (down, isSaid) => {
    serve({ down, values: { PT1H_SD: clock('2026-07-01T03:00:00', '2026-07-01T20:00:00', 60) } });
    const { data } = await get({
      ...FREIBURG,
      elements: ['sunshine'],
      end: '2026-07-01',
      interval: 'hour',
      start: '2026-07-01',
    });
    expect(data.rows).toHaveLength(18);
    expect(data.notice).toBe(
      isSaid
        ? "Whether hours of sunshine are stamped in true solar time is not known, because DWD's definitions could not be read."
        : undefined,
    );
  });
});

describe('what else a result says of the period', () => {
  it('does not count overlapping site records as moves', async () => {
    serve({
      sites: [...STATIONS, ['1443', 'Freiburg', '2026-12-21', '2026-12-22', '7.85', '48', '269']],
    });
    const { data, trailer } = await get({ ...MAXIMUM, start: '2026-12-21', end: '2026-12-21' });
    expect(data.relocations).toHaveLength(2);
    for (const surface of [data.notice, trailer]) {
      expect(surface).toContain('overlap');
      expect(surface).toContain('2026-12-21');
      expect(surface).not.toContain('moved');
    }
  });

  it('reports real moves alongside clipped overlap dates when both occur in the period', async () => {
    const hersfeld: readonly SiteRow[] = [
      ['2171', 'Hersfeld, Bad', '1884-05-01', '1932-12-31', '9.7092', '50.8666', '215'],
      ['2171', 'Hersfeld, Bad', '1933-01-01', '1961-06-22', '9.7007', '50.8616', '203'],
      ['2171', 'Hersfeld, Bad', '1952-09-01', '1953-07-31', '9.7077', '50.8683', '215.81'],
      ['2171', 'Hersfeld, Bad', '1961-06-23', '1994-12-20', '9.7159', '50.8716', '212'],
      ['2171', 'Hersfeld, Bad', '1994-12-21', '2006-05-16', '9.7376', '50.8519', '272.2'],
      ['2171', 'Hersfeld, Bad', '2006-05-17', '2027-12-31', '9.7377', '50.8520', '272.2'],
    ];
    serve({
      series: [...RECORDS, ['2171', 'P1D_T2M_X', '1949-01-01T00:00:00', NEWEST_DAY]],
      sites: [...STATIONS, ...hersfeld],
      values: {
        P1D_T2M_X: [
          at('1950-01-01', 2, { code: '2171' }),
          at('1953-01-01', 1, { code: '2171' }),
          at('1960-01-01', 3, { code: '2171' }),
          at('2025-12-31', 4, { code: '2171' }),
        ],
      },
    });
    const base = { elements: ['temperature_max'], limit: 1, station_id: 'cdc:2171' };

    const full = await get({ ...base, start: '1950', end: '2025' });
    expect(full.data.relocations).toHaveLength(5);
    for (const surface of [full.data.notice, full.trailer]) {
      expect(surface).toContain('The station moved 3 times in this period.');
      expect(surface).toContain('1952-09-01 to 1953-07-31');
      expect(surface).toContain('overlap');
    }

    const movesOnly = await get({ ...base, start: '1960', end: '2025' });
    expect(movesOnly.data.relocations).toHaveLength(4);
    for (const surface of [movesOnly.data.notice, movesOnly.trailer]) {
      expect(surface).toContain('The station moved 3 times in this period.');
      expect(surface).not.toContain('overlap');
    }

    const overlapOnly = await get({ ...base, start: '1950', end: '1955' });
    expect(overlapOnly.data.relocations).toHaveLength(2);
    for (const surface of [overlapOnly.data.notice, overlapOnly.trailer]) {
      expect(surface).toContain('1952-09-01 to 1953-07-31');
      expect(surface).toContain('overlap');
      expect(surface).not.toContain('moved');
    }

    const clipped = await get({ ...base, start: '1953', end: '2025' });
    for (const surface of [clipped.data.notice, clipped.trailer]) {
      expect(surface).toContain('The station moved 3 times in this period.');
      expect(surface).toContain('1953-01-01 to 1953-07-31');
    }
  });

  it('names multiple overlap ranges under one longer site in chronological order', async () => {
    const brocken: readonly SiteRow[] = [
      ['722', 'Brocken', '1913-10-11', '1940-08-31', '10.6155', '51.7996', '1140'],
      ['722', 'Brocken', '1940-09-01', '2027-12-31', '10.6183', '51.7986', '1134.68'],
      ['722', 'Brocken', '1945-04-20', '1948-10-19', '10.6151', '51.8004', '1140'],
      ['722', 'Brocken', '1997-06-04', '1997-10-15', '10.6176', '51.7989', '1135.8'],
    ];
    serve({
      series: [...RECORDS, ['722', 'P1D_T2M_X', '1913-10-11T00:00:00', NEWEST_DAY]],
      sites: [...STATIONS, ...brocken],
      values: { P1D_T2M_X: [at('1940-01-01', 0, { code: '722' })] },
    });
    const { data, trailer } = await get({
      elements: ['temperature_max'],
      end: '2025',
      limit: 1,
      start: '1930',
      station_id: 'cdc:722',
    });
    for (const surface of [data.notice, trailer]) {
      expect(surface).toContain('The station moved once in this period.');
      expect(surface).toContain('1945-04-20 to 1948-10-19 and 1997-06-04 to 1997-10-15');
    }
  });

  it.each([
    ['2006-11-01', '2006-11-30', 'The station moved once in this period.', 2],
    ['1958-08-17', '1988-11-23', 'The station moved 3 times in this period.', 4],
  ])('moves from %s to %s', async (start, end, sentence, count) => {
    serve();
    const { data } = await get({ ...MAXIMUM, end, start });
    expect(data.notice).toContain(sentence);
    expect(data.relocations).toHaveLength(count);
    expect(data.relocations.at(-2)).toMatchObject(
      count === 2
        ? { elevation_m: 269, from: '1988-11-23', latitude: 48.0007, to: '2006-11-22' }
        : { elevation_m: 269, from: '1967-11-17', latitude: 48.0006, to: '1988-11-22' },
    );
  });

  it('a change of the day, once it lies inside', async () => {
    const sentence = 'What counts as a day changed within this period; see day_definitions.';
    serve();
    const across = await get({ ...MAXIMUM, end: '2001-04-01', start: '2001-03-31' });
    expect(across.data.notice).toContain(sentence);
    expect(across.data.elements[0].day_definitions).toHaveLength(2);
    const after = await get({ ...MAXIMUM, end: '2001-04-30', start: '2001-04-01' });
    expect(after.data.notice).not.toContain(sentence);
  });

  it('that monthly and yearly extremes are means', async () => {
    serve({ values: { P1M_T2M_X: [at('2026-11-01', 8)], P1Y_T2M_N: [at('2025-01-01', 7)] } });
    const month = await get({ ...MAXIMUM, end: '2026-11', interval: 'month', start: '2026-11' });
    expect(month.data).toMatchObject({
      notice: 'Values are means of the daily maxima, not the highest temperature.',
      rows: [{ time: '2026-11', values: { temperature_max: 8 } }],
    });
    expect(month.data.elements[0].meaning).toBe(
      'mean of the daily maximum temperatures of the month',
    );
    const year = await get({
      ...FREIBURG,
      elements: ['temperature_min'],
      end: '2025',
      interval: 'year',
      start: '2025',
    });
    expect(year.data).toMatchObject({
      notice: 'Values are means of the daily minima, not the lowest temperature.',
      rows: [{ time: '2025', values: { temperature_min: 7 } }],
    });
  });

  it('that a place was meant, with the station chosen for it', async () => {
    serve();
    const { data } = await get({
      elements: ['temperature_max'],
      end: '2026-12-23',
      place: 'Freiburg im Breisgau',
      start: '2026-12-01',
    });
    expect(data.resolved).toMatchObject({ kind: 'municipality', name: 'Freiburg im Breisgau' });
    expect(data.station).toMatchObject({ distance_km: 3.4, id: 'cdc:1443' });
    expect(data.station.chosen_because).toContain('2026-12-01 to 2026-12-23');
  });

  /** With a station nearer to Freiburg than cdc:1443, whose short record of daily maxima ends on a day. */
  const withWiehre = (last: string, others: readonly MeasuredRow[] = []): World => ({
    series: [...RECORDS, ['99', 'P1D_T2M_X', '2019-01-01T00:00:00', last]],
    sites: [
      ...STATIONS,
      ['99', 'Freiburg-Wiehre', '2019-01-01', '2026-12-31', '7.85', '47.99', '280'],
    ],
    values: {
      P1D_T2M_X: [...daily('2026-10-01', last.slice(0, 10), { code: '99' }), ...others],
    },
  });

  it.each([
    ['without dates', {}],
    ['with a start', { start: '2026-12-01' }],
  ])('the nearest station with the values, however short its record, %s', async (_, dates) => {
    serve(withWiehre(NEWEST_DAY));
    const { data } = await get({
      elements: ['temperature_max'],
      place: 'Freiburg im Breisgau',
      ...dates,
    });
    expect(data.station.id).toBe('cdc:99');
    expect(data.station.alternatives[0].id).toBe('cdc:1443');
    expect(data).not.toHaveProperty('notice');
  });

  describe('the nearest station, though its newest value is two days older than that of others', () => {
    const LATE = withWiehre('2026-12-21T00:00:00', daily('2026-10-01', '2026-12-23'));
    const TOWN = { elements: ['temperature_max' as const], place: 'Freiburg im Breisgau' };
    const NOTICE =
      'Freiburg-Wiehre has daily temperature_max up to 2026-12-21, other stations up to 2026-12-23.';

    it.each([
      ['without dates', {}, '2026-11-21', 31],
      ['with a start', { start: '2026-12-12' }, '2026-12-12', 10],
    ])('%s, with a word on it', async (_, dates, start, present) => {
      serve(LATE);
      const { data, trailer } = await get({ ...TOWN, ...dates });
      expect(data).toMatchObject({
        elements: [{ coverage: { expected: present, present }, status: 'complete' }],
        notice: NOTICE,
        period: { end: '2026-12-21', start },
        station: { alternatives: [{ id: 'cdc:1443', last: '2026-12-23' }, {}], id: 'cdc:99' },
      });
      expect(trailer.replaceAll('\\', '')).toContain(NOTICE);
    });

    it.each([
      ['precipitation first', ['precipitation', 'temperature_max'], '2026-12-23'],
      ['both late', ['temperature_max', 'precipitation'], '2026-12-22'],
    ] as const)('compares every element with its own inventory, %s', async (_, elements, last) => {
      serve({
        ...LATE,
        series: [
          ...(LATE.series ?? []),
          ['99', 'P1D_RR', '2019-01-01T00:00:00', `${last}T00:00:00`],
        ],
        values: { ...LATE.values, P1D_RR: daily('2026-10-01', last, { code: '99' }) },
      });
      const { data, trailer } = await get({ ...TOWN, elements: [...elements] });
      expect(data.station.id).toBe('cdc:99');
      expect(data.period.end).toBe(last);
      const rain =
        'Freiburg-Wiehre has daily precipitation up to 2026-12-22, other stations up to 2026-12-23.';
      for (const text of [data.notice, trailer.replaceAll('\\', '')]) {
        expect(text.split(NOTICE)).toHaveLength(2);
        expect(text.split(rain)).toHaveLength(last === '2026-12-22' ? 2 : 1);
      }
    });

    it('with the same word when another element of it is newer and sets the end', async () => {
      serve({
        ...LATE,
        series: [...(LATE.series ?? []), ['99', 'P1D_RR', '2019-01-01T00:00:00', NEWEST_DAY]],
        values: { ...LATE.values, P1D_RR: daily('2026-10-01', '2026-12-23', { code: '99' }) },
      });
      const { data } = await get({ ...TOWN, elements: ['temperature_max', 'precipitation'] });
      expect(data).toMatchObject({ period: { end: '2026-12-23' }, station: { id: 'cdc:99' } });
      expect(data.notice).toContain('temperature_max: The newest value is 2026-12-21;');
      expect(data.notice).toContain(NOTICE);
    });

    it.each([
      ['a start after its newest value', { start: '2026-12-22' }],
      ['a start since which it lacks half of the days', { start: '2026-12-20' }],
      ['an end', { end: '2026-12-23' }],
    ])('but not with %s', async (_, dates) => {
      serve(LATE);
      const { data } = await get({ ...TOWN, ...dates });
      expect(data.station.id).toBe('cdc:1443');
      expect(data).not.toHaveProperty('notice');
    });

    it('and its own newest value is named when that is older than the start', async () => {
      serve({
        series: [
          ['1443', 'P1D_T2M_X', '1881-01-01T00:00:00', '2026-12-21T00:00:00'],
          ['3023', 'P1D_T2M_X', '1951-01-01T00:00:00', NEWEST_DAY],
        ],
        values: { P1D_T2M_X: daily('2026-10-01', '2026-12-21') },
      });
      const { data } = await get({ ...TOWN, start: '2026-12-22' });
      expect(data).toMatchObject({
        elements: [{ coverage: { last: '2026-12-21' }, status: 'not_published_yet' }],
        period: { end: '2026-12-22', start: '2026-12-22' },
        station: { id: 'cdc:1443' },
      });
      expect(data.notice).toContain(
        'Freiburg has daily temperature_max up to 2026-12-21, other stations up to 2026-12-23.',
      );
    });

    it('and no time is named for others by 10 minutes, where the inventory is a day behind them', async () => {
      const wiehre = { code: '99' };
      serve({
        ...LATE,
        series: [...RECORDS, ['99', 'PT10M_T2M', '2019-01-01T00:00:00', '2026-12-22T07:50:00']],
        values: { PT10M_T2M: clock('2026-12-22T07:00:00', '2026-12-22T07:50:00', 10, wiehre) },
      });
      dwd.answer(nowFile('TU', '99'), ...times(4, down));
      const { data } = await get({
        ...TOWN,
        elements: ['temperature'],
        interval: '10min',
        start: '2026-12-14',
      });
      expect(data.station.id).toBe('cdc:99');
      expect(data.notice).toContain(
        'Freiburg-Wiehre has 10-minute temperature up to 2026-12-22T07:50:00Z, other stations have newer values.',
      );
    });

    it('and nothing is said of others when the station was requested', async () => {
      serve(LATE);
      const { data } = await get({ elements: ['temperature_max'], station_id: 'cdc:99' });
      expect(data.period.end).toBe('2026-12-21');
      expect(data).not.toHaveProperty('notice');
    });
  });
});

describe('hours of cloud cover with the code -1', () => {
  const ZUGSPITZE = {
    elements: ['cloud_cover' as const],
    end: '2005-01-01T05:00Z',
    interval: 'hour' as const,
    start: '2005-01-01T00:00Z',
    station_id: 'cdc:5792',
  };
  /** One value an hour from 00:00 UTC on. */
  const hours = (...values: readonly number[]) =>
    values.map((value, hour) => at(`2005-01-01T0${hour}:00:00`, value, { code: '5792' }));

  it('are in no figure of the summary, which both surfaces say, and stay in the rows', async () => {
    serve({ values: { PT1H_N: hours(-1, -1, 8, -1, 6, 7) } });
    const { data, text, trailer } = await get(ZUGSPITZE);
    expect(data.elements[0]).toMatchObject({
      meaning:
        'share of the sky covered by cloud, one observation an hour; -1, and rarely 9, is a code and no amount, mostly for fog, though automatic stations often give it without fog',
      summary: {
        lowest: { time: '2005-01-01T04:00:00Z', value: 6 },
        mean: 7,
        values_coded: 3,
        values_doubtful: 0,
        values_expected: 6,
        values_used: 3,
      },
    });
    expect(data.rows.map(({ values }: { values: object }) => values)).toContainEqual({
      cloud_cover: -1,
    });
    expect(data.notice).toContain('cloud_cover is -1 in 3 hours of this period.');
    expect(trailer).toContain('in 3 hours of this period');
    expect(text).toContain('**Hours with a code left out:** 3');
    expect(text).toContain('they rest on 3 of the 6 values the period should have.');
  });

  it('leave no summary when there are no others, and the notice says why', async () => {
    serve({ values: { PT1H_N: hours(-1, -1, -1, -1, -1, -1) } });
    const { data } = await get(ZUGSPITZE);
    expect(data.elements[0]).not.toHaveProperty('summary');
    expect(data.elements[0].status).toBe('complete');
    expect(data.notice).toContain('No usable value is left for a summary.');
  });

  it('are counted, not called all hours, when some hours are missing', async () => {
    serve({ values: { PT1H_N: hours(-1, -1, -1) } });
    const { data } = await get(ZUGSPITZE);
    expect(data.elements[0]).toMatchObject({ coverage: { present: 3 }, status: 'has_gaps' });
    expect(data.notice).toContain('cloud_cover is -1 in 3 hours of this period.');
  });

  it('are not mentioned when there are none', async () => {
    serve({ values: { PT1H_N: hours(8, 7, 6, 5, 4, 3) } });
    const { data, text } = await get(ZUGSPITZE);
    expect(data.elements[0].summary).not.toHaveProperty('values_coded');
    expect(data).not.toHaveProperty('notice');
    expect(text).not.toContain('Hours with the code');
  });
});

describe('pages', () => {
  const NOVEMBER = { ...MAXIMUM, end: '2026-11-30', start: '2026-11-01' };
  const timesIn = (data: Record<string, any>): string[] =>
    data.rows.map(({ time }: { time: string }) => time);
  const DAYS = daily('2026-11-01', '2026-11-30').map(({ stamp }) => stamp);

  it.each([
    ['oldest_first', DAYS],
    ['newest_first', DAYS.toReversed()],
  ] as const)('follow on each other without a row lost or twice, %s', async (order, expected) => {
    serve();
    const found: string[] = [];
    let offset: number | undefined = 0;
    const sizes: number[] = [];
    while (offset !== undefined) {
      const { data } = await get({ ...NOVEMBER, limit: 12, offset, order });
      expect(data.totalCount).toBe(30);
      // Coverage is that of the period, whatever the page.
      expect(data.elements[0].coverage).toMatchObject({ expected: 30, present: 30 });
      sizes.push(data.rows.length);
      found.push(...timesIn(data));
      expect(data.truncated).toBe(data.next_offset === undefined ? undefined : true);
      if (data.next_offset !== undefined) {
        expect(data).toMatchObject({ cap: 12, next_offset: offset + 12, shown: 12 });
      }
      offset = data.next_offset;
    }
    expect(sizes).toEqual([12, 12, 6]);
    expect(found).toEqual(expected);
  });

  it('are 50 rows when no limit is sent', async () => {
    serve();
    const { data } = await get({ ...MAXIMUM, end: '2026-12-19', start: '2026-10-01' });
    expect(data).toMatchObject({ cap: 50, next_offset: 50, shown: 50, totalCount: 80 });
    expect(data.rows).toHaveLength(50);
  });

  it('end without a next one when the last row is the last of the page', async () => {
    serve();
    const { data } = await get({ ...NOVEMBER, limit: 10, offset: 20 });
    expect(timesIn(data).at(-1)).toBe('2026-11-30');
    expect(data).not.toHaveProperty('next_offset');
    expect(data).not.toHaveProperty('truncated');
  });

  it.each([
    [30, 'oldest_first'],
    [30, 'newest_first'],
    [500, 'newest_first'],
  ] as const)('are empty at offset %i, past the end, %s', async (offset, order) => {
    serve();
    const { data } = await get({ ...NOVEMBER, offset, order });
    expect(data).toMatchObject({
      notice: `offset ${offset} is past the end: the period has 30 rows.`,
      rows: [],
      totalCount: 30,
    });
    expect(data).not.toHaveProperty('next_offset');
  });

  describe('at the maximum', () => {
    // 1,200 days.
    const LONG = { ...MAXIMUM, end: '2025-04-14', start: '2022-01-01' };
    const values = { P1D_T2M_X: daily('2022-01-01', '2025-04-14') };

    it('hold 1,000 rows, and a larger limit is served as that with a word on it', async () => {
      serve({ values });
      const most = await get({ ...LONG, limit: 1000 });
      expect(most.data).toMatchObject({ next_offset: 1000, shown: 1000, totalCount: 1200 });
      expect(most.data).not.toHaveProperty('notice');
      const more = await get({ ...LONG, limit: 1001 });
      expect(more.data).toMatchObject({
        cap: 1000,
        next_offset: 1000,
        notice: "limit 1001 is above this tool's maximum of 1000; 1000 were returned.",
        shown: 1000,
      });
      expect(more.data.rows).toEqual(most.data.rows);
    });

    it('are refused above 1,000 when limits are not clamped', async () => {
      vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
      await startTool();
      serve({ values });
      const most = await get({ ...LONG, limit: 1000 });
      expect(most.data.rows).toHaveLength(1000);
      const error = await errorOf({ ...LONG, limit: 1001 });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'limit_too_large',
      });
      expect(error.message).toContain('1000');
    });
  });
});

describe('quality', () => {
  const RATED = {
    P1D_T2M_X: [
      at('2026-12-19', 1, { flag: 5, level: 3 }),
      at('2026-12-20', 2, { flag: 7, level: 1 }),
      at('2026-12-21', 3, { flag: 9, level: 10 }),
      at('2026-12-22', 4, { flag: '', level: -999 }),
      at('2026-12-23', 5, { flag: 3, level: 4 }),
    ],
  };
  const DAYS = { ...MAXIMUM, end: '2026-12-23', start: '2026-12-19' };
  const qualityIn = ({ rows }: Record<string, any>) =>
    rows.map(({ quality }: Record<string, any>) => quality?.temperature_max);
  it('explains only the codes on this page and skips pages without ratings', async () => {
    serve({ values: RATED });
    const input = { ...DAYS, limit: 1, quality: 'all' as const };
    const { data, text } = await get({ ...input, offset: 2 });
    expect(data.quality_legend).toEqual({
      flags: [{ code: 9, text: 'not explained by DWD' }],
      levels: [{ code: 10, text: 'check finished, all corrections finished' }],
    });
    expect(text).toContain('flag 9; level 10');
    expect(text.match(/not explained by DWD/g)).toHaveLength(1);
    for (const offset of [3, 5]) {
      const page = await get({ ...input, offset });
      expect(page.data).not.toHaveProperty('quality_legend');
      expect(page.text).not.toContain('Quality legend');
    }
  });

  const OBJECTED = { flag: 5, level: 3 };
  const FORMALLY = { flag: 7, level: 1 };

  it('is given for doubtful values alone, whose values stand all the same', async () => {
    serve({ values: RATED });
    const { data } = await get(DAYS);
    expect(qualityIn(data)).toEqual([OBJECTED, FORMALLY, undefined, undefined, undefined]);
    expect(data.quality_legend).toEqual({
      flags: [
        { code: 5, text: 'objected to' },
        { code: 7, text: 'formally objected to' },
      ],
      levels: [
        { code: 3, text: 'automatic check and correction' },
        { code: 1, text: 'formal check only' },
      ],
    });
    expect(data.rows.map(({ values }: any) => values.temperature_max)).toEqual([1, 2, 3, 4, 5]);
  });

  it('is given for every value that has any with quality all', async () => {
    serve({ values: RATED });
    const { data } = await get({ ...DAYS, quality: 'all' });
    expect(qualityIn(data)).toEqual([
      OBJECTED,
      FORMALLY,
      { flag: 9, level: 10 },
      undefined,
      { flag: 3, level: 4 },
    ]);
    expect(data.quality_legend.flags).toContainEqual({
      code: 3,
      text: 'confirmed, objection rejected',
    });
    expect(data.quality_legend.levels).toContainEqual({ code: 4, text: 'not explained by DWD' });
  });
});

describe('a SQL table', () => {
  it('that cannot be made leaves the page as it is, with a word on it', async () => {
    serve();
    const input = { ...MAXIMUM, end: '2026-11-30', start: '2026-11-01' };
    const plain = await get(input);
    const { data } = await get({ ...input, stage: true });
    expect(data).toEqual({
      ...plain.data,
      notice:
        'SQL tables are not available on this server, so this result has none. Where next_offset is given, page with offset instead.',
    });
    expect(data).not.toHaveProperty('table');
  });
});

describe('a call that cannot be answered', () => {
  const TEMPERATURE = { elements: ['temperature_max' as const] };
  const { ValidationError } = JsonRpcErrorCode;

  it.each<[string, string, Input]>([
    ['no place at all', 'location_missing', TEMPERATURE],
    ['a blank place', 'location_missing', { ...TEMPERATURE, place: '  ' }],
    [
      'a place and coordinates',
      'location_conflict',
      { ...TEMPERATURE, latitude: 48, longitude: 7.8, place: 'Köln' },
    ],
    ['one coordinate', 'location_conflict', { ...TEMPERATURE, latitude: 48 }],
    ['a name many towns have', 'place_ambiguous', { ...TEMPERATURE, place: 'Neustadt' }],
    ['a whole state', 'place_too_broad', { ...TEMPERATURE, place: 'Bayern' }],
    [
      'an element without hours',
      'element_not_in_interval',
      { ...FREIBURG, elements: ['snow_depth'], interval: 'hour' },
    ],
    ['a day that does not exist', 'invalid_date', { ...MAXIMUM, start: '2026-02-30' }],
    ['a word that is no date', 'invalid_date', { ...MAXIMUM, end: 'gestern' }],
    [
      'a start after the end',
      'invalid_date',
      { ...MAXIMUM, end: '2026-12-01', start: '2026-12-02' },
    ],
    [
      'an hour clocks skip',
      'invalid_date',
      { ...FREIBURG, elements: ['temperature'], interval: 'hour', start: '2026-03-29T02:30' },
    ],
    [
      'a period in which no value ends',
      'invalid_date',
      {
        ...FREIBURG,
        elements: ['temperature'],
        end: '2026-12-01T10:50',
        interval: 'hour',
        start: '2026-12-01T10:10',
      },
    ],
  ])('for %s is refused as %s, before DWD is asked', async (_, reason, input) => {
    expect(await errorOf(input)).toMatchObject({ code: ValidationError, reason });
    expect(dwd.sent).toEqual([]);
  });

  it.each([
    ['hour', 'No hourly value ends between start and end. They end on the full hour.'],
    [
      '10min',
      'No 10-minute value ends between start and end. They end every ten minutes, on the hour and at 10, 20, 30, 40 and 50 minutes past.',
    ],
  ] as const)(
    'for minutes without a value of interval %s says when they end',
    async (interval, message) => {
      const minutes = { end: '2026-12-01T10:18', start: '2026-12-01T10:12' };
      const error = await errorOf({ ...FREIBURG, elements: ['temperature'], interval, ...minutes });
      expect(error).toMatchObject({ message, reason: 'invalid_date' });
    },
  );

  it('for a place that does not exist', async () => {
    dwd.answer(STATION_LIST, () => stationListAnswer(PAIRS));
    expect(await errorOf({ ...TEMPERATURE, place: 'Entenhausen' })).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      reason: 'place_not_found',
    });
  });

  it('for coordinates outside Germany', async () => {
    dwd.answer(MAPS, ...times(4, cellsAnswer({})));
    expect(await errorOf({ ...TEMPERATURE, latitude: 40, longitude: -20 })).toMatchObject({
      code: ValidationError,
      reason: 'outside_germany',
    });
  });

  it('for a station that does not exist', async () => {
    serve();
    expect(await errorOf({ ...TEMPERATURE, station_id: 'cdc:99999' })).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      reason: 'station_not_found',
    });
  });

  it('for a number that is a climate station and another forecast point', async () => {
    serve();
    dwd.answer(CATALOGUE, () => catalogueAnswer());
    dwd.answer(STATION_LIST, () => stationListAnswer(PAIRS));
    expect(await errorOf({ ...TEMPERATURE, station_id: '10510' })).toMatchObject({
      code: ValidationError,
      reason: 'station_id_ambiguous',
    });
  });

  it('for a place without a station near it', async () => {
    serve({ series: [['2115', 'P1D_F', '1952-05-01T00:00:00', NEWEST_DAY]] });
    expect(
      await errorOf({ elements: ['wind_speed'], place: 'Freiburg im Breisgau' }),
    ).toMatchObject({ code: JsonRpcErrorCode.NotFound, reason: 'no_station_nearby' });
  });

  it('for values in another unit', async () => {
    const kelvin = valuesAnswer('P1D_T2M_X', [at('2026-12-23', 280)], 'K');
    serve({ instead: { P1D_T2M_X: [kelvin] } });
    expect(await errorOf(MAXIMUM)).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      reason: 'upstream_changed',
    });
  });

  it('for too many calls at once, with the time to wait', async () => {
    const ofYear = (year: number): Input => ({
      ...FREIBURG,
      elements: ['temperature'],
      end: `${year}-07-25`,
      interval: 'hour',
      start: `${year}-07-25`,
    });
    const hours = measurementAnswer({ PT1H_T2M: [at('1960-07-25T12:00:00', 20)] });
    serve({ instead: { PT1H_T2M: [hours, ...Array(44).fill(never)] } }, 60);
    // The lists are there for all after a first call.
    await get(ofYear(1960));
    const caller = new AbortController();
    const calls = Array.from({ length: 44 }, (_, more) =>
      track(call(ofYear(1961 + more), caller.signal)),
    );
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
    serve({ instead: { P1D_RR: [never], P1D_T2M_X: [never] } });
    const caller = new AbortController();
    const cancelled = track(call(BOTH, caller.signal));
    await pass(1000);
    const measured = dwd.sent.filter(({ url }) => askedFor(url).startsWith('P1D_'));
    expect(measured).toHaveLength(2);
    expect(measured.map(({ request }) => request.signal.aborted)).toEqual([false, false]);
    caller.abort();
    await pass(0);
    expect(measured.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
    expect(cancelled.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

/** The result that the text says, with every value as text. What the text gives as not available is left out. */
function readBack(blocks: readonly ReadBlock[], quote: ReadBlock | undefined, trailer: string) {
  type Fields = Record<string, any>;
  const ABSENT = 'not available';
  const facts = (items: readonly ReadItem[], names: Readonly<Record<string, string>>): Fields =>
    Object.fromEntries(
      items
        .filter(({ text }) => text !== ABSENT)
        .map(({ label = '', text }) => [names[label] ?? label, text]),
    );
  const table = (block: ReadBlock & { kind: 'table' }, names: Readonly<Record<string, string>>) =>
    block.rows.map((cells) =>
      Object.fromEntries(
        cells
          .map((cell, at) => [names[block.header[at] ?? ''] ?? block.header[at], cell] as const)
          .filter(([, cell]) => cell !== ABSENT),
      ),
    );
  const withoutUnit = (text: string, unit: string) => {
    expect(text.endsWith(` ${unit}`)).toBe(true);
    return text.slice(0, -unit.length - 1);
  };
  const STATION = {
    'Chosen because': 'chosen_because',
    'Distance (km)': 'distance_km',
    'Elevation (m)': 'elevation_m',
    First: 'first',
    Id: 'id',
    Last: 'last',
    Latitude: 'latitude',
    Longitude: 'longitude',
    Name: 'name',
    State: 'state',
  };
  const near = ({ Distance, Elevation, ...fields }: Fields): Fields => ({
    ...fields,
    ...(Distance && { distance_km: withoutUnit(Distance, 'km') }),
    elevation_m: withoutUnit(Elevation, 'm'),
  });

  const elements: Fields[] = [];
  const result: Fields = { attribution: [], elements, relocations: [], rows: [] };
  let heading = '';
  let isCalledPartial = false;
  let label = '';
  const current = (): Fields => elements.at(-1) ?? {};
  for (const block of blocks) {
    if (block.kind === 'heading') {
      heading = block.text;
      label = '';
      isCalledPartial = false;
      const [, element] = /^Element (.*)$/.exec(heading) ?? [];
      if (element) elements.push({ element });
      if (heading === 'Station') result.station = { alternatives: [] };
    } else if (block.kind === 'paragraph') {
      label = block.label ?? '';
      isCalledPartial = block.text.startsWith('These figures are partial: ');
      if (label === 'Next offset') result.next_offset = block.text;
      if (block.text === 'DWD gives no definition for this period.') current().day_definitions = [];
    } else if (block.kind === 'list') {
      if (heading === 'Measurements') {
        const { not_read, ...period } = facts(block.items, {
          'Elements not read': 'not_read',
          End: 'end',
          Interval: 'interval',
          Start: 'start',
          'Times are': 'timezone',
        });
        result.period = period;
        result.elements_not_read = not_read === 'none' ? [] : not_read.split(', ');
      } else if (heading === 'Place') {
        const { also_matches, ...place } = facts(block.items, {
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
      } else if (heading === 'Station') {
        const { 'Other stations': _none, ...fields } = facts(block.items, STATION);
        Object.assign(result.station, near(fields));
      } else if (heading.startsWith('Element ')) {
        if (label === 'Nearest station with the element') {
          current().nearest_station_with_element = near(facts(block.items, STATION));
        } else {
          Object.assign(
            current(),
            facts(block.items, {
              Meaning: 'meaning',
              'Rows outside the record, left out': 'rows_outside_record',
              Source: 'source',
              Status: 'status',
              Unit: 'unit',
            }),
          );
        }
      } else if (heading.startsWith('Summary of ')) {
        const { element, unit } = current();
        expect(heading).toBe(`Summary of ${element} over the whole period`);
        const { highest, highest_at, lowest, lowest_at, mean, total, ...counts } = facts(
          block.items,
          {
            'Doubtful values left out': 'values_doubtful',
            'Hours with a code left out': 'values_coded',
            Highest: 'highest',
            'Highest at': 'highest_at',
            Lowest: 'lowest',
            'Lowest at': 'lowest_at',
            Mean: 'mean',
            Total: 'total',
            'Values a complete period has': 'values_expected',
            'Values used': 'values_used',
          },
        );
        // Who reads the text alone is told in words that a sum is not the whole one.
        expect(isCalledPartial).toBe(Number(counts.values_used) < Number(counts.values_expected));
        current().summary = {
          ...counts,
          ...(total !== undefined && { total: withoutUnit(total, unit) }),
          highest: { time: highest_at, value: withoutUnit(highest, unit) },
          lowest: { time: lowest_at, value: withoutUnit(lowest, unit) },
          mean: withoutUnit(mean, unit),
        };
      } else if (heading.startsWith('Coverage of ')) {
        expect(heading).toBe(`Coverage of ${current().element}`);
        current().coverage = {
          gaps: [],
          ...facts(block.items, {
            First: 'first',
            Gaps: 'gap_count',
            Last: 'last',
            'Values expected': 'expected',
            'Values present': 'present',
          }),
        };
      } else if (heading === 'Credits') {
        result.attribution = block.items.map(({ text }) => text);
      }
    } else if (block.kind === 'table') {
      if (heading === 'Station') result.station.alternatives = table(block, STATION);
      else if (heading.startsWith('Summary of ')) {
        current().summary.day_counts = table(block, { 'Days counted': 'measure', Number: 'days' });
      } else if (heading.startsWith('Coverage of ')) {
        current().coverage.gaps = table(block, {
          'Gap from': 'from',
          'Gap to': 'to',
          'Values missing': 'missing',
        });
      } else if (heading === 'What a day covers') {
        current().day_definitions = table(block, {
          'As DWD gives it': 'text',
          Covers: 'covers',
          From: 'from',
          To: 'to',
        });
      } else if (heading.startsWith('Locations')) {
        result.relocations = table(block, {
          'Elevation (m)': 'elevation_m',
          From: 'from',
          Latitude: 'latitude',
          Longitude: 'longitude',
          To: 'to',
        });
      } else if (heading === 'Quality legend') {
        const meanings = table(block, { Code: 'code', Meaning: 'text' });
        result.quality_legend = {
          flags: meanings.filter(({ Kind }) => Kind === 'Flag').map(({ Kind, ...entry }) => entry),
          levels: meanings
            .filter(({ Kind }) => Kind === 'Level')
            .map(({ Kind, ...entry }) => entry),
        };
      } else if (heading === 'Values') {
        result.rows = table(block, {}).map(({ Preliminary, Time, ...cells }) => {
          const row: Fields = { time: Time, values: {} };
          for (const [column, cell] of Object.entries(cells)) {
            const [, rated] = /^Quality of (.*)$/.exec(column) ?? [];
            if (rated) {
              if (!cell) continue;
              row.quality ??= {};
              row.quality[rated] = Object.fromEntries(
                String(cell)
                  .split('; ')
                  .map((part) => part.split(' ')),
              );
            } else {
              const [, element = '', unit] = /^(\w+) \((.*)\)$/.exec(column) ?? [];
              expect(unit).toBe(elements.find((one) => one.element === element)?.unit);
              row.values[element] = cell;
            }
          }
          if (Preliminary) row.preliminary = Preliminary;
          return row;
        });
      }
    }
  }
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
  const SIX = {
    ...FREIBURG,
    elements: [
      'temperature_max',
      'precipitation',
      'snow_depth',
      'wind_speed',
      'humidity',
      'fresh_snow',
    ],
  };
  const SIX_VALUES = {
    P1D_F: [at('2026-12-21', 2.5, { flag: 7, level: 1 }), at('2026-12-22', 0)],
    P1D_RF: [at('2026-12-21', 88, { flag: '', level: 9 })],
    P1D_SH: [at('2026-12-21T06:00:00', 0, { flag: 4, level: '' })],
    PT1H_N: [
      at('2005-01-01T00:00:00', -1, { code: '5792' }),
      at('2005-01-01T01:00:00', 8, { code: '5792' }),
    ],
  };

  it('serves six distinct elements and names the rest on both surfaces', async () => {
    vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
    serve({ values: SIX_VALUES });
    const elements = [' TXK ', ' ', ...SIX.elements, 'sunshine', 'temperature_min', 'sunshine'];
    const { data, trailer } = await get({
      ...SIX,
      elements,
      start: '2026-12-20',
      end: '2026-12-22',
    });
    expect(data.elements).toMatchObject(SIX.elements.map((element) => ({ element })));
    expect(data.notice).toContain('sunshine and temperature_min');
    expect(trailer).toContain('sunshine');
    expect(trailer).toContain('temperature');
  });

  it('counts blank and repeated slots toward the raw limit only', async () => {
    serve();
    const elements = [...Array(98).fill(' TXK '), ' ', 'temperature_max'];
    const { data } = await get({ ...MAXIMUM, elements });
    expect(data.elements).toMatchObject([{ element: 'temperature_max' }]);
    expect(data.notice ?? '').not.toContain('Ask separately');
    for (const invalid of [[], [' ', ''], [...elements, ''], [...SIX.elements, 'invalid']]) {
      const result = await call({ ...MAXIMUM, elements: invalid });
      expect(result.data.error.data.reason).toBe('invalid_arguments');
      expect(result.text).toContain('invalid_arguments');
    }
  });

  it('says all that the structured content does, for one element and for six', async () => {
    const PERIOD = { end: '2026-12-22', start: '2026-12-20' };
    serve({ values: SIX_VALUES });
    const results = [
      await get({ ...MAXIMUM, ...PERIOD }),
      await get({ ...MAXIMUM, ...PERIOD, quality: 'all' }),
      await get({ ...SIX, ...PERIOD }),
      await get({ ...SIX, ...PERIOD, quality: 'all' }),
      // A page of several, a place, moves and a changed day, nothing at all.
      await get({ ...SIX, limit: 2, order: 'newest_first', quality: 'all' }),
      await get({ ...PERIOD, elements: ['temperature_max'], place: 'Freiburg im Breisgau' }),
      await get({ ...MAXIMUM, end: '2006-12-31', start: '2001-01-01' }),
      await get({ ...MAXIMUM, end: '1880-12-31', start: '1880-01-01' }),
      await get({ ...MAXIMUM, end: '1940-12-31', start: '1940-01-01' }),
      // Hours of cloud cover that are codes.
      await get({
        elements: ['cloud_cover'],
        end: '2005-01-01T01:00Z',
        interval: 'hour',
        start: '2005-01-01T00:00Z',
        station_id: 'cdc:5792',
      }),
    ];
    const quotes = results.map(({ trailer }) => /^>.*$/m.exec(trailer)?.[0] ?? '');
    const read = readMarkdown([...results.map(({ text }) => text), ...quotes]);
    for (const [index, { data, trailer }] of results.entries()) {
      const [quote] = read[results.length + index] ?? [];
      expect(readBack(read[index] ?? [], quote, trailer)).toEqual(asText(data));
    }
    // The six have something of each kind to say.
    expect(results[3]?.data).toMatchObject({
      elements: [{}, {}, {}, {}, {}, { nearest_station_with_element: { id: 'cdc:757' } }],
      rows: [{}, { quality: { humidity: { level: 9 }, wind_speed: { flag: 7 } } }, {}],
    });
    expect(results.at(-1)?.data).toMatchObject({ elements: [{ summary: { values_coded: 1 } }] });
  });

  it('says it for unchecked values, archive files and elements DWD did not deliver', async () => {
    serve({
      instead: { P1D_RR: [down] },
      values: {
        PT10M_T2M: clock('2026-12-24T07:00:00', '2026-12-24T07:20:00', 10, { flag: 111 }),
      },
    });
    dwd.answer(
      nowFile('TU', '1443'),
      nowAnswer('TU', [
        ['202612240730', 1001.4, 7.5, 4.5, 92, 4.1],
        ['202612240740', 1001.4, -0.5, 4.5, 92, 4.1],
      ]),
    );
    serveHours('3023', [
      ['2016123123', 10, 1.5, 90],
      ['2019072515', 3, 42.3, 20],
    ]);
    const temperature = { elements: ['temperature' as const] };
    const results = [
      await get({
        ...FREIBURG,
        ...temperature,
        end: '2026-12-24T08:40',
        interval: '10min',
        quality: 'all',
        start: '2026-12-24T08:00',
      }),
      await get({
        ...temperature,
        end: '2019-12-31',
        interval: 'hour',
        start: '2015-01-01',
        station_id: 'cdc:3023',
      }),
      await get({ ...BOTH, end: '2026-12-23', start: '2026-12-22' }),
    ];
    const read = readMarkdown(results.map(({ text }) => text));
    for (const [index, { data, trailer }] of results.entries()) {
      // The notice ends in an address, which a parser may turn into a link, so its words are compared as they are.
      const { notice, ...rest } = data;
      expect(readBack(read[index] ?? [], undefined, trailer)).toEqual(asText(rest));
      expect(trailer.replaceAll('\\', '')).toContain(notice);
    }
    expect(results.map(({ data }) => data)).toMatchObject([
      {
        quality_legend: { flags: [{ code: 111, text: 'not explained by DWD' }] },
        rows: [{}, {}, {}, { preliminary: true }, { preliminary: true }],
      },
      { elements: [{ rows_outside_record: 1 }] },
      { elements_not_read: ['precipitation'] },
    ]);
  });
});

describe('passed-over ended station notices', () => {
  const ZUGSPITZE_SITES: readonly SiteRow[] = [
    ['5792', 'Zugspitze', '1900-07-19', '2026-12-31', '10.9848', '47.4210', '2956'],
    ['1734', 'Grainau-Eibsee', '1936-01-01', '2026-12-31', '10.9963', '47.4567', '1008'],
    ['1550', 'Garmisch-Partenkirchen', '1936-01-01', '2026-12-31', '11.0622', '47.4830', '719'],
  ];
  const ZUGSPITZE_SERIES: readonly SeriesRow[] = [
    ['5792', 'P1D_SH', '1901-01-01T07:00:00', '2026-02-01T06:00:00'],
    ['5792', 'P1D_T2M_X', '1901-01-01T00:00:00', NEWEST_DAY],
    ['1734', 'P1D_SH', '1936-01-01T07:00:00', '2026-12-23T06:00:00'],
    ['1550', 'P1D_SH', '1936-01-01T07:00:00', '2026-12-23T06:00:00'],
    ['1550', 'P1D_T2M_X', '1936-01-01T00:00:00', NEWEST_DAY],
  ];
  const KARLSRUHE_SITES: readonly SiteRow[] = [
    ['2522', 'Karlsruhe', '1876-01-01', '2008-10-31', '8.3652', '49.0382', '112'],
    ['4177', 'Rheinstetten', '1948-01-01', '2026-12-31', '8.3301', '48.9726', '116'],
  ];

  function answerZugspitze(): void {
    dwd.answer(STATION_LIST, stationListAnswer());
    dwd.answer(MAPS, ...times(4, cellsAnswer({ Gemeinden: ['809180117,Garmisch-Partenkirchen'] })));
  }

  it('names the ended synoptic station when no dates are sent, for single and multi-element calls', async () => {
    answerZugspitze();
    serve({
      series: ZUGSPITZE_SERIES,
      sites: ZUGSPITZE_SITES,
      values: {
        P1D_SH: [
          at('2026-12-23T06:00:00', 12, { code: '1734' }),
          at('2026-12-23T06:00:00', 5, { code: '1550' }),
        ],
        P1D_T2M_X: [at('2026-12-23', 4.1, { code: '1550' })],
      },
    });
    const single = await get({ elements: ['snow_depth'], place: 'Zugspitze' });
    expect(single.data.station.id).toBe('cdc:1734');
    const expectedNotice =
      'Zugspitze (cdc:5792) has an ended daily snow_depth record from 1901-01-01 to 2026-02-01; send station_id cdc:5792 to read it.';
    expect(single.data.notice).toContain(expectedNotice);
    expect(single.trailer).toContain(expectedNotice);

    const multi = await get({ elements: ['temperature_max', 'snow_depth'], place: 'Zugspitze' });
    expect(multi.data.station.id).toBe('cdc:1550');
    expect(multi.data.notice).toContain(expectedNotice);
    expect(multi.trailer).toContain(expectedNotice);
  });

  it('omits the passed-over notice when explicit dates are served directly by the ended station', async () => {
    answerZugspitze();
    serve({
      series: ZUGSPITZE_SERIES,
      sites: ZUGSPITZE_SITES,
      values: { P1D_SH: [at('2026-01-15T06:00:00', 210, { code: '5792' })] },
    });
    const { data } = await get({
      elements: ['snow_depth'],
      end: '2026-01-31',
      place: 'Zugspitze',
      start: '2026-01-01',
    });
    expect(data.station.id).toBe('cdc:5792');
    expect(data.notice ?? '').not.toContain('has an ended');
  });

  it('names a passed-over town station for daily WFS and archive-only hourly series alike', async () => {
    serve({
      series: [
        ['2522', 'P1D_T2M_X', '1876-01-01T00:00:00', '2008-10-31T00:00:00'],
        ['4177', 'P1D_T2M_X', '1948-01-01T00:00:00', NEWEST_DAY],
      ],
      sites: KARLSRUHE_SITES,
      values: { P1D_T2M_X: [at('2026-12-23', 7.2, { code: '4177' })] },
    });
    const dailyResult = await get({ elements: ['temperature_max'], place: 'Karlsruhe' });
    expect(dailyResult.data.station.id).toBe('cdc:4177');
    expect(dailyResult.data.notice).toContain(
      'Karlsruhe (cdc:2522) has an ended daily temperature_max record from 1876-01-01 to 2008-10-31; send station_id cdc:2522 to read it.',
    );

    const rows: ArchiveStationRow[] = [
      ['2522', '19700101', '20081031', 'Karlsruhe', 'Baden-Württemberg'],
      ['4177', '20081101', '20261223', 'Rheinstetten', 'Baden-Württemberg'],
    ];
    dwd.answer(stationDescriptionFile('FX'), stationDescriptionAnswer(rows));
    dwd.answer(
      pastFolder('FX'),
      pastListing('FX', [pastFileName('FX', '2522'), pastFileName('FX', '4177')]),
    );
    dwd.answer(recentFolder('FX'), recentListing('FX', [recentFileName('FX', '4177')]));
    dwd.answer(
      recentFile('FX', '4177'),
      zipAnswer(
        hourlyArchive({
          clock: [{ column: 'FX_911', from: '20081101' }],
          group: 'FX',
          rows: [
            ['2026122200', 3, 5.0],
            ['2026122323', 1, 8.5],
          ],
          station: '4177',
        }),
      ),
    );
    const hourlyResult = await get({
      elements: ['wind_gust_max'],
      interval: 'hour',
      place: 'Karlsruhe',
    });
    expect(hourlyResult.data.station.id).toBe('cdc:4177');
    expect(hourlyResult.data.elements[0]?.source).toBe('files');
    expect(hourlyResult.data.notice).toContain(
      'Karlsruhe (cdc:2522) has an ended hourly wind_gust_max record from 1970-01-01T00:00:00Z to 2008-10-31T23:00:00Z; send station_id cdc:2522 to read it.',
    );
    expect(hourlyResult.data.notice).toContain(
      'Hourly values of wind_gust_max come from archive files, which have no quality flags, so doubtful values are not marked.',
    );
  });
});

describe('global_radiation (10min and day)', () => {
  const radGDay = (code: string, date: string, totalJCm2: number): MeasuredRow[] => {
    const dayMs = Date.parse(`${date}T00:00:00Z`);
    return Array.from({ length: 144 }, (_, slot) => ({
      code,
      flag: 111,
      level: 3,
      stamp: new Date(dayMs + slot * 600_000).toISOString().slice(0, 19),
      value: slot === 72 ? totalJCm2 : 0,
    }));
  };

  const SOLAR_SITES: readonly SiteRow[] = [
    ...STATIONS,
    ['3987', 'Potsdam', '1893-01-01', '2026-12-31', '13.0622', '52.3812', '81'],
    ['7365', 'Bochum', '2009-01-01', '2026-12-31', '7.2698', '51.4998', '130'],
  ];

  const SOLAR_SERIES: readonly SeriesRow[] = [
    ['3987', 'P1D_T2M_X', '1893-01-01T00:00:00', NEWEST_DAY],
    ['3987', 'PT10M_RAD-G', '2009-07-06T00:50:00', '2026-12-23T23:50:00'],
    ['1443', 'PT10M_RAD-G', '2008-10-21T00:00:00', '2026-12-23T23:50:00'],
  ];

  const SOLAR_STATIONS = [
    ['03987', '19451231', '20261130', 'Potsdam', 'Brandenburg'],
    ['01443', '19730101', '20150131', 'Freiburg', 'Baden-Württemberg'],
    ['07365', '20090101', '20261130', 'Bochum', 'Nordrhein-Westfalen'],
  ] as const;

  it('reads daily file with exact 25/9, sets summary.total, omits day_definitions with 0 day_definitions WFS requests, and round-trips format()', async () => {
    serve({ series: SOLAR_SERIES, sites: SOLAR_SITES });
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(SOLAR_STATIONS));
    dwd.answer(
      dailySolarFile('3987'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20260620', 1, '1595.00'],
            ['20260621', 1, '1729.00'],
            ['20260622', 1, '2815.00'],
            ['20261129', 1, '261.00'],
            ['20261130', 1, -999],
          ],
          station: '3987',
        }),
      ),
    );

    const { data, text, trailer } = await get({
      elements: ['solar radiation'],
      end: '2026-06-22',
      interval: 'day',
      start: '2026-06-20',
      station_id: 'cdc:3987',
    });
    expect(data.elements[0]).toMatchObject({
      coverage: { expected: 3, first: '1945-12-31', gap_count: 0, last: '2026-12-23', present: 3 },
      element: 'global_radiation',
      source: 'files',
      status: 'complete',
      summary: {
        highest: { time: '2026-06-22', value: 7819.4 },
        lowest: { time: '2026-06-20', value: 4430.6 },
        total: 17052.8,
        values_expected: 3,
        values_used: 3,
      },
      unit: 'Wh/m²',
    });
    expect(data.elements[0]).not.toHaveProperty('day_definitions');
    expect(data.notice ?? '').not.toContain('day_definitions');
    expect(asked()).not.toContain('definitions');
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('merges WFS tail after trailing -999 with source wfs_and_files and omits day_definitions only for global_radiation when paired with temperature_max', async () => {
    serve({
      definitions: [
        [
          '3987',
          'P1D_T2M_X',
          '1990-01-01',
          '2026-12-31',
          'Tagesmaximum',
          '00:00 UTC bis 23:50 UTC',
        ],
      ],
      series: SOLAR_SERIES,
      sites: SOLAR_SITES,
      values: {
        P1D_T2M_X: [
          at('2026-11-29', 6.1, { code: '3987' }),
          at('2026-11-30', 5.2, { code: '3987' }),
          at('2026-12-01', 4.8, { code: '3987' }),
        ],
        'PT10M_RAD-G': [
          ...radGDay('3987', '2026-11-30', 177.9),
          ...radGDay('3987', '2026-12-01', 216),
        ],
      },
    });
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(SOLAR_STATIONS));
    dwd.answer(
      dailySolarFile('3987'),
      zipAnswer(
        dailySolarArchive({
          rows: [
            ['20261129', 1, '261.00'],
            ['20261130', 1, -999],
          ],
          station: '3987',
        }),
      ),
    );
    const { data, text, trailer } = await get({
      elements: ['temperature_max', 'global_radiation'],
      end: '2026-12-01',
      interval: 'day',
      start: '2026-11-29',
      station_id: 'cdc:3987',
    });
    expect(data.elements[0].day_definitions).toHaveLength(1);
    expect(data.elements[1]).toMatchObject({
      element: 'global_radiation',
      source: 'wfs_and_files',
      status: 'complete',
      summary: { total: 1819.2, values_used: 3 },
    });
    expect(data.elements[1]).not.toHaveProperty('day_definitions');
    expect(
      data.rows.map((r: { time: string; values: Record<string, number> }) => [
        r.time,
        r.values.global_radiation,
      ]),
    ).toEqual([
      ['2026-11-29', 725],
      ['2026-11-30', 494.2],
      ['2026-12-01', 600],
    ]);
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('refuses >31 WFS-aggregated daily global_radiation days with period_too_long on cdc:1443', async () => {
    serve({ series: SOLAR_SERIES, sites: SOLAR_SITES });
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(SOLAR_STATIONS));
    expect(
      await errorOf({
        elements: ['global_radiation'],
        end: '2026-12-23',
        interval: 'day',
        start: '2026-11-01',
        station_id: 'cdc:1443',
      }),
    ).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'period_too_long',
    });
  });

  it('treats monthly-lagged daily-solar-only Bochum (cdc:7365) as not_published_yet rather than record_ended', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({ series: SOLAR_SERIES, sites: SOLAR_SITES });
    dwd.answer(dailySolarStationListFile(), dailySolarStationListAnswer(SOLAR_STATIONS));
    const { data } = await get({
      elements: ['global_radiation'],
      end: '2026-12-10',
      interval: 'day',
      start: '2026-12-01',
      station_id: 'cdc:7365',
    });
    expect(data.elements[0].status).toBe('not_published_yet');
    expect(data.notice).toContain(
      'The newest value is 2026-11-30; DWD updates daily global radiation files once a month.',
    );
    expect(data.notice).not.toContain('record ended');
  });

  it('merges GS_10 on 10min (preliminary: true) and falls back cleanly to source wfs without a solar/now file', async () => {
    serve({
      series: [['3987', 'PT10M_RAD-G', '2009-07-06T00:50:00', '2026-12-23T23:50:00']],
      sites: SOLAR_SITES,
      values: {
        'PT10M_RAD-G': [
          { code: '3987', flag: 111, level: 3, stamp: '2026-12-24T05:50:00', value: 0 },
        ],
      },
    });
    dwd.answer(
      nowFile('SOLAR', '3987'),
      zipAnswer(
        nowArchive({
          group: 'SOLAR',
          rows: [['202612240600', 0, 18.7, 0.167, -999]],
          station: '3987',
        }),
      ),
    );
    const withNow = await get({
      elements: ['GS_10'],
      end: '2026-12-24T06:00Z',
      interval: '10min',
      start: '2026-12-24T05:50Z',
      station_id: 'cdc:3987',
    });
    expect(withNow.data.elements[0]).toMatchObject({
      element: 'global_radiation',
      source: 'wfs_and_files',
      summary: { total: 51.9, values_used: 2 },
    });
    expect(withNow.data.rows).toEqual([
      { time: '2026-12-24T05:50:00Z', values: { global_radiation: 0 } },
      { preliminary: true, time: '2026-12-24T06:00:00Z', values: { global_radiation: 51.9 } },
    ]);
    const [quote] = readMarkdown([/^>.*$/m.exec(withNow.trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([withNow.text])[0] ?? [], quote, withNow.trailer)).toEqual(
      asText(withNow.data),
    );

    // Station without solar/now ZIP degrades cleanly to source 'wfs' with no newestUnreadable notice.
    await startTool();
    serve({
      series: [['1443', 'PT10M_RAD-G', '2008-10-21T00:00:00', '2026-12-23T23:50:00']],
      sites: SOLAR_SITES,
      values: {
        'PT10M_RAD-G': [
          { code: '1443', flag: 111, level: 3, stamp: '2026-12-24T05:50:00', value: 9 },
        ],
      },
    });
    dwd.answer(nowFile('SOLAR', '1443'), notFound());
    const withoutNow = await get({
      elements: ['global_radiation'],
      end: '2026-12-24T06:00Z',
      interval: '10min',
      start: '2026-12-24T05:50Z',
      station_id: 'cdc:1443',
    });
    expect(withoutNow.data.elements[0]).toMatchObject({ source: 'wfs' });
    expect(withoutNow.data.notice).not.toContain('could not be read');
  });

  it.each(['hour', 'month', 'year'] as const)(
    'refuses global_radiation in interval %s with element_not_in_interval and 0 requests',
    async (interval) => {
      expect(
        await errorOf({ elements: ['global_radiation'], interval, station_id: 'cdc:3987' }),
      ).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        reason: 'element_not_in_interval',
      });
      expect(dwd.sent).toEqual([]);
    },
  );
});

describe('daily modelled soil elements', () => {
  const SOIL_SITES: readonly SiteRow[] = [
    ...STATIONS,
    ['2968', 'Köln-Stammheim', '1945-01-01', '2024-09-01', '6.9777', '50.9894', '43'],
    ['2362', 'Hümmerich', '1991-01-01', '2026-09-06', '7.5150', '50.6197', '318'],
  ];

  // Active 482-style list: includes Freiburg (1443) and Buchenbach (757); omits ended 2968, 2362 and non-soil 1346.
  const SOIL_LIST: readonly SoilStationRow[] = [
    ['757', 445, '47.96', '8.00', 'Buchenbach', 'Baden-Württemberg'],
    ['1443', 237, '48.02', '7.83', 'Freiburg', 'Baden-Württemberg'],
  ];

  const RECENT_1443 = soilDailyGzip({
    rows: [
      ['20260101', 118, 101, '1.1', 0],
      ['20260801', 72, 48, '4.3', 0],
      ['20260830', 60, 35, '4.1', 0],
      ['20260831', 59, 34, '3.9', 0],
      ['20261231', 118, 101, '1.1', 2],
    ],
    station: '1443',
  });

  const HISTORICAL_1443 = soilDailyGzip({
    rows: [
      ['19910101', 115, 120, '1.1', 0],
      ['20030831', 47, 25, '4.2', 0],
      ['20180831', 43, 22, '4.5', 0],
      ['20200831', 49, 28, '3.8', 0],
      ['20220831', 70, 44, '3.6', 0],
      ['20251231', 114, 99, '0.7', 0],
    ],
    station: '1443',
  });

  const RECENT_2968 = soilDailyGzip({
    rows: [
      ['20240101', 115, 96, '1.3', 0],
      ['20240901', 81, 30, '4.4', 0],
    ],
    station: '2968',
  });

  const RECENT_2362 = soilDailyGzip({
    rows: [
      ['20260101', 112, 95, '0.6', 0],
      ['20260906', 64, 41, '2.8', 0],
    ],
    station: '2362',
  });

  const soilFileFetches = () =>
    dwd.sent.filter(({ url }) => url.pathname.endsWith('.txt.gz')).map(({ url }) => url.pathname);

  it('fetches only recent for a 2026 period, omits day_definitions/quality_legend/summary.total, emits recent-only notice, and round-trips format()', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({ sites: SOIL_SITES });
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_LIST));
    dwd.answer(soilRecentFile('1443'), soilGzipAnswer(RECENT_1443));

    const { data, text, trailer } = await get({
      elements: ['soil_moisture'],
      end: '2026-08-31',
      interval: 'day',
      place: 'Freiburg im Breisgau',
      start: '2026-08-30',
    });

    expect(soilFileFetches()).toEqual([
      '/climate_environment/CDC/derived_germany/soil/daily/recent/derived_germany_soil_daily_recent_v2_1443.txt.gz',
    ]);
    expect(asked()).not.toContain('definitions');
    expect(data.station.id).toBe('cdc:1443');
    expect(data.station.alternatives).toEqual([
      expect.objectContaining({ id: 'cdc:757', name: 'Buchenbach' }),
    ]);
    expect(data.station.alternatives[0]).not.toHaveProperty('first');
    expect(data.station.alternatives[0]).not.toHaveProperty('last');
    expect(data.elements[0]).toMatchObject({
      coverage: { expected: 2, first: '2026-01-01', gap_count: 0, last: '2026-12-31', present: 2 },
      element: 'soil_moisture',
      source: 'files',
      status: 'complete',
      summary: {
        highest: { time: '2026-08-30', value: 60 },
        lowest: { time: '2026-08-31', value: 59 },
        mean: 59.5,
        values_doubtful: 0,
        values_expected: 2,
        values_used: 2,
      },
      unit: '% of usable field capacity',
    });
    expect(data.elements[0]).not.toHaveProperty('day_definitions');
    expect(data.elements[0].summary).not.toHaveProperty('total');
    expect(data).not.toHaveProperty('quality_legend');
    expect(data.notice).toContain("Only DWD's recent soil file (from 2026-01-01) was read");
    expect(data.notice).not.toContain('day_definitions');
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('reads all 4 soil elements in one pass (2 fetches for multi-year), sets summary.total only on potential_evapotranspiration, and round-trips format()', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({ sites: SOIL_SITES });
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_LIST));
    dwd.answer(soilRecentFile('1443'), soilGzipAnswer(RECENT_1443));
    dwd.answer(soilHistoricalFile('1443'), soilGzipAnswer(HISTORICAL_1443));

    const { data, text, trailer } = await get({
      elements: [
        'soil_moisture',
        'soil_moisture_sand',
        'potential_evapotranspiration',
        'frost_depth',
      ],
      end: '2026-08-31',
      interval: 'day',
      start: '2003-08-31',
      station_id: 'cdc:1443',
    });

    expect(soilFileFetches().toSorted()).toEqual([
      '/climate_environment/CDC/derived_germany/soil/daily/historical/derived_germany_soil_daily_historical_v2_1443.txt.gz',
      '/climate_environment/CDC/derived_germany/soil/daily/recent/derived_germany_soil_daily_recent_v2_1443.txt.gz',
    ]);
    expect(data.elements.map((e: Record<string, any>) => e.coverage.first)).toEqual([
      '1991-01-01',
      '1991-01-01',
      '1991-01-01',
      '1991-01-01',
    ]);
    // Only potential_evapotranspiration gets summary.total.
    expect(data.elements[0].summary).not.toHaveProperty('total');
    expect(data.elements[1].summary).not.toHaveProperty('total');
    expect(data.elements[2].summary.total).toBeCloseTo(
      4.2 + 4.5 + 3.8 + 3.6 + 0.7 + 1.1 + 4.3 + 4.1 + 3.9,
      3,
    );
    expect(data.elements[3].summary).not.toHaveProperty('total');
    expect(data.notice ?? '').not.toContain("Only DWD's recent soil file");
    const aug31 = data.rows.filter((r: { time: string }) => r.time.endsWith('-08-31'));
    expect(
      aug31.map((r: { time: string; values: Record<string, number> }) => [
        r.time,
        r.values.soil_moisture,
      ]),
    ).toEqual([
      ['2003-08-31', 47],
      ['2018-08-31', 43],
      ['2020-08-31', 49],
      ['2022-08-31', 70],
      ['2026-08-31', 59],
    ]);
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('ends omitted periods at the station last soil date (including ended cdc:2362) with a single file fetch', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({ sites: SOIL_SITES });
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_LIST));
    dwd.answer(soilRecentFile('2362'), soilGzipAnswer(RECENT_2362));

    const { data } = await get({
      elements: ['soil_moisture'],
      interval: 'day',
      station_id: 'cdc:2362',
    });
    expect(data.period).toEqual({
      end: '2026-09-06',
      interval: 'day',
      start: '2026-08-07',
      timezone: 'date',
    });
    expect(soilFileFetches()).toHaveLength(1);
  });

  it('mixes soil_moisture and precipitation at a shared station for place and keeps day_definitions on precipitation only', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({
      sites: SOIL_SITES,
      values: {
        P1D_RR: [at('2026-08-30', 0), at('2026-08-31', 4.2)],
      },
    });
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_LIST));
    dwd.answer(soilRecentFile('1443'), soilGzipAnswer(RECENT_1443));

    const { data, text, trailer } = await get({
      elements: ['soil_moisture', 'precipitation'],
      end: '2026-08-31',
      interval: 'day',
      place: 'Freiburg im Breisgau',
      start: '2026-08-30',
    });

    expect(data.station.id).toBe('cdc:1443');
    expect(data.elements[0]).toMatchObject({ element: 'soil_moisture', source: 'files' });
    expect(data.elements[0]).not.toHaveProperty('day_definitions');
    expect(data.elements[1]).toMatchObject({ element: 'precipitation', source: 'wfs' });
    expect(data.elements[1].day_definitions).toHaveLength(1);
    expect(data.rows).toEqual([
      { time: '2026-08-30', values: { precipitation: 0, soil_moisture: 60 } },
      { time: '2026-08-31', values: { precipitation: 4.2, soil_moisture: 59 } },
    ]);
    expect(data.notice).toContain(
      "Only DWD's recent soil file (from 2026-01-01) was read for soil_moisture",
    );
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('reports not_measured and dateless nearest_station_with_element for non-soil station cdc:1346', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({ sites: SOIL_SITES });
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_LIST));
    dwd.answer(soilRecentFile('1346'), notFound());

    const { data, text, trailer } = await get({
      elements: ['soil_moisture'],
      end: '2026-08-31',
      interval: 'day',
      start: '2026-08-01',
      station_id: 'cdc:1346',
    });

    expect(data.elements[0]).toMatchObject({
      element: 'soil_moisture',
      nearest_station_with_element: { id: 'cdc:757', name: 'Buchenbach' },
      source: 'files',
      status: 'not_measured',
    });
    expect(data.elements[0].nearest_station_with_element).not.toHaveProperty('first');
    expect(data.elements[0].nearest_station_with_element).not.toHaveProperty('last');
    expect(data.notice).toContain(
      'Feldberg/Schwarzwald has no daily values of soil_moisture; Buchenbach (cdc:757)',
    );
    expect(data.notice).not.toContain('undefined');
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it('reports record_ended after 2024-09-01 for ended soil station cdc:2968', async () => {
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve({ sites: SOIL_SITES });
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_LIST));
    dwd.answer(soilRecentFile('2968'), soilGzipAnswer(RECENT_2968));

    const { data, text, trailer } = await get({
      elements: ['soil_moisture'],
      end: '2025-01-31',
      interval: 'day',
      start: '2025-01-01',
      station_id: 'cdc:2968',
    });

    expect(data.elements[0]).toMatchObject({
      coverage: { expected: 0, first: '2024-01-01', gap_count: 0, last: '2024-09-01', present: 0 },
      element: 'soil_moisture',
      source: 'files',
      status: 'record_ended',
    });
    expect(data.notice).toContain('The record ended on 2024-09-01.');
    const [quote] = readMarkdown([/^>.*$/m.exec(trailer)?.[0] ?? ''])[0] ?? [];
    expect(readBack(readMarkdown([text])[0] ?? [], quote, trailer)).toEqual(asText(data));
  });

  it.each(['10min', 'hour', 'month', 'year'] as const)(
    'refuses soil elements in interval %s with element_not_in_interval and 0 upstream requests',
    async (interval) => {
      for (const element of [
        'soil_moisture',
        'soil_moisture_sand',
        'potential_evapotranspiration',
        'frost_depth',
      ] as const) {
        expect(
          await errorOf({ elements: [element], interval, station_id: 'cdc:1443' }),
        ).toMatchObject({
          code: JsonRpcErrorCode.ValidationError,
          details: { available: ['day'] },
          reason: 'element_not_in_interval',
        });
      }
      expect(dwd.sent).toEqual([]);
    },
  );
});
