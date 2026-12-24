/**
 * @fileoverview The part of each health forecast that is for a place: its pollen region and bioweather zone, by DWD's
 * maps, and the nearest town with a UV index or a stress forecast.
 * @module services/health/health-areas
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { containsPoint, equals, fetchRows } from '@/services/dwd/wfs.js';
import { type GeoPoint, parseDecimalPoint } from '@/services/places/geo-point.js';
import { matchPlace } from '@/services/places/match-place.js';
import { getPlaceIndex, type PlaceIndex } from '@/services/places/place-index.js';
import type { PointLocation } from '@/services/places/resolve-location.js';
import {
  type Candidate,
  chooseStation,
  forecastTownRules,
} from '@/services/stations/choose-station.js';
import { readElevation, readPosition } from '@/services/stations/site-values.js';
import { getSynopticStations } from '@/services/stations/synoptic-stations.js';
import {
  type BioweatherPeriod,
  getBioweather,
  getPollenForecast,
  getStressForecast,
  getUvForecast,
  type Issue,
  type PollenPlant,
  type StressHour,
  type TownForecast,
  type UvDay,
} from './health-files.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PollenAtPoint extends Issue {
  readonly plants: readonly PollenPlant[];
  /** Name of the region as the file gives it. */
  readonly region: string;
}

/** The forecast of the region a point lies in. `undefined` where DWD's map has none, as at sea. */
export async function findPollen(
  point: GeoPoint,
  deadline: Deadline,
): Promise<PollenAtPoint | undefined> {
  const [{ regions, ...issue }, area] = await Promise.all([
    getPollenForecast(deadline),
    findPollenArea(point, deadline),
  ]);
  if (area === undefined) return;
  const region = regions.get(Number(area));
  if (!region) throw upstreamChanged(`the pollen forecast has no region ${area}.`);
  return { ...issue, plants: region.plants, region: region.name };
}

/**
 * Letters of the bioweather zones by their name on the map. The map also numbers them, but DWD's two map servers give
 * the numbers 6 and 7 to each other's zone.
 */
const ZONE_LETTERS: ReadonlyMap<string, string> = new Map([
  ['Schles.-Holst., Hamburg, Bremen, nörd. Niedersach.', 'A'],
  ['Mecklenburg-Vorpommern', 'B'],
  ['Südwestliches Niedersachsen, Nordrhein-Westfalen', 'C'],
  ['Östliches und südliches Niedersachsen', 'D'],
  ['Berlin, Brandenburg, nördliches Sachsen-Anhalt', 'E'],
  ['Hessen, Rheinland-Pfalz, Saarland', 'F'],
  ['Südliches Sachsen-Anhalt, Thüringen, Sachsen', 'G'],
  ['Baden', 'H'],
  ['Württemberg, Franken ohne östliches Oberfranken', 'I'],
  ['Niederbayern, Oberpfalz, östliches Oberfranken', 'J'],
  ['Schwaben, Oberbayern', 'K'],
]);

export interface BioweatherAtPoint extends Issue {
  readonly periods: readonly BioweatherPeriod[];
  /** Name of the zone as the file gives it. */
  readonly zone: string;
}

/** The forecast of the zone a point lies in. `undefined` where DWD's map has none, as at sea. */
export async function findBioweather(
  point: GeoPoint,
  deadline: Deadline,
): Promise<BioweatherAtPoint | undefined> {
  const [{ zones, ...issue }, area] = await Promise.all([
    getBioweather(deadline),
    findBioweatherArea(point, deadline),
  ]);
  if (area === undefined) return;
  const zone = zones.get(ZONE_LETTERS.get(area) ?? '');
  if (!zone) throw upstreamChanged(`the bioweather forecast has no zone "${area}".`);
  return { ...issue, periods: zone.periods, zone: zone.name };
}

const findPollenArea = areaMap('dwd:Pollenfluggebiete', 'GF', 'pollen_areas');
const findBioweatherArea = areaMap('dwd:Biowettergebiete', 'GEN', 'bioweather_areas');

/**
 * Gives the number (`GF`) or name (`GEN`) of the area at a point. Coordinates count to five decimals, which is about a
 * metre.
 */
function areaMap(
  layer: `dwd:${string}`,
  column: 'GEN' | 'GF',
  source: 'bioweather_areas' | 'pollen_areas',
) {
  const areas = new SharedLoad<string | undefined>({
    freshUntil: freshFor(7 * DAY_MS),
    keepOldForMs: 30 * DAY_MS,
    load: (key, deadline) => {
      const [latitude, longitude] = key.split(' ') as [string, string];
      return fetchRows(
        {
          columns: [column],
          filter: containsPoint('THE_GEOM', Number(latitude), Number(longitude)),
          layer,
          source,
        },
        // More than one only on a boundary, where the order of the rows is not fixed.
        (rows) => Array.from(rows, (row) => row[column]).sort()[0],
        deadline,
      );
    },
    maxEntries: 1000,
    refresh: 'wait',
    source,
  });
  return async ({ latitude, longitude }: GeoPoint, deadline: Deadline) =>
    (await areas.get(`${latitude.toFixed(5)} ${longitude.toFixed(5)}`, deadline)).value;
}

