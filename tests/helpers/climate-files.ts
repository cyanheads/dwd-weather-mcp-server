/**
 * @fileoverview DWD's archives of hourly values and its small files with the 10-minute values of the last hours, built
 * in the layout of those served on 23 and 24 December 2026.
 * @module tests/helpers/climate-files
 */

import { gzipSync } from 'node:zlib';
import { crlf, directoryListing } from './dwd-answers.js';
import { zipFile } from './zip-file.js';

const HOST = 'opendata.dwd.de';
const DAILY_SOLAR = '/climate_environment/CDC/observations_germany/climate/daily/solar';
const HOURLY = '/climate_environment/CDC/observations_germany/climate/hourly';
const SOIL_DAILY = '/climate_environment/CDC/derived_germany/soil/daily';
const TEN_MINUTES = '/climate_environment/CDC/observations_germany/climate/10_minutes';

/** Folder of each hourly group, with the header of its values. */
const HOURLY_GROUPS = {
  EB: {
    folder: 'soil_temperature',
    header: 'QN_2;V_TE002;V_TE005;V_TE010;V_TE020;V_TE050;V_TE100',
  },
  FF: { folder: 'wind', header: 'QN_3;   F;   D' },
  FX: { folder: 'extreme_wind', header: 'QN_8;FX_911' },
  N: { folder: 'cloudiness', header: 'QN_8;V_N_I; V_N' },
  P0: { folder: 'pressure', header: 'QN_8;   P;  P0' },
  RR: { folder: 'precipitation', header: 'QN_8;  R1;RS_IND;WRTR' },
  SD: { folder: 'sun', header: 'QN_7;SD_SO' },
  TD: { folder: 'dew_point', header: 'QN_8;  TT;  TD' },
  TF: {
    folder: 'moisture',
    header: 'QN_8;ABSF_STD;VP_STD;TF_STD;P_STD;TT_STD;RF_STD;TD_STD',
  },
  TU: { folder: 'air_temperature', header: 'QN_9;TT_TU;RF_TU' },
} as const;
export type HourlyGroup = keyof typeof HOURLY_GROUPS;

const padded = (station: string): string => station.padStart(5, '0');

/** Names of the archives up to the end of 2025, as in the folder listings. */
export const pastFileName = (group: HourlyGroup, station: string, from = '19510101'): string =>
  `stundenwerte_${group}_${padded(station)}_${from}_20251231_hist.zip`;

/** Host and path of the folder with the archives up to a past year. */
export const pastFolder = (group: HourlyGroup): string =>
  `${HOST}${HOURLY}/${HOURLY_GROUPS[group].folder}/historical/`;

export const recentFileName = (group: HourlyGroup, station: string): string =>
  `stundenwerte_${group}_${padded(station)}_akt.zip`;

/** Host and path of the folder with the archives of the last ~500 days. */
export const recentFolder = (group: HourlyGroup): string =>
  `${HOST}${HOURLY}/${HOURLY_GROUPS[group].folder}/recent/`;

export const recentFile = (group: HourlyGroup, station: string): string =>
  `${recentFolder(group)}${recentFileName(group, station)}`;

/** Host and path of the Latin-1 station description file in the `recent/` folder of a group. */
export const stationDescriptionFile = (group: HourlyGroup): string =>
  `${recentFolder(group)}${group}_Stundenwerte_Beschreibung_Stationen.txt`;

/** The listing of a folder of past archives, with the two lists of stations that lie beside them. */
export const pastListing = (group: HourlyGroup, names: readonly string[]): Response =>
  new Response(
    directoryListing(`${HOURLY}/${HOURLY_GROUPS[group].folder}/historical/`, [
      `${group}_Stundenwerte_Beschreibung_Stationen.txt`,
      `DESCRIPTION_obsgermany-climate-hourly-${HOURLY_GROUPS[group].folder}-historical_en.pdf`,
      ...names,
    ]),
    { headers: { 'Content-Type': 'text/html' } },
  );

/** The listing of a folder of recent archives, with the station description file beside them. */
export const recentListing = (group: HourlyGroup, names: readonly string[]): Response =>
  new Response(
    directoryListing(`${HOURLY}/${HOURLY_GROUPS[group].folder}/recent/`, [
      `${group}_Stundenwerte_Beschreibung_Stationen.txt`,
      ...names,
    ]),
    { headers: { 'Content-Type': 'text/html' } },
  );

/** One row of `{FX,TF}_Stundenwerte_Beschreibung_Stationen.txt`, fixed-width Latin-1. */
export type ArchiveStationRow = readonly [
  station: string,
  from: string,
  to: string,
  name: string,
  state: string,
  abgabe?: string,
];

