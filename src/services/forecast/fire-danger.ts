/**
 * @fileoverview DWD's 7-day forest (woodland) and grassland fire danger forecasts for German
 * stations. Filenames carry each model's version, so the active station list and per-station
 * `.csv.gz` paths are discovered from the directory listings and intersected so retired files are
 * never chosen.
 * @module services/forecast/fire-danger
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwd, fetchDwdDirectory, fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import { hasReason, isUpstreamFailure, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import type { DwdSource } from '@/services/dwd/source-status.js';
import { readGzip } from '@/services/dwd/zip.js';
import { type GeoPoint, parseDecimalPoint } from '@/services/places/geo-point.js';
import {
  type ChoicePlace,
  chooseStation,
  FORECAST_POINT_RULES,
} from '@/services/stations/choose-station.js';
import { DAILY_LIST } from '@/services/stations/index-lifetimes.js';
import { readElevation, readPosition } from '@/services/stations/site-values.js';
import { climateStationId, stationCode } from '@/services/stations/station-ids.js';
import { berlinDate } from '@/services/time/berlin-time.js';
import { addDays, isCalendarDate } from '@/services/time/calendar-date.js';
import { leaveOutAbsent } from './row-values.js';

export type FireDangerLevel = 1 | 2 | 3 | 4 | 5;
export type FireDangerIndex = 'grassland' | 'woodland';

export interface FireDangerStation {
  readonly elevationM: number;
  /** `cdc:` id. */
  readonly id: string;
  readonly name: string;
  readonly point: GeoPoint;
}

/** Field names are those of the output, so a row goes into a result unchanged. */
export interface FireDangerDay {
  readonly date: string;
  readonly grassland?: FireDangerLevel | undefined;
  readonly woodland?: FireDangerLevel | undefined;
}

export interface FireDangerForecast {
  readonly days: readonly FireDangerDay[];
  /** Earlier issue timestamp when both indices were read. */
  readonly issuedAt: Date;
  readonly notices: readonly string[];
  readonly station: {
    /** From the place, not rounded. */
    readonly distanceKm: number;
    readonly elevationM: number;
    readonly id: string;
    readonly name: string;
  };
  readonly unavailableSources: readonly DwdSource[];
}

export type FireDangerResult =
  | { readonly forecast: FireDangerForecast }
  | { readonly notice: string; readonly unavailableSources: readonly DwdSource[] };

const WOODLAND_COLUMNS = ['wbi_0', 'wbi_1', 'wbi_2', 'wbi_3', 'wbi_4', 'wbi_5', 'wbi_6'] as const;
const GRASSLAND_COLUMNS = [
  'glfi_0',
  'glfi_1',
  'glfi_2',
  'glfi_3',
  'glfi_4',
  'glfi_5',
  'glfi_6',
] as const;
type LevelColumn = (typeof WOODLAND_COLUMNS)[number] | (typeof GRASSLAND_COLUMNS)[number];

interface IndexConfig {
  readonly columns: readonly LevelColumn[];
  readonly filePattern: RegExp;
  readonly folder: string;
  readonly listPattern: RegExp;
  readonly source: DwdSource;
}

const INDICES: Record<FireDangerIndex, IndexConfig> = {
  grassland: {
    columns: GRASSLAND_COLUMNS,
    filePattern:
      /^derived_germany_fire_danger_index_grassland_forecast_recent_(\d+)_v([0-9][0-9._-]*)\.csv\.gz$/,
    folder: '/climate_environment/CDC/derived_germany/fire_danger_index/grassland/forecast/recent/',
    listPattern:
      /^derived_germany_fire_danger_index_grassland_forecast_recent_v([0-9][0-9._-]*)_stations_list\.txt$/,
    source: 'fire_danger_grassland',
  },
  woodland: {
    columns: WOODLAND_COLUMNS,
    filePattern:
      /^derived_germany_fire_danger_index_woodland_forecast_recent_(\d+)_v([0-9][0-9._-]*)\.csv\.gz$/,
    folder: '/climate_environment/CDC/derived_germany/fire_danger_index/woodland/forecast/recent/',
    listPattern:
      /^derived_germany_fire_danger_index_woodland_forecast_recent_v([0-9][0-9._-]*)_stations_list\.txt$/,
    source: 'fire_danger_woodland',
  },
};

