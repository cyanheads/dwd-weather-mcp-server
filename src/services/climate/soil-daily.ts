/**
 * @fileoverview Daily modelled soil values (`soil_moisture`, `soil_moisture_sand`,
 * `potential_evapotranspiration`, `frost_depth`): reads DWD's Latin-1 active station list
 * (`recent_stations_list.txt`) and raw gzipped AMBETI station files (`recent` + lazy `historical`)
 * in one pass for all four columns.
 * @module services/climate/soil-daily
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwd, fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { readGzip } from '@/services/dwd/zip.js';
import { CLIMATE_INDEX } from '@/services/stations/index-lifetimes.js';
import { climateStationId, isClimateNumber, stationCode } from '@/services/stations/station-ids.js';
import { isCalendarDate } from '@/services/time/calendar-date.js';
import type { ElementName } from './elements.js';
import type { SeriesReading } from './read-series.js';
import { bytesOf, emptyRecord, RecordBuilder, type SeriesRecord } from './series-record.js';
import { dateToStep, type StepRange, stepText } from './time-steps.js';

export const SOIL_DAILY_ROOT = '/climate_environment/CDC/derived_germany/soil/daily';
export const SOIL_DAILY_STATION_LIST_PATH = `${SOIL_DAILY_ROOT}/recent/derived_germany_soil_daily_recent_stations_list.txt`;

export const SOIL_DAILY_ELEMENTS = [
  'soil_moisture',
  'soil_moisture_sand',
  'potential_evapotranspiration',
  'frost_depth',
] as const;
export type SoilDailyElement = (typeof SOIL_DAILY_ELEMENTS)[number];

const SOIL_COLUMNS = {
  soil_moisture: 'BFGL_AG',
  soil_moisture_sand: 'BFGS_AG',
  potential_evapotranspiration: 'VPGFAO',
  frost_depth: 'ZFUMI',
} as const satisfies Record<SoilDailyElement, string>;

type SoilColumn = (typeof SOIL_COLUMNS)[SoilDailyElement];

const SOIL_COLUMN_ENTRIES = Object.entries(SOIL_COLUMNS) as readonly (readonly [
  SoilDailyElement,
  SoilColumn,
])[];

const SOIL_ELEMENT_SET: ReadonlySet<ElementName> = new Set(SOIL_DAILY_ELEMENTS);

/** Whether an element comes from DWD's daily modelled soil files (`derived_germany/soil/daily`). */
export function isSoilElement(name: ElementName): name is SoilDailyElement {
  return SOIL_ELEMENT_SET.has(name);
}

const SOURCE = 'soil_daily';
const MB = 1_000_000;
const DATE_STAMP = /^(\d{4})(\d{2})(\d{2})$/;

/** One parsed AMBETI daily soil file (`recent` or `historical`), holding all four modelled series. */
export interface SoilDailyFile {
  /** Earliest date row in the file (`dateToStep(date, 'day')`), absent when the file has no rows. */
  readonly firstStep?: number;
  /** Latest date row in the file, absent when the file has no rows. */
  readonly lastStep?: number;
  readonly records: Readonly<Record<SoilDailyElement, SeriesRecord>>;
}

function soilFileBytes(file: SoilDailyFile | undefined): number {
  if (!file) return 0;
  let total = 0;
  for (const element of SOIL_DAILY_ELEMENTS) total += bytesOf(file.records[element]);
  return total;
}

function parseSoilDate(raw: string, context: string): string {
  const match = DATE_STAMP.exec(raw);
  const date = match ? `${match[1]}-${match[2]}-${match[3]}` : '';
  if (!match || !isCalendarDate(date)) {
    throw upstreamChanged(`${context} has the unknown date "${raw}".`);
  }
  return date;
}

/**
 * Parses `derived_germany_soil_daily_recent_stations_list.txt` (decoded as Latin-1, `;`-delimited,
 * no dates). Returns the active `cdc:` station ids.
 */
