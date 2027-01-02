/**
 * @fileoverview The climate station behind a call: the one a caller named or the one that stands for a place, with what
 * the inventory says about its series, and the `station` block that results show of it.
 * @module services/stations/climate-station-choice
 */

import {
  type ClimateInterval,
  type ElementName,
  getClimateLayer,
} from '@/services/climate/elements.js';
import { getSoilDailyStationList, isSoilElement } from '@/services/climate/soil-daily.js';
import { INTERVAL_WORDS } from '@/services/climate/time-steps.js';
import type { Deadline } from '@/services/dwd/deadline.js';
import { locationOrStationMissing, noStationNearby } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import {
  type ChoicePlace,
  type ClimateNeed,
  chooseEndedOwnStation,
  chooseStation,
  climateStationRules,
  findPassedOverEndedStation,
  keepRequested,
  roundKm,
  type StationChoice,
} from './choose-station.js';
import { findClosure } from './closures.js';
import { findClimateStation } from './find-station.js';
import { getInventory, type Inventory, type RecordSpan } from './inventory.js';
import { getStateLookup, STATE_UNREAD } from './state-outlines.js';
import {
  climateStationId,
  forecastPointId,
  isClimateNumber,
  parseStationId,
} from './station-ids.js';
import { type ClimateStation, getClimateStations } from './station-index.js';

/** One of the two is needed. With both the id decides, and the place gives the distance. */
export interface ClimateStationRequest
  extends Omit<ClimateNeed, 'activeStations' | 'closureOf' | 'inventories'> {
  /**
   * When true, a synoptic station named as the place whose own long record of the first element has ended is kept
   * directly unless `target` is after its last date. Default false.
   */
  readonly allowEndedOwn?: boolean | undefined;
  readonly place?: ChoicePlace | undefined;
  readonly stationId?: string | undefined;
}

export interface ChosenClimateStation {
  /** Active station sets for dateless elements (modelled daily soil). Absent for an unread list on a requested station. */
  readonly activeStations: ReadonlyMap<ElementName, ReadonlySet<string>>;
  readonly choice: StationChoice<ClimateStation>;
  /** By element. One that could not be read is missing, which happens only for a requested station. */
  readonly inventories: ReadonlyMap<ElementName, Inventory>;
  /** Sentences on an ended station chosen directly or passed over for this place. */
  readonly notices?: readonly string[] | undefined;
}

/**
 * Finds the station for a call. A requested one is returned whether or not it has the elements.
 * @throws McpError `location_missing`, `station_not_found`, `station_id_ambiguous`, `no_station_nearby`,
 * `element_not_in_interval`
 */
export async function chooseClimateStation(
  { allowEndedOwn = false, place, stationId, ...need }: ClimateStationRequest,
  deadline: Deadline,
): Promise<ChosenClimateStation> {
  const { elements, interval } = need;
  const now = new Date();
  if (stationId !== undefined) {
    const [station, stations, { activeStations, inventories }] = await Promise.all([
      findClimateStation(stationId, deadline),
      getClimateStations(deadline),
      readAvailability(elements, interval, (load) => ifReadable(load), deadline),
    ]);
    const rules = climateStationRules(
      { ...need, activeStations, closureOf: closureIn(stations), inventories },
      now,
    );
    const choice = keepRequested(station, place, stations.values(), rules);
    const pairedWith = forecastPointNamed(stationId, station.id);
    return {
      activeStations,
      choice: pairedWith
        ? {
            ...choice,
            because: `DWD pairs this climate station with the requested forecast point ${pairedWith}.`,
          }
        : choice,
      inventories,
    };
  }
  if (!place) throw locationOrStationMissing();

  const [stations, { activeStations, inventories }] = await Promise.all([
    getClimateStations(deadline),
    readAvailability(elements, interval, (load) => load, deadline),
  ]);
  const fullNeed = { ...need, activeStations, closureOf: closureIn(stations), inventories };
  const rules = climateStationRules(fullNeed, now);

  if (allowEndedOwn) {
    const ended = chooseEndedOwnStation(place, stations, fullNeed, rules, now);
    if (ended) {
      return {
        activeStations,
        choice: ended.choice,
        inventories,
        notices: [
          `The ${INTERVAL_WORDS[interval]} ${elements[0]} record of ${ended.choice.station.name} (${ended.choice.station.id}) ended on ${ended.span.last}; dates after that are not covered.`,
        ],
      };
    }
  }

  const choice = chooseStation(place, stations.values(), rules);
  if (!choice) {
    throw noStationNearby(
      `No station within 100 km still reports ${elements[0]} for the interval ${interval}.`,
      { element: elements[0], interval },
    );
  }
  const passed = findPassedOverEndedStation(place, choice, stations, fullNeed, now);
  return {
    activeStations,
    choice,
    inventories,
    ...(passed && {
      notices: [
        `${passed.station.name} (${passed.station.id}) has an ended ${INTERVAL_WORDS[interval]} ${passed.element} record from ${passed.span.first} to ${passed.span.last}; send station_id ${passed.station.id} to read it.`,
      ],
    }),
  };
}

/** The forecast point an id names, when the climate station was found only through it. */
function forecastPointNamed(sent: string, stationId: string): string | undefined {
  const { code = '', system } = parseStationId(sent) ?? {};
  const isOwnId = isClimateNumber(code) && climateStationId(code) === stationId;
  return system === 'mosmix' || !isOwnId ? forecastPointId(code) : undefined;
}

const closureIn =
  (stations: ReadonlyMap<string, ClimateStation>): ClimateNeed['closureOf'] =>
  (id, date) => {
    const station = stations.get(id);
    return station && findClosure(station, date);
  };