interface IndexListing {
  readonly listFile: string;
  /** Active/recent filenames in the folder, keyed by `cdc:<id>`. */
  readonly stationFiles: ReadonlyMap<string, string>;
}

interface StationSeries {
  /** Calendar date in Europe/Berlin when DWD issued this run, `YYYY-MM-DD`. */
  readonly issueDate: string;
  readonly issuedAt: Date;
  /** Offsets 0 to 6 from `issueDate`. */
  readonly levels: readonly (FireDangerLevel | undefined)[];
}

interface CachedSeries {
  readonly etag?: string;
  readonly series: StationSeries;
}

const STATION_LIST_COLUMNS = [
  'Stationsindex',
  'Höhe in m',
  'Breite',
  'Länge',
  'Name',
  'Bundesland',
] as const;

const STATION_NUMBER = /^\d+$/;
const TERMIN = /^(\d{4})(\d\d)(\d\d) (\d\d):(\d\d)$/;
const LEVEL = /^[1-5]$/;
const MISSING = '-999';

function compareVersions(left: string, right: string): number {
  const a = left.split(/[^0-9]+/).map(Number);
  const b = right.split(/[^0-9]+/).map(Number);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return left.localeCompare(right);
}

function parseIndexListing(names: readonly string[], kind: FireDangerIndex): IndexListing {
  const { filePattern, listPattern } = INDICES[kind];
  let bestList: { readonly file: string; readonly version: string } | undefined;
  const bestFiles = new Map<string, { readonly file: string; readonly version: string }>();

  for (const name of names) {
    const listMatch = listPattern.exec(name);
    if (listMatch?.[1] !== undefined) {
      const version = listMatch[1];
      if (!bestList || compareVersions(version, bestList.version) > 0) {
        bestList = { file: name, version };
      }
      continue;
    }
    const fileMatch = filePattern.exec(name);
    const code = fileMatch?.[1];
    const version = fileMatch?.[2];
    if (code !== undefined && version !== undefined) {
      const id = climateStationId(code);
      const known = bestFiles.get(id);
      if (!known || compareVersions(version, known.version) > 0) {
        bestFiles.set(id, { file: name, version });
      }
    }
  }

  if (!bestList) {
    throw upstreamChanged(`the ${kind} fire danger folder has no station list.`);
  }
  if (bestFiles.size === 0) {
    throw upstreamChanged(`the ${kind} fire danger folder has no station forecast files.`);
  }
  return {
    listFile: bestList.file,
    stationFiles: new Map([...bestFiles].map(([id, { file }]) => [id, file])),
  };
}

function parseStationList(text: string): readonly FireDangerStation[] {
  const stations: FireDangerStation[] = [];
  for (const row of readDelimited(text, ';', STATION_LIST_COLUMNS)) {
    if (!STATION_NUMBER.test(row.Stationsindex)) {
      throw upstreamChanged(`"${row.Stationsindex}" is not a fire danger station number.`);
    }
    const id = climateStationId(row.Stationsindex);
    if (row.Name === '') {
      throw upstreamChanged(`the name of fire danger station ${id} is empty.`, { station: id });
    }
    stations.push({
      elevationM: readElevation(row['Höhe in m'], id),
      id,
      name: row.Name,
      point: readPosition(parseDecimalPoint(row.Breite, row.Länge), id),
    });
  }
  if (stations.length === 0) throw upstreamChanged('the fire danger station list is empty.');
  return stations;
}

function parseTermin(text: string): Date {
  const match = TERMIN.exec(text);
  if (!match) throw upstreamChanged(`"${text}" is not a fire danger issue time.`);
  const [, year, month, day, hour, minute] = match;
  const date = `${year}-${month}-${day}`;
  if (!isCalendarDate(date) || Number(hour) > 23 || Number(minute) > 59) {
    throw upstreamChanged(`"${text}" is not a valid fire danger issue time.`);
  }
  return new Date(`${date}T${hour}:${minute}:00Z`);
}

function parseLevel(raw: string, column: string): FireDangerLevel | undefined {
  if (raw === '' || raw === MISSING) return;
  if (!LEVEL.test(raw)) {
    throw upstreamChanged(`a value of ${column} is not a fire danger level (1 to 5): "${raw}".`, {
      column,
    });
  }
  return Number(raw) as FireDangerLevel;
}

