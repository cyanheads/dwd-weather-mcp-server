/**
 * @fileoverview The one way from what a caller sent as a place to what a tool needs: a point, a state, or the warning
 * cells of an area. A name that several places share is an error that lists them, unless one of them is a town far
 * larger than the others.
 * @module services/places/resolve-location
 */

import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import type { Deadline } from '@/services/dwd/deadline.js';
import {
  outsideGermany,
  outsideWarningArea,
  type PlaceCandidate,
  placeHasNoState,
  placeNotFound,
  placeTooBroad,
} from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import type { ClimateStation } from '@/services/stations/station-index.js';
import type { SynopticStation } from '@/services/stations/synoptic-stations.js';
import { findCells } from './cell-map.js';
import {
  findNamed,
  type Named,
  type NamedPlace,
  type NamedSite,
  toCandidates,
} from './find-named.js';
import { distanceKm, type GeoPoint } from './geo-point.js';
import { nameToSend } from './match-place.js';
import { placeKey } from './normalize-name.js';
import { getPlaceIndex, type Place, type PlaceIndex, type WarningCell } from './place-index.js';
import { findState, GERMANY, type GermanState, stateOfKey } from './regions.js';
import type { ResolvedPlace } from './resolved-place.js';

/** What the caller named: a place still to be looked up, or a point. */
export type LocationQuery = { by: 'place'; place: string } | { by: 'point'; point: GeoPoint };

interface Location {
  /** Credits the result must carry because of the place: the shared one, and that of a named quarter. */
  readonly attribution: readonly string[];
  /** Whole sentences for the tool's notice, such as the other town of the same name. */
  readonly notices: readonly string[];
  readonly resolved: ResolvedPlace;
}

export interface PointLocation extends Location {
  /** The cells to look up warnings for. Empty in no German municipality. */
  readonly cells: readonly WarningCell[];
  readonly kind: 'point';
  /**
   * Lowest ground of the municipality in metres, and for a village the height of its climate station. Absent for
   * coordinates and weather stations, where distance alone decides.
   */
  readonly lowestGroundM?: number;
  readonly point: GeoPoint;
  /** `cdc:` id of the climate station when a synoptic weather station was named as the place. Absent for towns, villages and coordinates. */
  readonly stationId?: string;
}

/** A point of a tool that can do without knowing the municipality it lies in. */
export interface PointAnywhere extends Omit<PointLocation, 'cells'> {
  /** Absent when DWD's map server did not say which cells lie at the point. */
  readonly cells?: readonly WarningCell[];
}

export interface StateLocation extends Location {
  readonly kind: 'state';
  readonly state: GermanState;
}

export interface AreaLocation extends Location {
  /** Absent for Germany as a whole. A town that shares its name with a lake or coast has the cells of both. */
  readonly cells?: readonly WarningCell[];
  readonly kind: 'area';
}

/**
 * A point in Germany, for tools that read one station, town or grid cell. A town is its centre.
 * @throws McpError `place_ambiguous`, `place_not_found`, `place_too_broad`, `outside_germany`
 */
export async function resolvePoint(
  query: LocationQuery,
  deadline: Deadline,
): Promise<PointLocation> {
  const locate = (point: GeoPoint) => locateCoordinates(point, deadline);
  if (query.by === 'point') return requireGermany(await locate(query.point));
  const named = await findNamed(query.place, deadline);
  return requireGermany(await locatePoint(query.place, named, locate));
}

/**
 * As {@link resolvePoint}, but coordinates may lie anywhere. In no German municipality, `resolved` has the kind
 * `point` and `cells` is empty. When DWD's map server fails, `resolved` has that kind too, `cells` is absent, and a
 * notice says so. For coordinates this takes a request of some seconds: start what needs only the point beside it.
 * @throws McpError `place_ambiguous`, `place_not_found`, `place_too_broad`
 */
export async function resolvePointAnywhere(
  query: LocationQuery,
  deadline: Deadline,
): Promise<PointAnywhere> {
  const locate = (point: GeoPoint) => locateIfReadable(point, deadline);
  if (query.by === 'point') return locate(query.point);
  return locatePoint(query.place, await findNamed(query.place, deadline), locate);
}

/**
 * A point in Germany, or a state when the name is one.
 * @throws McpError as {@link resolvePoint}, `place_too_broad` for a district only
 */