async function readAvailability(
  elements: readonly ElementName[],
  interval: ClimateInterval,
  settle: <T>(load: Promise<T>) => Promise<T | undefined>,
  deadline: Deadline,
): Promise<{
  readonly activeStations: ReadonlyMap<ElementName, ReadonlySet<string>>;
  readonly inventories: ReadonlyMap<ElementName, Inventory>;
}> {
  for (const element of elements) getClimateLayer(element, interval);
  const soilElements = elements.filter(isSoilElement);
  const datedElements = elements.filter((element) => !isSoilElement(element));
  const [dated, soilList] = await Promise.all([
    Promise.all(
      datedElements.map(async (element) => {
        const inventory = await settle(getInventory(element, interval, deadline));
        return inventory ? [[element, inventory] as const] : [];
      }),
    ),
    soilElements.length > 0 ? settle(getSoilDailyStationList(deadline)) : undefined,
  ]);
  const activeStations = new Map<ElementName, ReadonlySet<string>>();
  if (soilList) {
    for (const element of soilElements) activeStations.set(element, soilList);
  }
  return { activeStations, inventories: new Map(dated.flat()) };
}

/** A station beside the one used, with required record dates (`dwd_get_station_climate`). */
export interface DatedOtherStation {
  distance_km: number;
  elevation_m: number;
  first: string;
  id: string;
  last: string;
  name: string;
}

/** A station beside the one used, with optional record dates (`dwd_get_observations`, dateless for soil). */
export interface OtherStation {
  distance_km: number;
  elevation_m: number;
  first?: string;
  id: string;
  last?: string;
  name: string;
}

export function toOtherStation(
  station: ClimateStation,
  km: number,
  span: Pick<RecordSpan, 'first' | 'last'>,
): DatedOtherStation;
export function toOtherStation(
  station: ClimateStation,
  km: number,
  span?: Pick<RecordSpan, 'first' | 'last'>,
): OtherStation;
export function toOtherStation(
  { elevationM, id, name }: ClimateStation,
  km: number,
  span?: Pick<RecordSpan, 'first' | 'last'>,
): OtherStation {
  return {
    id,
    name,
    distance_km: roundKm(km),
    elevation_m: elevationM,
    ...(span && { first: span.first, last: span.last }),
  };
}

/** The `station` block of a result with dated alternatives (`dwd_get_station_climate`). */
export interface StationBlock {
  alternatives: DatedOtherStation[];
  chosen_because: string;
  distance_km?: number;
  elevation_m: number;
  id: string;
  latitude: number;
  longitude: number;
  name: string;
  /** Absent at sea, abroad, and when the outlines of the states cannot be read. */
  state?: string;
}

/** The `station` block of `dwd_get_observations`, where dateless soil lists omit `first`/`last`. */
export interface ObservationStationBlock extends Omit<StationBlock, 'alternatives'> {
  alternatives: OtherStation[];
}

function datedAlternatives(
  alternatives: readonly StationChoice<ClimateStation>['alternatives'][number][],
  inventory: Inventory,
): DatedOtherStation[] {
  return alternatives.flatMap((other) => {
    const span = inventory.get(other.station.id);
    return span ? [toOtherStation(other.station, other.distanceKm, span)] : [];
  });
}

async function buildChoice<Alt extends OtherStation>(
  { choice, notices: choiceNotices = [] }: ChosenClimateStation,
  alternatives: Alt[] | undefined,
  deadline: Deadline,
): Promise<{
  block: Omit<StationBlock, 'alternatives'> & { alternatives: Alt[] };
  notices: string[];
}> {
  const { because, distanceKm, station } = choice;
  const stateOf = await ifReadable(getStateLookup(deadline));
  const state = stateOf?.(station)?.name;
  return {
    block: {
      id: station.id,
      name: station.name,
      ...(state !== undefined && { state }),
      ...station.point,
      elevation_m: station.elevationM,
      ...(distanceKm !== undefined && { distance_km: roundKm(distanceKm) }),
      chosen_because: because,
      alternatives: alternatives ?? [],
    },
    notices: [
      ...choiceNotices,
      ...(stateOf ? [] : [STATE_UNREAD]),
      ...(alternatives
        ? []
        : ["No other stations are listed, because DWD's inventory could not be read."]),
    ],
  };
}

/**
 * Writes out a choice for tools with dated inventories (`dwd_get_station_climate`), and says what
 * is left out because DWD could not be read.
 */
export function describeChoice(
  chosen: ChosenClimateStation,
  element: ElementName,
  deadline: Deadline,
): Promise<{ block: StationBlock; notices: string[] }> {
  const inventory = chosen.inventories.get(element);
  return buildChoice(
    chosen,
    inventory ? datedAlternatives(chosen.choice.alternatives, inventory) : undefined,
    deadline,
  );
}

/**
 * Writes out a choice for `dwd_get_observations`, omitting `first` and `last` on alternatives when
 * `element` comes from a dateless active station list (modelled daily soil).
 */
export function describeObservationChoice(
  chosen: ChosenClimateStation,
  element: ElementName,
  deadline: Deadline,
): Promise<{ block: ObservationStationBlock; notices: string[] }> {
  const inventory = chosen.inventories.get(element);
  const active = chosen.activeStations.get(element);
  const alternatives: OtherStation[] | undefined = inventory
    ? datedAlternatives(chosen.choice.alternatives, inventory)
    : active
      ? chosen.choice.alternatives.flatMap((other) =>
          active.has(other.station.id) ? [toOtherStation(other.station, other.distanceKm)] : [],
        )
      : undefined;
  return buildChoice(chosen, alternatives, deadline);
}
