/**
 * @fileoverview DWD's archives of hourly values and its small files with the 10-minute values of the last hours, built
 * in the layout of those served on 23 and 24 December 2026.
 * @module tests/helpers/climate-files
 */

import { crlf, directoryListing } from './dwd-answers.js';
import { zipFile } from './zip-file.js';

const HOST = 'opendata.dwd.de';
const HOURLY = '/climate_environment/CDC/observations_germany/climate/hourly';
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

export const notFound = (): Response =>
  new Response('<html>\r\n<head><title>404 Not Found</title></head>\r\n</html>\r\n', {
    headers: { 'Content-Type': 'text/html' },
    status: 404,
  });