export async function resolvePointOrState(
  query: LocationQuery,
  deadline: Deadline,
): Promise<PointLocation | StateLocation> {
  if (query.by === 'point') return resolvePoint(query, deadline);
  const named = await findNamed(query.place, deadline);
  if (named.kind === 'place' && named.found.place.kind === 'state') {
    return locateState(query.place, named);
  }
  const locate = (point: GeoPoint) => locateCoordinates(point, deadline);
  return requireGermany(await locatePoint(query.place, named, locate));
}

/**
 * The state that a place or point is in, or the one named. `Berlin`, `Hamburg` and `Bremen` are the state. For a town,
 * `resolved` describes the town.
 * @throws McpError `place_ambiguous`, `place_not_found`, `place_has_no_state`, `outside_germany`
 */
export async function resolveState(
  query: LocationQuery,
  deadline: Deadline,
): Promise<StateLocation> {
  if (query.by === 'point') return stateAround(await locateCoordinates(query.point, deadline));
  const { place: text } = query;
  const named = await findNamed(text, deadline);
  switch (named.kind) {
    case 'germany':
      throw placeHasNoState(`"${text}" is the whole country, and this needs one of its states.`);
    case 'place':
      return locateState(text, named);
    case 'station':
    case 'village':
      return stateAround(
        await locatePoint(text, named, (point) => locateCoordinates(point, deadline)),
      );
    default:
      return named satisfies never;
  }
}

/**
 * The warning cells of a place of any kind, water areas and Germany included.
 * @throws McpError `place_ambiguous`, `place_not_found`, `outside_warning_area` for coordinates in no cell
 */
export async function resolveArea(query: LocationQuery, deadline: Deadline): Promise<AreaLocation> {
  if (query.by === 'point') return areaAround(await locateOnWater(query.point, deadline));
  const { place: text } = query;
  const named = await findNamed(text, deadline);
  switch (named.kind) {
    case 'germany':
      return { attribution: [], kind: 'area', notices: [], resolved: describeGermany(text) };
    case 'place':
      return locateArea(text, named);
    case 'station':
    case 'village':
      return areaAround(nameSite(text, named, await locateOnWater(named.station.point, deadline)));
    default:
      return named satisfies never;
  }
}

/** @param locate finds the municipality at a station, which only the map server knows */
async function locatePoint<L extends PointAnywhere>(
  text: string,
  named: Named,
  locate: (point: GeoPoint) => Promise<L>,
): Promise<L | PointLocation> {
  if (named.kind === 'germany') {
    const { index } = named;
    throw placeTooBroad(text, largestTowns(index, [...index.placesByCell.values()]));
  }
  if (named.kind !== 'place') return nameSite(text, named, await locate(named.station.point));
  const { found, index, oldCentre } = named;
  const { place } = found;
  if (place.kind === 'district' || place.kind === 'state') {
    const members = place.cells.flatMap(({ id }) => index.placesByCell.get(id) ?? []);
    throw placeTooBroad(text, largestTowns(index, members));
  }
  const point = oldCentre ?? place.centre;
  if (!point) {
    throw placeNotFound(`${place.name} is a sea area, and this needs one point in it.`);
  }
  const { lowestGroundM } = place;
  return {
    attribution: creditsOf(place),
    cells: place.cells,
    kind: 'point',
    notices: noticesOn(named),
    point,
    resolved: { ...describeNamed(text, named), ...point },
    ...(lowestGroundM !== undefined && { lowestGroundM }),
  };
}

const MOST_TOWNS = 5;

/** The towns of an area with the most inhabitants. `places` may stand for a city once with each of its quarters. */
function largestTowns(index: PlaceIndex, places: readonly Place[]): PlaceCandidate[] {
  const towns = new Set(places.map((place) => place.city ?? place));
  const largest = [...towns].sort((one, other) => other.population - one.population);
  return toCandidates(index, largest.slice(0, MOST_TOWNS));
}

function locateState(text: string, named: NamedPlace): StateLocation {
  const { found } = named;
  // Berlin, Hamburg and Bremen are found as the city, with the state beside it.
  const place = found.others.find(({ kind }) => kind === 'state') ?? found.place;
  const others = found.others.filter((other) => other !== place);
  const meant = { ...named, found: { ...found, others, place } };
  if (!place.state) {
    throw placeHasNoState(`${place.name} is a ${place.kind} area, which belongs to no state.`);
  }
  return {
    attribution: creditsOf(place),
    kind: 'state',
    notices: noticesOn(meant),
    resolved: describeNamed(text, meant),
    state: place.state,
  };
}

