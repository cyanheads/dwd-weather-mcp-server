/**
 * @fileoverview The station behind an id that a caller sent, in either of DWD's two numbering systems.
 * @module services/stations/find-station
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { stationIdAmbiguous, stationNotFound } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { type ForecastPoint, getForecastPoints } from './forecast-points.js';
import {
  climateStationId,
  forecastPointId,
  isClimateNumber,
  type ParsedStationId,
  parseStationId,
} from './station-ids.js';
import { type ClimateStation, getClimateStations } from './station-index.js';
import { getSynopticStations, type SynopticStation } from './synoptic-stations.js';

function parse(stationId: string): ParsedStationId {
  const parsed = parseStationId(stationId);
  if (!parsed) throw stationNotFound(stationId);
  return parsed;
}

/**
 * The climate station an id means. The id of a forecast point is read as the climate station DWD pairs it with.
 * @throws McpError `station_not_found`, `station_id_ambiguous`
 */
export async function findClimateStation(
  stationId: string,
  deadline: Deadline,
): Promise<ClimateStation> {
  const { code, system } = parse(stationId);
  const forecastId = forecastPointId(code);
  const [stations, points] = await Promise.all([
    getClimateStations(deadline),
    system === undefined ? getForecastPoints(deadline) : [],
  ]);
  const station =
    system !== 'mosmix' && isClimateNumber(code) ? stations.get(climateStationId(code)) : undefined;
  if (station && !points.some(({ id }) => id === forecastId)) return station;
  if (system === 'cdc') throw stationNotFound(stationId);

  const pairs = await getSynopticStations(deadline);
  const pairedId = pairs.find((pair) => pair.forecastId === forecastId)?.climateId;
  if (station && station.id !== pairedId) throw stationIdAmbiguous(stationId);
  const paired = pairedId === undefined ? undefined : stations.get(pairedId);
  if (!paired) {
    throw stationNotFound(
      stationId,
      `No climate station "${stationId}" was found, and DWD pairs no forecast point of this id with one.`,
    );
  }
  return paired;
}

/**
 * Resolve in order because even a forecast point may name a station already in the list.
 * Once full, leave the rest untouched, including ids that would require another DWD list.
 */
export async function findClimateStations(
  ids: readonly string[],
  maximum: number,
  deadline: Deadline,
) {
  const stations = new Map<string, ClimateStation>();
  const checked = new Set<string>();
  for (const [index, id] of ids.entries()) {
    if (checked.has(id)) continue;
    checked.add(id);
    const station = await findClimateStation(id, deadline);
    stations.set(station.id, station);
    if (stations.size === maximum) {
      return { stations: [...stations.values()], unchecked: ids.slice(index + 1) };
    }
  }
  return { stations: [...stations.values()], unchecked: [] };
}

export type ForecastPlace =
  | {
      /** False when DWD's list of pairs could not be read, so the station may have a point of its own. */
      readonly arePairsKnown: boolean;
      readonly kind: 'climate_station';
      readonly station: ClimateStation;
    }
  | {
      readonly kind: 'forecast_point';
      readonly point: ForecastPoint;
      /** The climate station that the id named, when it was not the point's own id. */
      readonly station?: ClimateStation;
    };

/**
 * The forecast point an id means, or the climate station itself when no forecast point is known to go with it. The
 * forecast is then that of the point nearest to the station.
 * @throws McpError `station_not_found`, `station_id_ambiguous`
 */
export async function findForecastPlace(
  stationId: string,
  deadline: Deadline,
): Promise<ForecastPlace> {
  const { code, system } = parse(stationId);
  const [points, stations] = await Promise.all([
    getForecastPoints(deadline),
    system !== 'mosmix' && isClimateNumber(code) ? getClimateStations(deadline) : undefined,
  ]);
  const listed =
    system === 'cdc' ? undefined : points.find(({ id }) => id === forecastPointId(code));
  const station = stations?.get(climateStationId(code));
  if (!station) {
    if (!listed) throw stationNotFound(stationId);
    return { kind: 'forecast_point', point: listed };
  }
  const pairs = listed
    ? await getSynopticStations(deadline)
    : await ifReadable(getSynopticStations(deadline));
  const point = pairedPoint(station.id, pairs ?? [], points);
  if (listed && listed.id !== point?.id) throw stationIdAmbiguous(stationId);
  if (!point) {
    return { arePairsKnown: pairs !== undefined, kind: 'climate_station', station };
  }
  return { kind: 'forecast_point', point, ...(!listed && { station }) };
}

/** The forecast point DWD pairs with a climate station. Some pairs name a point that has no forecast. */
export function pairedPoint(
  climateId: string,
  pairs: readonly SynopticStation[],
  points: readonly ForecastPoint[],
): ForecastPoint | undefined {
  const forecastIds = new Set(
    pairs.filter((pair) => pair.climateId === climateId).map((pair) => pair.forecastId),
  );
  return points.find(({ id }) => forecastIds.has(id));
}
