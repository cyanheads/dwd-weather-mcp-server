/**
 * @fileoverview Hourly archive groups and cached directory listings on DWD's open-data server, shared between archive
 * loading and archive-only station inventories.
 * @module services/climate/hourly-archive-index
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwdDirectory } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { CLIMATE_INDEX, DAILY_LIST } from '@/services/stations/index-lifetimes.js';
import type { ElementName } from './elements.js';

/** Folder of a group, the letters in its file names, and the column of each element. */
export interface ArchiveGroup {
  readonly code: string;
  readonly columns: Partial<Record<ElementName, string>>;
  readonly folder: string;
  /** Missing-value sentinels beyond `-999`, by element. */
  readonly missingValues?: Partial<Record<ElementName, readonly number[]>>;
}

const GROUPS: readonly ArchiveGroup[] = [
  {
    folder: 'air_temperature',
    code: 'TU',
    columns: { temperature: 'TT_TU', humidity: 'RF_TU' },
  },
  { folder: 'dew_point', code: 'TD', columns: { dew_point: 'TD' } },
  { folder: 'precipitation', code: 'RR', columns: { precipitation: 'R1' } },
  { folder: 'sun', code: 'SD', columns: { sunshine: 'SD_SO' } },
  { folder: 'wind', code: 'FF', columns: { wind_speed: 'F', wind_direction: 'D' } },
  { folder: 'extreme_wind', code: 'FX', columns: { wind_gust_max: 'FX_911' } },
  {
    folder: 'moisture',
    code: 'TF',
    columns: { vapor_pressure: 'VP_STD' },
    // Historical TF zips use `-99.9` for missing `VP_STD` alongside `-999`.
    missingValues: { vapor_pressure: [-99.9] },
  },
  {
    folder: 'pressure',
    code: 'P0',
    columns: { pressure_sea_level: 'P', pressure_station: 'P0' },
  },
  { folder: 'cloudiness', code: 'N', columns: { cloud_cover: 'V_N' } },
  {
    folder: 'soil_temperature',
    code: 'EB',
    columns: {
      soil_temperature_5cm: 'V_TE005',
      soil_temperature_10cm: 'V_TE010',
      soil_temperature_20cm: 'V_TE020',
      soil_temperature_50cm: 'V_TE050',
      soil_temperature_100cm: 'V_TE100',
    },
  },
];

export const HOURLY_ARCHIVE_ROOT = '/climate_environment/CDC/observations_germany/climate/hourly';

/** `stundenwerte_TU_03987_18930101_20251231_hist.zip`; the dates in the name change once a year. */
const PAST_FILE = /^stundenwerte_[A-Z0-9]+_(?<station>\d{5})_\d{8}_\d{8}_hist\.zip$/;
/** `stundenwerte_FX_03987_akt.zip`. */
const RECENT_FILE = /^stundenwerte_[A-Z0-9]+_(?<station>\d{5})_akt\.zip$/;

/** The hourly archive group that holds an element, or `undefined` when none does. */
export function getHourlyArchiveGroup(element: ElementName): ArchiveGroup | undefined {
  return GROUPS.find(({ columns }) => columns[element] !== undefined);
}

/** Names of the files up to a past year, by five-digit station number. A key is the folder of a group. */
export const pastFiles = new SharedLoad<ReadonlyMap<string, string>>({
  ...DAILY_LIST,
  load: async (folder, deadline) => {
    const path = `${HOURLY_ARCHIVE_ROOT}/${folder}/historical/`;
    const names = await fetchDwdDirectory({ path, source: 'hourly_archive' }, deadline);
    const byStation = new Map(
      names.flatMap((name): [string, string][] => {
        const station = PAST_FILE.exec(name)?.groups?.station;
        return station === undefined ? [] : [[station, name]];
      }),
    );
    if (byStation.size === 0) throw upstreamChanged(`${path} has no archive file.`);
    return byStation;
  },
  maxEntries: GROUPS.length,
  reportRefreshFailure: true,
  source: 'hourly_archive',
});

/** Fresh snapshots of `recent/` listings, so historical-only stations skip a doomed 404 `_akt.zip` fetch. */
export const knownRecentStations = new Map<
  string,
  { freshUntil: number; stations: ReadonlySet<string> }
>();

/** Five-digit station numbers present in `recent/`. A key is the folder of a group. */
export const recentFiles = new SharedLoad<ReadonlySet<string>>({
  ...CLIMATE_INDEX,
  load: async (folder, deadline) => {
    const loadedAt = new Date();
    const path = `${HOURLY_ARCHIVE_ROOT}/${folder}/recent/`;
    const names = await fetchDwdDirectory({ path, source: 'hourly_archive' }, deadline);
    const stations = new Set(
      names.flatMap((name) => {
        const station = RECENT_FILE.exec(name)?.groups?.station;
        return station === undefined ? [] : [station];
      }),
    );
    if (stations.size === 0) throw upstreamChanged(`${path} has no archive file.`);
    knownRecentStations.set(folder, {
      freshUntil: nextClimateUpdate(loadedAt).getTime(),
      stations,
    });
    return stations;
  },
  maxEntries: GROUPS.length,
  reportRefreshFailure: true,
  source: 'hourly_archive',
});

/**
 * Five-digit station numbers that have a historical or recent zip in `folder`.
 * Reuses the same cached directory listings as hourly archive reading.
 */
export async function getHourlyArchiveStations(
  folder: string,
  deadline: Deadline,
): Promise<ReadonlySet<string>> {
  const [{ value: past }, { value: recent }] = await Promise.all([
    pastFiles.get(folder, deadline),
    recentFiles.get(folder, deadline),
  ]);
  const stations = new Set<string>(past.keys());
  for (const station of recent) stations.add(station);
  return stations;
}