function locateArea(text: string, named: NamedPlace): AreaLocation {
  const { found, index } = named;
  const { place } = found;
  const waters = place.kind === 'municipality' ? watersCalled(index, place) : [];
  const others = found.others.filter((other) => !waters.includes(other));
  const meant = { ...named, found: { ...found, others } };
  const included = waters.map(({ kind }) => {
    const area = kind === 'lake' ? 'lake' : 'coast area';
    return `The ${area} of the same name is included.`;
  });
  return {
    attribution: creditsOf(place),
    cells: [place, ...waters].flatMap(({ cells }) => cells),
    kind: 'area',
    notices: [...noticesOn(meant), ...included],
    resolved: describeNamed(text, meant),
  };
}

/** The lake or coast area with the name of a municipality that lies on it, such as `Chiemsee` and `Helgoland`. */
function watersCalled(index: PlaceIndex, { name, state }: Place): Place[] {
  const namesakes = index.names.get(placeKey(name)) ?? [];
  return namesakes
    .map(({ place }) => place)
    .filter((place) => place.kind === 'coast' || (place.kind === 'lake' && place.state === state));
}

/** Coordinates as sent, with the municipality or quarter they lie in. */
async function locateCoordinates(point: GeoPoint, deadline: Deadline): Promise<PointLocation> {
  const [index, cells] = await Promise.all([
    getPlaceIndex(),
    findCells('municipalities', point, deadline),
  ]);
  return describeCoordinates(point, index, cells);
}

/** The name of a place is worth less of a wait than the values it goes with. */
const LONGEST_WAIT_FOR_NAME_MS = 15_000;

/** As {@link locateCoordinates}, without the municipality when DWD's map server fails or is slow. */
async function locateIfReadable(point: GeoPoint, deadline: Deadline): Promise<PointAnywhere> {
  const { requestMs, totalMs } = deadline.limits;
  const limits = { requestMs: Math.min(requestMs, LONGEST_WAIT_FOR_NAME_MS), totalMs };
  const [index, cells] = await Promise.all([
    getPlaceIndex(),
    ifReadable(findCells('municipalities', point, { ...deadline, limits })),
  ]);
  if (cells) return describeCoordinates(point, index, cells);
  const { cells: _unknown, ...location } = describeCoordinates(point, index, []);
  const notice = "DWD's map server did not say which municipality this point is in.";
  return { ...location, notices: [notice] };
}

/** As {@link locateCoordinates}, with the lake or coast area at the point, which can lie over a municipality. */
async function locateOnWater(point: GeoPoint, deadline: Deadline): Promise<PointLocation> {
  const [index, ...cells] = await Promise.all([
    getPlaceIndex(),
    findCells('municipalities', point, deadline),
    findCells('lakes', point, deadline),
    findCells('coasts', point, deadline),
  ]);
  return describeCoordinates(point, index, cells.flat());
}

function describeCoordinates(
  point: GeoPoint,
  index: PlaceIndex,
  cells: readonly WarningCell[],
): PointLocation {
  const input = `${point.latitude}, ${point.longitude}`;
  const [cell] = cells;
  const place = cell && index.placesByCell.get(cell.id);
  return {
    attribution: place ? creditsOf(place) : cell ? [ATTRIBUTION.places] : [],
    cells,
    kind: 'point',
    notices: [],
    point,
    resolved: {
      ...(place
        ? describePlace(place)
        : cell
          ? describeNewCell(cell)
          : { kind: 'point', name: input }),
      ...point,
      also_matches: [],
      input,
      matched_by: 'coordinates',
    },
  };
}

function requireGermany(location: PointLocation): PointLocation {
  const { cells, point } = location;
  if (cells.length === 0) throw outsideGermany(point.latitude, point.longitude);
  return location;
}

function stateAround({ attribution, notices, point, resolved }: PointLocation): StateLocation {
  const state = resolved.state && findState(resolved.state);
  if (!state) throw outsideGermany(point.latitude, point.longitude);
  return { attribution, kind: 'state', notices, resolved, state };
}

function areaAround({ attribution, cells, notices, point, resolved }: PointLocation): AreaLocation {
  if (cells.length === 0) throw outsideWarningArea(point.latitude, point.longitude);
  return { attribution, cells, kind: 'area', notices, resolved };
}

const creditsOf = ({ cells, kind }: Place): string[] => {
  const credit = kind === 'quarter' ? cells[0]?.credit : undefined;
  return [ATTRIBUTION.places, ...(credit ? [credit] : [])];
};

const describeGermany = (input: string): ResolvedPlace => ({
  also_matches: [],
  input,
  kind: 'germany',
  matched_by: placeKey(input) === placeKey(GERMANY.name) ? 'name' : 'alias',
  name: GERMANY.name,
});