const STATION_LIST_HEADER = [
  'Stations_id von_datum bis_datum Stationshoehe geoBreite geoLaenge Stationsname Bundesland Abgabe',
  '----------- --------- --------- ------------- --------- --------- ----------------------------------------- ---------- ------',
];

/** Builds a Latin-1 `{group}_Stundenwerte_Beschreibung_Stationen.txt` response in DWD's fixed-width layout. */
export const stationDescriptionAnswer = (
  rows: readonly ArchiveStationRow[],
  header: readonly string[] = STATION_LIST_HEADER,
): Response => {
  const lines = rows.map(([station, from, to, name, state, abgabe = 'Frei']) =>
    `${padded(station)} ${from} ${to}            200     50.0000    8.0000 ${name.padEnd(40)} ${state.padEnd(40)} ${abgabe}`.padEnd(
      1000,
    ),
  );
  return new Response(Buffer.from(crlf(...header, ...lines), 'latin1'), {
    headers: { 'Content-Type': 'text/plain' },
  });
};

/** One row of `Metadaten_Parameter_*.txt`, which says from when to when a column was recorded in which clock. */
export interface ClockRow {
  readonly column: string;
  readonly from: string;
  /** `Stundenwerte in UTC` when left out. */
  readonly info?: string;
  /** Where the values come from. */
  readonly source?: string;
  readonly to?: string;
}

const CLOCK_HEADER =
  'Stations_ID;Von_Datum;Bis_Datum;Stationsname;Parameter;Parameterbeschreibung;Einheit;Datenquelle (Strukturversion=SV);Zusatz-Info;Besonderheiten;Literaturhinweis;eor;';

export function clockFile(station: string, rows: readonly ClockRow[]): string {
  return crlf(
    CLOCK_HEADER,
    ...rows.map(
      ({
        column,
        from,
        info = 'Stundenwerte in UTC',
        source = 'Stundenwerte von automatischen Stationen der 2. Generation (AMDA)',
        to = '20261222',
      }) =>
        `${station};${from};${to};Potsdam;${column};stdl. Wert der Messgröße;;${source};${info};;;eor;`,
    ),
    'Legende: FT  = Folgetag; GZ = Gesetzliche Zeit',
    'generiert: 23.12.2026 --  Deutscher Wetterdienst  --',
  );
}

export interface HourlyArchive {
  /** Rows that say which clock holds. `null` leaves the file out. */
  readonly clock: readonly ClockRow[] | null;
  readonly group: HourlyGroup;
  /** The header of the values, where it is not the usual one. */
  readonly header?: string;
  /** `[MESS_DATUM, quality level, value, value …]`, in the order of the header. */
  readonly rows: Iterable<readonly (number | string)[]>;
  readonly station: string;
  /** Rows of another station, which must not be there. */
  readonly stationInRows?: string;
  /** Leaves the values out. */
  readonly withoutValues?: boolean;
}

/** A zip with the values, the clock and two of the files beside them, which nobody reads. */
export function hourlyArchive({
  clock,
  group,
  header = `STATIONS_ID;MESS_DATUM;${HOURLY_GROUPS[group].header};eor`,
  rows,
  station,
  stationInRows = station,
  withoutValues = false,
}: HourlyArchive): Uint8Array<ArrayBuffer> {
  const code = `${group.toLowerCase()}_stunde`;
  const place = padded(station);
  const start = stationInRows.padStart(11);
  const lines = [header];
  for (const [stamp, ...fields] of rows) {
    const values = fields.map((field) => String(field).padStart(5));
    lines.push(`${start};${stamp};${values.join(';')};eor`);
  }
  return zipFile([
    { content: '<html></html>', name: `Metadaten_Parameter_${code}_${place}.html` },
    ...(clock
      ? [
          {
            content: Buffer.from(clockFile(station, clock), 'latin1'),
            name: `Metadaten_Parameter_${code}_${place}.txt`,
          },
        ]
      : []),
    { content: crlf('Stations_id;Stationshoehe'), name: `Metadaten_Geographie_${place}.txt` },
    ...(withoutValues
      ? []
      : [{ content: `${lines.join('\r\n')}\r\n`, name: `produkt_${code}_20250621_${place}.txt` }]),
  ]);
}

