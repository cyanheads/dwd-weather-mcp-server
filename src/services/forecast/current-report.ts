/**
 * @fileoverview The current weather report nearest to a place, from the CSV file DWD keeps for each reporting station.
 * @module services/forecast/current-report
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { hasReason, isUpstreamFailure, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import {
  type ChoicePlace,
  chooseStation,
  REPORT_POINT_RULES,
} from '@/services/stations/choose-station.js';
import {
  type ForecastPoint,
  getForecastPoints,
  getReportPointIds,
  reportFilePath,
} from '@/services/stations/forecast-points.js';
import { reportCode } from '@/services/stations/station-ids.js';
import { leaveOutAbsent } from './row-values.js';
import { type Conditions, reportConditions } from './weather-codes.js';

/** Field names are those of the output, so the object goes into a result unchanged. */
export interface MeasuredWeather {
  cloud_cover_pct?: number | undefined;
  conditions?: Conditions | undefined;
  dew_point_c?: number | undefined;
  humidity_pct?: number | undefined;
  precipitation_1h_mm?: number | undefined;
  pressure_msl_hpa?: number | undefined;
  snow_depth_cm?: number | undefined;
  sunshine_1h_min?: number | undefined;
  temperature_c: number;
  visibility_km?: number | undefined;
  wind_direction_deg?: number | undefined;
  wind_gust_kmh?: number | undefined;
  wind_speed_kmh?: number | undefined;
}

interface StationReport {
  /** Travel with the candidate until the nearest usable report is known. */
  readonly fallbackReadAt?: Date;
  readonly measured: MeasuredWeather;
  readonly observedAt: Date;
}

export interface CurrentReport extends StationReport {
  /** From the place, not rounded. */
  readonly distanceKm: number;
  readonly station: ForecastPoint;
}

/** Below the header, the first column holds the date and the second the time. In the row of units they hold the station and `Unit`. */
const DATE = 'surface observations';
const TIME = 'Parameter description';

/** Column and unit of each value. The names are DWD's, spaces included. */
const COLUMNS = {
  cloudCover: ['cloud_cover_total', '%'],
  dewPoint: ['dew_point_temperature_at_2_meter_above_ground', 'Grad C'],
  gust: ['maximum_wind_speed_last_hour', 'km/h'],
  humidity: ['relative_humidity', '%'],
  precipitation: ['precipitation_amount_last_hour', 'mm'],
  pressure: ['pressure_reduced_to_mean_sea_level', 'hPa'],
  snowDepth: ['total_snow_depth', 'cm'],
  sunshine: ['total_time_of_sunshine_during_last_hour', 'min'],
  temperature: ['dry_bulb_temperature_at_2_meter_above_ground', 'Grad C'],
  visibility: ['horizontal_visibility', 'km'],
  weather: ['present_weather', 'CODE_TABLE'],
  windDirection: ['mean_wind_direction_during_last_10 min_at_10_meters_above_ground', 'Grad'],
  windSpeed: ['mean_wind_speed_during last_10_min_at_10_meters_above_ground', 'km/h'],
} as const;
type Column = (typeof COLUMNS)[keyof typeof COLUMNS][0];
type ReportRow = Record<Column | typeof DATE | typeof TIME, string>;

const NAMES = [DATE, TIME, ...Object.values(COLUMNS).map(([name]) => name)] as const;

/** Three rows come before the reports: the header, the units with the station's code, and the names in German. */
function parseReports(id: string, text: string): StationReport | undefined {
  const [units, , ...rows] = readDelimited(text, ';', NAMES);
  const code = reportCode(id);
  if (units?.[DATE] !== code) {
    throw upstreamChanged(`the report is from ${units?.[DATE]}, not from ${code}.`);
  }
  for (const [name, unit] of Object.values(COLUMNS)) {
    if (units[name] !== unit) {
      throw upstreamChanged(`${name} is in ${units[name]}, not in ${unit}.`, { column: name });
    }
  }
  let newest: StationReport | undefined;
  for (const row of rows) {
    const observedAt = readTime(row);
    if (newest && observedAt <= newest.observedAt) continue;
    const measured = readValues(row);
    if (measured) newest = { measured, observedAt };
  }
  return newest;
}

const DAY = /^(\d\d)\.(\d\d)\.(\d\d)$/;
const CLOCK = /^\d\d:\d\d$/;

/** `24.12.26` and `06:00`, in UTC. */
function readTime(row: ReportRow): Date {
  const [, day, month, year] = DAY.exec(row[DATE]) ?? [];
  const clock = CLOCK.test(row[TIME]) ? row[TIME] : '';
  const time = new Date(`20${year}-${month}-${day}T${clock}:00Z`);
  if (Number.isNaN(time.getTime())) throw upstreamChanged('the time of a report cannot be read.');
  return time;
}

const NUMBER = /^-?\d+(?:,\d+)?$/;
const MISSING = '---';

