/**
 * @fileoverview The climate station behind a call: the one a caller named or the one that stands for a place, with what
 * the inventory says about its series, and the `station` block that results show of it.
 * @module services/stations/climate-station-choice
 */

import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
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
export interface ClimateStationRequest extends Omit<ClimateNeed, 'closureOf' | 'inventories'> {
  /**
   * When true, a synoptic station named as the place whose own long record of the first element has ended is kept
   * directly unless `target` is after its last date. Default false.
   */
  readonly allowEndedOwn?: boolean | undefined;
  readonly place?: ChoicePlace | undefined;
  readonly stationId?: string | undefined;
}

export interface ChosenClimateStation {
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
    const [station, stations, inventories] = await Promise.all([
      findClimateStation(stationId, deadline),
      getClimateStations(deadline),
      readInventories(elements, interval, (load) => ifReadable(load), deadline),
    ]);
    const rules = climateStationRules(
      { ...need, closureOf: closureIn(stations), inventories },
      now,
    );
    const choice = keepRequested(station, place, stations.values(), rules);
    const pairedWith = forecastPointNamed(stationId, station.id);
    return {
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

  const [stations, inventories] = await Promise.all([
    getClimateStations(deadline),
    readInventories(elements, interval, (load) => load, deadline),
  ]);
  const fullNeed = { ...need, closureOf: closureIn(stations), inventories };
  const rules = climateStationRules(fullNeed, now);

  if (allowEndedOwn) {
    const ended = chooseEndedOwnStation(place, stations, fullNeed, rules, now);
    if (ended) {
      return {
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

async function readInventories(
  elements: readonly ElementName[],
  interval: ClimateInterval,
  settle: (load: Promise<Inventory>) => Promise<Inventory | undefined>,
  deadline: Deadline,
): Promise<ReadonlyMap<ElementName, Inventory>> {
  const read = await Promise.all(
    elements.map(async (element) => {
      const inventory = await settle(getInventory(element, interval, deadline));
      return inventory ? [[element, inventory] as const] : [];
    }),
  );
  return new Map(read.flat());
}

/** A station beside the one used, with its record of an element, in the field names of results. */
export interface OtherStation {
  distance_km: number;
  elevation_m: number;
  first: string;
  id: string;
  last: string;
  name: string;
}

export function toOtherStation(
  { elevationM, id, name }: ClimateStation,
  km: number,
  span: RecordSpan,
): OtherStation {
  return { id, name, distance_km: roundKm(km), elevation_m: elevationM, ...span };
}

/** The `station` block of a result, in its field names. */
export interface StationBlock {
  alternatives: OtherStation[];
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

/**
 * Writes out a choice, and says what is left out of it because DWD could not be read. `element` is the one whose first
 * and last date the alternatives show.
 */
export async function describeChoice(
  { choice, inventories, notices: choiceNotices = [] }: ChosenClimateStation,
  element: ElementName,
  deadline: Deadline,
): Promise<{ block: StationBlock; notices: string[] }> {
  const { alternatives, because, distanceKm, station } = choice;
  const inventory = inventories.get(element);
  const stateOf = await ifReadable(getStateLookup(deadline));
  const state = stateOf?.(station)?.name;
  const block = {
    id: station.id,
    name: station.name,
    ...(state !== undefined && { state }),
    ...station.point,
    elevation_m: station.elevationM,
    ...(distanceKm !== undefined && { distance_km: roundKm(distanceKm) }),
    chosen_because: because,
    alternatives: alternatives.flatMap((other) => {
      const span = inventory?.get(other.station.id);
      return span ? [toOtherStation(other.station, other.distanceKm, span)] : [];
    }),
  };
  const notices = [
    ...choiceNotices,
    ...(stateOf ? [] : [STATE_UNREAD]),
    ...(inventory
      ? []
      : ["No other stations are listed, because DWD's inventory could not be read."]),
  ];
  return { block, notices };
}
