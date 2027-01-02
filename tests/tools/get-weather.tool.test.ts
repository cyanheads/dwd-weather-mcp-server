/**
 * @fileoverview `dwd_get_weather` through its whole contract, with DWD's servers as the only fake. The figures of the
 * results are worked out by hand from the steps of the forecast file, the distances apart from the server, and the text
 * of a result is read back with an independent Markdown parser.
 * @module tests/tools/get-weather.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { gzipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crlf, directoryListing, htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import {
  BACKUP_MAPS,
  type CellsAtPoint,
  cellsAnswer,
  MAPS,
  mapFailure,
} from '../helpers/fake-map.js';
import {
  forecastAddress,
  forecastAnswer,
  forecastXml,
  hourly,
  type StepValues,
} from '../helpers/forecast-file.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import { catalogueRow } from '../helpers/points-around.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { reportAddress, reportAnswer } from '../helpers/report-file.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import {
  CATALOGUE,
  CATALOGUE_ROWS,
  CLIMATE,
  catalogueAnswer,
  climateAnswer,
  PAIRS,
  REPORT_FOLDER,
  reportsAnswer,
  times,
} from '../helpers/station-server.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';
import { WARNINGS, type WarningInput, warningsAnswer } from '../helpers/warning-file.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

type GetWeather = typeof import('@/mcp-server/tools/definitions/get-weather.tool.js')['getWeather'];
type Input = Parameters<typeof runToolContract<GetWeather>>[1];

/** The tool of a process that has just started, but for the lists of places, which come with the package. */
async function startTool(): Promise<GetWeather> {
  vi.resetModules();
  return (await import('@/mcp-server/tools/definitions/get-weather.tool.js')).getWeather;
}

/** One that has read everything {@link serve} gives by itself. It stays fresh, because the clock stands still. */
await keepPlaceIndex();
const warm = await startTool();
afterEach(() => {
  vi.unstubAllEnvs();
});

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACE_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const QUARTER_CREDIT = '© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)';

const FREIBURG = { place: 'Freiburg im Breisgau' };
/** In the west of the city. */
const COORDINATES = { latitude: 47.99, longitude: 7.8 };
const WEST = '708311001';
const EAST = '708311002';
const IN_THE_WEST: CellsAtPoint = { Gemeinden: [`${WEST},Freiburg-West`] };

/** The same values at every step, with highs, lows and the chance of rain at the hours DWD gives them. */
const steady = (at: string): StepValues => ({
  DD: 270,
  FF: 5,
  FX1: 10,
  N: 100,
  Neff: 75,
  PPPP: 101_300,
  R101: 20,
  RR1c: 0.1,
  RRS1c: 0,
  SunD1: 600,
  T5cm: 278.65,
  TTT: 280.15,
  Td: 278.15,
  VV: 20_000,
  ww: 61,
  ...(at.endsWith('T06') && { Rd02: 40, TN: 275.15, TX: 279.15 }),
  ...(at.endsWith('T18') && { TN: 278.15, TX: 283.15 }),
});
/** The run of 03 UTC, from 05:00 on the 24th to 11:00 on the 27th in German time. */
const STEPS = hourly('2026-12-24T04', '2026-12-27T10', steady);

const FREIBURG_REPORT = {
  at: '2026-12-24T08:30',
  clouds: '88',
  dewPoint: '5,1',
  gust: '37',
  humidity: '86',
  pressure: '1013,2',
  rain: '0,3',
  snow: '0',
  sunshine: '12',
  temperature: '7,4',
  visibility: '15,7',
  weather: '8',
  wind: '22',
  windFrom: '270',
};

const IN_FORCE: readonly WarningInput[] = [
  { cells: [WEST, EAST], expires: '2026-12-24T18:00:00+01:00', severity: 'Minor' },
  { cells: [WEST], expires: '2026-12-24T12:00:00+01:00', severity: 'Severe' },
  // Over since 09:59, and one for another town.
  { cells: [WEST], expires: '2026-12-24T09:59:00+01:00', severity: 'Extreme' },
  { cells: ['809162000'], expires: '2026-12-24T18:00:00+01:00', severity: 'Extreme' },
];

const WOODLAND_DIR =
  '/climate_environment/CDC/derived_germany/fire_danger_index/woodland/forecast/recent/';
const GRASSLAND_DIR =
  '/climate_environment/CDC/derived_germany/fire_danger_index/grassland/forecast/recent/';
const WOODLAND_FOLDER = `opendata.dwd.de${WOODLAND_DIR}`;
const GRASSLAND_FOLDER = `opendata.dwd.de${GRASSLAND_DIR}`;
const W_LIST =
  'derived_germany_fire_danger_index_woodland_forecast_recent_v2-3--0_stations_list.txt';
const G_LIST =
  'derived_germany_fire_danger_index_grassland_forecast_recent_v2-0--0_stations_list.txt';
const wFile = (id: string) =>
  `derived_germany_fire_danger_index_woodland_forecast_recent_${id}_v2-3--0.csv.gz`;
const gFile = (id: string) =>
  `derived_germany_fire_danger_index_grassland_forecast_recent_${id}_v2-0--0.csv.gz`;

function fireDangerGzip(
  lines: readonly string[],
  headers: Readonly<Record<string, string>> = {},
): Response {
  const packed = gzipSync(new TextEncoder().encode(`${lines.join('\n')}\n`));
  return new Response(Uint8Array.from(packed), {
    headers: { 'Content-Type': 'application/octet-stream', ...headers },
  });
}

const fireDangerStationList = (): Response =>
  new Response(
    Uint8Array.from(
      Buffer.from(
        crlf(
          'Stationsindex; Höhe in m;Breite   ;Länge    ;Name;Bundesland',
          '1443;236;48.02;7.83;Freiburg;Baden-Württemberg',
          '3015;98;52.21;14.12;Lindenberg;Brandenburg',
        ),
        'latin1',
      ),
    ),
  );

interface FireDangerServed {
  readonly grasslandCsv?: Readonly<Record<string, Answers>>;
  readonly grasslandDir?: Answers;
  readonly grasslandList?: Answers;
  readonly woodlandCsv?: Readonly<Record<string, Answers>>;
  readonly woodlandDir?: Answers;
  readonly woodlandList?: Answers;
}

type Answers = Answer | readonly Answer[];
interface Served {
  readonly catalogue?: Answers;
  readonly cells?: Answers;
  readonly fireDanger?: FireDangerServed;
  /** By code. Freiburg has the steady forecast unless this says something else. */
  readonly forecasts?: Readonly<Record<string, Answers>>;
  readonly reportFolder?: Answers;
  /** By code. Freiburg has {@link FREIBURG_REPORT}, and the stations around it have no file. */
  readonly reports?: Readonly<Record<string, Answers>>;
  readonly stationList?: Answers;
  readonly warnings?: Answers;
}

/** Registers answers for all that a call may read. An answer that nothing asks for does no harm. */
function serve({
  catalogue = catalogueAnswer(),
  cells = cellsAnswer(IN_THE_WEST),
  fireDanger,
  forecasts,
  reportFolder = reportsAnswer(),
  reports,
  stationList = stationListAnswer(PAIRS),
  warnings = warningsAnswer('2026-12-24T08:55:00Z', IN_FORCE),
}: Served = {}): void {
  const answer = (address: string, answers: Answers) =>
    dwd.answer(address, ...([answers].flat() as Answer[]));
  answer(CATALOGUE, catalogue);
  answer(STATION_LIST, stationList);
  answer(REPORT_FOLDER, reportFolder);
  answer(MAPS, cells);
  answer(CLIMATE, times(4, climateAnswer()));
  answer(WARNINGS, warnings);
  const forecastFiles = { '10803': forecastAnswer({ steps: STEPS }), ...forecasts };
  for (const [code, file] of Object.entries(forecastFiles)) answer(forecastAddress(code), file);
  const reportFiles = {
    '10803': reportAnswer('10803', FREIBURG_REPORT),
    '10908': htmlPage(404, '404 Not Found'),
    Q811: htmlPage(404, '404 Not Found'),
    ...reports,
  };
  for (const [code, file] of Object.entries(reportFiles)) answer(reportAddress(code), file);
  if (fireDanger) {
    answer(
      WOODLAND_FOLDER,
      fireDanger.woodlandDir ??
        new Response(directoryListing(WOODLAND_DIR, [wFile('1443'), wFile('3015'), W_LIST])),
    );
    answer(
      GRASSLAND_FOLDER,
      fireDanger.grasslandDir ??
        new Response(directoryListing(GRASSLAND_DIR, [gFile('1443'), gFile('3015'), G_LIST])),
    );
    answer(`${WOODLAND_FOLDER}${W_LIST}`, fireDanger.woodlandList ?? fireDangerStationList());
    if (fireDanger.grasslandList) answer(`${GRASSLAND_FOLDER}${G_LIST}`, fireDanger.grasslandList);
    const defaultW = {
      '1443': fireDangerGzip([
        'StationsID;Termin;wbi_0;wbi_1;wbi_2;wbi_3;wbi_4;wbi_5;wbi_6',
        '1443;20261224 04:15;1;1;2;2;3;2;1',
      ]),
      ...fireDanger.woodlandCsv,
    };
    const defaultG = {
      '1443': fireDangerGzip([
        'StationsID;Termin;glfi_0;glfi_1;glfi_2;glfi_3;glfi_4;glfi_5;glfi_6',
        '1443;20261224 04:16;2;2;3;3;4;3;2',
      ]),
      ...fireDanger.grasslandCsv,
    };
    for (const [id, file] of Object.entries(defaultW))
      answer(`${WOODLAND_FOLDER}${wFile(id)}`, file);
    for (const [id, file] of Object.entries(defaultG))
      answer(`${GRASSLAND_FOLDER}${gFile(id)}`, file);
  }
}