/** A municipality formed since `data/` was written. Its cell is numbered 8 and the official key. */
function describeNewCell({
  id,
  kind,
  name,
}: WarningCell): Pick<ResolvedPlace, 'kind' | 'name' | 'state'> {
  const state = kind === 'municipality' ? stateOfKey(id.slice(1)) : undefined;
  return { kind, name, ...(state && { state: state.name }) };
}

const describePlace = ({
  district,
  kind,
  name,
  state,
}: Place): Pick<ResolvedPlace, 'district' | 'kind' | 'name' | 'state'> => ({
  kind,
  name,
  ...(district && { district }),
  ...(state && { state: state.name }),
});

function describeNamed(input: string, named: NamedPlace): ResolvedPlace {
  const { distant, found, index, namesakes = [], oldCentre } = named;
  return {
    ...describePlace(found.place),
    also_matches: [
      ...found.others.map((other) => nameToSend(index, other)),
      ...(distant && distant !== 'unread'
        ? [`${distant.nameToSend} (${describeSite(distant.station)})`]
        : []),
      ...(namesakes === 'unread' ? [] : namesakes.map(({ name }) => name)),
    ],
    input,
    matched_by: found.by,
    ...(oldCentre && { merged_into: found.place.name }),
  };
}

/** Gives the point where a station stands the name of the station. */
function nameSite<L extends PointAnywhere>(input: string, named: NamedSite, location: L): L {
  const { elevationM, name, point } = named.station;
  const { district, state } = location.resolved;
  const resolved: ResolvedPlace = {
    ...point,
    also_matches: [],
    input,
    kind: 'station',
    matched_by: 'station_name',
    name,
    ...(district && { district }),
    ...(state && { state }),
  };
  if (named.kind === 'station') {
    const { climateId } = named.station;
    return {
      ...location,
      resolved,
      ...(climateId !== undefined && { stationId: climateId }),
    };
  }
  return {
    ...location,
    lowestGroundM: elevationM,
    notices: [...location.notices, describeVillage(input, named.station, location)],
    resolved,
  };
}

/** Where the position of a village comes from, since nothing but its station is known of it. */
function describeVillage(
  input: string,
  { elevationM, id, name }: ClimateStation,
  { resolved }: PointAnywhere,
): string {
  const municipality = resolved.kind === 'point' ? '' : `, in ${resolved.name}`;
  return `"${input}" is in none of DWD's lists of places. The position used is that of DWD's climate station ${name} (${id}, ${Math.round(elevationM)} m)${municipality}. There can be other places of this name, where DWD never had a station.`;
}

const describeSite = ({ climateId, elevationM, forecastId }: SynopticStation): string =>
  `${climateId ?? forecastId}, ${Math.round(elevationM)} m`;

function noticesOn({ distant, found: { others, place }, index, namesakes }: NamedPlace): string[] {
  if (place.kind !== 'municipality') return [];
  const notices: string[] = [];
  const towns = others.filter(({ kind }) => kind === 'municipality');
  if (towns.length > 0) {
    const names = towns.map((town) => nameToSend(index, town)).join('; ');
    notices.push(`Read as ${nameWithArea(place)}. Other towns it could mean: ${names}.`);
  }
  if (distant === 'unread') {
    notices.push(
      `Read as the town ${nameWithArea(place)}. There may also be a weather station of this name elsewhere: it could not be looked up at DWD.`,
    );
  } else if (distant && place.centre) {
    const { station } = distant;
    const km = Math.round(distanceKm(place.centre, station.point));
    notices.push(
      `Read as the town ${nameWithArea(place)}, not the weather station ${station.name} (${describeSite(station)}), which is ${km} km away. For the station send ${distant.nameToSend}.`,
    );
  }
  if (namesakes === 'unread') {
    notices.push(
      `Read as the municipality ${nameWithArea(place)}. There may also be a village or quarter of this name elsewhere: DWD's list of climate stations, which names them, could not be read.`,
    );
  } else if (namesakes) {
    const names = namesakes.map(({ name }) => name).join('; ');
    notices.push(
      `Read as the municipality ${nameWithArea(place)}. Villages or quarters elsewhere have the name too, going by DWD's climate stations: ${names}. If one of them is meant, send its name as written here.`,
    );
  }
  return notices;
}

/** `Friedberg (Aichach-Friedberg, Bayern)`; a city that is its own district has the state alone. */
function nameWithArea({ district, name, state }: Place): string {
  const area = [district === name ? undefined : district, state?.name];
  return `${name} (${area.filter((part) => part !== undefined).join(', ')})`;
}