export function parseSoilDailyStationList(
  text: string,
  path = SOIL_DAILY_STATION_LIST_PATH,
): ReadonlySet<string> {
  const stations = new Set<string>();
  for (const row of readDelimited(text, ';', ['Stationsindex', 'Name'])) {
    if (!isClimateNumber(row.Stationsindex)) {
      throw upstreamChanged(`${path} has the unknown station id "${row.Stationsindex}".`);
    }
    stations.add(climateStationId(row.Stationsindex));
  }
  if (stations.size === 0) throw upstreamChanged(`${path} has no usable station.`);
  return stations;
}

const soilStationList = new SharedLoad<ReadonlySet<string>>({
  ...CLIMATE_INDEX,
  load: async (_key, deadline) => {
    const text = await fetchDwd(
      {
        limit: 'text_file',
        parse: (body) => body.latin1(),
        path: SOIL_DAILY_STATION_LIST_PATH,
        source: SOURCE,
      },
      deadline,
    );
    return parseSoilDailyStationList(text, SOIL_DAILY_STATION_LIST_PATH);
  },
  maxEntries: 1,
  reportRefreshFailure: true,
  source: SOURCE,
});

/** Active stations listed in `derived_germany_soil_daily_recent_stations_list.txt`, as `cdc:` ids. */
export async function getSoilDailyStationList(deadline: Deadline): Promise<ReadonlySet<string>> {
  const { value } = await soilStationList.get('list', deadline);
  return value;
}

/**
 * Expands and parses one raw `.txt.gz` daily soil file in a single pass, extracting `BFGL_AG`,
 * `BFGS_AG`, `VPGFAO` and `ZFUMI` into compact typed-array records. Skips `-999` defensively and
 * emits no quality codes (modelled values).
 */
export function parseSoilDailyGzip(bytes: Uint8Array, expectedCode: string): SoilDailyFile {
  const expanded = readGzip(bytes, 'gzip_file');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(expanded);
  } catch (cause) {
    throw upstreamChanged('the daily soil file is not valid UTF-8.', undefined, { cause });
  }
  const expectedNumber = Number(expectedCode);
  const builders: Record<SoilDailyElement, RecordBuilder> = {
    soil_moisture: new RecordBuilder('day'),
    soil_moisture_sand: new RecordBuilder('day'),
    potential_evapotranspiration: new RecordBuilder('day'),
    frost_depth: new RecordBuilder('day'),
  };
  let firstStep: number | undefined;
  let lastStep: number | undefined;
  for (const row of readDelimited(text, ';', [
    'Stationsindex',
    'Datum',
    'BFGL_AG',
    'BFGS_AG',
    'VPGFAO',
    'ZFUMI',
  ])) {
    if (!isClimateNumber(row.Stationsindex) || Number(row.Stationsindex) !== expectedNumber) {
      throw upstreamChanged(
        `the row of ${row.Datum} in a daily soil file belongs to station "${row.Stationsindex}", expected ${expectedCode}.`,
      );
    }
    const date = parseSoilDate(row.Datum, 'a daily soil file');
    const step = dateToStep(date, 'day');
    if (firstStep === undefined || step < firstStep) firstStep = step;
    if (lastStep === undefined || step > lastStep) lastStep = step;
    for (const [element, column] of SOIL_COLUMN_ENTRIES) {
      const rawText = row[column];
      if (rawText === '') continue;
      const value = Number(rawText);
      if (!Number.isFinite(value)) {
        throw upstreamChanged(
          `the row of ${row.Datum} in a daily soil file has "${rawText}" for ${column}.`,
        );
      }
      if (value === -999) continue;
      builders[element].add({ step, value });
    }
  }
  return {
    records: {
      soil_moisture: builders.soil_moisture.build(),
      soil_moisture_sand: builders.soil_moisture_sand.build(),
      potential_evapotranspiration: builders.potential_evapotranspiration.build(),
      frost_depth: builders.frost_depth.build(),
    },
    ...(firstStep !== undefined && { firstStep }),
    ...(lastStep !== undefined && { lastStep }),
  };
}

