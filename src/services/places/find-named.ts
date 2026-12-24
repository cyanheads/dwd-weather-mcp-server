/**
 * @fileoverview From the text a caller sent as a place to the one thing it names: a place, a weather station or
 * Germany. Everything else is an error that says what to send instead.
 * @module services/places/find-named
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Deadline } from '@/services/dwd/deadline.js';
import { type PlaceCandidate, placeAmbiguous, placeNotFound } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import {
  getSynopticStations,
  type SynopticStation,
} from '@/services/stations/synoptic-stations.js';
import { findCells } from './cell-map.js';
import { distanceKm, type GeoPoint } from './geo-point.js';
import {
  type FoundPlace,
  findMisfit,
  findStations,
  findTownsIn,
  type Misfit,
  matchPlace,
  matchStations,
  nameToSend,
  suggestNames,
} from './match-place.js';
import { placeKey } from './normalize-name.js';
import { isPostcode } from './place-aliases.js';
import {
  getPlaceIndex,
  type MergedMunicipality,
  type Place,
  type PlaceIndex,
} from './place-index.js';
import { isGermany } from './regions.js';

/** A weather station whose name finds only towns far from it, such as the summit `Fichtelberg` in Saxony. */
export interface DistantStation {
  /** The name that does find it: `Fichtelberg, Sachsen`. */
  readonly nameToSend: string;
  readonly station: SynopticStation;
}

export interface NamedPlace {
  /** `unread` when there may be one that could not be looked up at DWD. */
  readonly distant?: DistantStation | 'unread';
  readonly found: FoundPlace;
  readonly index: PlaceIndex;
  readonly kind: 'place';
  /** Where the municipality that `found.place` took in had its centre. */
  readonly oldCentre?: GeoPoint;
}

export type Named =
  | { readonly index: PlaceIndex; readonly kind: 'germany' }
  | { readonly kind: 'station'; readonly station: SynopticStation }
  | NamedPlace;

/** @throws McpError `place_ambiguous`, `place_not_found` */
export async function findNamed(text: string, deadline: Deadline): Promise<Named> {
  if (isPostcode(text)) {
    throw placeNotFound(`"${text}" is a postcode, and DWD publishes no list of those.`);
  }
  const index = await getPlaceIndex();
  if (isGermany(text)) return { index, kind: 'germany' };

  const match = matchPlace(index, text);
  switch (match.found) {
    case 'place': {
      const { others, place, unqualifiedName: name } = match;
      const places = [place, ...others];
      const distant = await findDistantStation({ index, name, places }, deadline);
      return { found: match, index, kind: 'place', ...(distant && { distant }) };
    }
    case 'several': {
      const { candidates, unqualifiedName: name } = match;
      const distant = await findDistantStation({ index, name, places: candidates }, deadline);
      throw placeAmbiguous(text, [
        ...toCandidates(index, candidates),
        ...(distant && distant !== 'unread'
          ? [{ name: distant.nameToSend, ...distant.station.point }]
          : []),
      ]);
    }
    case 'merged':
      return findSuccessor(index, match.municipality, deadline);
    case 'nothing': {
      const stations = await getSynopticStations(deadline);
      const station = await findStation(text, index, stations, match.misfit, deadline);
      return { kind: 'station', station };
    }
    default:
      return match satisfies never;
  }
}

export const toCandidates = (index: PlaceIndex, places: readonly Place[]): PlaceCandidate[] =>
  places.map((place) => ({ name: nameToSend(index, place), ...place.centre }));

/**
 * The names, by `placeKey`, that a weather station shares with towns that are all far from it. Only these need DWD's list
 * of stations to answer for a town. `scripts/update-places.ts` says when they change.
 */
export const NAMES_OF_DISTANT_STATIONS: ReadonlySet<string> = new Set([
  'fichtelberg',
  'lindenberg',
  'stoetten',
]);

