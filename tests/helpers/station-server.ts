/**
 * @fileoverview DWD's lists of climate stations, forecast points and states for tests. The rows are some of those served
 * on 24 December 2026, and a request gets the ones its filter asks for, in both languages when it names none.
 * @module tests/helpers/station-server
 */

import { crlf, directoryListing, featuresAnswer, htmlPage, wfsRefusal } from './dwd-answers.js';
import type { Answer } from './fake-dwd.js';

export const CLIMATE = 'cdc.dwd.de/geoserver/CDC/ows';
export const CATALOGUE = 'www.dwd.de/DE/leistungen/met_verfahren_mosmix/mosmix_stationskatalog.cfg';
export const REPORT_FOLDER = 'opendata.dwd.de/weather/weather_reports/poi/';

/** One site of a station, with its text about the surroundings if it has one. */
export type SiteRow = readonly [
  code: string,
  name: string,
  from: string,
  to: string,
  longitude: string,
  latitude: string,
  altitude: string,
  description?: string,
];

/** One series of a station. The property is written without the `OBS_DEU_` in front. */
export type SeriesRow = readonly [code: string, property: string, first: string, last: string];

const ON_THE_HILL =
  'Die Station liegt auf halber Höhe der Westflanke des Sallerner Berges etwa 40 m über dem Tal des Regens.';

/** Fourteen stations with their present site, and all the sites of Freiburg and Regensburg, in the order DWD sends them. */
export const SITES: readonly SiteRow[] = [
  ['757', 'Buchenbach', '1990-10-01', '2026-12-31', '7.9983', '47.9625', '445'],
  ['954', 'UFS Deutsche Bucht', '1979-01-01', '2026-12-31', '7.4587', '54.1796', '0'],
  ['1346', 'Feldberg/Schwarzwald', '1951-03-01', '2026-12-31', '8.0038', '47.8748', '1486.07'],
  ['1443', 'Freiburg', '1868-01-01', '1939-10-10', '7.857', '48.007', '260'],
  ['1443', 'Freiburg', '1958-08-18', '1967-11-16', '7.8324', '48.0108', '252'],
  [
    '1443',
    'Freiburg',
    '1939-10-11',
    '1946-10-07',
    '7.8318',
    '48.0143',
    '247',
    'Südrand des alten Flugplatzes',
  ],
  ['1443', 'Freiburg', '1967-11-17', '1988-11-22', '7.8451', '48.0006', '269'],
  ['1443', 'Freiburg', '1988-11-23', '2006-11-22', '7.8451', '48.0007', '269'],
  ['1443', 'Freiburg', '1949-05-01', '1958-08-17', '7.8563', '48.0026', '267'],
  [
    '1443',
    'Freiburg',
    '1946-10-08',
    '1949-04-30',
    '7.8256',
    '48.0175',
    '239',
    'Im Südwesten, außerhalb , am Rande des alten Flugplatzgeländes',
  ],
  [
    '1443',
    'Freiburg',
    '2006-11-23',
    '2026-12-31',
    '7.8343',
    '48.0232',
    '236.46',
    'Auf dem Flugplatzgelände',
  ],
  ['1447', 'Freiburg im Breisgau-Herdern', '1969-10-01', '1985-06-30', '7.8588', '48.013', '255'],
  ['1550', 'Garmisch-Partenkirchen', '1967-12-28', '2026-12-31', '11.0621', '47.483', '719.25'],
  ['2039', 'Harzburg, Bad', '2006-07-03', '2026-12-31', '10.5699', '51.9002', '203'],
  ['2115', 'Helgoland', '2006-07-31', '2026-12-31', '7.892', '54.175', '4.36'],
  ['3426', 'Muskau, Bad', '2003-12-01', '2026-12-31', '14.7008', '51.566', '127'],
  ['4104', 'Regensburg', '1939-08-01', '1946-07-31', '12.197', '48.9903', '330'],
  ['4104', 'Regensburg', '1912-07-11', '1916-12-17', '12.0879', '49.0088', '350'],
  ['4104', 'Regensburg', '1962-06-27', '1978-09-17', '12.0666', '49.0087', '376'],
  ['4104', 'Regensburg', '1916-12-18', '1920-04-30', '12.0818', '49.0072', '359'],
  ['4104', 'Regensburg', '1896-01-01', '1912-07-10', '12.11', '49.0136', '335.1'],
  ['4104', 'Regensburg', '1928-07-01', '1939-05-31', '12.0856', '49.0142', '340.1'],
  [
    '4104',
    'Regensburg',
    '1774-01-01',
    '1812-11-26',
    '12.0942',
    '49.0151',
    '340',
    'Gelände der Reichsabtei St. Emmeran, Sternwarte in den Ecktürmen. Ehemalig südlicher Ortsrand',
  ],
  ['4104', 'Regensburg', '1812-11-27', '1895-12-31', '12.0969', '49.0151', '341'],
  [
    '4104',
    'Regensburg',
    '1771-05-03',
    '1773-12-31',
    '12.093',
    '49.0158',
    '343',
    'Gelände der Reichsabtei St. Emmeran, ehemalig südlicher Ortsrand',
  ],
  ['4104', 'Regensburg', '1825-01-08', '1835-05-31', '12.0907', '49.0177', '345'],
  ['4104', 'Regensburg', '1920-05-01', '1920-11-30', '12.0742', '49.0178', '341'],
  ['4104', 'Regensburg', '1920-12-01', '1928-06-30', '12.09', '49.0179', '338.4'],
  ['4104', 'Regensburg', '1939-06-01', '1939-07-31', '12.074', '49.0187', '340.1'],
  ['4104', 'Regensburg', '1822-06-12', '1825-01-07', '12.1009', '49.0197', '336'],
  ['4104', 'Regensburg', '1960-04-06', '1962-06-26', '12.0636', '49.0202', '340.4'],
  ['4104', 'Regensburg', '1946-08-01', '1960-04-05', '12.0535', '49.0218', '337.5'],
  ['4104', 'Regensburg', '1978-09-18', '2006-12-19', '12.102', '49.0424', '365.4', ON_THE_HILL],
  ['4104', 'Regensburg', '2006-12-20', '2026-12-31', '12.1019', '49.0425', '365.36', ON_THE_HILL],
  ['5792', 'Zugspitze', '2007-10-17', '2026-12-31', '10.9848', '47.421', '2956'],
  ['6288', 'Gramais/Österreich', '2002-08-01', '2026-12-31', '10.5355', '47.2689', '1320'],
  ['10510', 'Winterbach/Remstal', '2008-09-11', '2026-12-31', '9.5046', '48.8059', '243.5'],
  ['10803', 'Jestetten', '1965-01-01', '1971-12-31', '8.5667', '47.65', '430'],
];