/** Folder and file code of each group of 10-minute values, with the header. */
const NOW_GROUPS = {
  extrema_temp: { folder: 'extreme_temperature', header: 'TX_10;TX5_10;TN_10;TN5_10' },
  extrema_wind: { folder: 'extreme_wind', header: 'FX_10;FNX_10;FMX_10;DX_10' },
  nieder: { folder: 'precipitation', header: 'RWS_DAU_10;RWS_10;RWS_IND_10' },
  SOLAR: { folder: 'solar', header: 'DS_10;GS_10;SD_10;LS_10' },
  TU: { folder: 'air_temperature', header: 'PP_10;TT_10;TM5_10;RF_10;TD_10' },
  wind: { folder: 'wind', header: 'FF_10;DD_10' },
} as const;
export type NowGroup = keyof typeof NOW_GROUPS;

export const nowFile = (group: NowGroup, station: string): string =>
  `${HOST}${TEN_MINUTES}/${NOW_GROUPS[group].folder}/now/10minutenwerte_${group}_${padded(station)}_now.zip`;

/** The file with the last hours. Rows are `[MESS_DATUM, value, value …]` in the order of the header. */
export function nowArchive({
  group,
  header = NOW_GROUPS[group].header,
  name,
  rows,
  station,
}: {
  readonly group: NowGroup;
  readonly header?: string;
  readonly name?: string;
  readonly rows: readonly (readonly (number | string)[])[];
  readonly station: string;
}): Uint8Array<ArrayBuffer> {
  return zipFile([
    {
      content: crlf(
        `STATIONS_ID;MESS_DATUM;  QN;${header};eor`,
        ...rows.map(
          ([stamp, ...values]) =>
            `${station.padStart(11)};${stamp};    2;${values.map((value) => String(value).padStart(6)).join(';')};eor`,
        ),
      ),
      name: name ?? `produkt_zehn_now_${group}_20261224_20261224_${padded(station)}.txt`,
    },
  ]);
}

export const zipAnswer = (bytes: Uint8Array<ArrayBuffer>): Response =>
  new Response(bytes, { headers: { 'Content-Type': 'application/zip' } });

/** One row of `daily/solar/ST_Tageswerte_Beschreibung_Stationen.txt` (no `Abgabe` column). */
export type DailySolarStationRow = readonly [
  station: string,
  from: string,
  to: string,
  name: string,
  state: string,
];

const DAILY_SOLAR_LIST_HEADER = [
  'Stations_id von_datum bis_datum Stationshoehe geoBreite geoLaenge Stationsname Bundesland',
  '----------- --------- --------- ------------- --------- --------- ----------------------------------------- ----------',
];

export const dailySolarStationListFile = (): string =>
  `${HOST}${DAILY_SOLAR}/ST_Tageswerte_Beschreibung_Stationen.txt`;

/** Builds a Latin-1 `ST_Tageswerte_Beschreibung_Stationen.txt` response in DWD's fixed-width layout. */
export const dailySolarStationListAnswer = (
  rows: readonly DailySolarStationRow[],
  header: readonly string[] = DAILY_SOLAR_LIST_HEADER,
): Response => {
  const lines = rows.map(([station, from, to, name, state]) =>
    `${padded(station)} ${from} ${to}             81     52.3812   13.0622 ${name.padEnd(40)} ${state}`.padEnd(
      900,
    ),
  );
  return new Response(Buffer.from(crlf(...header, ...lines), 'latin1'), {
    headers: { 'Content-Type': 'text/plain' },
  });
};

export const dailySolarFile = (station: string): string =>
  `${HOST}${DAILY_SOLAR}/tageswerte_ST_${padded(station)}_row.zip`;

/**
 * Builds a `tageswerte_ST_{00000}_row.zip` archive. Rows are `[MESS_DATUM, QN_592, FG_STRAHL]` (or
 * full `[MESS_DATUM, QN_592, ATMO, FD, FG, SD]`).
 */
export function dailySolarArchive({
  header = 'STATIONS_ID;MESS_DATUM;QN_592;ATMO_STRAHL;FD_STRAHL;FG_STRAHL;SD_STRAHL;eor',
  name,
  rows,
  station,
  stationInRows = station,
}: {
  readonly header?: string;
  readonly name?: string;
  readonly rows: readonly (readonly (number | string)[])[];
  readonly station: string;
  readonly stationInRows?: string;
}): Uint8Array<ArrayBuffer> {
  const lines = rows.map(([stamp, qn, ...values]) => {
    const rest = values.length === 1 ? [-999, -999, values[0], -999] : values;
    return `${stationInRows.padStart(11)};${stamp};${String(qn).padStart(5)};${rest.map((value) => String(value).padStart(9)).join(';')};eor`;
  });
  return zipFile([
    {
      content: Buffer.from(crlf(header, ...lines), 'latin1'),
      name: name ?? `produkt_st_tag_19451231_20261130_${padded(station)}.txt`,
    },
  ]);
}

