/**
 * @fileoverview The DWD sources this server reads, the host each one lives on, and when each was
 * last read or failed. `dwd_list_reference` with topic `data_status` prints it.
 * @module services/dwd/source-status
 */

export type DwdHost = 'cdc.dwd.de' | 'maps.dwd.de' | 'opendata.dwd.de' | 'www.dwd.de';

export const DWD_SOURCES = {
  bioweather: { host: 'opendata.dwd.de', title: 'Bioweather forecast' },
  bioweather_areas: { host: 'maps.dwd.de', title: 'Bioweather areas' },
  daily_solar: { host: 'opendata.dwd.de', title: 'Daily global radiation files' },
  day_definitions: { host: 'cdc.dwd.de', title: 'What a climate day covers' },
  fire_danger_grassland: { host: 'opendata.dwd.de', title: 'Grassland fire danger forecast' },
  fire_danger_woodland: { host: 'opendata.dwd.de', title: 'Woodland fire danger forecast' },
  forecast_points: { host: 'www.dwd.de', title: 'List of forecast points' },
  forecasts: { host: 'opendata.dwd.de', title: 'Point forecasts (MOSMIX)' },
  hourly_archive: { host: 'opendata.dwd.de', title: 'Archive of hourly measurements' },
  inventory: { host: 'cdc.dwd.de', title: 'What each climate station measured, and when' },
  measurements: { host: 'cdc.dwd.de', title: 'Station measurements' },
  normals: { host: 'opendata.dwd.de', title: 'Climate normals of the stations' },
  outlooks: { host: 'opendata.dwd.de', title: 'Written outlooks' },
  places: { host: 'maps.dwd.de', title: 'Municipalities and their warning cells' },
  pollen: { host: 'opendata.dwd.de', title: 'Pollen forecast' },
  pollen_areas: { host: 'maps.dwd.de', title: 'Pollen forecast areas' },
  radar: { host: 'maps.dwd.de', title: 'Rain radar' },
  rain_return_periods: {
    host: 'opendata.dwd.de',
    title: 'Heavy rain return periods (KOSTRA-DWD-2020)',
  },
  recent_measurements: { host: 'opendata.dwd.de', title: '10-minute measurements of today' },
  regional_averages: { host: 'opendata.dwd.de', title: 'Climate averages of the states' },
  report_points: { host: 'opendata.dwd.de', title: 'List of stations with current reports' },
  reports: { host: 'opendata.dwd.de', title: 'Current weather reports' },
  soil_daily: { host: 'opendata.dwd.de', title: 'Daily modelled soil values' },
  state_outlines: { host: 'cdc.dwd.de', title: 'State boundaries' },
  station_locations: { host: 'cdc.dwd.de', title: 'Climate stations and their sites' },
  synoptic_stations: { host: 'opendata.dwd.de', title: 'List of weather stations' },
  thermal_stress: { host: 'opendata.dwd.de', title: 'Heat stress forecast' },
  uv: { host: 'opendata.dwd.de', title: 'UV index forecast' },
  uv_towns: { host: 'maps.dwd.de', title: 'Towns with a UV index forecast' },
  warning_files: { host: 'opendata.dwd.de', title: 'List of warning files' },
  warnings: { host: 'opendata.dwd.de', title: 'Weather warnings' },
  waters: { host: 'maps.dwd.de', title: 'Coastal and lake warning areas' },
} as const satisfies Record<string, { host: DwdHost; title: string }>;

export type DwdSource = keyof typeof DWD_SOURCES;

/** The kinds of failure that say something about a source. */
export type SourceFailureReason = 'upstream_changed' | 'upstream_timeout' | 'upstream_unavailable';

/** What is known about one source. A time is missing when that has not happened since the start. */
export interface SourceStatus {
  readonly host: DwdHost;
  readonly lastFailure?: { readonly at: Date; readonly reason: SourceFailureReason };
  readonly lastReadAt?: Date;
  /** When the first copy held by this server is due to be read again. */
  readonly nextUpdateAt?: Date;
  readonly source: DwdSource;
  readonly title: string;
}

type Recorded = Pick<SourceStatus, 'lastFailure' | 'lastReadAt' | 'nextUpdateAt'>;

const recorded = new Map<DwdSource, Recorded>();

/** Notes that `source` answered and its answer was understood. */
export function recordRead(source: DwdSource): void {
  recorded.set(source, { ...recorded.get(source), lastReadAt: new Date() });
}

export function recordFailure(source: DwdSource, reason: SourceFailureReason): void {
  recorded.set(source, { ...recorded.get(source), lastFailure: { at: new Date(), reason } });
}

/** A source can have many copies, each due at its own time. The soonest one that is still to come counts. */
export function recordNextUpdate(source: DwdSource, nextUpdateAt: Date): void {
  const known = recorded.get(source)?.nextUpdateAt;
  const isSooner = known !== undefined && known > new Date() && known < nextUpdateAt;
  if (!isSooner) recorded.set(source, { ...recorded.get(source), nextUpdateAt });
}

/** Every source in alphabetical order of its key, the ones not read yet included. */
export function listSourceStatus(): SourceStatus[] {
  return (Object.keys(DWD_SOURCES) as DwdSource[]).map((source) => ({
    source,
    ...DWD_SOURCES[source],
    ...recorded.get(source),
  }));
}
