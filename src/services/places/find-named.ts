/**
 * @fileoverview From the text a caller sent as a place to the one thing it names: a place, a weather station or
 * Germany. Everything else is an error that says what to send instead.
 * @module services/places/find-named
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Deadline } from '@/services/dwd/deadline.js';
import { type PlaceCandidate, placeAmbiguous, placeNotFound } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { type ClimateStation, getClimateStations } from '@/services/stations/station-index.js';
import {
  getSynopticStations,
  type SynopticStation,
} from '@/services/stations/synoptic-stations.js';
import { findCells } from './cell-map.js';
import { distanceKm, type GeoPoint } from './geo-point.js';
import { findLocalPlaces, NAMES_SHARED_WITH_VILLAGES, readLocalText } from './local-names.js';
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
import { findState, isGermany } from './regions.js';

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
  /** Villages and quarters far away with the name of a small municipality. `unread` as in {@link distant}. */
  readonly namesakes?: readonly PlaceCandidate[] | 'unread';
  /** Where the municipality that `found.place` took in had its centre. */
  readonly oldCentre?: GeoPoint;
}

/** What only the name of a station makes known as a place. */
export type NamedSite =
  | { readonly kind: 'station'; readonly station: SynopticStation }
  /** A village or quarter. The station can be one of several there, and closed. */
  | { readonly kind: 'village'; readonly station: ClimateStation };

export type Named =
  { readonly index: PlaceIndex; readonly kind: 'germany' } | NamedPlace | NamedSite;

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
      const [distant, namesakes] = await Promise.all([
        findDistantStation({ index, name, places }, deadline),
        findNamesakes(index, name, deadline),
      ]);
      return {
        found: match,
        index,
        kind: 'place',
        ...(distant && { distant }),
        ...(namesakes && { namesakes }),
      };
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
    case 'nothing':
      return findSite(text, index, match.misfit, deadline);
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

/** What a text names that no list of places has: a weather station, else a village known by a climate station. */
async function findSite(
  text: string,
  index: PlaceIndex,
  misfit: Misfit | undefined,
  deadline: Deadline,
): Promise<NamedSite> {
  const stations = await getSynopticStations(deadline);
  const found = await findStation(text, index, stations, deadline);
  if (found.station) return { kind: 'station', station: found.station };

  const climateStations = await ifReadable(getClimateStations(deadline));
  const village = climateStations && (await findVillage(text, index, climateStations, deadline));
  if (village) return { kind: 'village', station: village };
  throw notFound(text, index, {
    isListUnread: !climateStations,
    misfit: misfit ?? found.misfit,
    stations,
  });
}

async function findStation(
  text: string,
  index: PlaceIndex,
  stations: readonly SynopticStation[],
  deadline: Deadline,
): Promise<{ readonly misfit?: Misfit; readonly station?: SynopticStation }> {
  const match = matchStations(stations, text);
  const [station] = match?.stations ?? [];
  if (!match || !station) return {};

  if (match.stations.some(({ point }) => distanceKm(point, station.point) > 1)) {
    const candidates = match.stations.map(({ name, point }) => ({ name, ...point }));
    throw placeAmbiguous(text, candidates);
  }
  const areas = match.qualifiers.filter((qualifier) => !isGermany(qualifier));
  const part = await findWrongArea(index, station.point, areas, deadline);
  return part === undefined ? { station } : { misfit: { name: station.name, part } };
}

/** The first of `areas` that the municipality at `point` neither is nor lies in. Asks the map only when there are any. */
async function findWrongArea(
  index: PlaceIndex,
  point: GeoPoint,
  areas: readonly string[],
  deadline: Deadline,
): Promise<string | undefined> {
  if (areas.length === 0) return;
  const [cell] = await findCells('municipalities', point, deadline);
  const surroundings = cell && index.placesByCell.get(cell.id);
  if (!surroundings) return areas[0];
  const isItself = (area: string): boolean =>
    (index.names.get(placeKey(area)) ?? []).some(
      ({ place }) => place === surroundings || place === surroundings.city,
    );
  return areas.find((area) => findMisfit(surroundings, [area]) !== undefined && !isItself(area));
}

type ClimateStations = Awaited<ReturnType<typeof getClimateStations>>;