/** The values of one report, or `undefined` for one without a temperature. */
function readValues(row: ReportRow): MeasuredWeather | undefined {
  const read = ([name]: (typeof COLUMNS)[keyof typeof COLUMNS]): number | undefined => {
    const text = row[name];
    if (text === MISSING) return;
    if (!NUMBER.test(text)) {
      throw upstreamChanged(`a value of ${name} is not a number.`, { column: name });
    }
    return Number(text.replace(',', '.'));
  };
  const temperature = read(COLUMNS.temperature);
  if (temperature === undefined) return;
  const cloudCover = read(COLUMNS.cloudCover);
  const weather = read(COLUMNS.weather);
  return leaveOutAbsent<MeasuredWeather>({
    temperature_c: temperature,
    dew_point_c: read(COLUMNS.dewPoint),
    humidity_pct: read(COLUMNS.humidity),
    wind_speed_kmh: read(COLUMNS.windSpeed),
    wind_gust_kmh: read(COLUMNS.gust),
    wind_direction_deg: read(COLUMNS.windDirection),
    precipitation_1h_mm: read(COLUMNS.precipitation),
    pressure_msl_hpa: read(COLUMNS.pressure),
    // In fog the column holds 126, which is no share of the sky.
    cloud_cover_pct: cloudCover !== undefined && cloudCover <= 100 ? cloudCover : undefined,
    visibility_km: read(COLUMNS.visibility),
    snow_depth_cm: read(COLUMNS.snowDepth),
    sunshine_1h_min: read(COLUMNS.sunshine),
    conditions: weather === undefined ? undefined : reportConditions(weather),
  });
}

const MINUTE_MS = 60_000;
/** A report older than this is not called current. */
const MOST_AGE_MS = 120 * MINUTE_MS;

const reports = new SharedLoad<StationReport | undefined>({
  freshUntil: freshFor(10 * MINUTE_MS),
  keepOldForMs: MOST_AGE_MS,
  load: (id, deadline) =>
    fetchDwdIfPresent(
      {
        limit: 'text_file',
        parse: (body) => parseReports(id, body.utf8()),
        path: reportFilePath(id),
        source: 'reports',
      },
      deadline,
    ),
  maxEntries: 300,
  refresh: 'wait',
  source: 'reports',
});

/** The newest report with a temperature. `undefined` when there is none or no file. */
async function getReport(
  id: string,
  deadline: Deadline,
): Promise<StationReport | 'unreadable' | undefined> {
  try {
    const { loadedAt, refreshFailed, value } = await reports.get(id, deadline);
    return value && refreshFailed ? { ...value, fallbackReadAt: loadedAt } : value;
  } catch (error) {
    if (hasReason(error, 'upstream_changed')) return 'unreadable';
    throw error;
  }
}

const FARTHEST_KM = 60;
const MOST_STATIONS_TRIED = 3;
/** Many stations send no weather, wind or clouds. One that does is used when it is at most this much farther away. */
const MOST_KM_FARTHER = 10;

/**
 * The report of the nearest station that has sent a temperature in the last 2 hours, or of one up to 10 km farther away
 * when only that one says what the weather is. Tries at most 3 stations within 60 km, for a named place those in its
 * valley first.
 * @returns `missing` with the reason, as a sentence for the caller, when there is none or DWD could not be read
 */
export async function findCurrentReport(
  place: ChoicePlace,
  deadline: Deadline,
): Promise<CurrentReport | { readonly missing: string }> {
  const silent: string[] = [];
  const unreadable: string[] = [];
  let nearest: CurrentReport | undefined;
  try {
    const [points, reporting] = await Promise.all([
      getForecastPoints(deadline),
      getReportPointIds(deadline),
    ]);
    let candidates = points.filter(({ id }) => reporting.has(id));
    for (let tried = 0; tried < MOST_STATIONS_TRIED; tried++) {
      const choice = chooseStation(place, candidates, REPORT_POINT_RULES);
      const farthestKm = nearest
        ? Math.min(FARTHEST_KM, nearest.distanceKm + MOST_KM_FARTHER)
        : FARTHEST_KM;
      if (!choice || choice.distanceKm > farthestKm) break;
      const { distanceKm, station } = choice;
      const report = await getReport(station.id, deadline);
      if (report === 'unreadable') {
        unreadable.push(station.name);
      } else if (report && Date.now() - report.observedAt.getTime() < MOST_AGE_MS) {
        const found = { ...report, distanceKm, station };
        if (found.measured.conditions) return found;
        nearest ??= found;
      } else {
        silent.push(station.name);
      }
      candidates = candidates.filter((candidate) => candidate !== station);
    }
  } catch (error) {
    if (!isUpstreamFailure(error)) throw error;
    if (nearest) return nearest;
    return {
      missing: hasReason(error, 'upstream_timeout')
        ? "DWD's current reports did not arrive in time. Repeat the call to try again."
        : "DWD's current reports could not be read.",
    };
  }
  if (nearest) return nearest;
  const reasons = [
    ...(silent.length > 0
      ? [
          `The nearest stations with current reports have sent no temperature in the last 2 hours: ${silent.join('; ')}.`,
        ]
      : []),
    ...(unreadable.length > 0
      ? [`The current reports of these stations could not be read: ${unreadable.join('; ')}.`]
      : []),
  ];
  return {
    missing: reasons.join(' ') || `No station with current reports is within ${FARTHEST_KM} km.`,
  };
}