/** One row of `derived_germany_soil_daily_recent_stations_list.txt` (Latin-1, `;`-delimited, no dates). */
export type SoilStationRow = readonly [
  station: string,
  elevation: number | string,
  latitude: number | string,
  longitude: number | string,
  name: string,
  state: string,
];

const SOIL_LIST_HEADER =
  'Stationsindex; Höhe in m;Breite   ;Länge    ;Name                                                                            ;Bundesland                                                                ';

export const soilStationListFile = (): string =>
  `${HOST}${SOIL_DAILY}/recent/derived_germany_soil_daily_recent_stations_list.txt`;

export const soilStationListAnswer = (
  rows: readonly SoilStationRow[],
  header = SOIL_LIST_HEADER,
): Response => {
  const lines = rows.map(
    ([station, elevation, lat, lon, name, state]) =>
      `${String(station).padStart(13)};${String(elevation).padStart(10)};${String(lat).padStart(9)};${String(lon).padStart(9)};${name.padEnd(80)};${state.padEnd(74)}`,
  );
  return new Response(Buffer.from(crlf(header, ...lines), 'latin1'), {
    headers: { 'Content-Type': 'text/plain' },
  });
};

/** Unpadded station id (`1443`, `131`), as DWD names `soil/daily` `.txt.gz` files. */
export const soilRecentFile = (station: string): string =>
  `${HOST}${SOIL_DAILY}/recent/derived_germany_soil_daily_recent_v2_${Number(station)}.txt.gz`;

export const soilHistoricalFile = (station: string): string =>
  `${HOST}${SOIL_DAILY}/historical/derived_germany_soil_daily_historical_v2_${Number(station)}.txt.gz`;

const SOIL_DAILY_HEADER =
  'Stationsindex;Datum;TS05;TS10;TS20;TS50;TS100;TSLS05;TSSL05;ZFUMI;ZTKMI;ZTUMI;BFGL01_AG;BFGL02_AG;BFGL03_AG;BFGL04_AG;BFGL05_AG;BFGL06_AG;BFGS_AG;BFGL_AG;BFWS_AG;BFWL_AG;BFMS_AG;BFML_AG;VPGFAO;VPGH;VRGS_AG;VRGL_AG;VRWS_AG;VRWL_AG;VRMS_AG;VRML_AG;eor';

/** Row of a daily soil `.txt.gz` file: `[Datum (YYYYMMDD), BFGL_AG, BFGS_AG, VPGFAO, ZFUMI]`. */
export type SoilDailyRow = readonly [
  date: string,
  bfgl: number | string,
  bfgs: number | string,
  vpgfao: number | string,
  zfumi: number | string,
];

/** Builds raw gzipped bytes (`application/octet-stream`) matching DWD's 33-column AMBETI layout. */
export function soilDailyGzip({
  header = SOIL_DAILY_HEADER,
  rows,
  station,
  stationInRows = station,
}: {
  readonly header?: string;
  readonly rows: readonly SoilDailyRow[];
  readonly station: string;
  readonly stationInRows?: string;
}): Uint8Array<ArrayBuffer> {
  const lines = rows.map(([date, bfgl, bfgs, vpgfao, zfumi]) => {
    const cells = [
      String(stationInRows).padStart(13),
      date,
      '    5.2',
      '    5.5',
      '    6.0',
      '    6.9',
      '    8.1',
      '    5.4',
      '    5.2',
      String(zfumi).padStart(5),
      '    0',
      '    0',
      '      100',
      '      100',
      '      100',
      '      100',
      '      100',
      '      100',
      String(bfgs).padStart(7),
      String(bfgl).padStart(7),
      '    100',
      '    100',
      '    100',
      '    100',
      String(vpgfao).padStart(9),
      '    0.5',
      '    1.0',
      '    1.0',
      '    0.4',
      '    0.4',
      '    0.3',
      '    0.3',
      'eor                          ',
    ];
    return cells.join(';');
  });
  const gz = gzipSync(Buffer.from(crlf(header, ...lines), 'utf-8'));
  return new Uint8Array(gz.buffer.slice(gz.byteOffset, gz.byteOffset + gz.byteLength));
}

export const soilGzipAnswer = (bytes: Uint8Array<ArrayBuffer>): Response =>
  new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } });

export const notFound = (): Response =>
  new Response('<html>\r\n<head><title>404 Not Found</title></head>\r\n</html>\r\n', {
    headers: { 'Content-Type': 'text/html' },
    status: 404,
  });