/** The villages and quarters called `name`, without the place that DWD's own lists have under it. */
function findVillages(
  index: PlaceIndex,
  stations: ClimateStations,
  name: string,
): readonly ClimateStation[] {
  const listed = index.names.get(placeKey(name)) ?? [];
  const centres = listed.flatMap(({ place }) => place.centre ?? []);
  return findLocalPlaces(stations, name).filter(({ point }) =>
    centres.every((centre) => distanceKm(centre, point) > OWN_STATION_KM),
  );
}

/** @throws McpError `place_ambiguous` */
async function findVillage(
  text: string,
  index: PlaceIndex,
  stations: ClimateStations,
  deadline: Deadline,
): Promise<ClimateStation | undefined> {
  for (const { name, qualifiers } of readLocalText(text)) {
    const areas = qualifiers.filter((qualifier) => !isGermany(qualifier));
    // `Schweiz` and `HafenCity` are no area DWD has, so there is nothing to ask the map.
    if (!areas.every((area) => index.names.has(placeKey(area)) || findState(area))) continue;
    const villages = findVillages(index, stations, name);
    const isFitting = await Promise.all(
      villages.map((village) => liesIn(index, village, areas, deadline)),
    );
    const [village, ...others] = villages.filter((_, at) => isFitting[at]);
    if (village && others.length === 0) return village;
    if (village) {
      const candidates = await toVillageCandidates(
        { index, name, stations, villages: [village, ...others] },
        deadline,
      );
      throw placeAmbiguous(text, candidates);
    }
  }
  return;
}

/** Whether a station stands in all of `areas`. Its name may say so itself: `Rostock-Warnemünde`. */
async function liesIn(
  index: PlaceIndex,
  { name, point }: ClimateStation,
  areas: readonly string[],
  deadline: Deadline,
): Promise<boolean> {
  const words = ` ${placeKey(name)} `;
  const open = areas.filter((area) => !words.includes(` ${placeKey(area)} `));
  return (await findWrongArea(index, point, open, deadline)) === undefined;
}

/** Each with a name that, sent back, finds it: the one of its station, else `name` with its municipality. */
function toVillageCandidates(
  {
    index,
    name,
    stations,
    villages,
  }: {
    readonly index: PlaceIndex;
    readonly name: string;
    readonly stations: ClimateStations;
    readonly villages: readonly ClimateStation[];
  },
  deadline: Deadline,
): Promise<PlaceCandidate[]> {
  const nameOf = async (village: ClimateStation): Promise<string> => {
    const isOpen = matchPlace(index, village.name).found !== 'nothing';
    const [found, ...others] = isOpen ? [] : findVillages(index, stations, village.name);
    if (found === village && others.length === 0) return village.name;
    const cells = await ifReadable(findCells('municipalities', village.point, deadline));
    const place = cells?.[0] && index.placesByCell.get(cells[0].id);
    return place ? `${name}, ${(place.city ?? place).name}` : village.name;
  };
  return Promise.all(
    villages.map(async (village) => ({ name: await nameOf(village), ...village.point })),
  );
}

/** Villages with the name of a small municipality that is far from them. */
async function findNamesakes(
  index: PlaceIndex,
  name: string | undefined,
  deadline: Deadline,
): Promise<NamedPlace['namesakes']> {
  if (name === undefined || !NAMES_SHARED_WITH_VILLAGES.has(placeKey(name))) return;
  // As for a distant station, the answer for the municipality stands when DWD fails.
  const stations = await ifReadable(getClimateStations(deadline));
  if (!stations) return 'unread';
  const villages = findVillages(index, stations, name);
  if (villages.length === 0) return;
  return toVillageCandidates({ index, name, stations, villages }, deadline);
}

function notFound(
  text: string,
  index: PlaceIndex,
  {
    isListUnread,
    misfit,
    stations,
  }: {
    readonly isListUnread: boolean;
    readonly misfit: Misfit | undefined;
    readonly stations: readonly SynopticStation[];
  },
): McpError {
  const missing = misfit
    ? `DWD's lists have no place called "${misfit.name}" in "${misfit.part}".`
    : `DWD's lists have no place called "${text}".`;
  const problem = isListUnread
    ? `${missing} The list of climate stations, which names many villages and quarters, could not be read.`
    : missing;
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