/**
 * Series of these stations. Winterbach measures wind alone, Jestetten has none left, rain on the Zugspitze and all of
 * the light vessel's have ended. `SH_MN008` is no series of the element table.
 */
export const SERIES: readonly SeriesRow[] = [
  ['757', 'P1D_T2M', '1990-10-01T00:00:00', '2026-12-23T00:00:00'],
  ['757', 'P1D_RR', '1990-10-01T00:00:00', '2026-12-23T00:00:00'],
  ['757', 'P1D_SD', '1990-10-01T00:00:00', '2020-11-01T00:00:00'],
  ['757', 'P1D_SH', '1990-10-01T07:00:00', '2026-12-23T06:00:00'],
  ['757', 'P1Y_T2M', '1991-01-01T00:00:00', '2025-01-01T00:00:00'],
  ['757', 'P1M_T2M', '1990-10-01T00:00:00', '2026-11-01T00:00:00'],
  ['757', 'PT1H_RR', '2004-06-01T00:00:00', '2026-12-24T08:00:00'],
  ['757', 'P1D_RR-F', '1990-10-01T00:00:00', '2026-12-23T00:00:00'],
  ['954', 'P1D_T2M', '1998-01-01T00:00:00', '2026-05-09T00:00:00'],
  ['1346', 'P1D_T2M', '1945-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['1346', 'P1D_RR', '1941-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['1443', 'P1D_T2M', '1874-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['1443', 'P1D_RR', '1874-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['1447', 'P1D_T2M', '1947-01-01T00:00:00', '1985-06-30T00:00:00'],
  ['1447', 'P1D_RR', '1931-01-01T00:00:00', '1985-06-30T00:00:00'],
  ['1550', 'P1D_T2M', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['1550', 'P1D_RR', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['2039', 'P1D_T2M', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['2039', 'P1D_RR', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['2115', 'P1D_T2M', '1952-05-01T00:00:00', '2026-12-23T00:00:00'],
  ['2115', 'P1D_RR', '1952-05-01T00:00:00', '2026-12-23T00:00:00'],
  ['3426', 'P1D_RR', '1887-06-01T00:00:00', '2026-12-23T00:00:00'],
  ['4104', 'P1D_T2M', '1879-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['4104', 'P1D_RR', '1879-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['5792', 'P1D_T2M', '1900-08-01T00:00:00', '2026-12-23T00:00:00'],
  ['5792', 'P1D_RR', '1901-01-01T00:00:00', '2026-01-31T00:00:00'],
  ['6288', 'P1D_RR', '2003-10-26T00:00:00', '2026-12-23T00:00:00'],
  ['10510', 'P1D_F', '2009-01-01T00:00:00', '2026-12-23T00:00:00'],
  ['10510', 'PT1H_F', '2009-01-01T00:00:00', '2026-12-23T23:00:00'],
];

/** `[longitude, latitude]` corners, the first one again at the end. */
export type Ring = readonly (readonly [number, number])[];
export type Geometry =
  | { readonly coordinates: readonly Ring[]; readonly type: 'Polygon' }
  | { readonly coordinates: readonly (readonly Ring[])[]; readonly type: 'MultiPolygon' };

export const box = (south: number, west: number, north: number, east: number): Ring => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
  [west, south],
];

/** One area. Rings after the first are holes. */
export const area = (...rings: readonly Ring[]): Geometry => ({
  coordinates: rings,
  type: 'Polygon',
});

const BERLIN = box(52.3, 13.1, 52.7, 13.7);
const BREMEN = box(53, 8.6, 53.2, 9);

/**
 * Rough stand-ins for the sixteen states, with gaps between them. Every station of {@link SITES} lies in its real state,
 * at sea or abroad. Berlin and Bremen fill holes, as they do in DWD's outlines.
 */
export const STATE_AREAS: Readonly<Record<string, Geometry>> = {
  BB: area(box(51.65, 12.1, 53.1, 14.8), BERLIN),
  BE: area(BERLIN),
  BW: area(box(47.5, 7.5, 49.8, 10.2)),
  BY: area(box(47.4, 10.25, 50.1, 13.9)),
  HB: area(BREMEN),
  HE: area(box(49.9, 9.1, 51.5, 9.8)),
  HH: area(box(53.4, 9.7, 53.7, 10.4)),
  MV: area(box(53.2, 11.5, 54.7, 14.5)),
  NI: area(
    [
      [6.6, 51.6],
      [10.9, 51.6],
      [10.9, 53.3],
      [9.6, 53.3],
      [9.6, 53.85],
      [6.6, 53.85],
      [6.6, 51.6],
    ],
    BREMEN,
  ),
  NW: area(box(50.4, 5.9, 51.5, 9)),
  RP: area(box(49.9, 6.1, 50.3, 8.4)),
  SH: area(box(53.9, 7.8, 55.1, 11.4)),
  SL: area(box(49.1, 6.4, 49.6, 7.4)),
  SN: area(box(50.2, 12, 51.6, 15)),
  ST: area(box(51.6, 11, 53.1, 12)),
  TH: area(box(50.7, 9.9, 51.5, 11.9)),
};

/** The lists of the climate server, by what they are read for. */
export type ClimateList =
  'definitions' | 'own_series' | 'outlines' | 'series' | 'site_texts' | 'sites';

/** What a day covers at a station from one date to another. `hours` is DWD's text for them, `remark` one on the values. */
export type DefinitionRow = readonly [
  code: string,
  property: string,
  from: string,
  to: string,
  processing: string,
  hours: string,
  remark?: string,
];

export interface ClimateLists {
  /** None when left out. */
  readonly definitions?: readonly DefinitionRow[];
  /** Lists that answer as DWD's gateway does when the server behind it is down. */
  readonly down?: readonly ClimateList[];
  readonly outlines?: Readonly<Record<string, Geometry | null>>;
  readonly series?: readonly SeriesRow[];
  readonly sites?: readonly SiteRow[];
}

/** Which list a request to {@link CLIMATE} reads. */
export function listAsked(url: URL): ClimateList | undefined {
  const { searchParams } = url;
  switch (searchParams.get('typeNames')) {
    case 'CDC:BKG_VG1000_LAN_DWD':
      return 'outlines';
    case 'CDC:WMDR_REPORT_FACILITY_LOCATION_I18N':
      return searchParams.get('propertyName')?.includes('LOCAL_CONTEXT_DESCRIPTION')
        ? 'site_texts'
        : 'sites';
    case 'CDC:WMDR_REPORT_RESULTSETS_I18N':
      return searchParams.get('CQL_FILTER')?.includes('OBSERVED_PROPERTY_CODE')
        ? 'series'
        : 'own_series';
    case 'CDC:WMDR_REPORT_DATAGENERATION_I18N':
      return 'definitions';
    default:
      return;
  }
}

type Row = Readonly<Record<string, string>>;

/** Some stations have no row in English, so only those with a German one are complete. */
const siteRows = (sites: readonly SiteRow[]): Row[] =>
  ['de', 'en'].flatMap((language) =>
    sites.map(([code, name, from, to, longitude, latitude, altitude, description = '']) => ({
      LANGUAGE: language,
      OBSERVING_FACILITY_TYPE: 'STATION',
      OBSERVING_FACILITY_CODE: code,
      OBSERVING_FACILITY_NAME: name,
      VALID_PERIOD_BEGIN: from,
      VALID_PERIOD_END: to,
      LONGITUDE: longitude,
      LATITUDE: latitude,
      ALTITUDE: altitude,
      LOCAL_CONTEXT_DESCRIPTION: description,
    })),
  );

const seriesRows = (series: readonly SeriesRow[]): Row[] =>
  ['de', 'en'].flatMap((language) =>
    series.map(([code, property, first, last]) => ({
      LANGUAGE: language,
      OBSERVING_FACILITY_CODE: code,
      OBSERVED_PROPERTY_CODE: `OBS_DEU_${property}`,
      RESULT_TIME_BEGIN: first,
      RESULT_TIME_END: last,
    })),
  );

/** Only the German rows have the hours in the forms the server knows. */
const definitionRows = (definitions: readonly DefinitionRow[]): Row[] =>
  ['de', 'en'].flatMap((language) =>
    definitions.map(([code, property, from, to, processing, hours, remark = '']) => ({
      LANGUAGE: language,
      OBSERVING_FACILITY_CODE: code,
      VALID_PERIOD_BEGIN: from,
      VALID_PERIOD_END: to,
      OBSERVED_PROPERTY_CODE: `OBS_DEU_${property}`,
      DATA_PROCESSING: language === 'de' ? processing : '',
      ADDITIONAL_INFO: `Additional Info: ${language === 'de' ? hours : ''}\rConsiderations: ${language === 'de' ? remark : ''}\rReferences:`,
    })),
  );

const CONDITION = /([A-Z_]+)(?:(<=|>=|=)'([^']*)'| IN \(('[^']*'(?:,'[^']*')*)\))/g;

/** Reads the kinds of filter these lists are asked with. Any other one is refused, as DWD refuses what it can't read. */
function readFilter(cql: string): ((row: Row) => boolean) | undefined {
  if (/[^ ()]/.test(cql.replaceAll(CONDITION, '').replaceAll('AND', ''))) return;
  const conditions = [...cql.matchAll(CONDITION)].map(([, column = '', sign, bound = '', list]) => {
    // Dates are compared as text.
    if (sign === '<=') return (row: Row) => (row[column] ?? '') <= bound;
    if (sign === '>=') return (row: Row) => (row[column] ?? '') >= bound;
    const values = sign === '=' ? [bound] : (list ?? '').slice(1, -1).split("','");
    return (row: Row) => values.includes(row[column] ?? '');
  });
  return (row) => conditions.every((meets) => meets(row));
}

const csvField = (value: string): string =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** A number for the rows' own ids, which come first in every answer. */
const csvOf = (layer: string, columns: readonly string[], rows: readonly Row[]): Response =>
  new Response(
    crlf(
      ['FID', ...columns].join(),
      ...rows.map((row, index) =>
        [
          `${layer.replace('CDC:', '')}.fid-${index}`,
          ...columns.map((column) => csvField(row[column] ?? '')),
        ].join(),
      ),
    ),
    { headers: { 'Content-Type': 'text/csv;charset=UTF-8' } },
  );

/** One answer of the climate server, to whichever list is asked for. */
export const climateAnswer =
  ({
    definitions = [],
    down = [],
    outlines = STATE_AREAS,
    series = SERIES,
    sites = SITES,
  }: ClimateLists = {}) =>
  (request: Request): Response => {
    const url = new URL(request.url);
    const list = listAsked(url);
    const cql = url.searchParams.get('CQL_FILTER') ?? '';
    const fits = readFilter(cql);
    if (!list || !fits) return wfsRefusal({ text: `Unknown layer or filter: ${cql}` });
    // The client does not repeat a request after a 504, so a test needs one answer for it.
    if (down.includes(list)) return htmlPage(504);
    if (list === 'outlines') {
      return featuresAnswer(
        ...Object.entries(outlines)
          .map(([code, geometry]) => ({ geometry, properties: { DWD_CODE: code } }))
          .filter(({ properties }) => fits(properties)),
      );
    }
    const asked = new Set(url.searchParams.get('propertyName')?.split(','));
    const isSites = list === 'sites' || list === 'site_texts';
    const [rows, [sample = {}]] =
      list === 'definitions'
        ? [definitionRows(definitions), definitionRows([['', '', '', '', '', '']])]
        : isSites
          ? [siteRows(sites), siteRows(SITES)]
          : [seriesRows(series), seriesRows(SERIES)];
    return csvOf(
      url.searchParams.get('typeNames') ?? '',
      Object.keys(sample).filter((column) => asked.has(column)),
      rows.filter(fits),
    );
  };

/** The same answer for each of `count` requests. */
export const times = (count: number, answer: Answer): Answer[] => Array(count).fill(answer);

/** Rows of the forecast catalogue as served. The columns have fixed places. */
export const CATALOGUE_ROWS = [
  '01001 ENJA JAN MAYEN             70.56   -8.40    10',
  '03779 EGRB LONDON WEATHER CENT.  51.31   -0.06    43',
  '10007 ---- UFS DEUTSCHE BUCHT    54.10    7.27     0',
  '10015 ---- HELGOLAND             54.10    7.53     4',
  '10510 ---- NUERBURG              50.20    6.57   627',
  '10776 ---- REGENSBURG            49.02   12.06   365',
  '10803 ---- FREIBURG              48.01    7.50   236',
  '10908 ---- FELDBERG/S.           47.53    8.00  1486',
  '10961 ---- ZUGSPITZE             47.25   10.59  2960',
  '10963 ---- GARMISCH              47.29   11.04   719',
  '37531 ---- GORI                  41.60   44.07   132',
  '82244 SBSN SANTARÉM              -2.25  -54.48    72',
  ' E897 ---- BAD HARZBURG          51.54   10.34   201',
  'K2360 ---- SCHAUINSLAND          47.55    7.55  1205',
  ' O025 ---- BAD MUSKAU            51.34   14.42   125',
  'P0254 ---- KIRCHZARTEN           47.58    7.57   388',
  ' Q375 ---- WINTERBACH/REMSTAL    48.49    9.30   241',
  ' Q811 ---- BUCHENBACH            47.58    8.00   445',
] as const;

const CATALOGUE_HEADER = [
  'ID    ICAO NAME                 LAT    LON     ELEV',
  '----- ---- -------------------- -----  ------- -----',
];

/** The catalogue in Latin-1, as DWD writes it. */
export const catalogueAnswer = (
  rows: readonly string[] = CATALOGUE_ROWS,
  header: readonly string[] = CATALOGUE_HEADER,
): Response =>
  new Response(Buffer.from(`${[...header, ...rows].join('\n')}\n`, 'latin1'), {
    headers: { 'Content-Type': 'text/plain' },
  });

/** Points of {@link CATALOGUE_ROWS} that send reports. Winterbach and the two mountains without a number don't. */
export const REPORT_FILES = [
  '10007-BEOB.csv',
  '10015-BEOB.csv',
  '10776-BEOB.csv',
  '10803-BEOB.csv',
  '10908-BEOB.csv',
  '10961-BEOB.csv',
  '10963-BEOB.csv',
  'E897_-BEOB.csv',
  'O025_-BEOB.csv',
  'Q811_-BEOB.csv',
] as const;

export const reportsAnswer = (files: readonly string[] = REPORT_FILES): Response =>
  new Response(directoryListing('/weather/weather_reports/poi/', files), {
    headers: { 'Content-Type': 'text/html' },
  });

/** Rows of `stationlist_synoptic_germany.csv` for the stations above. */
export const PAIRS = [
  '954;0-20000-0-10007;10007;UFS Deutsche Bucht;AWst Typ V (MILOS 500);15;24.08.1945;54.179583;7.458717;0.0;0;;0;0;;0.05;8;0.5;;8;;15;;;0;',
  '2115;0-20000-0-10015;10015;Helgoland;AMDA II;15,16,320,526;12.06.1873;54.174971;7.891995;4.36;3.35;;3.35;;2;0.05;2;;1;2.5;2.3;10;;6;0;1.55',
  '4104;0-20000-0-10776;10776;Regensburg;AMDA II;15,16,320;03.05.1771;49.042482;12.101943;365.36;370.59;;370.59;5.23;2;0.05;2;;1;8.84;2;15;;;0;1.55',
  '1443;0-20000-0-10803;10803;Freiburg;AMDA II;15,16,320;01.01.1868;48.023242;7.834292;236.46;237.45;;237.45;0.99;2;0.05;2;;1;2.5;2;12;;6;0;1.55',
  '1346;0-20000-0-10908;10908;Feldberg/Schwarzwald;AMDA II;15,16,320;01.05.1925;47.874842;8.003793;1486.07;1495.82;850.0;1495.82;9.75;14.4;0.05;14.4;;3.7;5.3;3.5;18.4;;4.25;657;4.05',
  '5792;0-20000-0-10961;10961;Zugspitze;AMDA II;15,320;19.07.1900;47.421037;10.984761;2956.0;2960.2;700.0;2960.2;4.2;10.13;0.05;10.13;;;10;;15.45;9.77;10.25;0;10.05',
  '5792;0-20000-0-10961;10961;Zugspitze;AMDA II;15,320;19.07.1900;47.421037;10.984761;2956.0;2960.2;700.0;2960.2;4.2;10.13;0.05;10.13;;;10;;15.45;9.77;9.76;0;10.05',
  '1550;0-20000-0-10963;10963;Garmisch-Partenkirchen;MODES H;15,16,320;01.01.1887;47.482989;11.062126;719.25;720.23;;720.23;0.98;2;0.05;2;;1.5;2.45;2.05;15;;;0;1.55',
  '2039;0-276-3-2039;E897;Harzburg, Bad;MODES III S;16,17,320;01.01.1906;51.900249;10.569851;203.0;203;;;;2;0.05;2;;1;;;;;;0;',
  '3426;0-276-3-3426;O025;Muskau, Bad;MODES III S;16,320;01.07.1887;51.565979;14.70081;127.0;127;;;;2;0.05;2;;1;;;;;;0;',
  '10510;0-276-3-10510;Q375;Winterbach/Remstal;MODES III W;16,320;11.09.2008;48.805907;9.504579;243.5;243.5;;;;;0.05;;;;;;12;;;0;',
  '757;0-276-3-757;Q811;Buchenbach;MODES III S;16,320;01.10.1990;47.96248;7.998337;445.0;445;;;;2;0.05;2;;1;;;;;;0;',
] as const;
