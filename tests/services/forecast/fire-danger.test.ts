/**
 * @fileoverview DWD's forest (woodland) and grassland fire danger forecasts: dynamic versioned
 * folder discovery, Latin-1 station list intersection, 300 m height selection, bounded gunzip CSV
 * parsing, UTC `Termin` dating, ETag caching, partial/full degradation, cancellation, and linear
 * CPU scaling on worst-case inputs.
 * @module tests/services/forecast/fire-danger.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { gzipSync } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FireDangerForecast, FireDangerResult } from '@/services/forecast/fire-danger.js';
import { crlf, directoryListing, htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-06-27T08:00:00Z');
const dwd = useFakeDwd();

let findFireDanger: typeof import('@/services/forecast/fire-danger.js')['findFireDanger'];
beforeEach(async () => {
  vi.resetModules();
  ({ findFireDanger } = await import('@/services/forecast/fire-danger.js'));
});

const WOODLAND_DIR =
  '/climate_environment/CDC/derived_germany/fire_danger_index/woodland/forecast/recent/';
const GRASSLAND_DIR =
  '/climate_environment/CDC/derived_germany/fire_danger_index/grassland/forecast/recent/';
const WOODLAND_FOLDER = `opendata.dwd.de${WOODLAND_DIR}`;
const GRASSLAND_FOLDER = `opendata.dwd.de${GRASSLAND_DIR}`;

const woodlandFile = (code: string, version = 'v2-3--0') =>
  `derived_germany_fire_danger_index_woodland_forecast_recent_${code}_${version}.csv.gz`;
const grasslandFile = (code: string, version = 'v2-0--0') =>
  `derived_germany_fire_danger_index_grassland_forecast_recent_${code}_${version}.csv.gz`;
const woodlandListName = (version = 'v2-3--0') =>
  `derived_germany_fire_danger_index_woodland_forecast_recent_${version}_stations_list.txt`;
const grasslandListName = (version = 'v2-0--0') =>
  `derived_germany_fire_danger_index_grassland_forecast_recent_${version}_stations_list.txt`;

interface StationRow {
  readonly elevationM: number;
  readonly id: string;
  readonly lat: number;
  readonly lon: number;
  readonly name: string;
  readonly state?: string;
}

const DEFAULT_STATIONS: readonly StationRow[] = [
  { elevationM: 98, id: '3015', lat: 52.21, lon: 14.12, name: 'Lindenberg', state: 'Brandenburg' },
  {
    elevationM: 236,
    id: '1443',
    lat: 48.02,
    lon: 7.83,
    name: 'Freiburg',
    state: 'Baden-Württemberg',
  },
  {
    elevationM: 275,
    id: '259',
    lat: 47.81,
    lon: 7.64,
    name: 'Müllheim',
    state: 'Baden-Württemberg',
  },
  {
    elevationM: 1019,
    id: '20098',
    lat: 48.57,
    lon: 8.23,
    name: 'Seebach (Nationalpark Schwarzwald)',
    state: 'Baden-Württemberg',
  },
  {
    elevationM: 44,
    id: '44',
    lat: 52.93,
    lon: 8.24,
    name: 'Großenkneten',
    state: 'Niedersachsen',
  },
  {
    elevationM: 625,
    id: '19856',
    lat: 47.61,
    lon: 12.98,
    name: 'Schönau am Königssee',
    state: 'Bayern',
  },
];

function stationListBody(rows: readonly StationRow[] = DEFAULT_STATIONS): Uint8Array<ArrayBuffer> {
  const header =
    'Stationsindex; Höhe in m;Breite   ;Länge    ;Name                                                                            ;Bundesland';
  const lines = rows.map(
    ({ elevationM, id, lat, lon, name, state = 'Bayern' }) =>
      `${id.padStart(13)};${String(elevationM).padStart(10)};${lat.toFixed(2).padStart(9)};${lon.toFixed(2).padStart(9)};${name.padEnd(80)};${state}`,
  );
  const text = crlf(header, ...lines);
  return Uint8Array.from(Buffer.from(text, 'latin1'));
}

const stationListAnswer = (rows: readonly StationRow[] = DEFAULT_STATIONS): Response =>
  new Response(stationListBody(rows), { headers: { 'Content-Type': 'text/plain' } });

function gzipCsv(
  lines: readonly string[],
  headers: Readonly<Record<string, string>> = {},
): Response {
  const text = `${lines.join('\n')}\n`;
  const packed = gzipSync(new TextEncoder().encode(text));
  return new Response(Uint8Array.from(packed), {
    headers: { 'Content-Type': 'application/octet-stream', ...headers },
  });
}

const WBI_HEADER = 'StationsID;Termin;wbi_0;wbi_1;wbi_2;wbi_3;wbi_4;wbi_5;wbi_6';
const GLFI_HEADER = 'StationsID;Termin;glfi_0;glfi_1;glfi_2;glfi_3;glfi_4;glfi_5;glfi_6';

const LINDENBERG_PLACE = { point: { latitude: 52.21, longitude: 14.12 } };
const FREIBURG_PLACE = { lowestGroundM: 195, point: { latitude: 47.9948, longitude: 7.8499 } };

function expectForecast(result: FireDangerResult): FireDangerForecast {
  if (!('forecast' in result)) throw new Error(`Expected forecast, got notice: ${result.notice}`);
  return result.forecast;
}

interface MockFixture {
  readonly grasslandCsv?: Readonly<Record<string, Answer | readonly Answer[]>>;
  readonly grasslandDir?: Answer | readonly Answer[];
  readonly grasslandList?: Answer | readonly Answer[];
  readonly grasslandVersion?: string;
  readonly stations?: readonly StationRow[];
  readonly woodlandCsv?: Readonly<Record<string, Answer | readonly Answer[]>>;
  readonly woodlandDir?: Answer | readonly Answer[];
  readonly woodlandList?: Answer | readonly Answer[];
  readonly woodlandVersion?: string;
}

function serveFireDanger({
  grasslandCsv = {},
  grasslandDir,
  grasslandList,
  grasslandVersion = 'v2-0--0',
  stations = DEFAULT_STATIONS,
  woodlandCsv = {},
  woodlandDir,
  woodlandList,
  woodlandVersion = 'v2-3--0',
}: MockFixture = {}): void {
  const put = (address: string, answers: Answer | readonly Answer[]) =>
    dwd.answer(address, ...([answers].flat() as Answer[]));

  const ids = stations.map(({ id }) => id);
  const defaultWoodlandDir = new Response(
    directoryListing(WOODLAND_DIR, [
      ...ids.map((id) => woodlandFile(id, woodlandVersion)),
      woodlandListName(woodlandVersion),
      `derived_germany_fire_danger_index_woodland_forecast_recent_${woodlandVersion}_stations_map.png`,
    ]),
  );
  const defaultGrasslandDir = new Response(
    directoryListing(GRASSLAND_DIR, [
      ...ids.map((id) => grasslandFile(id, grasslandVersion)),
      grasslandListName(grasslandVersion),
      `derived_germany_fire_danger_index_grassland_forecast_recent_${grasslandVersion}_stations_map.png`,
    ]),
  );

  put(WOODLAND_FOLDER, woodlandDir ?? defaultWoodlandDir);
  put(GRASSLAND_FOLDER, grasslandDir ?? defaultGrasslandDir);
  put(
    `${WOODLAND_FOLDER}${woodlandListName(woodlandVersion)}`,
    woodlandList ?? stationListAnswer(stations),
  );
  if (grasslandList) {
    put(`${GRASSLAND_FOLDER}${grasslandListName(grasslandVersion)}`, grasslandList);
  }
  for (const [id, answer] of Object.entries(woodlandCsv)) {
    put(`${WOODLAND_FOLDER}${woodlandFile(id, woodlandVersion)}`, answer);
  }
  for (const [id, answer] of Object.entries(grasslandCsv)) {
    put(`${GRASSLAND_FOLDER}${grasslandFile(id, grasslandVersion)}`, answer);
  }
}

describe('dynamic discovery, station selection and retired-file exclusion', () => {
  it('discovers versioned filenames dynamically, parses real Lindenberg values and takes the latest row', async () => {
    serveFireDanger({
      grasslandCsv: {
        '3015': gzipCsv([
          GLFI_HEADER,
          '3015;20260626 04:15;2;2;2;2;2;2;2',
          '3015;20260627 04:16;4;4;3;3;2;3;3',
          '3015;20260625 04:14;1;1;1;1;1;1;1',
        ]),
      },
      grasslandVersion: 'v3-2--1',
      woodlandCsv: {
        '3015': gzipCsv([
          WBI_HEADER,
          '3015;20260626 04:14;1;1;1;1;1;1;1',
          '3015;20260627 04:14;4;4;1;1;1;2;2',
        ]),
      },
      woodlandVersion: 'v4-1--0',
    });

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 7, new Date(), startCall().deadline),
    );
    expect(forecast.station).toMatchObject({
      distanceKm: 0,
      elevationM: 98,
      id: 'cdc:3015',
      name: 'Lindenberg',
    });
    expect(forecast.issuedAt).toEqual(new Date('2026-06-27T04:14:00Z'));
    expect(forecast.notices).toEqual([]);
    expect(forecast.unavailableSources).toEqual([]);
    expect(forecast.days).toEqual([
      { date: '2026-06-27', grassland: 4, woodland: 4 },
      { date: '2026-06-28', grassland: 4, woodland: 4 },
      { date: '2026-06-29', grassland: 3, woodland: 1 },
      { date: '2026-06-30', grassland: 3, woodland: 1 },
      { date: '2026-07-01', grassland: 2, woodland: 1 },
      { date: '2026-07-02', grassland: 3, woodland: 2 },
      { date: '2026-07-03', grassland: 3, woodland: 2 },
    ]);
  });

  it('picks the highest version when a folder holds multiple versions for the same station', async () => {
    dwd.answer(
      WOODLAND_FOLDER,
      new Response(
        directoryListing(WOODLAND_DIR, [
          woodlandFile('3015', 'v2-3--0'),
          woodlandFile('3015', 'v2-10--0'),
          woodlandListName('v2-3--0'),
          woodlandListName('v2-10--0'),
        ]),
      ),
    );
    dwd.answer(
      GRASSLAND_FOLDER,
      new Response(
        directoryListing(GRASSLAND_DIR, [
          grasslandFile('3015', 'v2-0--0'),
          grasslandListName('v2-0--0'),
        ]),
      ),
    );
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName('v2-10--0')}`, stationListAnswer());
    dwd.answer(
      `${WOODLAND_FOLDER}${woodlandFile('3015', 'v2-10--0')}`,
      gzipCsv([WBI_HEADER, '3015;20260627 04:14;5;4;3;2;1;1;1']),
    );
    dwd.answer(
      `${GRASSLAND_FOLDER}${grasslandFile('3015', 'v2-0--0')}`,
      gzipCsv([GLFI_HEADER, '3015;20260627 04:16;2;2;2;2;2;2;2']),
    );

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 5, new Date(), startCall().deadline),
    );
    expect(forecast.days[0]).toEqual({ date: '2026-06-27', grassland: 2, woodland: 5 });
  });

  it('decodes Latin-1 umlauts and ignores retired directory files absent from stations_list.txt', async () => {
    const stations: StationRow[] = [
      { elevationM: 275, id: '259', lat: 47.81, lon: 7.64, name: 'Müllheim' },
      { elevationM: 44, id: '44', lat: 52.93, lon: 8.24, name: 'Großenkneten' },
    ];
    dwd.answer(
      WOODLAND_FOLDER,
      new Response(
        directoryListing(WOODLAND_DIR, [
          woodlandFile('259'),
          woodlandFile('2362'), // Retired file absent from stations_list.txt
          woodlandFile('6272'),
          woodlandListName(),
        ]),
      ),
    );
    dwd.answer(
      GRASSLAND_FOLDER,
      new Response(
        directoryListing(GRASSLAND_DIR, [
          grasslandFile('259'),
          grasslandFile('2362'),
          grasslandFile('6272'),
          grasslandListName(),
        ]),
      ),
    );
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName()}`, stationListAnswer(stations));
    dwd.answer(
      `${WOODLAND_FOLDER}${woodlandFile('259')}`,
      gzipCsv([WBI_HEADER, '259;20260627 04:15;2;2;2;2;2;2;2']),
    );
    dwd.answer(
      `${GRASSLAND_FOLDER}${grasslandFile('259')}`,
      gzipCsv([GLFI_HEADER, '259;20260627 04:16;3;3;3;3;3;3;3']),
    );

    const forecast = expectForecast(
      await findFireDanger(
        { point: { latitude: 47.81, longitude: 7.64 } },
        3,
        new Date(),
        startCall().deadline,
      ),
    );
    expect(forecast.station).toMatchObject({ id: 'cdc:259', name: 'Müllheim' });
    expect(dwd.sent.some(({ url }) => url.pathname.includes('_2362_'))).toBe(false);
    expect(dwd.sent.some(({ url }) => url.pathname.includes('_6272_'))).toBe(false);
  });

  it('excludes listed stations that have no file in the directory listing', async () => {
    const stations: StationRow[] = [
      { elevationM: 236, id: '1443', lat: 48.02, lon: 7.83, name: 'Freiburg' },
      { elevationM: 275, id: '259', lat: 47.81, lon: 7.64, name: 'Müllheim' },
    ];
    dwd.answer(
      WOODLAND_FOLDER,
      new Response(directoryListing(WOODLAND_DIR, [woodlandFile('259'), woodlandListName()])),
    );
    dwd.answer(
      GRASSLAND_FOLDER,
      new Response(directoryListing(GRASSLAND_DIR, [grasslandFile('259'), grasslandListName()])),
    );
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName()}`, stationListAnswer(stations));
    dwd.answer(
      `${WOODLAND_FOLDER}${woodlandFile('259')}`,
      gzipCsv([WBI_HEADER, '259;20260627 04:15;1;1;1;1;1;1;1']),
    );
    dwd.answer(
      `${GRASSLAND_FOLDER}${grasslandFile('259')}`,
      gzipCsv([GLFI_HEADER, '259;20260627 04:16;1;1;1;1;1;1;1']),
    );

    const forecast = expectForecast(
      await findFireDanger(FREIBURG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(forecast.station.id).toBe('cdc:259');
  });

  it('enforces the 300 m height cap within 40 km and falls back to mountain stations beyond 40 km', async () => {
    const nearValleyAndSummit: StationRow[] = [
      { elevationM: 1200, id: '9001', lat: 48.0, lon: 7.85, name: 'Summit' }, // ~1 km away, >300 m above 195 m
      { elevationM: 250, id: '1443', lat: 48.1, lon: 7.85, name: 'Valley' }, // ~11 km away, <=495 m
    ];
    serveFireDanger({
      grasslandCsv: { '1443': gzipCsv([GLFI_HEADER, '1443;20260627 04:16;2;2;2;2;2;2;2']) },
      stations: nearValleyAndSummit,
      woodlandCsv: { '1443': gzipCsv([WBI_HEADER, '1443;20260627 04:15;2;2;2;2;2;2;2']) },
    });

    const valley = expectForecast(
      await findFireDanger(FREIBURG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(valley.station.id).toBe('cdc:1443');

    // Without a valley station within 40 km, the summit is chosen.
    vi.resetModules();
    ({ findFireDanger } = await import('@/services/forecast/fire-danger.js'));
    const farValley: StationRow[] = [
      { elevationM: 1200, id: '9001', lat: 48.0, lon: 7.85, name: 'Summit' },
      { elevationM: 250, id: '1443', lat: 48.5, lon: 7.85, name: 'Far Valley' }, // ~56 km away
    ];
    serveFireDanger({
      grasslandCsv: { '9001': gzipCsv([GLFI_HEADER, '9001;20260627 04:16;1;1;1;1;1;1;1']) },
      stations: farValley,
      woodlandCsv: { '9001': gzipCsv([WBI_HEADER, '9001;20260627 04:15;1;1;1;1;1;1;1']) },
    });

    const summit = expectForecast(
      await findFireDanger(FREIBURG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(summit.station.id).toBe('cdc:9001');
  });

  it('falls back to the grassland station list when woodland station list fails, still reading both indices', async () => {
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260627 04:16;3;3;3;3;3;3;3']) },
      grasslandList: stationListAnswer(),
      woodlandCsv: { '3015': gzipCsv([WBI_HEADER, '3015;20260627 04:15;2;2;2;2;2;2;2']) },
      woodlandList: [htmlPage(504), htmlPage(504)],
    });

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(forecast.days[0]).toEqual({ date: '2026-06-27', grassland: 3, woodland: 2 });
    expect(forecast.notices).toEqual([]);
  });
});

describe('UTC Termin dating, missing values and notices', () => {
  it('handles pre-04:15 UTC by dropping yesterday and noting truncation only when days exceeds remaining horizon', async () => {
    vi.setSystemTime(new Date('2026-06-28T02:30:00Z'));
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260627 04:16;1;2;3;4;5;4;3']) },
      woodlandCsv: { '3015': gzipCsv([WBI_HEADER, '3015;20260627 04:14;5;4;3;2;1;2;3']) },
    });

    const five = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 5, new Date(), startCall().deadline),
    );
    expect(five.days).toEqual([
      { date: '2026-06-28', grassland: 2, woodland: 4 },
      { date: '2026-06-29', grassland: 3, woodland: 3 },
      { date: '2026-06-30', grassland: 4, woodland: 2 },
      { date: '2026-07-01', grassland: 5, woodland: 1 },
      { date: '2026-07-02', grassland: 4, woodland: 2 },
    ]);
    expect(five.notices).toEqual([]);

    const seven = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 7, new Date(), startCall().deadline),
    );
    expect(seven.days).toHaveLength(6);
    expect(seven.days.at(-1)).toEqual({ date: '2026-07-03', grassland: 3, woodland: 3 });
    expect(seven.notices).toEqual([
      'Fire danger forecasts cover up to 7 days from issue (through 2026-07-03); 6 of the 7 requested days are shown.',
    ]);
  });

  it('dates each index from its own Termin when issue dates differ, uses earlier issuedAt, and emits a notice', async () => {
    vi.setSystemTime(new Date('2026-06-27T04:16:00Z'));
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260626 04:16;1;2;2;2;2;2;2']) },
      woodlandCsv: { '3015': gzipCsv([WBI_HEADER, '3015;20260627 04:15;4;4;4;4;4;4;5']) },
    });

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 7, new Date(), startCall().deadline),
    );
    expect(forecast.issuedAt).toEqual(new Date('2026-06-26T04:16:00Z'));
    expect(forecast.days).toHaveLength(7);
    expect(forecast.days[0]).toEqual({ date: '2026-06-27', grassland: 2, woodland: 4 });
    expect(forecast.days[5]).toEqual({ date: '2026-07-02', grassland: 2, woodland: 4 });
    expect(forecast.days[6]).toEqual({ date: '2026-07-03', woodland: 5 });
    expect(forecast.notices).toEqual([
      'Woodland fire danger was issued on 2026-06-27 and grassland on 2026-06-26; issued_at is the earlier time.',
    ]);
  });

  it('notes when days asks beyond day 6 after issue', async () => {
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260627 04:16;1;1;1;1;1;1;1']) },
      woodlandCsv: { '3015': gzipCsv([WBI_HEADER, '3015;20260627 04:15;1;1;1;1;1;1;1']) },
    });

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 10, new Date(), startCall().deadline),
    );
    expect(forecast.days).toHaveLength(7);
    expect(forecast.notices).toEqual([
      'Fire danger forecasts cover up to 7 days from issue (through 2026-07-03); 7 of the 10 requested days are shown.',
    ]);
  });

  it('treats -999 and blank values as absent rather than failing', async () => {
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260627 04:16;2;-999;;4;5;1;2']) },
      woodlandCsv: { '3015': gzipCsv([WBI_HEADER, '3015;20260627 04:15;1;2;-999;;3;4;5']) },
    });

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 4, new Date(), startCall().deadline),
    );
    expect(forecast.days).toEqual([
      { date: '2026-06-27', grassland: 2, woodland: 1 },
      { date: '2026-06-28', woodland: 2 },
      { date: '2026-06-29' },
      { date: '2026-06-30', grassland: 4 },
    ]);
  });

  it('returns empty days with a notice when the latest forecast has already expired', async () => {
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260610 04:16;1;1;1;1;1;1;1']) },
      woodlandCsv: { '3015': gzipCsv([WBI_HEADER, '3015;20260610 04:15;1;1;1;1;1;1;1']) },
    });

    const forecast = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 5, new Date(), startCall().deadline),
    );
    expect(forecast.days).toEqual([]);
    expect(forecast.notices).toEqual([
      "DWD's latest fire danger forecast was issued on 2026-06-10 and covers only through 2026-06-16, before 2026-06-27.",
    ]);
  });
});

describe('caching, request counts, ETag 304 and degradation', () => {
  it('makes 5 requests cold, 2 for a second uncached station, 0 cached, and uses ETag 304 after TTL', async () => {
    serveFireDanger({
      grasslandCsv: {
        '1443': gzipCsv([GLFI_HEADER, '1443;20260627 04:16;1;1;1;1;1;1;1']),
        '3015': [
          gzipCsv([GLFI_HEADER, '3015;20260627 04:16;4;4;3;3;2;3;3'], { ETag: '"g-3015"' }),
          (request) => {
            expect(request.headers.get('if-none-match')).toBe('"g-3015"');
            return new Response(null, { status: 304 });
          },
        ],
      },
      woodlandCsv: {
        '1443': gzipCsv([WBI_HEADER, '1443;20260627 04:15;2;2;2;2;2;2;2']),
        '3015': [
          gzipCsv([WBI_HEADER, '3015;20260627 04:14;4;4;1;1;1;2;2'], { ETag: '"w-3015"' }),
          (request) => {
            expect(request.headers.get('if-none-match')).toBe('"w-3015"');
            return new Response(null, { status: 304 });
          },
        ],
      },
    });

    await findFireDanger(LINDENBERG_PLACE, 5, new Date(), startCall().deadline);
    expect(dwd.sent).toHaveLength(5);

    // Warm repeat for same station: 0 requests.
    await findFireDanger(LINDENBERG_PLACE, 5, new Date(), startCall().deadline);
    expect(dwd.sent).toHaveLength(5);

    // Warm call for different station: only 2 .csv.gz requests.
    await findFireDanger(FREIBURG_PLACE, 5, new Date(), startCall().deadline);
    expect(dwd.sent).toHaveLength(7);

    // After 30 minutes: ETag 304 revalidation keeps parsed data intact.
    await pass(30 * 60_000);
    const rechecked = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 5, new Date(), startCall().deadline),
    );
    expect(dwd.sent).toHaveLength(9);
    expect(rechecked.days[0]).toEqual({ date: '2026-06-27', grassland: 4, woodland: 4 });
  });

  it('serves stale cached series and records fallbacks on deadline when refresh fails', async () => {
    serveFireDanger({
      grasslandCsv: {
        '3015': [
          gzipCsv([GLFI_HEADER, '3015;20260627 04:16;3;3;3;3;3;3;3']),
          htmlPage(504),
          htmlPage(504),
        ],
      },
      woodlandCsv: {
        '3015': [
          gzipCsv([WBI_HEADER, '3015;20260627 04:15;2;2;2;2;2;2;2']),
          htmlPage(504),
          htmlPage(504),
        ],
      },
    });

    await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline);
    await pass(30 * 60_000);
    const { deadline } = startCall();
    const stale = expectForecast(await findFireDanger(LINDENBERG_PLACE, 3, new Date(), deadline));
    expect(stale.days[0]).toEqual({ date: '2026-06-27', grassland: 3, woodland: 2 });
    expect([...deadline.fallbacks.keys()].sort()).toEqual([
      'fire_danger_grassland',
      'fire_danger_woodland',
    ]);
  });

  it('drops the cached directory listing on 404 so a subsequent call picks up a version bump', async () => {
    dwd.answer(
      WOODLAND_FOLDER,
      new Response(
        directoryListing(WOODLAND_DIR, [
          woodlandFile('3015', 'v2-3--0'),
          woodlandListName('v2-3--0'),
        ]),
      ),
      new Response(
        directoryListing(WOODLAND_DIR, [
          woodlandFile('3015', 'v2-4--0'),
          woodlandListName('v2-4--0'),
        ]),
      ),
    );
    dwd.answer(
      GRASSLAND_FOLDER,
      new Response(
        directoryListing(GRASSLAND_DIR, [
          grasslandFile('3015', 'v2-0--0'),
          grasslandListName('v2-0--0'),
        ]),
      ),
    );
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName('v2-3--0')}`, stationListAnswer());
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName('v2-4--0')}`, stationListAnswer());
    dwd.answer(
      `${WOODLAND_FOLDER}${woodlandFile('3015', 'v2-3--0')}`,
      htmlPage(404, '404 Not Found'),
    );
    dwd.answer(
      `${WOODLAND_FOLDER}${woodlandFile('3015', 'v2-4--0')}`,
      gzipCsv([WBI_HEADER, '3015;20260627 04:15;5;5;5;5;5;5;5']),
    );
    dwd.answer(
      `${GRASSLAND_FOLDER}${grasslandFile('3015', 'v2-0--0')}`,
      gzipCsv([GLFI_HEADER, '3015;20260627 04:16;2;2;2;2;2;2;2']),
    );

    const first = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(first.unavailableSources).toEqual(['fire_danger_woodland']);
    expect(first.days[0]).toEqual({ date: '2026-06-27', grassland: 2 });

    const second = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(second.unavailableSources).toEqual([]);
    expect(second.days[0]).toEqual({ date: '2026-06-27', grassland: 2, woodland: 5 });
  });

  it('drops the cached directory listing on station-list 404 so a subsequent call picks up a version bump', async () => {
    dwd.answer(
      WOODLAND_FOLDER,
      new Response(
        directoryListing(WOODLAND_DIR, [
          woodlandFile('3015', 'v2-3--0'),
          woodlandListName('v2-3--0'),
        ]),
      ),
      new Response(
        directoryListing(WOODLAND_DIR, [
          woodlandFile('3015', 'v2-4--0'),
          woodlandListName('v2-4--0'),
        ]),
      ),
    );
    dwd.answer(
      GRASSLAND_FOLDER,
      new Response(
        directoryListing(GRASSLAND_DIR, [
          grasslandFile('3015', 'v2-0--0'),
          grasslandListName('v2-0--0'),
        ]),
      ),
      new Response(
        directoryListing(GRASSLAND_DIR, [
          grasslandFile('3015', 'v2-1--0'),
          grasslandListName('v2-1--0'),
        ]),
      ),
    );
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName('v2-3--0')}`, htmlPage(404, '404 Not Found'));
    dwd.answer(
      `${GRASSLAND_FOLDER}${grasslandListName('v2-0--0')}`,
      htmlPage(404, '404 Not Found'),
    );
    dwd.answer(`${WOODLAND_FOLDER}${woodlandListName('v2-4--0')}`, stationListAnswer());
    dwd.answer(`${GRASSLAND_FOLDER}${grasslandListName('v2-1--0')}`, stationListAnswer());
    dwd.answer(
      `${WOODLAND_FOLDER}${woodlandFile('3015', 'v2-4--0')}`,
      gzipCsv([WBI_HEADER, '3015;20260627 04:15;4;4;4;4;4;4;4']),
    );
    dwd.answer(
      `${GRASSLAND_FOLDER}${grasslandFile('3015', 'v2-1--0')}`,
      gzipCsv([GLFI_HEADER, '3015;20260627 04:16;2;2;2;2;2;2;2']),
    );

    const first = await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline);
    expect(first).toEqual({
      notice: "DWD's fire danger forecasts could not be read.",
      unavailableSources: ['fire_danger_grassland', 'fire_danger_woodland'],
    });

    const second = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(second.unavailableSources).toEqual([]);
    expect(second.days[0]).toEqual({ date: '2026-06-27', grassland: 2, woodland: 4 });
  });

  it('degrades to the surviving index when one index fails and to a notice when both fail', async () => {
    serveFireDanger({
      grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260627 04:16;3;3;3;3;3;3;3']) },
      woodlandCsv: { '3015': [htmlPage(504), htmlPage(504)] },
    });
    const partial = expectForecast(
      await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline),
    );
    expect(partial.days[0]).toEqual({ date: '2026-06-27', grassland: 3 });
    expect(partial.unavailableSources).toEqual(['fire_danger_woodland']);
    expect(partial.notices).toEqual(["DWD's woodland fire danger forecast could not be read."]);

    vi.resetModules();
    ({ findFireDanger } = await import('@/services/forecast/fire-danger.js'));
    serveFireDanger({
      grasslandDir: [htmlPage(504), htmlPage(504)],
      woodlandDir: [htmlPage(504), htmlPage(504)],
    });
    const bothDown = await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline);
    expect(bothDown).toEqual({
      notice: "DWD's fire danger forecasts could not be read.",
      unavailableSources: ['fire_danger_grassland', 'fire_danger_woodland'],
    });
  });

  it('rethrows caller cancellation instead of swallowing it as a degraded notice', async () => {
    serveFireDanger({
      grasslandCsv: { '3015': never },
      woodlandCsv: { '3015': never },
    });
    const { cancel, deadline } = startCall();
    const pending = track(findFireDanger(LINDENBERG_PLACE, 3, new Date(), deadline));
    await pass(100);
    cancel();
    await pass(0);
    expect(pending.status).toBe('rejected');
    expect(pending.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});

describe('strict validation of corrupt or changed upstream files', () => {
  it.each<[string, Response]>([
    ['non-gzip bytes', new Response('not gzip data')],
    [
      'truncated gzip',
      new Response(
        Uint8Array.from(
          gzipSync(
            new TextEncoder().encode(`${WBI_HEADER}\n3015;20260627 04:15;1;1;1;1;1;1;1\n`),
          ).subarray(0, 20),
        ),
      ),
    ],
    ['wrong station ID', gzipCsv([WBI_HEADER, '9999;20260627 04:15;1;1;1;1;1;1;1'])],
    [
      'English PDF header instead of German live header',
      gzipCsv([
        'Station_ID;Date;wbi_0;wbi_1;wbi_2;wbi_3;wbi_4;wbi_5;wbi_6',
        '3015;20260627 04:15;1;1;1;1;1;1;1',
      ]),
    ],
    ['header-only CSV with no rows', gzipCsv([WBI_HEADER])],
    ['level 0', gzipCsv([WBI_HEADER, '3015;20260627 04:15;0;1;1;1;1;1;1'])],
    ['level 6', gzipCsv([WBI_HEADER, '3015;20260627 04:15;1;6;1;1;1;1;1'])],
    ['fractional level', gzipCsv([WBI_HEADER, '3015;20260627 04:15;1;1.5;1;1;1;1;1'])],
    ['non-numeric level', gzipCsv([WBI_HEADER, '3015;20260627 04:15;1;high;1;1;1;1;1'])],
    [
      'non-existent calendar date in Termin',
      gzipCsv([WBI_HEADER, '3015;20260230 04:15;1;1;1;1;1;1;1']),
    ],
    ['invalid hour in Termin', gzipCsv([WBI_HEADER, '3015;20260627 25:00;1;1;1;1;1;1;1'])],
    ['wrong Termin format', gzipCsv([WBI_HEADER, '3015;2026-06-27 04:15;1;1;1;1;1;1;1'])],
  ])(
    'rejects woodland CSV with %s as upstream_changed while keeping grassland',
    async (_label, badResponse) => {
      serveFireDanger({
        grasslandCsv: { '3015': gzipCsv([GLFI_HEADER, '3015;20260627 04:16;2;2;2;2;2;2;2']) },
        woodlandCsv: { '3015': badResponse },
      });

      const partial = expectForecast(
        await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline),
      );
      expect(partial.days[0]).toEqual({ date: '2026-06-27', grassland: 2 });
      expect(partial.unavailableSources).toEqual(['fire_danger_woodland']);
      expect(partial.notices).toEqual([
        "DWD's woodland fire danger forecast did not have the expected layout. Repeating the call will not help.",
      ]);
    },
  );

  it('rejects a directory listing missing stations_list.txt or station files as upstream_changed', async () => {
    serveFireDanger({
      grasslandDir: new Response(directoryListing(GRASSLAND_DIR, [grasslandFile('3015')])),
      woodlandDir: new Response(directoryListing(WOODLAND_DIR, [woodlandListName()])),
    });

    const result = await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline);
    expect(result).toEqual({
      notice:
        "DWD's fire danger forecasts did not have the expected layout. Repeating the call will not help.",
      unavailableSources: ['fire_danger_grassland', 'fire_danger_woodland'],
    });
  });
});

describe('linear CPU scaling on worst-case listing and text shapes', () => {
  const SIZES = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000];

  it.each<[string, (size: number) => string[]]>([
    [
      'repeated versioned prefix without closer',
      (size) => [
        `derived_germany_fire_danger_index_woodland_forecast_recent_3015_v${'2-'.repeat(Math.floor(size / 2))}`,
        woodlandFile('3015'),
        woodlandListName(),
      ],
    ],
    [
      'long single-line station name ending in LF and repeated blank CRLF lines',
      (size) => [woodlandFile('3015'), woodlandListName(), `${'a'.repeat(size)}_no_match.txt`],
    ],
  ])(
    'stays linear over 64x growth (5k to 320k) for %s',
    async (label, makeNames) => {
      const measureMicros = async (size: number): Promise<number> => {
        const names = makeNames(size);
        const listHtml = directoryListing(WOODLAND_DIR, names);
        const gHtml = directoryListing(GRASSLAND_DIR, [grasslandFile('3015'), grasslandListName()]);
        const paddedList = label.includes('CRLF')
          ? `${crlf(
              'Stationsindex; Höhe in m;Breite   ;Länge    ;Name;Bundesland',
              `3015;98;52.21;14.12;${'L'.repeat(Math.min(size, 64_000))};Brandenburg`,
            )}${'  \r\n'.repeat(Math.floor(size / 4))}`
          : undefined;
        const rounds: number[] = [];
        for (let round = 0; round < 3; round++) {
          vi.resetModules();
          ({ findFireDanger } = await import('@/services/forecast/fire-danger.js'));
          dwd.answer(WOODLAND_FOLDER, new Response(listHtml));
          dwd.answer(GRASSLAND_FOLDER, new Response(gHtml));
          dwd.answer(
            `${WOODLAND_FOLDER}${woodlandListName()}`,
            paddedList !== undefined
              ? new Response(Uint8Array.from(Buffer.from(paddedList, 'latin1')))
              : stationListAnswer(),
          );
          dwd.answer(
            `${WOODLAND_FOLDER}${woodlandFile('3015')}`,
            gzipCsv([WBI_HEADER, '3015;20260627 04:15;1;1;1;1;1;1;1']),
          );
          dwd.answer(
            `${GRASSLAND_FOLDER}${grasslandFile('3015')}`,
            gzipCsv([GLFI_HEADER, '3015;20260627 04:16;1;1;1;1;1;1;1']),
          );
          const before = process.threadCpuUsage();
          const res = await findFireDanger(LINDENBERG_PLACE, 3, new Date(), startCall().deadline);
          const { system, user } = process.threadCpuUsage(before);
          expect('forecast' in res).toBe(true);
          rounds.push(system + user);
        }
        return Math.max(1, Math.min(...rounds));
      };

      const timings: number[] = [];
      for (const size of SIZES) timings.push(await measureMicros(size));
      const ratio = (timings.at(-1) ?? 0) / (timings[0] ?? 1);
      expect(ratio).toBeLessThan(256);
    },
    0,
  );
});