async function call(tool: GetWeather, input: Input, signal?: AbortSignal) {
  const result = await runToolContract(tool, input, signal && { context: { signal } });
  const [text = '', trailer = ''] = result.content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: result.structuredContent as Record<string, any>, result, text, trailer };
}

/** A call that has to succeed: of the warm tool, or of a new one when DWD gives something of its own. */
async function ask(input: Input, served?: Served) {
  const tool = served ? await startTool() : warm;
  serve(served);
  const answer = await call(tool, input);
  expect(answer.result.isError, answer.text).toBeFalsy();
  return answer;
}

/** The error of a call as a client gets it, which has to say the same in both places. */
async function refusal(input: Input, served?: Served) {
  const tool = served ? await startTool() : warm;
  serve(served);
  return errorIn(await call(tool, input));
}
function errorIn({ data, result, text }: Awaited<ReturnType<typeof call>>) {
  expect(result.isError, JSON.stringify(data).slice(0, 300)).toBe(true);
  const { code, data: details, message } = data.error;
  // Without the backslashes that keep a text from being read as Markdown, and the marks around names to send back.
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)|`/g, '');
  expect(plain).toContain(message);
  if (details?.recovery) expect(plain).toContain(details.recovery.hint);
  return { code, details, message, reason: details?.reason };
}

const wasSent = (address: string) =>
  dwd.sent.some(({ url }) => `${url.host}${url.pathname}` === address);

describe('a named place', () => {
  const DAY = {
    cloud_cover_mean_pct: 75,
    conditions: { code: 61, text: 'light rain' },
    ground_temperature_min_c: 5.5,
    hours_covered: 24,
    hours_in_day: 24,
    precipitation_mm: 2.4,
    precipitation_probability_pct: 40,
    snow_mm: 0,
    sunshine_hours: 4,
    temperature_max_c: 10,
    temperature_min_c: 2,
    wind_gust_max_kmh: 36,
    wind_speed_max_kmh: 18,
  };

  it('gets its report, its days and its warnings', async () => {
    const { precipitation_probability_pct: _, temperature_max_c: __, ...morning } = DAY;
    expect((await ask({ ...FREIBURG, days: 4 })).data).toEqual({
      attribution: [DATA_CREDIT, PLACE_CREDIT],
      current: {
        age_minutes: 30,
        cloud_cover_pct: 88,
        conditions: { code: 8, text: 'rain' },
        dew_point_c: 5.1,
        humidity_pct: 86,
        observed_at: '2026-12-24T09:30:00+01:00',
        precipitation_1h_mm: 0.3,
        pressure_msl_hpa: 1013.2,
        snow_depth_cm: 0,
        station: { distance_km: 3.4, elevation_m: 236, id: 'mosmix:10803', name: 'Freiburg' },
        sunshine_1h_min: 12,
        temperature_c: 7.4,
        visibility_km: 15.7,
        wind_direction_deg: 270,
        wind_gust_kmh: 37,
        wind_speed_kmh: 22,
      },
      forecast: {
        daily: [
          // 20 steps of 0.1 mm and 10 minutes, then 24, 24 and 11.
          {
            ...DAY,
            date: '2026-12-24',
            hours_covered: 20,
            precipitation_mm: 2,
            sunshine_hours: 3.3,
          },
          { ...DAY, date: '2026-12-25' },
          { ...DAY, date: '2026-12-26' },
          {
            ...morning,
            date: '2026-12-27',
            hours_covered: 11,
            precipitation_mm: 1.1,
            sunshine_hours: 1.8,
          },
        ],
        hourly: [],
        issued_at: '2026-12-24T04:00:00+01:00',
        point: {
          alternatives: [
            { distance_km: 8.1, elevation_m: 388, id: 'mosmix:P0254', name: 'KIRCHZARTEN' },
            { distance_km: 10, elevation_m: 1205, id: 'mosmix:K2360', name: 'SCHAUINSLAND' },
            { distance_km: 11.6, elevation_m: 445, id: 'mosmix:Q811', name: 'Buchenbach' },
          ],
          chosen_because: 'Nearest forecast point, 3.2 km away.',
          distance_km: 3.2,
          elevation_m: 236,
          id: 'mosmix:10803',
          name: 'Freiburg',
        },
        precipitation_probability_window: '06:00 UTC to 06:00 UTC the next day, more than 0.2 mm',
        timezone: 'Europe/Berlin',
        valid_until: '2026-12-27T11:00:00+01:00',
      },
      notice: '2026-12-24 covers 20 of 24 hours. 2026-12-27 covers 11 of 24 hours.',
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
      warnings: { count: 2, highest_level: 3, snapshot_time: '2026-12-24T09:55:00+01:00' },
    });
  });

  it.each([
    ['„Freiburg im Breisgau“', 'Freiburg im Breisgau'],
    ['  FREIBURG i. Br. ', 'Freiburg im Breisgau'],
    ['Freiburg–West', 'Freiburg-West'],
  ])('is found as %s', async (place, name) => {
    const { data } = await ask({ place });
    expect(data.resolved).toMatchObject({ input: expect.any(String), name });
    expect(data.forecast.point.id).toBe('mosmix:10803');
  });

  it('that is a station gets the point there, whatever its height', async () => {
    const steps = { coordinates: '10.98,47.42,2964.0', steps: STEPS };
    const { data } = await ask(
      { place: 'Zugspitze' },
      {
        cells: cellsAnswer({ Gemeinden: ['809180118,Gemeinde Grainau'] }),
        forecasts: { '10961': forecastAnswer({ ...steps, code: '10961' }) },
        reports: { '10961': reportAnswer('10961', FREIBURG_REPORT) },
      },
    );
    expect(data.resolved).toMatchObject({ kind: 'station', matched_by: 'station_name' });
    expect(data.forecast.point).toMatchObject({ elevation_m: 2964, id: 'mosmix:10961' });
    expect(data.current.station).toMatchObject({ distance_km: 0, name: 'Zugspitze' });
    expect(data.notice).not.toContain('lowest ground');
  });
});

describe('the text of a result', () => {
  const NOT_AVAILABLE = 'not available';
  const words = (text: string | undefined) => (text === NOT_AVAILABLE ? undefined : text);
  const number = (text: string | undefined) => {
    const plain = words(text)?.replace(/ (?:°C|%|km\/h|°|mm|hPa|km|cm|min|m)$/, '');
    return plain === undefined ? undefined : Number(plain);
  };
  const conditions = (text: string | undefined, code: string | undefined) =>
    code === undefined || code === NOT_AVAILABLE ? undefined : { code: number(code), text };

  /** Everything a reader of the text can know, in the shape of the structured content. */
  function readBack(blocks: readonly ReadBlock[], trailer: readonly ReadBlock[]): unknown {
    const sections = new Map<string, ReadBlock[]>();
    for (const block of blocks) {
      if (block.kind === 'heading') sections.set(block.text, []);
      else [...sections.values()].at(-1)?.push(block);
    }
    const list = (heading: string) => {
      const found = sections.get(heading)?.find((block) => block.kind === 'list');
      return found?.kind === 'list' ? found.items : [];
    };
    const facts = (heading: string): Record<string, string> =>
      Object.fromEntries(list(heading).map(({ label = '', text }) => [label, text]));
    const table = (heading: string): Record<string, string>[] => {
      const found = sections.get(heading)?.find((block) => block.kind === 'table');
      if (found?.kind !== 'table') return [];
      return found.rows.map((row) =>
        Object.fromEntries(row.map((cell, index) => [found.header[index], cell])),
      );
    };

    const place = facts('Place');
    const now = facts('Now');
    const forecast = facts('Forecast');
    const fireDanger = facts('Fire danger');
    const warnings = facts('Official warnings');
    const [notice] = trailer;
    return JSON.parse(
      JSON.stringify({
        attribution: list('Credits').map(({ text }) => text),
        current: now.Temperature
          ? {
              age_minutes: number(now.Age),
              cloud_cover_pct: number(now['Cloud cover']),
              conditions: conditions(now.Conditions, now['Conditions code']),
              dew_point_c: number(now['Dew point']),
              humidity_pct: number(now.Humidity),
              observed_at: now['Observed at'],
              precipitation_1h_mm: number(now['Precipitation, last hour']),
              pressure_msl_hpa: number(now['Pressure at sea level']),
              snow_depth_cm: number(now['Snow depth']),
              station: {
                distance_km: number(now['Station distance']),
                elevation_m: number(now['Station elevation']),
                id: now['Station id'],
                name: now.Station,
              },
              sunshine_1h_min: number(now['Sunshine, last hour']),
              temperature_c: number(now.Temperature),
              visibility_km: number(now.Visibility),
              wind_direction_deg: number(now['Wind from']),
              wind_gust_kmh: number(now['Gusts, last hour']),
              wind_speed_kmh: number(now.Wind),
            }
          : null,
        current_unavailable_reason: now.Reason,
        fire_danger: sections.has('Fire danger')
          ? {
              days: table('Fire danger').map((row) => ({
                date: row.Date,
                grassland: number(row['Grassland (1-5)']),
                woodland: number(row['Woodland (1-5)']),
              })),
              issued_at: fireDanger['Issued at'],
              station: {
                distance_km: number(fireDanger['Station distance']),
                elevation_m: number(fireDanger['Station elevation']),
                id: fireDanger['Station id'],
                name: fireDanger.Station,
              },
            }
          : undefined,
        forecast: {
          daily: table('By day').map((row) => ({
            cloud_cover_mean_pct: number(row['Cloud cover (%)']),
            conditions: conditions(row.Conditions, row.Code),
            date: row.Date,
            global_radiation_wh_m2: number(row['Global radiation (Wh/m²)']),
            ground_temperature_min_c: number(row['Ground min (°C)']),
            hours_covered: number(row['Hours covered']),
            hours_in_day: number(row['Hours in day']),
            precipitation_mm: number(row['Precipitation (mm)']),
            precipitation_probability_pct: number(row['Chance of rain (%)']),
            snow_mm: number(row['Snow (mm)']),
            sunshine_hours: number(row['Sunshine (h)']),
            temperature_max_c: number(row['Max (°C)']),
            temperature_min_c: number(row['Min (°C)']),
            wind_gust_max_kmh: number(row['Gusts (km/h)']),
            wind_speed_max_kmh: number(row['Wind (km/h)']),
          })),
          hourly: table('By hour').map((row) => ({
            cloud_cover_pct: number(row['Cloud cover (%)']),
            conditions: conditions(row.Conditions, row.Code),
            dew_point_c: number(row['Dew point (°C)']),
            global_radiation_wh_m2: number(row['Global radiation (Wh/m²)']),
            ground_temperature_c: number(row['Ground (°C)']),
            precipitation_mm: number(row['Precipitation (mm)']),
            precipitation_probability_pct: number(row['Chance of rain (%)']),
            pressure_msl_hpa: number(row['Pressure (hPa)']),
            snow_mm: number(row['Snow (mm)']),
            sunshine_min: number(row['Sunshine (min)']),
            temperature_c: number(row['Temperature (°C)']),
            time: row.Time,
            visibility_km: number(row['Visibility (km)']),
            wind_direction_deg: number(row['Wind from (°)']),
            wind_gust_kmh: number(row['Gusts (km/h)']),
            wind_speed_kmh: number(row['Wind (km/h)']),
          })),
          issued_at: forecast['Issued at'],
          point: {
            alternatives: table('Forecast').map((row) => ({
              distance_km: number(row['Distance (km)']),
              elevation_m: number(row['Elevation (m)']),
              id: row.Id,
              name: row.Name,
            })),
            chosen_because: forecast['Chosen because'],
            distance_km: number(forecast.Distance),
            elevation_m: number(forecast.Elevation),
            id: forecast.Id,
            name: forecast['Forecast point'],
          },
          precipitation_probability_window: forecast['Chance of rain of a day covers'],
          timezone: forecast['Time zone'],
          valid_until: forecast['Valid until'],
        },
        notice: notice?.kind === 'quote' ? notice.text : undefined,
        resolved: {
          also_matches:
            place['Also matches'] === 'nothing else' ? [] : place['Also matches']?.split('; '),
          district: words(place.District),
          input: place.Sent,
          kind: place.Kind,
          latitude: number(place.Latitude),
          longitude: number(place.Longitude),
          matched_by: place['Matched by'],
          merged_into: place['Merged into'],
          name: place.Name,
          state: words(place.State),
        },
        warnings:
          words(warnings['In force']) === undefined
            ? null
            : {
                count: number(warnings['In force']),
                highest_level:
                  warnings['Highest level'] === 'none'
                    ? undefined
                    : number(warnings['Highest level']),
                snapshot_time: warnings['As of'],
              },
        warnings_unavailable_reason: warnings.Reason,
      }),
    );
  }

  /** Gaps in every column of both tables, and a day with none of its fields. */
  const SPARSE = hourly('2026-12-24T04', '2026-12-26T10', (at, index) => {
    if (at.startsWith('2026-12-25')) return {};
    const { R101: _, ...values } = steady(at);
    return index === 9 ? { ww: 17 } : values;
  });

  it.each<[string, Input, Served | undefined]>([
    ['full blocks', { ...FREIBURG, days: 4, detail: 'hourly' }, undefined],
    [
      'three null blocks',
      COORDINATES,
      { cells: mapFailure(), reports: { '10803': htmlPage(404) }, warnings: htmlPage(504) },
    ],
    [
      'gaps in every part',
      { ...FREIBURG, detail: 'hourly' },
      {
        forecasts: { '10803': forecastAnswer({ steps: SPARSE }) },
        reports: {
          '10803': reportAnswer('10803', { at: '2026-12-24T08:30', temperature: '-0,4' }),
        },
        warnings: warningsAnswer('2026-12-24T08:55:00Z', IN_FORCE.slice(3)),
      },
    ],
    [
      'no other point and no distance',
      { station_id: 'mosmix:10803' },
      { catalogue: catalogueAnswer([CATALOGUE_ROWS[6]]) },
    ],
    [
      'global radiation on daily and hourly rows',
      { ...FREIBURG, detail: 'hourly' },
      {
        forecasts: {
          '10803': forecastAnswer({
            steps: hourly('2026-12-24T04', '2026-12-25T23', (at) => ({
              ...steady(at),
              Rad1h: 360,
            })),
          }),
        },
      },
    ],
    [
      'fire danger with both indices',
      { ...FREIBURG, days: 4, include: ['fire_danger'] },
      { fireDanger: {} },
    ],
    [
      'fire danger with one index unavailable',
      { ...FREIBURG, days: 4, include: ['fire_danger'] },
      { fireDanger: { woodlandCsv: { '1443': [htmlPage(504), htmlPage(504)] } } },
    ],
    [
      'fire danger with no days from today onward',
      { ...FREIBURG, days: 4, include: ['fire_danger'] },
      {
        fireDanger: {
          grasslandCsv: {
            '1443': fireDangerGzip([
              'StationsID;Termin;glfi_0;glfi_1;glfi_2;glfi_3;glfi_4;glfi_5;glfi_6',
              '1443;20261201 04:16;1;1;1;1;1;1;1',
            ]),
          },
          woodlandCsv: {
            '1443': fireDangerGzip([
              'StationsID;Termin;wbi_0;wbi_1;wbi_2;wbi_3;wbi_4;wbi_5;wbi_6',
              '1443;20261201 04:15;1;1;1;1;1;1;1',
            ]),
          },
        },
      },
    ],
  ])('with %s says all that the structured content has', async (_, input, served) => {
    const { data, text, trailer } = await ask(input, served);
    const [blocks = [], rest = []] = readMarkdown([text, trailer]);
    expect(blocks[0]).toEqual({
      kind: 'heading',
      level: 2,
      text: `Weather for ${data.resolved.name}`,
    });
    expect(readBack(blocks, rest)).toEqual(data);
  });
});

describe('coordinates', () => {
  it('are answered for the quarter they lie in', async () => {
    const { data } = await ask(COORDINATES);
    expect(data.resolved).toEqual({
      also_matches: [],
      district: 'Freiburg im Breisgau',
      input: '47.99, 7.8',
      kind: 'quarter',
      latitude: 47.99,
      longitude: 7.8,
      matched_by: 'coordinates',
      name: 'Freiburg-West',
      state: 'Baden-Württemberg',
    });
    expect(data.forecast.point).toMatchObject({ distance_km: 4, id: 'mosmix:10803' });
    expect(data.current.station.distance_km).toBe(4.5);
    expect(data.warnings.count).toBe(2);
    expect(data.attribution).toEqual([DATA_CREDIT, PLACE_CREDIT, QUARTER_CREDIT]);
  });

  it('get their forecast and report on the way before the map server has answered', async () => {
    const tool = await startTool();
    serve({ cells: never });
    // After 2 s without an answer the backup is asked, too.
    dwd.answer(BACKUP_MAPS, delayed(3000, htmlPage(504)));
    const answer = track(call(tool, COORDINATES));
    await pass(0);
    expect(answer.status).toBe('pending');
    expect(wasSent(MAPS)).toBe(true);
    expect(wasSent(forecastAddress('10803'))).toBe(true);
    expect(wasSent(reportAddress('10803'))).toBe(true);
    expect(wasSent(WARNINGS)).toBe(false);
    await pass(15_000);
    expect(answer.value?.data.forecast.daily).toHaveLength(4);
  });

  const NOT_SAID = "DWD's map server did not say which municipality this point is in.";
  const NOWHERE = 'These coordinates are in no German municipality, so no warnings are checked.';

  it('in no German municipality are told apart from a municipality nobody knows', async () => {
    const abroad = await ask(COORDINATES, { cells: cellsAnswer({}) });
    expect(wasSent(WARNINGS)).toBe(false);
    const unknown = await ask(COORDINATES, { cells: mapFailure() });

    expect(abroad.data).toMatchObject({
      warnings: null,
      warnings_unavailable_reason:
        'DWD warns by municipality, and there is none in Germany at this point.',
    });
    expect(abroad.data.notice).toContain(NOWHERE);
    expect(abroad.data.notice).not.toContain(NOT_SAID);
    expect(unknown.data).toMatchObject({
      warnings: null,
      warnings_unavailable_reason:
        "Without DWD's map server it is not known which municipality's warnings apply.",
    });
    expect(unknown.data.notice).toContain(NOT_SAID);
    expect(unknown.data.notice).not.toContain(NOWHERE);

    // Everything else is the same, and neither claims a place.
    const resolved = {
      also_matches: [],
      input: '47.99, 7.8',
      kind: 'point',
      latitude: 47.99,
      longitude: 7.8,
      matched_by: 'coordinates',
      name: '47.99, 7.8',
    };
    for (const { data } of [abroad, unknown]) {
      expect(data.resolved).toEqual(resolved);
      expect(data.attribution).toEqual([DATA_CREDIT]);
      expect(data.current.temperature_c).toBe(7.4);
    }
  });
});

describe('a part that fails', () => {
  const OLD = { ...FREIBURG_REPORT, at: '2026-12-24T07:00' };

  it.each<[string, Served, object]>([
    [
      'the report',
      { reports: { '10803': htmlPage(504) } },
      {
        current: null,
        current_unavailable_reason: "DWD's current reports could not be read.",
      },
    ],
    [
      'reports that are all too old',
      { reports: { '10803': reportAnswer('10803', OLD), Q811: reportAnswer('Q811', OLD) } },
      {
        current: null,
        current_unavailable_reason:
          'The nearest stations with current reports have sent no temperature in the last 2 hours: Freiburg; Buchenbach; Feldberg/Schwarzwald.',
      },
    ],
    [
      'the folder of reports',
      { reportFolder: htmlPage(504) },
      {
        current: null,
        current_unavailable_reason: "DWD's current reports could not be read.",
      },
    ],
    [
      'the warnings',
      { warnings: htmlPage(504) },
      { warnings: null, warnings_unavailable_reason: "DWD's warnings could not be read." },
    ],
    [
      'a warning file that is damaged',
      { warnings: new Response('PK', { headers: { 'Last-Modified': 'x' } }) },
      { warnings: null, warnings_unavailable_reason: "DWD's warnings could not be read." },
    ],
    [
      'a warning file of 61 minutes ago',
      { warnings: warningsAnswer('2026-12-24T07:59:00Z', IN_FORCE) },
      {
        warnings: null,
        warnings_unavailable_reason:
          "DWD's newest warnings are too old to say what is in force now.",
      },
    ],
  ])('alone costs only itself: %s', async (_, served, lost) => {
    const { data } = await ask(FREIBURG, served);
    const { data: whole } = await ask(FREIBURG);
    expect(data).toEqual({ ...whole, ...lost });
  });

  it('may be a newer warning file, and the age of the one counted is said', async () => {
    const { data } = await ask(FREIBURG, {
      warnings: warningsAnswer('2026-12-24T08:44:00Z', IN_FORCE),
    });
    expect(data.warnings).toMatchObject({ count: 2, snapshot_time: '2026-12-24T09:44:00+01:00' });
    expect(data.notice).toContain(
      "The warnings are those in DWD's file from 2026-12-24T09:44:00+01:00. One issued after that is not counted.",
    );
    expect((await ask(FREIBURG)).data.notice ?? '').not.toContain('not counted');
  });

  it('may be the names of the stations, which are then those of the catalogue', async () => {
    const { data } = await ask(FREIBURG, { stationList: htmlPage(504) });
    expect(data.forecast.point.name).toBe('FREIBURG');
    expect(data.current.station.name).toBe('FREIBURG');
    expect(data.warnings.count).toBe(2);
  });

  it.each<[string, Served, object]>([
    [
      'the report',
      { reports: { '10803': [never, never] } },
      {
        current: null,
        current_unavailable_reason:
          "DWD's current reports did not arrive in time. Repeat the call to try again.",
      },
    ],
    [
      'the warnings',
      { warnings: [never, never] },
      {
        warnings: null,
        warnings_unavailable_reason:
          "DWD's warnings did not arrive in time. Repeat the call to try again.",
      },
    ],
  ])('by hanging holds the answer up for 15 s and no longer: %s', async (_, served, lost) => {
    const tool = await startTool();
    serve(served);
    const answer = track(call(tool, FREIBURG));
    await pass(14_999);
    expect(answer.status).toBe('pending');
    await pass(1);
    expect(answer.value?.data).toMatchObject(lost);
    expect(answer.value?.data.forecast.daily).toHaveLength(4);
  });

  // DWD's file server is sent two requests at a time. One that is stuck gives its place up after 8 s.
  const FORECAST = { forecast: { point: { id: 'mosmix:10803' } } };

  it('may be two that hang at first and arrive when they are asked for again', async () => {
    const tool = await startTool();
    serve({
      reportFolder: [never, reportsAnswer()],
      warnings: [never, warningsAnswer('2026-12-24T08:55:00Z', IN_FORCE)],
    });
    const answer = track(call(tool, FREIBURG));
    await pass(40_000);
    expect(answer.value?.data).toMatchObject({ ...FORECAST, warnings: { count: 2 } });
  });

  it('may be two that never arrive, and the forecast does', async () => {
    const tool = await startTool();
    serve({ reportFolder: [never, never], warnings: [never, never] });
    const answer = track(call(tool, FREIBURG));
    await pass(40_000);
    expect(answer.value?.data).toMatchObject({ ...FORECAST, current: null, warnings: null });
  });

  it('by hanging twice does not hold up the forecast of the next caller', async () => {
    const tool = await startTool();
    serve({ warnings: [never, never] });
    const answer = track(call(tool, FREIBURG));
    await pass(9000);
    dwd.answer(MAPS, cellsAnswer(IN_THE_WEST));
    dwd.answer(
      forecastAddress('Q811'),
      forecastAnswer({ code: 'Q811', coordinates: '8.00,47.96,445.0', steps: STEPS }),
    );
    const next = track(call(tool, { station_id: 'mosmix:Q811' }));
    await pass(40_000);
    expect(answer.value?.data).toMatchObject(FORECAST);
    expect(next.value?.data).toMatchObject({ forecast: { point: { id: 'mosmix:Q811' } } });
  });
});

describe('the forecast', () => {
  const xml = forecastXml({ steps: STEPS });

  it.each<[string, Served, string, JsonRpcErrorCode]>([
    [
      'is not there for now',
      { forecasts: { '10803': htmlPage(504) } },
      'upstream_unavailable',
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'is cut off',
      { forecasts: { '10803': forecastAnswer(xml.slice(0, -20)) } },
      'upstream_changed',
      JsonRpcErrorCode.SerializationError,
    ],
    [
      'has no list of points',
      { catalogue: htmlPage(504) },
      'upstream_unavailable',
      JsonRpcErrorCode.ServiceUnavailable,
    ],
  ])('fails the call when it %s', async (_, served, reason, code) => {
    expect(await refusal(FREIBURG, served)).toMatchObject({ code, reason });
  });

  it('fails the call after 15 s when it hangs', async () => {
    const tool = await startTool();
    serve({ forecasts: { '10803': [never, never] } });
    const answer = track(call(tool, FREIBURG));
    await pass(14_999);
    expect(answer.status).toBe('pending');
    await pass(1);
    expect(answer.value && errorIn(answer.value)).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      reason: 'upstream_timeout',
    });
  });

  it('that three points do not have fails the call with the coordinates', async () => {
    const gone = () => htmlPage(404, '404 Not Found');
    const forecasts = { '10803': gone(), K2360: gone(), P0254: gone() };
    expect(await refusal(COORDINATES, { forecasts })).toEqual({
      code: JsonRpcErrorCode.NotFound,
      details: expect.objectContaining({ latitude: 47.99, longitude: 7.8 }),
      message: 'DWD has no forecast for a point within 50 km of 47.99, 7.8.',
      reason: 'no_forecast_point',
    });
  });

  it('is asked for no more once the call was cancelled', async () => {
    const tool = await startTool();
    serve({ forecasts: { '10803': never } });
    const controller = new AbortController();
    const answer = track(call(tool, FREIBURG, controller.signal));
    await pass(1000);
    const sent = dwd.sent.find(({ url }) => url.pathname.endsWith('.kmz'));
    expect(sent?.request.signal.aborted).toBe(false);
    controller.abort();
    await pass(0);
    expect(sent?.request.signal.aborted).toBe(true);
    expect(answer.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

describe('the days of a result', () => {
  /** A run of the usual length: 247 steps on 11 dates. */
  const long = () => ({
    forecasts: {
      '10803': forecastAnswer({ steps: hourly('2026-12-24T04', '2027-01-03T10', steady) }),
    },
  });
  const datesOf = ({ data }: Awaited<ReturnType<typeof ask>>) =>
    data.forecast.daily.map(({ date }: { date: string }) => date);

  it('are 5 when nothing is said, today first', async () => {
    const answer = await ask(FREIBURG, long());
    expect(datesOf(answer)).toEqual([
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-27',
      '2026-12-28',
    ]);
    expect(answer.data.notice).toBe('2026-12-24 covers 20 of 24 hours.');
  });

  it('are 10 at most, and a larger number is said to be one', async () => {
    const most = await ask({ ...FREIBURG, days: 10 }, long());
    expect(datesOf(most)).toHaveLength(10);
    expect(most.data.notice).not.toContain('maximum');
    const more = await ask({ ...FREIBURG, days: 11 }, long());
    expect(datesOf(more)).toEqual(datesOf(most));
    expect(more.data.notice).toBe(
      "days 11 is above this tool's maximum of 10; 10 were returned. 2026-12-24 covers 20 of 24 hours.",
    );
  });

  it('above 10 are refused where the operator wants that', async () => {
    vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
    expect(await refusal({ ...FREIBURG, days: 11 }, {})).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'limit_too_large',
    });
  });

  it('begin with the new day after midnight in Germany, not in UTC', async () => {
    vi.setSystemTime(new Date('2026-12-24T23:30:00Z'));
    const answer = await ask(
      { ...FREIBURG, detail: 'hourly' },
      { forecasts: { '10803': forecastAnswer({ steps: STEPS }) } },
    );
    expect(datesOf(answer)[0]).toBe('2026-12-25');
    // Yesterday was partial, too, but is no longer shown.
    expect(answer.data.notice).toBe('2026-12-27 covers 11 of 24 hours.');
    expect(answer.data.forecast.hourly[0].time).toBe('2026-12-25T01:00:00+01:00');
  });
});

describe('the hours of a result', () => {
  const HOUR = {
    cloud_cover_pct: 75,
    conditions: { code: 61, text: 'light rain' },
    dew_point_c: 5,
    ground_temperature_c: 5.5,
    precipitation_mm: 0.1,
    precipitation_probability_pct: 20,
    pressure_msl_hpa: 1013,
    snow_mm: 0,
    sunshine_min: 10,
    temperature_c: 7,
    visibility_km: 20,
    wind_direction_deg: 270,
    wind_gust_kmh: 36,
    wind_speed_kmh: 18,
  };

  it.each(['hourly', ' HOURLY ', 'Hourly'])('are the next 24 with detail %j', async (detail) => {
    const { data } = await ask({ ...FREIBURG, detail: detail as 'hourly' });
    expect(data.forecast.hourly).toHaveLength(24);
    expect(data.forecast.hourly[0]).toEqual({ ...HOUR, time: '2026-12-24T11:00:00+01:00' });
    expect(data.forecast.hourly[23]).toEqual({ ...HOUR, time: '2026-12-25T10:00:00+01:00' });
    expect(data.forecast.daily).toHaveLength(4);
  });

  it('are those from start to end', async () => {
    const { data } = await ask({
      ...FREIBURG,
      detail: 'hourly',
      end: '2026-12-25 16:00',
      start: '25.12.2026 15:00',
    });
    expect(data.forecast.hourly.map(({ time }: { time: string }) => time)).toEqual([
      '2026-12-25T15:00:00+01:00',
      '2026-12-25T16:00:00+01:00',
    ]);
    expect(data.notice).not.toContain('start and end');
    expect(data.notice).not.toContain('No forecast for the hours');
  });

  it('take a blank start and end as not sent', async () => {
    const { data } = await ask({ ...FREIBURG, detail: 'hourly', end: '', start: '  ' });
    expect(data.forecast.hourly).toHaveLength(24);
  });

  it.each([{ start: 'tomorrow' }, { end: '2026-12-25' }, { start: 'next week' }])(
    'are none with detail daily, and %j is said to be unused',
    async (window) => {
      const { data } = await ask({ ...FREIBURG, ...window });
      expect(data.forecast.hourly).toEqual([]);
      expect(data.notice).toMatch(
        /hours\. start and end were not used: they choose hours, with detail hourly\.$/,
      );
    },
  );

  it.each([{ start: '2027-02-01' }, { end: '2026-12-23', start: '2026-12-20' }])(
    'that the forecast does not have, %j, fail with the times it has',
    async (window) => {
      const first = '2026-12-24T05:00:00+01:00';
      const last = '2026-12-27T11:00:00+01:00';
      expect(await refusal({ ...FREIBURG, ...window, detail: 'hourly' })).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        details: { first_time: first, last_time: last },
        message: expect.stringContaining(`The forecast runs from ${first} to ${last}.`),
        reason: 'window_outside_forecast',
      });
    },
  );

  it('names both missing spans separately from the days shown', async () => {
    const { data, trailer } = await ask({
      ...FREIBURG,
      detail: 'hourly',
      days: 1,
      start: '2026-12-24',
      end: '2026-12-27',
    });
    expect(data.forecast.daily).toHaveLength(1);
    expect(data.forecast.hourly).toHaveLength(79);
    for (const span of [
      '2026-12-24T01:00:00+01:00 to 2026-12-24T04:00:00+01:00',
      '2026-12-27T12:00:00+01:00 to 2026-12-28T00:00:00+01:00',
    ]) {
      expect(data.notice).toContain(span);
      expect(readMarkdown([trailer])[0]?.[0]).toMatchObject({
        kind: 'quote',
        text: expect.stringContaining(span),
      });
    }
  });

  it.each([
    ['2026-12-25', '2026-12-25T00:30:00+01:00'],
    ['2026-12-25T12:10', '2026-12-25T12:50'],
  ])(
    'distinguishes a window without an hour ending from missing data at %s',
    async (start, end) => {
      const error = await refusal({ ...FREIBURG, detail: 'hourly', start, end });
      expect(error.reason).toBe('window_outside_forecast');
      expect(error.message).toContain('no hour ending');
      expect(error.message).not.toContain('left out');
    },
  );

  it('names an internal gap without rounding a partial hour into the request', async () => {
    const steps = STEPS.filter(({ at }) => at !== '2026-12-25T11');
    const { data } = await ask(
      { ...FREIBURG, detail: 'hourly', start: '2026-12-25T10:30', end: '2026-12-25T13:30' },
      { forecasts: { '10803': forecastAnswer({ steps }) } },
    );
    expect(data.forecast.hourly.map(({ time }: { time: string }) => time)).toEqual([
      '2026-12-25T11:00:00+01:00',
      '2026-12-25T13:00:00+01:00',
    ]);
    expect(data.notice).toContain('No forecast for the hours ending at 2026-12-25T12:00:00+01:00.');
  });

  it('that end before now are refused with the reason, without a window that runs backwards', async () => {
    const window = { detail: 'hourly', end: '2026-12-24T09:00' } as const;
    expect(await refusal({ ...FREIBURG, ...window })).toMatchObject({
      message:
        'end 2026-12-24T09:00 is before now, where the hours begin when start is left out. The forecast runs from 2026-12-24T05:00:00+01:00 to 2026-12-27T11:00:00+01:00.',
      reason: 'window_outside_forecast',
    });
  });
});

describe('a place abroad', () => {
  const TOKYO = { latitude: 35.68, longitude: 139.77 };
  const tokyo = (): Served => ({
    catalogue: catalogueAnswer([
      ...CATALOGUE_ROWS,
      catalogueRow({ code: '47662', elevationM: 5, name: 'Tokyo Narita', point: TOKYO }),
    ]),
    cells: cellsAnswer({}),
    forecasts: {
      // One degree more at each step, so that a value names its step.
      '47662': forecastAnswer({
        code: '47662',
        coordinates: '139.77,35.68,5.0',
        steps: hourly('2026-12-24T04', '2026-12-27T10', (_, index) => ({ TTT: 273.15 + index })),
      }),
    },
  });

  it('far away has its own days and times, and says how they are cut', async () => {
    // 01:00 on the 25th in Tokyo, still the 24th in Germany.
    vi.setSystemTime(new Date('2026-12-24T16:00:00Z'));
    const { data } = await ask({ ...TOKYO, detail: 'hourly' }, tokyo());
    expect(data).toMatchObject({
      attribution: [DATA_CREDIT],
      current: null,
      current_unavailable_reason: 'No station with current reports is within 60 km.',
      forecast: {
        daily: [
          { date: '2026-12-25', hours_covered: 24, temperature_max_c: 35, temperature_min_c: 12 },
          { date: '2026-12-26', hours_covered: 24, temperature_max_c: 59, temperature_min_c: 36 },
          { date: '2026-12-27', hours_covered: 19, temperature_max_c: 78, temperature_min_c: 60 },
        ],
        issued_at: '2026-12-24T12:00:00+09:00',
        point: { distance_km: 0, id: 'mosmix:47662' },
        timezone: 'UTC+09:00',
        valid_until: '2026-12-27T19:00:00+09:00',
      },
      notice:
        '2026-12-27 covers 19 of 24 hours. These coordinates are in no German municipality, so no warnings are checked. Days are cut at UTC+09:00, taken from the longitude, not from the legal time of the place.',
    });
    expect(data.forecast.hourly[0]).toEqual({
      temperature_c: 13,
      time: '2026-12-25T02:00:00+09:00',
    });
  });

  const LOS_ANGELES = { latitude: 34.05, longitude: -118.24 };
  const losAngeles = (): Served => ({
    catalogue: catalogueAnswer([
      ...CATALOGUE_ROWS,
      catalogueRow({ code: '72295', elevationM: 30, name: 'Los Angeles', point: LOS_ANGELES }),
    ]),
    cells: cellsAnswer({}),
    forecasts: {
      '72295': forecastAnswer({
        code: '72295',
        coordinates: '-118.24,34.05,30.0',
        steps: hourly('2026-12-24T04', '2026-12-27T10', steady),
      }),
    },
  });

  it.each<[string, string, object, () => Served, string, string, string, string]>([
    // 01:00 on the 25th in Tokyo, 17:00 on the 24th in Germany.
    [
      'Tokyo',
      '2026-12-24T16:00:00Z',
      TOKYO,
      tokyo,
      'today',
      'today',
      '2026-12-25T01:00:00+09:00',
      '2026-12-26T00:00:00+09:00',
    ],
    [
      'Tokyo',
      '2026-12-24T16:00:00Z',
      TOKYO,
      tokyo,
      '2026-12-25',
      'today',
      '2026-12-25T01:00:00+09:00',
      '2026-12-26T00:00:00+09:00',
    ],
    // 18:00 on the 24th in Los Angeles, 03:00 on the 25th in Germany.
    [
      'Los Angeles',
      '2026-12-25T02:00:00Z',
      LOS_ANGELES,
      losAngeles,
      'today',
      'today',
      '2026-12-24T01:00:00-08:00',
      '2026-12-25T00:00:00-08:00',
    ],
    [
      'Los Angeles',
      '2026-12-25T02:00:00Z',
      LOS_ANGELES,
      losAngeles,
      'Tomorrow',
      'tomorrow',
      '2026-12-25T01:00:00-08:00',
      '2026-12-26T00:00:00-08:00',
    ],
  ])(
    'has its own today and tomorrow: %s at %s',
    async (_name, now, point, world, start, end, first, last) => {
      vi.setSystemTime(new Date(now));
      const { data } = await ask({ ...point, detail: 'hourly', end, start }, world());
      const { hourly: hours } = data.forecast;
      expect([hours[0].time, hours.at(-1).time, hours.length]).toEqual([first, last, 24]);
    },
  );

  it('refuses a start after its own today', async () => {
    vi.setSystemTime(new Date('2026-12-25T02:00:00Z'));
    const window = { detail: 'hourly', end: 'today', start: '2026-12-25' } as const;
    expect(await refusal({ ...LOS_ANGELES, ...window }, losAngeles())).toMatchObject({
      message: 'start 2026-12-25 is after end today.',
      reason: 'invalid_date',
    });
  });

  it('next to Germany has German days, and no word about them', async () => {
    const basel = { latitude: 47.55, longitude: 7.58 };
    const { data } = await ask(basel, {
      catalogue: catalogueAnswer([
        ...CATALOGUE_ROWS,
        catalogueRow({ code: '06601', elevationM: 316, name: 'Basel-Binningen', point: basel }),
      ]),
      cells: cellsAnswer({}),
      forecasts: {
        '06601': forecastAnswer({ code: '06601', coordinates: '7.58,47.55,316.0', steps: STEPS }),
      },
    });
    expect(data.forecast).toMatchObject({
      daily: [
        { date: '2026-12-24', temperature_max_c: 10, temperature_min_c: 2 },
        { date: '2026-12-25' },
        { date: '2026-12-26' },
        { date: '2026-12-27' },
      ],
      point: { id: 'mosmix:06601' },
      timezone: 'Europe/Berlin',
    });
    expect(data.notice).not.toContain('Days are cut');
    // Two nearer stations have no file.
    expect(data.current.station).toMatchObject({ distance_km: 55.9, name: 'Freiburg' });
  });
});

describe('the height of the forecast point', () => {
  const alone = (code: string, elevationM: number): Served => ({
    catalogue: catalogueAnswer([CATALOGUE_ROWS[6]]),
    forecasts: {
      [code]: forecastAnswer({ coordinates: `7.83,48.02,${elevationM}.0`, steps: STEPS }),
    },
  });
  const SENTENCE = (metres: number, side: string, name: string) =>
    `The forecast point is ${metres} m ${side} the lowest ground of ${name}; temperatures there can differ.`;

  // The lowest ground is at 195 m in Freiburg and at 410 m in Oberried.
  it.each([
    [FREIBURG, 495, undefined],
    [FREIBURG, 496, SENTENCE(301, 'above', 'Freiburg im Breisgau')],
    [{ place: 'Oberried' }, 110, undefined],
    [{ place: 'Oberried' }, 109, SENTENCE(301, 'below', 'Oberried')],
  ])('for %j at %i m', async (input, elevationM, sentence) => {
    const { data } = await ask(input, alone('10803', elevationM));
    if (sentence) expect(data.notice).toContain(sentence);
    else expect(data.notice).not.toContain('lowest ground');
  });

  it('is not compared for coordinates, whose ground nobody knows', async () => {
    const { data } = await ask(COORDINATES, alone('10803', 1200));
    expect(data.notice).not.toContain('lowest ground');
  });
});

describe('station_id', () => {
  const BUCHENBACH = {
    code: 'Q811',
    coordinates: '8.00,47.96,445.0',
    name: 'BUCHENBACH',
    steps: STEPS,
  };
  const inBuchenbach = (): Served => ({
    cells: cellsAnswer({ Gemeinden: ['808315020,Gemeinde Buchenbach'] }),
    forecasts: { Q811: forecastAnswer(BUCHENBACH) },
    reports: { Q811: reportAnswer('Q811', FREIBURG_REPORT) },
  });

  it.each(['mosmix:Q811', ' MOSMIX:q811 ', 'cdc:757', 'cdc: 00757', '757', 'q811'])(
    'alone, as %j, is that point and its surroundings',
    async (station_id) => {
      const { data } = await ask({ station_id }, inBuchenbach());
      expect(data.forecast.point).toEqual({
        alternatives: [
          { distance_km: 3.8, elevation_m: 388, id: 'mosmix:P0254', name: 'KIRCHZARTEN' },
          { distance_km: 7.9, elevation_m: 1205, id: 'mosmix:K2360', name: 'SCHAUINSLAND' },
          { distance_km: 9.5, elevation_m: 1486, id: 'mosmix:10908', name: 'Feldberg/Schwarzwald' },
        ],
        chosen_because: 'This station was requested.',
        elevation_m: 445,
        id: 'mosmix:Q811',
        name: 'Buchenbach',
      });
      expect(data.current.station).toMatchObject({ distance_km: 0, id: 'mosmix:Q811' });
      expect(data.resolved).toEqual({
        also_matches: [],
        district: 'Breisgau-Hochschwarzwald',
        input: station_id.trim(),
        kind: 'station',
        latitude: 47.9625,
        longitude: 7.9983,
        matched_by: 'station_id',
        name: 'Buchenbach',
        state: 'Baden-Württemberg',
      });
      expect(data.warnings.count).toBe(0);
    },
  );

  it('beside a place decides the point alone', async () => {
    const { data } = await ask(
      { ...FREIBURG, station_id: 'mosmix:Q811' },
      { forecasts: { Q811: forecastAnswer(BUCHENBACH) } },
    );
    expect(data.resolved.name).toBe('Freiburg im Breisgau');
    expect(data.forecast.point).toMatchObject({ distance_km: 11.8, id: 'mosmix:Q811' });
    expect(data.current.station.id).toBe('mosmix:10803');
    expect(data.warnings.count).toBe(2);
  });

  /** A station of the past in the north of the city, which DWD pairs with no point. */
  const HERDERN = 'cdc:1447';
  const BECAUSE =
    'DWD pairs Freiburg im Breisgau-Herdern (cdc:1447) with no forecast point, so this is the one nearest to it.';

  it('of a station without a pair gives the point nearest to it', async () => {
    const { data } = await ask({ station_id: HERDERN }, {});
    expect(data.forecast.point).toMatchObject({ chosen_because: BECAUSE, id: 'mosmix:10803' });
    expect(data.resolved).toMatchObject({
      input: HERDERN,
      kind: 'station',
      latitude: 48.013,
      longitude: 7.8588,
      name: 'Freiburg im Breisgau-Herdern',
    });
  });

  it('of a station without a pair has its distance from that station', async () => {
    const { data } = await ask({ station_id: HERDERN }, {});
    expect(data.forecast.point.distance_km).toBe(2.3);
  });

  it('of a station without a pair, beside coordinates, has the distances from there', async () => {
    const { data } = await ask({ ...COORDINATES, station_id: HERDERN }, {});
    expect(data.forecast.point).toMatchObject({
      alternatives: [
        { distance_km: 11.5, id: 'mosmix:P0254' },
        { distance_km: 11.9, id: 'mosmix:K2360' },
        { distance_km: 15.1, id: 'mosmix:Q811' },
      ],
      chosen_because: BECAUSE,
      distance_km: 4,
      id: 'mosmix:10803',
    });
  });

  it('of a station whose pair is not known, because the list fails, says so', async () => {
    const { data } = await ask(
      { station_id: 'cdc:1443' },
      { stationList: times(3, htmlPage(504)) },
    );
    expect(data.forecast.point).toMatchObject({
      chosen_because:
        "DWD's list of paired stations could not be read, so this is the forecast point nearest to Freiburg (cdc:1443).",
      id: 'mosmix:10803',
    });
  });

  it('of a climate station whose point has no file gives the next point', async () => {
    const { data } = await ask(
      { station_id: 'cdc:757' },
      {
        forecasts: {
          P0254: forecastAnswer({ code: 'P0254', coordinates: '7.95,47.97,388.0', steps: STEPS }),
          Q811: times(2, htmlPage(404, '404 Not Found')),
        },
      },
    );
    expect(data.forecast.point).toMatchObject({
      chosen_because:
        'DWD has no forecast file for Buchenbach (mosmix:Q811), the point it pairs with Buchenbach (cdc:757), so this is the one nearest to that station.',
      id: 'mosmix:P0254',
    });
    expect(data.resolved).toMatchObject({ input: 'cdc:757', name: 'Buchenbach' });
  });

  it('of a point without a file fails with its name', async () => {
    const served = { forecasts: { Q811: htmlPage(404, '404 Not Found') } };
    expect(await refusal({ station_id: 'mosmix:Q811' }, served)).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      message: 'DWD has no forecast file for Buchenbach (mosmix:Q811).',
      reason: 'station_not_found',
    });
  });

  it.each([
    ['mosmix:99999', 'station_not_found'],
    ['cdc:99999', 'station_not_found'],
    ['Freiburg', 'station_not_found'],
    ['10510', 'station_id_ambiguous'],
    ['10803', 'station_id_ambiguous'],
  ])('%s fails with %s', async (station_id, reason) => {
    expect(await refusal({ station_id })).toMatchObject({ reason });
    expect(await refusal({ ...FREIBURG, station_id })).toMatchObject({ reason });
  });
});

describe('a server that is busy', () => {
  it('turns a call away and says when to come back', async () => {
    const tool = await startTool();
    // The lists of points and stations are asked for once. The forecasts of the points then fill the queue.
    const codes = Array.from({ length: 40 }, (_, index) => `Z${String(index).padStart(3, '0')}`);
    serve({
      catalogue: catalogueAnswer(
        codes.map((code, index) =>
          catalogueRow({
            code,
            elevationM: 200,
            name: `Point ${code}`,
            point: { latitude: 48 + index / 10, longitude: 9 },
          }),
        ),
      ),
      cells: times(80, never),
      forecasts: Object.fromEntries(codes.map((code) => [code, [never, never]])),
      reportFolder: reportsAnswer([]),
      warnings: [never, never],
    });
    const calls = codes.map((code) => track(call(tool, { station_id: `mosmix:${code}` })));
    await pass(1000);
    const turnedAway = calls.filter(({ status }) => status === 'resolved');
    expect(turnedAway.length).toBeGreaterThan(0);
    for (const { value } of turnedAway) {
      if (!value) throw new Error('A resolved call has a value.');
      expect(errorIn(value)).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        details: { retryAfter: expect.any(Number), retryable: true },
        reason: 'server_busy',
      });
    }
  });
});

describe('an input that cannot be served', () => {
  it.each<[Input, string]>([
    [{}, 'location_missing'],
    [{ place: '  ', station_id: '' }, 'location_missing'],
    [{ ...FREIBURG, ...COORDINATES }, 'location_conflict'],
    [{ ...FREIBURG, latitude: 48 }, 'location_conflict'],
    [{ latitude: 48 }, 'location_conflict'],
    [{ longitude: 7.8, station_id: 'mosmix:10803' }, 'location_conflict'],
    [{ place: 'Neustadt' }, 'place_ambiguous'],
    [{ place: 'Freiburg, Schweiz' }, 'place_not_found'],
    [{ place: '79098' }, 'place_not_found'],
    [{ place: 'Bayern' }, 'place_too_broad'],
    [{ place: 'Deutschland' }, 'place_too_broad'],
    [{ ...FREIBURG, detail: 'hourly', start: '2026-02-30' }, 'invalid_date'],
    [{ ...FREIBURG, detail: 'hourly', start: '2026–12–25' }, 'invalid_date'],
    [{ ...FREIBURG, detail: 'hourly', start: '2027-03-28T02:30' }, 'invalid_date'],
    [{ ...FREIBURG, detail: 'hourly', end: '2026-12-24', start: '2026-12-25' }, 'invalid_date'],
  ])('%j fails with %s', async (input, reason) => {
    const code =
      reason === 'place_not_found' ? JsonRpcErrorCode.NotFound : JsonRpcErrorCode.ValidationError;
    expect(await refusal(input)).toMatchObject({ code, reason });
  });

  it.each<[Input]>([
    [{ ...FREIBURG, days: 0 }],
    [{ ...FREIBURG, days: 1.5 }],
    [{ latitude: 90.1, longitude: 7.8 }],
    [{ latitude: 48, longitude: -180.1 }],
    [{ ...FREIBURG, detail: 'weekly' as 'daily' }],
    [{ ...FREIBURG, include: ['pollen' as 'fire_danger'] }],
    [{ ...FREIBURG, include: ['  ' as 'fire_danger'] }],
  ])('%j is refused before anything is read', async (input) => {
    const { code } = await refusal(input);
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(dwd.sent).toEqual([]);
  });
});

describe('snow part and 5 cm ground temperature', () => {
  it('returns mixed rain/snow and sub-zero ground minimum beside positive 2 m air temperatures', async () => {
    const mixed = hourly('2026-12-24T04', '2026-12-25T23', (at) => ({
      ...steady(at),
      RR1c: 0.5,
      RRS1c: 0.2,
      T5cm: at === '2026-12-25T22' ? 271.35 : 274.15,
      TTT: 275.65,
      ...(at.endsWith('T06') && { TN: 273.95 }),
    }));
    const { data, text, trailer } = await ask(
      { ...FREIBURG, detail: 'hourly' },
      { forecasts: { '10803': forecastAnswer({ steps: mixed }) } },
    );
    expect(data.forecast.daily[1]).toMatchObject({
      date: '2026-12-25',
      ground_temperature_min_c: -1.8,
      precipitation_mm: 12,
      snow_mm: 4.8,
      temperature_min_c: 0.8,
    });
    expect(data.forecast.hourly[0]).toMatchObject({
      ground_temperature_c: 1,
      precipitation_mm: 0.5,
      snow_mm: 0.2,
      temperature_c: 2.5,
    });
    expect(text).toContain('Ground min (°C)');
    expect(text).toContain('Snow (mm)');
    expect(readMarkdown([text, trailer])[0]?.length).toBeGreaterThan(0);
  });

  it('omits ground temperature when T5cm is absent (e.g. mountain summit) without affecting snow_mm', async () => {
    const summit = hourly('2026-12-24T04', '2026-12-25T23', (at) => {
      const { T5cm: _, ...rest } = steady(at);
      return { ...rest, RR1c: 0.3, RRS1c: 0.3 };
    });
    const { data } = await ask(
      { ...FREIBURG, detail: 'hourly' },
      { forecasts: { '10803': forecastAnswer({ steps: summit }) } },
    );
    expect(data.forecast.daily[1]).toMatchObject({ precipitation_mm: 7.2, snow_mm: 7.2 });
    expect('ground_temperature_min_c' in data.forecast.daily[1]).toBe(false);
    expect('ground_temperature_c' in data.forecast.hourly[0]).toBe(false);
  });
});

describe('global radiation (Rad1h)', () => {
  it('returns rounded Wh/m² on daily and hourly rows with format parity and zero extra requests', async () => {
    const sunny = hourly('2026-12-24T04', '2026-12-25T23', (at) => ({
      ...steady(at),
      // 2026-12-25 has 24 hours: 180 kJ/m² each -> 4320 / 3.6 = 1200 Wh/m² daily, 50 Wh/m² hourly.
      Rad1h: at.startsWith('2026-12-25') ? 180 : 10,
    }));
    const { data, text, trailer } = await ask(
      { ...FREIBURG, detail: 'hourly', end: '2026-12-25T12:00', start: '2026-12-25T10:00' },
      { forecasts: { '10803': forecastAnswer({ steps: sunny }) } },
    );
    expect(data.forecast.daily[0]).toMatchObject({
      date: '2026-12-24',
      // 20 covered hours * 10 kJ/m² / 3.6 = 55.555... -> 56 Wh/m²
      global_radiation_wh_m2: 56,
    });
    expect(data.forecast.daily[1]).toMatchObject({
      date: '2026-12-25',
      global_radiation_wh_m2: 1200,
    });
    expect(data.forecast.hourly[0]).toMatchObject({ global_radiation_wh_m2: 50 });
    expect(text).toContain('Global radiation (Wh/m²)');
    const [blocks = [], ...rest] = readMarkdown([text, trailer]);
    expect(
      blocks.some(
        (block) => block.kind === 'table' && block.header.includes('Global radiation (Wh/m²)'),
      ),
    ).toBe(true);
    expect(rest.length).toBeGreaterThanOrEqual(0);
    // Only the single MOSMIX KMZ request — zero extra requests for radiation.
    expect(dwd.sent.filter(({ url }) => url.pathname.includes('MOSMIX_L_LATEST'))).toHaveLength(1);
  });

  it('omits global_radiation_wh_m2 when Rad1h is absent or missing in any covered hour of a day', async () => {
    const partialDay = hourly('2026-12-24T04', '2026-12-25T23', (at) => ({
      ...steady(at),
      ...(at !== '2026-12-25T12' && { Rad1h: 360 }),
    }));
    const { data } = await ask(
      { ...FREIBURG, detail: 'hourly', end: '2026-12-25T14:00', start: '2026-12-25T12:00' },
      { forecasts: { '10803': forecastAnswer({ steps: partialDay }) } },
    );
    // 2026-12-24 has all 20 covered hours -> 2000 Wh/m².
    expect(data.forecast.daily[0]).toMatchObject({ global_radiation_wh_m2: 2000 });
    // 2026-12-25 lacks Rad1h at 12:00 UTC -> daily field omitted.
    expect('global_radiation_wh_m2' in data.forecast.daily[1]).toBe(false);
    // Hourly keeps present hours and omits the missing hour.
    expect(data.forecast.hourly[0]).toMatchObject({ global_radiation_wh_m2: 100 });
    expect('global_radiation_wh_m2' in data.forecast.hourly[1]).toBe(false);
    expect(data.forecast.hourly[2]).toMatchObject({ global_radiation_wh_m2: 100 });
  });
});

describe('fire danger (include)', () => {
  const fireDangerRequests = () =>
    dwd.sent.filter(({ url }) => url.pathname.includes('/fire_danger_index/'));

  it('makes zero fire-danger requests and leaves fire_danger absent when include is omitted or empty', async () => {
    const withoutInclude = await ask(FREIBURG, {});
    expect(fireDangerRequests()).toEqual([]);
    expect('fire_danger' in withoutInclude.data).toBe(false);
    expect(withoutInclude.text).not.toContain('### Fire danger');

    const emptyInclude = await ask({ ...FREIBURG, include: [] }, {});
    expect(fireDangerRequests()).toEqual([]);
    expect(emptyInclude.data).toEqual(withoutInclude.data);
  });

  it('preserves blank detail defaulting to daily alongside include', async () => {
    const { data } = await ask(
      { ...FREIBURG, detail: '  ' as 'daily', include: ['fire_danger'] },
      { fireDanger: {} },
    );
    expect(data.forecast.hourly).toEqual([]);
    expect(data.fire_danger.station.id).toBe('cdc:1443');
  });

  it('normalizes and deduplicates include values via enumText and returns 7-day data sliced to days', async () => {
    const tool = await startTool();
    serve({ fireDanger: {} });
    const { data } = await call(tool, {
      ...FREIBURG,
      days: 4,
      include: ['Fire-Danger' as 'fire_danger', 'FIRE DANGER' as 'fire_danger', 'fire_danger'],
    });
    expect(fireDangerRequests()).toHaveLength(5);
    expect(data.fire_danger).toEqual({
      days: [
        { date: '2026-12-24', grassland: 2, woodland: 1 },
        { date: '2026-12-25', grassland: 2, woodland: 1 },
        { date: '2026-12-26', grassland: 3, woodland: 2 },
        { date: '2026-12-27', grassland: 3, woodland: 2 },
      ],
      issued_at: '2026-12-24T05:15:00+01:00',
      station: { distance_km: 3.2, elevation_m: 236, id: 'cdc:1443', name: 'Freiburg' },
    });

    // Warm repeat makes zero additional fire-danger requests.
    const countAfterCold = fireDangerRequests().length;
    await call(tool, { ...FREIBURG, days: 4, include: ['fire_danger'] });
    expect(fireDangerRequests()).toHaveLength(countAfterCold);
  });

  it('works combined with detail hourly and days > 7, emitting the 7-day horizon notice', async () => {
    const { data } = await ask(
      { ...FREIBURG, days: 10, detail: 'hourly', include: ['fire_danger'] },
      {
        fireDanger: {},
        forecasts: {
          '10803': forecastAnswer({ steps: hourly('2026-12-24T04', '2027-01-03T10', steady) }),
        },
      },
    );
    expect(data.forecast.daily).toHaveLength(10);
    expect(data.forecast.hourly).toHaveLength(24);
    expect(data.fire_danger.days).toHaveLength(7);
    expect(data.notice).toContain(
      'Fire danger forecasts cover up to 7 days from issue (through 2026-12-30); 7 of the 10 requested days are shown.',
    );
  });

  it('chains fire-danger requests strictly after MOSMIX finishes', async () => {
    const tool = await startTool();
    serve({
      fireDanger: {},
      forecasts: { '10803': delayed(500, forecastAnswer({ steps: STEPS })) },
    });
    const pending = track(call(tool, { ...FREIBURG, include: ['fire_danger'] }));
    await pass(499);
    expect(pending.status).toBe('pending');
    expect(wasSent(forecastAddress('10803'))).toBe(true);
    expect(fireDangerRequests()).toEqual([]);

    await pass(1);
    expect(pending.status).toBe('resolved');
    expect(pending.value?.data.fire_danger.station.id).toBe('cdc:1443');
    expect(fireDangerRequests()).toHaveLength(5);
  });

  it('sends zero fire-danger requests when MOSMIX fails', async () => {
    const failed = await refusal(
      { ...FREIBURG, include: ['fire_danger'] },
      { fireDanger: {}, forecasts: { '10803': htmlPage(504) } },
    );
    expect(failed.reason).toBe('upstream_unavailable');
    expect(fireDangerRequests()).toEqual([]);
  });

  it('gates on location.cells: sends zero fire-danger requests outside Germany or when map server fails', async () => {
    const abroad = await ask(
      { ...COORDINATES, include: ['fire_danger'] },
      { cells: cellsAnswer({}), fireDanger: {} },
    );
    expect(fireDangerRequests()).toEqual([]);
    expect('fire_danger' in abroad.data).toBe(false);
    expect(abroad.data.notice).toContain(
      'Fire danger forecasts cover Germany only, and this point is outside Germany.',
    );

    const mapDown = await ask(
      { ...COORDINATES, include: ['fire_danger'] },
      { cells: mapFailure(), fireDanger: {} },
    );
    expect(fireDangerRequests()).toEqual([]);
    expect('fire_danger' in mapDown.data).toBe(false);
    expect(mapDown.data.notice).toContain(
      "Without DWD's map server it is not known whether this point is in Germany, so fire danger forecasts were not read.",
    );
  });

  it('degrades cleanly on single-index failure while keeping the surviving index', async () => {
    const single = await ask(
      { ...FREIBURG, days: 3, include: ['fire_danger'] },
      { fireDanger: { woodlandCsv: { '1443': htmlPage(504) } } },
    );
    expect(single.data.fire_danger.days).toEqual([
      { date: '2026-12-24', grassland: 2 },
      { date: '2026-12-25', grassland: 2 },
      { date: '2026-12-26', grassland: 3 },
    ]);
    expect(single.data.notice).toContain("DWD's woodland fire danger forecast could not be read.");
  });

  it('degrades cleanly on double failure while keeping the forecast', async () => {
    const both = await ask(
      { ...FREIBURG, days: 3, include: ['fire_danger'] },
      {
        fireDanger: {
          grasslandDir: htmlPage(504),
          woodlandDir: htmlPage(504),
        },
      },
    );
    expect('fire_danger' in both.data).toBe(false);
    expect(both.data.forecast.daily).toHaveLength(3);
    expect(both.data.notice).toContain("DWD's fire danger forecasts could not be read.");
  });

  it('degrades cleanly when fire-danger files hang until request timeout', async () => {
    const tool = await startTool();
    serve({
      fireDanger: {
        grasslandCsv: { '1443': [never, never] },
        woodlandCsv: { '1443': [never, never] },
      },
    });
    const hanging = track(call(tool, { ...FREIBURG, include: ['fire_danger'] }));
    await pass(16_000);
    expect(hanging.status).toBe('resolved');
    expect('fire_danger' in (hanging.value?.data ?? {})).toBe(false);
    expect(hanging.value?.data.forecast.daily).toHaveLength(4);
    expect(hanging.value?.data.notice).toContain('did not arrive in time');
  });

  it('reports stale fire-danger refresh failure in notice while serving cached data', async () => {
    const tool = await startTool();
    serve({
      fireDanger: {
        grasslandCsv: {
          '1443': [
            fireDangerGzip([
              'StationsID;Termin;glfi_0;glfi_1;glfi_2;glfi_3;glfi_4;glfi_5;glfi_6',
              '1443;20261224 04:16;2;2;3;3;4;3;2',
            ]),
            htmlPage(504),
            htmlPage(504),
          ],
        },
        woodlandCsv: {
          '1443': [
            fireDangerGzip([
              'StationsID;Termin;wbi_0;wbi_1;wbi_2;wbi_3;wbi_4;wbi_5;wbi_6',
              '1443;20261224 04:15;1;1;2;2;3;2;1',
            ]),
            htmlPage(504),
            htmlPage(504),
          ],
        },
      },
    });

    const first = await call(tool, { ...FREIBURG, days: 3, include: ['fire_danger'] });
    expect(first.result.isError).toBeFalsy();
    expect(first.data.notice).not.toContain('refresh failed');

    await pass(31 * 60_000);
    dwd.answer(forecastAddress('10803'), forecastAnswer({ steps: STEPS }));
    dwd.answer(
      reportAddress('10803'),
      reportAnswer('10803', { ...FREIBURG_REPORT, at: '2026-12-24T09:00' }),
    );
    dwd.answer(WARNINGS, warningsAnswer('2026-12-24T09:26:00Z', IN_FORCE));

    const second = await call(tool, { ...FREIBURG, days: 3, include: ['fire_danger'] });
    expect(second.result.isError).toBeFalsy();
    expect(second.data.fire_danger.days).toHaveLength(3);
    expect(second.data.notice).toContain('Grassland fire danger forecast — refresh failed.');
    expect(second.data.notice).toContain('Woodland fire danger forecast — refresh failed.');
  });

  it('propagates caller cancellation during fire-danger loads instead of degrading', async () => {
    const tool = await startTool();
    serve({
      fireDanger: {
        grasslandCsv: { '1443': never },
        woodlandCsv: { '1443': never },
      },
    });
    const controller = new AbortController();
    const pending = track(call(tool, { ...FREIBURG, include: ['fire_danger'] }, controller.signal));
    await pass(100);
    expect(fireDangerRequests().length).toBeGreaterThan(0);
    controller.abort();
    await pass(0);
    expect(pending.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});