function parseStationSeries(id: string, kind: FireDangerIndex, bytes: Uint8Array): StationSeries {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(readGzip(bytes, 'gzip_file'));
  const { columns } = INDICES[kind];
  const expectedCode = stationCode(id);
  let latest:
    | {
        readonly issuedAt: Date;
        readonly row: Record<'StationsID' | 'Termin' | LevelColumn, string>;
      }
    | undefined;

  for (const row of readDelimited(text, ';', ['StationsID', 'Termin', ...columns])) {
    if (!STATION_NUMBER.test(row.StationsID) || climateStationId(row.StationsID) !== id) {
      throw upstreamChanged(
        `the ${kind} fire danger file is for station ${row.StationsID}, not for ${expectedCode}.`,
      );
    }
    const issuedAt = parseTermin(row.Termin);
    if (!latest || issuedAt >= latest.issuedAt) latest = { issuedAt, row };
  }

  if (!latest) throw upstreamChanged(`the ${kind} fire danger file for ${id} has no rows.`);
  const levels = columns.map((column) => parseLevel(latest.row[column], column));
  return {
    issueDate: berlinDate(latest.issuedAt),
    issuedAt: latest.issuedAt,
    levels,
  };
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function createIndexLoader(kind: FireDangerIndex) {
  const { folder, source } = INDICES[kind];

  const listing = new SharedLoad<IndexListing>({
    ...DAILY_LIST,
    load: async (_key, deadline) =>
      parseIndexListing(await fetchDwdDirectory({ path: folder, source }, deadline), kind),
    maxEntries: 1,
    reportRefreshFailure: true,
    source,
  });

  const stations = new SharedLoad<readonly FireDangerStation[]>({
    ...DAILY_LIST,
    load: (listFile, deadline) =>
      fetchDwd(
        {
          limit: 'text_file',
          parse: (body) => parseStationList(body.latin1()),
          path: `${folder}${listFile}`,
          source,
        },
        deadline,
      ),
    maxEntries: 1,
    reportRefreshFailure: true,
    source,
  });

  const series = new SharedLoad<CachedSeries>({
    freshUntil: freshFor(30 * MINUTE_MS),
    keepOldForMs: 2 * DAY_MS,
    load: async (key, deadline, previous) => {
      const slash = key.indexOf('/');
      const id = key.slice(0, slash);
      const file = key.slice(slash + 1);
      const answer = await fetchDwdIfChanged(
        {
          limit: 'gzip_file',
          parse: ({ bytes }) => parseStationSeries(id, kind, bytes),
          path: `${folder}${file}`,
          source,
        },
        previous?.value.etag,
        deadline,
      );
      if (!answer.changed) {
        if (previous) return previous.value;
        throw upstreamChanged(
          'DWD reported a fire danger file as unchanged that was not read before.',
        );
      }
      const { etag, value } = answer;
      return { series: value, ...(etag !== undefined && { etag }) };
    },
    maxEntries: 300,
    refresh: 'wait',
    reportRefreshFailure: true,
    source,
  });

  return {
    getListing: async (deadline: Deadline): Promise<IndexListing> =>
      (await listing.get('all', deadline)).value,
    getSeries: async (id: string, file: string, deadline: Deadline): Promise<StationSeries> => {
      try {
        return (await series.get(`${id}/${file}`, deadline)).value.series;
      } catch (error) {
        // A 404 on a listed filename can mean DWD bumped the model version since the listing was cached.
        if (hasReason(error, 'upstream_unavailable') && error.data?.status === 404) {
          listing.drop('all');
        }
        throw error;
      }
    },
    getStations: async (
      listFile: string,
      deadline: Deadline,
    ): Promise<readonly FireDangerStation[]> => {
      try {
        return (await stations.get(listFile, deadline)).value;
      } catch (error) {
        if (hasReason(error, 'upstream_unavailable') && error.data?.status === 404) {
          listing.drop('all');
        }
        throw error;
      }
    },
  };
}

const loaders = {
  grassland: createIndexLoader('grassland'),
  woodland: createIndexLoader('woodland'),
};

type OptionalOutcome<T> = { readonly error: McpError } | { readonly value: T };

/** Catches only upstream failures; caller cancellation and programmer errors still throw. */
async function readOptional<T>(work: () => Promise<T>): Promise<OptionalOutcome<T>> {
  try {
    return { value: await work() };
  } catch (error) {
    if (isUpstreamFailure(error)) return { error };
    throw error;
  }
}

function explainFailure(subject: string, failure: McpError | undefined): string {
  if (failure && hasReason(failure, 'upstream_timeout')) {
    return `${subject} did not arrive in time. Repeat the call to try again.`;
  }
  if (failure && hasReason(failure, 'upstream_changed')) {
    return `${subject} did not have the expected layout. Repeating the call will not help.`;
  }
  if (failure && hasReason(failure, 'server_busy')) {
    return `${subject} could not be read because too many calls are waiting for DWD. Repeat the call in a minute.`;
  }
  return `${subject} could not be read.`;
}

const BOTH_SOURCES: readonly DwdSource[] = ['fire_danger_grassland', 'fire_danger_woodland'];

/**
 * Nearest active German fire-danger station and its merged 7-day woodland (WBI) and grassland
 * (GLFI) forecast from `today` (Europe/Berlin), sliced to `requestedDays`.
 * Caller must already have verified the point is in Germany. Upstream failures degrade cleanly to
 * either a single-index forecast or a `notice`; caller cancellation is rethrown.
 */
export async function findFireDanger(
  place: ChoicePlace,
  requestedDays: number,
  now: Date,
  deadline: Deadline,
): Promise<FireDangerResult> {
  const [woodlandListing, grasslandListing] = await Promise.all([
    readOptional(() => loaders.woodland.getListing(deadline)),
    readOptional(() => loaders.grassland.getListing(deadline)),
  ]);
  if ('error' in woodlandListing && 'error' in grasslandListing) {
    return {
      notice: explainFailure("DWD's fire danger forecasts", woodlandListing.error),
      unavailableSources: BOTH_SOURCES,
    };
  }

  let stations: readonly FireDangerStation[] | undefined;
  let stationListError: McpError | undefined;
  if ('value' in woodlandListing) {
    const result = await readOptional(() =>
      loaders.woodland.getStations(woodlandListing.value.listFile, deadline),
    );
    if ('value' in result) stations = result.value;
    else stationListError = result.error;
  }
  if (!stations && 'value' in grasslandListing) {
    const result = await readOptional(() =>
      loaders.grassland.getStations(grasslandListing.value.listFile, deadline),
    );
    if ('value' in result) stations = result.value;
    else stationListError = result.error;
  }
  if (!stations) {
    return {
      notice: explainFailure("DWD's fire danger forecasts", stationListError),
      unavailableSources: BOTH_SOURCES,
    };
  }

  const woodlandFiles = 'value' in woodlandListing ? woodlandListing.value.stationFiles : undefined;
  const grasslandFiles =
    'value' in grasslandListing ? grasslandListing.value.stationFiles : undefined;
  const candidates = selectCandidates(stations, woodlandFiles, grasslandFiles);
  const choice = chooseStation(place, candidates, FORECAST_POINT_RULES);
  if (!choice) {
    return {
      notice: "DWD's fire danger station list has no matching forecast files.",
      unavailableSources: BOTH_SOURCES,
    };
  }

  const { distanceKm, station } = choice;
  const woodlandFile = woodlandFiles?.get(station.id);
  const grasslandFile = grasslandFiles?.get(station.id);
  const [woodlandOutcome, grasslandOutcome] = await Promise.all([
    woodlandFile === undefined
      ? undefined
      : readOptional(() => loaders.woodland.getSeries(station.id, woodlandFile, deadline)),
    grasslandFile === undefined
      ? undefined
      : readOptional(() => loaders.grassland.getSeries(station.id, grasslandFile, deadline)),
  ]);

  const woodland =
    woodlandOutcome && 'value' in woodlandOutcome ? woodlandOutcome.value : undefined;
  const grassland =
    grasslandOutcome && 'value' in grasslandOutcome ? grasslandOutcome.value : undefined;
  const woodlandError =
    'error' in woodlandListing
      ? woodlandListing.error
      : woodlandOutcome && 'error' in woodlandOutcome
        ? woodlandOutcome.error
        : undefined;
  const grasslandError =
    'error' in grasslandListing
      ? grasslandListing.error
      : grasslandOutcome && 'error' in grasslandOutcome
        ? grasslandOutcome.error
        : undefined;

  const primary = woodland ?? grassland;
  if (!primary) {
    return {
      notice: explainFailure("DWD's fire danger forecasts", woodlandError ?? grasslandError),
      unavailableSources: BOTH_SOURCES,
    };
  }

  const unavailableSources: DwdSource[] = [];
  const notices: string[] = [];
  if (!woodland) {
    unavailableSources.push('fire_danger_woodland');
    notices.push(
      woodlandError
        ? explainFailure("DWD's woodland fire danger forecast", woodlandError)
        : `DWD has no woodland fire danger forecast for ${station.name} (${station.id}).`,
    );
  }
  if (!grassland) {
    unavailableSources.push('fire_danger_grassland');
    notices.push(
      grasslandError
        ? explainFailure("DWD's grassland fire danger forecast", grasslandError)
        : `DWD has no grassland fire danger forecast for ${station.name} (${station.id}).`,
    );
  }
  if (woodland && grassland && woodland.issueDate !== grassland.issueDate) {
    notices.push(
      `Woodland fire danger was issued on ${woodland.issueDate} and grassland on ${grassland.issueDate}; issued_at is the earlier time.`,
    );
  }

  const today = berlinDate(now);
  const days = mergeDays(woodland, grassland, today, requestedDays);
  let latestIssueDate = primary.issueDate;
  if (woodland && grassland && grassland.issueDate > woodland.issueDate) {
    latestIssueDate = grassland.issueDate;
  }
  const lastDay = days.at(-1);
  if (!lastDay) {
    notices.push(
      `DWD's latest fire danger forecast was issued on ${latestIssueDate} and covers only through ${addDays(latestIssueDate, 6)}, before ${today}.`,
    );
  } else if (days.length < requestedDays) {
    notices.push(
      `Fire danger forecasts cover up to 7 days from issue (through ${lastDay.date}); ${days.length} of the ${requestedDays} requested days are shown.`,
    );
  }

  let issuedAt = primary.issuedAt;
  if (woodland && grassland && grassland.issuedAt < woodland.issuedAt) {
    issuedAt = grassland.issuedAt;
  }

  return {
    forecast: {
      days,
      issuedAt,
      notices,
      station: {
        distanceKm,
        elevationM: station.elevationM,
        id: station.id,
        name: station.name,
      },
      unavailableSources,
    },
  };
}

function selectCandidates(
  stations: readonly FireDangerStation[],
  woodlandFiles: ReadonlyMap<string, string> | undefined,
  grasslandFiles: ReadonlyMap<string, string> | undefined,
): readonly FireDangerStation[] {
  if (woodlandFiles && grasslandFiles) {
    const both = stations.filter(({ id }) => woodlandFiles.has(id) && grasslandFiles.has(id));
    return both.length > 0
      ? both
      : stations.filter(({ id }) => woodlandFiles.has(id) || grasslandFiles.has(id));
  }
  if (woodlandFiles) return stations.filter(({ id }) => woodlandFiles.has(id));
  if (grasslandFiles) return stations.filter(({ id }) => grasslandFiles.has(id));
  return [];
}

function mergeDays(
  woodland: StationSeries | undefined,
  grassland: StationSeries | undefined,
  today: string,
  requestedDays: number,
): FireDangerDay[] {
  const byDate = new Map<string, { grassland?: FireDangerLevel; woodland?: FireDangerLevel }>();
  const addSeries = (series: StationSeries, field: 'grassland' | 'woodland') => {
    for (let offset = 0; offset < series.levels.length; offset++) {
      const date = addDays(series.issueDate, offset);
      if (date < today) continue;
      const row = byDate.get(date) ?? {};
      const level = series.levels[offset];
      if (level !== undefined) row[field] = level;
      byDate.set(date, row);
    }
  };
  if (woodland) addSeries(woodland, 'woodland');
  if (grassland) addSeries(grassland, 'grassland');
  return [...byDate.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .slice(0, requestedDays)
    .map(([date, levels]) => leaveOutAbsent<FireDangerDay>({ date, ...levels }));
}
