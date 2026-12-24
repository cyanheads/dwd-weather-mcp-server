/**
 * @fileoverview DWD's forecast points: the worldwide MOSMIX catalogue, and which of its points also send current
 * reports.
 * @module services/stations/forecast-points
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwd, fetchDwdDirectory } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import {
  distanceKm,
  type GeoPoint,
  parseDegreesMinutesPoint,
} from '@/services/places/geo-point.js';
import { ifReadable } from './if-readable.js';
import { DAILY_LIST } from './index-lifetimes.js';
import { readElevation, readPosition } from './site-values.js';
import { forecastPointId, stationCode } from './station-ids.js';
import { getSynopticStations, type SynopticStation } from './synoptic-stations.js';

export interface ForecastPoint {
  /** Height the forecast is made for, in metres. */
  readonly elevationM: number;
  /** `mosmix:` id. */
  readonly id: string;
  /** As DWD writes it: in full from the synoptic list, else in capitals without umlauts, cut at 20 characters. */
  readonly name: string;
  readonly point: GeoPoint;
}

const HEADER = 'ID    ICAO NAME                 LAT    LON     ELEV';

/** The columns have fixed places, and short ids stand at the right end of theirs. */
function parseCatalogue(text: string): ForecastPoint[] {
  const [header, , ...lines] = text.split('\n');
  if (header?.trimEnd() !== HEADER) throw upstreamChanged('the columns of the catalogue differ.');
  if (lines.pop() !== '') throw upstreamChanged('the catalogue is cut off.');
  return lines.map((line) => {
    const id = forecastPointId(line.slice(0, 5).trim());
    const point = parseDegreesMinutesPoint(line.slice(31, 38), line.slice(38, 46));
    return {
      elevationM: readElevation(line.slice(46).trim(), id),
      id,
      name: line.slice(11, 31).trim(),
      point: readPosition(point, id),
    };
  });
}

const catalogue = new SharedLoad<readonly ForecastPoint[]>({
  ...DAILY_LIST,
  load: (_key, deadline) =>
    fetchDwd(
      {
        limit: 'text_file',
        parse: (body) => parseCatalogue(body.latin1()),
        path: '/DE/leistungen/met_verfahren_mosmix/mosmix_stationskatalog.cfg',
        query: { view: 'nasPublication' },
        source: 'forecast_points',
      },
      deadline,
    ),
  maxEntries: 1,
  source: 'forecast_points',
});

/** The catalogue gives whole minutes, and a pair farther apart than that stands at two sites. */
const SAME_SITE_KM = 2.5;

/**
 * Takes name and position from the synoptic list, which has decimal degrees, where both lists mean the same site.
 * Elsewhere the catalogue's stand, since the forecast is made for them.
 */
function refine(
  points: readonly ForecastPoint[],
  stations: readonly SynopticStation[],
): readonly ForecastPoint[] {
  const byId = new Map(stations.map((station) => [station.forecastId, station]));
  return points.map((listed) => {
    const station = byId.get(listed.id);
    return station && distanceKm(listed.point, station.point) <= SAME_SITE_KM
      ? { ...listed, name: station.name, point: station.point }
      : listed;
  });
}

/** Every point of the catalogue, about 5,650, most of them outside Germany. */
export async function getForecastPoints(deadline: Deadline): Promise<readonly ForecastPoint[]> {
  const [{ value: points }, stations] = await Promise.all([
    catalogue.get('all', deadline),
    ifReadable(getSynopticStations(deadline)),
  ]);
  return stations ? refine(points, stations) : points;
}

/** A code of four characters is filled up with `_`. */
const REPORT_FILE = /^([A-Z0-9]{4,5})_?-BEOB\.csv$/;

const reportPoints = new SharedLoad<ReadonlySet<string>>({
  ...DAILY_LIST,
  load: async (_key, deadline) => {
    const names = await fetchDwdDirectory(
      { path: '/weather/weather_reports/poi/', source: 'report_points' },
      deadline,
    );
    const ids = names.flatMap((name) => {
      const code = REPORT_FILE.exec(name)?.[1];
      return code ? [forecastPointId(code)] : [];
    });
    if (ids.length === 0) throw upstreamChanged('the folder of current reports lists none.');
    return new Set(ids);
  },
  maxEntries: 1,
  source: 'report_points',
});

/** The `mosmix:` ids of the points with a file of current reports, about 970. */
export async function getReportPointIds(deadline: Deadline): Promise<ReadonlySet<string>> {
  const { value } = await reportPoints.get('all', deadline);
  return value;
}

/** Path of a point's current reports on `opendata.dwd.de`. */
export function reportFilePath(forecastId: string): string {
  return `/weather/weather_reports/poi/${stationCode(forecastId).padEnd(5, '_')}-BEOB.csv`;
}