export interface NearestTown<Row> extends Issue {
  /** Not rounded. */
  readonly distanceKm: number;
  /** Another town is nearer, but too far above the place to stand for it. */
  readonly isNearerTooHigh: boolean;
  /**
   * How much the height of the town differs from that of the place. Coordinates count as the lowest ground of their
   * municipality here, but not in the choice of the town, since they can lie on a summit.
   */
  readonly metresApart?: number;
  readonly rows: readonly Row[];
  readonly town: Candidate;
}

export const findUv = (location: PointLocation, deadline: Deadline): Promise<NearestTown<UvDay>> =>
  findTown(getUvForecast(deadline), location, deadline);

export const findStress = (
  location: PointLocation,
  deadline: Deadline,
): Promise<NearestTown<StressHour>> => findTown(getStressForecast(deadline), location, deadline);

async function findTown<Row>(
  forecast: Promise<TownForecast<Row>>,
  location: PointLocation,
  deadline: Deadline,
): Promise<NearestTown<Row>> {
  const [{ towns, ...issue }, { value: listed }, index] = await Promise.all([
    forecast,
    listedTowns.get('', deadline),
    getPlaceIndex(),
  ]);
  const candidates = [...towns.keys()].flatMap((id) => {
    const town = listed.get(LISTED_AS.get(id) ?? id) ?? findInIndex(index, id);
    return town ? [{ ...town, id }] : [];
  });
  const choice = chooseStation(location, candidates, forecastTownRules('town'));
  const rows = choice && towns.get(choice.station.id);
  if (!rows) throw upstreamChanged('the forecast names no town whose position is known.');

  const { alternatives, distanceKm, station: town } = choice;
  const [other] = alternatives;
  const height = await findHeight(location, index, deadline);
  return {
    ...issue,
    distanceKm,
    isNearerTooHigh: other !== undefined && other.distanceKm < distanceKm,
    rows,
    town,
    ...(height !== undefined && { metresApart: Math.abs(town.elevationM - height) }),
  };
}

type Town = Omit<Candidate, 'id'>;

/** Position and height of the German towns with a UV index, by name. */
const listedTowns = new SharedLoad<ReadonlyMap<string, Town>>({
  freshUntil: freshFor(30 * DAY_MS),
  keepOldForMs: 60 * DAY_MS,
  load: (_key, deadline) =>
    fetchRows(
      {
        columns: ['ALIASNAME', 'STATIONSHOEHE', 'GEOGR_BREITE', 'GEOGR_LAENGE'],
        // The list is worldwide.
        filter: equals('ALPHA3_COD', 'DEU'),
        layer: 'dwd:Uv_Stationen',
        source: 'uv_towns',
      },
      (rows) => new Map(Array.from(rows, (row) => [row.ALIASNAME, toTown(row)])),
      deadline,
    ),
  maxEntries: 1,
  refresh: 'wait',
  source: 'uv_towns',
});

const toTown = (
  row: Record<'ALIASNAME' | 'GEOGR_BREITE' | 'GEOGR_LAENGE' | 'STATIONSHOEHE', string>,
): Town => ({
  elevationM: readElevation(row.STATIONSHOEHE, row.ALIASNAME),
  name: row.ALIASNAME,
  point: readPosition(parseDecimalPoint(row.GEOGR_BREITE, row.GEOGR_LAENGE), row.ALIASNAME),
});

/** The stress forecast shortens two names of the list. */
const LISTED_AS: ReadonlyMap<string, string> = new Map([
  ['Frankfurt', 'Frankfurt/Main'],
  ['List', 'List auf Sylt'],
]);

/** Five towns of the stress forecast have no UV index and are in no list. Each is the largest town of its name. */
function findInIndex(index: PlaceIndex, name: string): Town | undefined {
  const match = matchPlace(index, name);
  const [largest] = match.found === 'several' ? match.candidates : [];
  const place = match.found === 'place' ? match.place : largest;
  if (!place?.centre || place.lowestGroundM === undefined) return;
  return { elevationM: place.lowestGroundM, name: place.name, point: place.centre };
}

/**
 * The height of a village's climate station or of a weather station such as a summit, else the lowest ground of the
 * municipality, also for coordinates in it.
 */
async function findHeight(
  { cells: [cell], lowestGroundM, point, resolved }: PointLocation,
  index: PlaceIndex,
  deadline: Deadline,
): Promise<number | undefined> {
  if (lowestGroundM !== undefined) return lowestGroundM;
  if (resolved.kind !== 'station') return cell && index.placesByCell.get(cell.id)?.lowestGroundM;
  const stations = await getSynopticStations(deadline);
  const { latitude, longitude } = point;
  return stations.find(
    (station) => station.point.latitude === latitude && station.point.longitude === longitude,
  )?.elevationM;
}
