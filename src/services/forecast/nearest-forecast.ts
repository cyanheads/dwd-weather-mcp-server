/**
 * @fileoverview Which forecast point stands for a place, and its forecast. The catalogue gives positions in whole
 * minutes, up to a kilometre off, so a point is measured again with the position in its own file.
 * @module services/forecast/nearest-forecast
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import {
  type ChoicePlace,
  chooseStation,
  FORECAST_POINT_RULES,
  keepRequested,
  type StationChoice,
} from '@/services/stations/choose-station.js';
import { type ForecastPoint, getForecastPoints } from '@/services/stations/forecast-points.js';
import { getPointForecast, type PointForecast } from './mosmix.js';

export interface ChosenForecast {
  /** Position, height and distance of the chosen point are those of its file. */
  readonly choice: StationChoice<ForecastPoint>;
  readonly forecast: PointForecast;
}

/** Beyond this distance a forecast says nothing about a place. */
export const FARTHEST_KM = 50;
const MOST_POINTS_TRIED = 3;

/**
 * The forecast of the nearest point that has one, for a named place of the nearest one that is not far above it.
 * @returns `undefined` when none of the 3 nearest points within 50 km has a file
 */
export async function findNearestForecast(
  place: ChoicePlace,
  deadline: Deadline,
): Promise<ChosenForecast | undefined> {
  let candidates = await getForecastPoints(deadline);
  const forecasts = new Map<string, PointForecast>();
  const withoutFile: string[] = [];

  while (forecasts.size + withoutFile.length < MOST_POINTS_TRIED) {
    const choice = chooseStation(place, candidates, FORECAST_POINT_RULES);
    if (!choice || forecasts.has(choice.station.id) || choice.distanceKm > FARTHEST_KM) break;
    const { station } = choice;
    const forecast = await getPointForecast(station.id, deadline);
    if (forecast) forecasts.set(station.id, forecast);
    else withoutFile.push(station.name);
    candidates = candidates.flatMap((candidate) => {
      if (candidate !== station) return [candidate];
      return forecast ? [atFilePosition(station, forecast)] : [];
    });
  }

  const choice =
    chooseWithFile(place, candidates, forecasts) ??
    chooseWithFile(
      place,
      candidates.filter(({ id }) => forecasts.has(id)),
      forecasts,
    );
  if (!choice || withoutFile.length === 0) return choice;
  const because = `${choice.choice.because} DWD has no forecast file for ${withoutFile.join(' and ')}.`;
  return { ...choice, choice: { ...choice.choice, because } };
}

/** The choice among `candidates`, if its forecast has been read. */
function chooseWithFile(
  place: ChoicePlace,
  candidates: Iterable<ForecastPoint>,
  forecasts: ReadonlyMap<string, PointForecast>,
): ChosenForecast | undefined {
  const choice = chooseStation(place, candidates, FORECAST_POINT_RULES);
  const forecast = choice && forecasts.get(choice.station.id);
  return forecast && { choice, forecast };
}

/**
 * The forecast of the point a caller named.
 * @param place where the caller asked for, if anywhere else than the point itself
 * @returns `undefined` when DWD has no file for the point
 */
export async function getRequestedForecast(
  point: ForecastPoint,
  place: ChoicePlace | undefined,
  deadline: Deadline,
): Promise<ChosenForecast | undefined> {
  const [points, forecast] = await Promise.all([
    getForecastPoints(deadline),
    getPointForecast(point.id, deadline),
  ]);
  if (!forecast) return;
  const station = atFilePosition(point, forecast);
  return { choice: keepRequested(station, place, points, FORECAST_POINT_RULES), forecast };
}

const atFilePosition = (station: ForecastPoint, forecast: PointForecast): ForecastPoint => ({
  ...station,
  elevationM: forecast.elevationM,
  point: forecast.point,
});
