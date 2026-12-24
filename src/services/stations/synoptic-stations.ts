/**
 * @fileoverview DWD's list of synoptic stations: it pairs climate stations with forecast points, and its names make
 * mountains and other sites that are no municipality known as places.
 * @module services/stations/synoptic-stations
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwd } from '@/services/dwd/dwd-client.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import { type GeoPoint, parseDecimalPoint } from '@/services/places/geo-point.js';
import { DAILY_LIST } from './index-lifetimes.js';
import { readElevation, readPosition } from './site-values.js';
import { climateStationId, forecastPointId } from './station-ids.js';

export interface SynopticStation {
  /** `cdc:` id of the climate station. Absent when the list gives none. */
  readonly climateId?: string;
  readonly elevationM: number;
  /** `mosmix:` id of the forecast and report point. */
  readonly forecastId: string;
  /** As DWD writes it. */
  readonly name: string;
  readonly point: GeoPoint;
}

const COLUMNS = [
  '#ID',
  'Kennung',
  'Stationsname',
  'Geog_Breite',
  'Geog_Laenge',
  'Stationshoehe',
] as const;

/** A station with two sets of instruments has two rows, which agree in every column read here. */
function parseSynopticStations(text: string): SynopticStation[] {
  const stations = new Map<string, SynopticStation>();
  for (const row of readDelimited(text, ';', COLUMNS)) {
    const forecastId = forecastPointId(row.Kennung);
    stations.set(forecastId, {
      elevationM: readElevation(row.Stationshoehe, forecastId),
      forecastId,
      name: row.Stationsname,
      point: readPosition(parseDecimalPoint(row.Geog_Breite, row.Geog_Laenge), forecastId),
      ...(row['#ID'] !== '' && { climateId: climateStationId(row['#ID']) }),
    });
  }
  return [...stations.values()];
}

const synopticStations = new SharedLoad<readonly SynopticStation[]>({
  ...DAILY_LIST,
  load: (_key, deadline) =>
    fetchDwd(
      {
        limit: 'text_file',
        parse: (body) => parseSynopticStations(body.utf8()),
        path: '/weather/weather_reports/stationlist_synoptic_germany.csv',
        source: 'synoptic_stations',
      },
      deadline,
    ),
  maxEntries: 1,
  source: 'synoptic_stations',
});

/** Every station of `stationlist_synoptic_germany.csv`, read once a day. */
export async function getSynopticStations(deadline: Deadline): Promise<readonly SynopticStation[]> {
  const { value } = await synopticStations.get('all', deadline);
  return value;
}