/** Kilometres from the centre up to which a station is the town's own. Frankfurt's airport is 15 km out. */
export const OWN_STATION_KM = 20;

/** The station called `name` when it is far from all `places` of that name. */
async function findDistantStation(
  {
    index,
    name,
    places,
  }: {
    readonly index: PlaceIndex;
    readonly name: string | undefined;
    readonly places: readonly Place[];
  },
  deadline: Deadline,
): Promise<DistantStation | 'unread' | undefined> {
  if (name === undefined || !NAMES_OF_DISTANT_STATIONS.has(placeKey(name))) return;
  // The station only adds a remark, so the answer for the town stands when DWD fails.
  const stations = await ifReadable(getSynopticStations(deadline));
  if (!stations) return 'unread';
  const [station] = findStations(stations, name);
  const centres = places.flatMap(({ centre }) => centre ?? []);
  if (!station || centres.length === 0) return;
  if (centres.some((centre) => distanceKm(centre, station.point) <= OWN_STATION_KM)) return;

  const cells = await ifReadable(findCells('municipalities', station.point, deadline));
  if (!cells) return 'unread';
  const [cell] = cells;
  const surroundings = cell && index.placesByCell.get(cell.id);
  const qualified = [surroundings?.state?.name, surroundings?.district]
    .filter((area) => area !== undefined)
    .map((area) => `${station.name}, ${area}`)
    .find((text) => matchPlace(index, text).found === 'nothing');
  return qualified === undefined ? undefined : { nameToSend: qualified, station };
}

/** The municipality that lies today where the one named had its centre. */
async function findSuccessor(
  index: PlaceIndex,
  { centre, name }: MergedMunicipality,
  deadline: Deadline,
): Promise<NamedPlace> {
  const [cell] = await findCells('municipalities', centre, deadline);
  const place = cell && index.placesByCell.get(cell.id);
  if (!place) throw placeNotFound(`"${name}" is no municipality any more.`);
  return {
    found: { by: 'name', found: 'place', others: [], place: place.city ?? place },
    index,
    kind: 'place',
    oldCentre: centre,
  };
}

async function findStation(
  text: string,
  index: PlaceIndex,
  stations: readonly SynopticStation[],
  misfit: Misfit | undefined,
  deadline: Deadline,
): Promise<SynopticStation> {
  const match = matchStations(stations, text);
  const [station] = match?.stations ?? [];
  if (!match || !station) throw notFound(text, index, stations, misfit);

  if (match.stations.some(({ point }) => distanceKm(point, station.point) > 1)) {
    const candidates = match.stations.map(({ name, point }) => ({ name, ...point }));
    throw placeAmbiguous(text, candidates);
  }
  const qualifiers = match.qualifiers.filter((qualifier) => !isGermany(qualifier));
  if (qualifiers.length === 0) return station;

  const [cell] = await findCells('municipalities', station.point, deadline);
  const surroundings = cell && index.placesByCell.get(cell.id);
  const part = surroundings ? findMisfit(surroundings, qualifiers) : qualifiers[0];
  if (part) throw notFound(text, index, stations, misfit ?? { name: station.name, part });
  return station;
}

function notFound(
  text: string,
  index: PlaceIndex,
  stations: readonly SynopticStation[],
  misfit: Misfit | undefined,
): McpError {
  const problem = misfit
    ? `No place called "${misfit.name}" is in "${misfit.part}".`
    : `No place in Germany is called "${text}".`;
  const longer = suggestNames(index, stations, misfit?.name ?? text);
  if (longer.length > 0) {
    return placeNotFound(`${problem} Names that contain it: ${longer.join('; ')}.`, {
      suggestions: longer,
    });
  }
  const towns = findTownsIn(index, text);
  return towns.length > 0
    ? placeNotFound(`${problem} Towns named in it: ${towns.join('; ')}.`, { suggestions: towns })
    : placeNotFound(problem);
}