function soilFilePath(folder: 'historical' | 'recent', code: string): string {
  return `${SOIL_DAILY_ROOT}/${folder}/derived_germany_soil_daily_${folder}_v2_${code}.txt.gz`;
}

const recentFiles = new SharedLoad<SoilDailyFile | undefined>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: (code, deadline) =>
    fetchDwdIfPresent(
      {
        limit: 'gzip_file',
        parse: ({ bytes }) => parseSoilDailyGzip(bytes, code),
        path: soilFilePath('recent', code),
        source: SOURCE,
      },
      deadline,
    ),
  maxEntries: 120,
  maxSize: { bytes: 8 * MB, sizeOf: soilFileBytes },
  refresh: 'wait',
  reportRefreshFailure: true,
  source: SOURCE,
});

const historicalFiles = new SharedLoad<SoilDailyFile | undefined>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: (code, deadline) =>
    fetchDwdIfPresent(
      {
        limit: 'gzip_file',
        parse: ({ bytes }) => parseSoilDailyGzip(bytes, code),
        path: soilFilePath('historical', code),
        source: SOURCE,
      },
      deadline,
    ),
  maxEntries: 60,
  maxSize: { bytes: 32 * MB, sizeOf: soilFileBytes },
  refresh: 'wait',
  reportRefreshFailure: true,
  source: SOURCE,
});

/** Latest day available in a station's `recent` soil file, or `undefined` when the station has none. */
export async function findNewestSoilStep(
  element: SoilDailyElement,
  stationId: string,
  deadline: Deadline,
): Promise<number | undefined> {
  const { value: recent } = await recentFiles.get(stationCode(stationId), deadline);
  return recent?.records[element].steps.at(-1) ?? recent?.lastStep;
}

export interface SoilDailyReadRequest {
  readonly element: SoilDailyElement;
  readonly period: StepRange;
  readonly stationId: string;
}

/**
 * Reads one modelled daily soil element for one station over `period`. Loads `recent` first and
 * fetches `historical` lazily only when `period.from` precedes `recent`'s first day (`recent` wins
 * on any overlapping date). Concurrent calls for multiple soil elements at the same station share
 * the same cached file loads.
 */
export async function readSoilDaily(
  { element, period, stationId }: SoilDailyReadRequest,
  deadline: Deadline,
): Promise<SeriesReading> {
  const code = stationCode(stationId);
  const { value: recent } = await recentFiles.get(code, deadline);
  if (!recent) return { record: emptyRecord('day'), source: 'files' };

  const recentRecord = recent.records[element];
  const recentFirst = recentRecord.steps[0];
  const recentLast = recentRecord.steps.at(-1);
  if (recentFirst !== undefined && recentLast !== undefined && period.from >= recentFirst) {
    const first = stepText(recentFirst, 'day');
    const last = stepText(recentLast, 'day');
    return {
      recentOnlyFirst: stepText(recent.firstStep ?? recentFirst, 'day'),
      record: recentRecord,
      source: 'files',
      span: { first, last },
    };
  }

  const { value: historical } = await historicalFiles.get(code, deadline);
  const historicalRecord = historical?.records[element];
  let record: SeriesRecord;
  if (historicalRecord && historicalRecord.steps.length > 0) {
    const builder = new RecordBuilder('day');
    builder.addAll(historicalRecord);
    // `recent` is added second so it wins on any overlapping date.
    builder.addAll(recentRecord);
    record = builder.build();
  } else {
    record = recentRecord;
  }
  const firstStep = record.steps[0];
  const lastStep = record.steps.at(-1);
  if (firstStep === undefined || lastStep === undefined) return { record, source: 'files' };
  const first = stepText(firstStep, 'day');
  const last = stepText(lastStep, 'day');
  return { record, source: 'files', span: { first, last } };
}
