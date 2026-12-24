/**
 * @fileoverview Which station, forecast point or town stands for a place. The nearest one is often on a mountain, so for
 * a named place the height counts too, and the result says in a sentence what decided.
 * @module services/stations/choose-station
 */

import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { INTERVAL_WORDS } from '@/services/climate/time-steps.js';
import { OWN_STATION_KM } from '@/services/places/find-named.js';
import { distanceKm, type GeoPoint } from '@/services/places/geo-point.js';
import { placeKey } from '@/services/places/normalize-name.js';
import type { ResolvedPlace } from '@/services/places/resolved-place.js';
import type { Closure } from './closures.js';
import {
  firstDay,
  hasYears,
  type Inventory,
  isReporting,
  lastDay,
  type RecordSpan,
} from './inventory.js';

/** The part of a `PointLocation` that a choice needs. */
export interface ChoicePlace {
  /** Lowest ground of the place in metres. Without it distance alone decides. */
  readonly lowestGroundM?: number | undefined;
  /** Place name, when passed directly rather than through `resolved`. */
  readonly name?: string | undefined;
  readonly point: GeoPoint;
  /** From `PointLocation`: carries the place name when `kind` is not bare coordinates (`point`). */
  readonly resolved?: Pick<ResolvedPlace, 'kind' | 'name'> | undefined;
  /** `cdc:` id when a synoptic station itself was named as the place. Absent for towns, villages and coordinates. */
  readonly stationId?: string | undefined;
}

/** Climate stations, forecast points and forecast towns all have these fields. */
export interface Candidate {
  readonly elevationM: number;
  readonly id: string;
  readonly name: string;
  readonly point: GeoPoint;
}

export interface Located<T> {
  /** Not rounded. */
  readonly distanceKm: number;
  readonly station: T;
}

export interface StationChoice<T> {
  /** The nearest others that meet the same rule, height apart, at most 3. */
  readonly alternatives: readonly Located<T>[];
  /** One sentence, for `chosen_because`. */
  readonly because: string;
  /** From the place, not rounded. Absent for a requested station without a place. */
  readonly distanceKm?: number;
  readonly station: T;
}

/** A condition on a candidate. The nearest one that meets it is taken. */
interface ChoiceRule {
  /** The candidate may stand far above the place. */
  readonly anyHeight?: boolean;
  /** Every candidate fits when absent. */
  readonly fits?: (id: string) => boolean;
  /** To 0.1 km, as results give distances. No limit when absent. */
  readonly maxKm?: number;
  /** What `fits` asks for, to follow the word "that". */
  readonly that?: string;
}

/** Rules in order: the next one counts only when no candidate meets the one before. */
export interface ChoiceRules {
  /** How far a candidate may stand above the lowest ground of a place. */
  readonly mostMetresAbove: number;
  /** What the candidates are, in the singular: `station`, `forecast point`. */
  readonly noun: string;
  readonly rules: readonly ChoiceRule[];
}

/** Air is about 2 °C colder there. */
const MOST_METRES_ABOVE = 300;
/** The UV index rises by about 10 % in 1,000 m, so this is less than half a step of it. */
const MOST_METRES_ABOVE_TOWN = 600;

const MOST_ALTERNATIVES = 3;

/** For the points of the forecast catalogue, or those of them that send current reports. */
export const FORECAST_POINT_RULES: ChoiceRules = {
  mostMetresAbove: MOST_METRES_ABOVE,
  noun: 'forecast point',
  rules: [{ maxKm: 40 }, { anyHeight: true }],
};
export const REPORT_POINT_RULES: ChoiceRules = {
  ...FORECAST_POINT_RULES,
  noun: 'station with current reports',
};

/** For the towns of the UV index and the heat stress forecast. They are far apart, so distance sets no limit. */
export const forecastTownRules = (noun: string): ChoiceRules => ({
  mostMetresAbove: MOST_METRES_ABOVE_TOWN,
  noun,
  rules: [{}, { anyHeight: true }],
});

const NEAR_KM = 30;
const FAR_KM = 100;
/** Kilometres within which a nearer ended station with a long record is mentioned, even under another name. */
const NEAR_ENDED_KM = 5;
/** The length of a climate normal. */
const LONG_RECORD_YEARS = 30;

export interface ClimateNeed {
  /** When a station, by its id, was closed around a date. */
  readonly closureOf: (id: string, date: string) => Closure | undefined;
  /** Several are looked for at one station. When none has them all, the first one decides. */
  readonly elements: readonly [ElementName, ...ElementName[]];
  readonly interval: ClimateInterval;
  readonly inventories: ReadonlyMap<ElementName, Inventory>;
  /** The dates that values are wanted for, `YYYY-MM-DD`. Absent for a record or a rank, which need a long series. */
  readonly period?: { readonly from: string; readonly to: string };
  /** A date to find in a long series. Stations whose series goes back to it come first. */
  readonly target?: string | undefined;
}

/** For climate stations, by what the inventory says about their series. */
export function climateStationRules(need: ClimateNeed, now: Date = new Date()): ChoiceRules {
  const { closureOf, elements, interval, inventories, period, target } = need;
  const [first, ...others] = elements;

  /** A rule that every one of the elements has to meet. */
  const rule = (
    wanted: readonly ElementName[],
    test: (span: RecordSpan, element: ElementName, id: string) => boolean,
    rest: Omit<ChoiceRule, 'fits'>,
  ): ChoiceRule => ({
    ...rest,
    fits: (id) =>
      wanted.every((element) => {
        const span = inventories.get(element)?.get(id);
        return span !== undefined && test(span, element, id);
      }),
  });
  const series = (wanted: readonly ElementName[]) => `${INTERVAL_WORDS[interval]} ${list(wanted)}`;

  /** Days that no station has yet are not held against one. */
  const newest = new Map(
    [...inventories].map(([element, inventory]) => [element, newestDay(inventory)]),
  );
  const covering = (wanted: readonly ElementName[]): ChoiceRule[] => {
    if (!period) return [];
    const { from, to } = period;
    const covers = (span: RecordSpan, element: ElementName, id: string) => {
      const published = newest.get(element) ?? to;
      const last = lastDay(span);
      return (
        firstDay(span) <= from &&
        from <= published &&
        (last >= to || last >= published) &&
        !closureOf(id, from) &&
        !closureOf(id, to)
      );
    };
    const isPublished = to <= (newest.get(first) ?? to);
    const end = isPublished ? to : 'the newest date published';
    return [
      rule(wanted, covers, {
        maxKm: NEAR_KM,
        // Only the ends are checked. A gap in between is shown with the values.
        that: `has a ${series(wanted)} record spanning ${from} to ${end}`,
      }),
    ];
  };
  const longRecord = (wanted: readonly ElementName[], date?: string): ChoiceRule =>
    rule(
      wanted,
      (span, _element, id) =>
        isReporting(span, interval, now) &&
        hasYears(span, LONG_RECORD_YEARS) &&
        (date === undefined || (firstDay(span) <= date && !closureOf(id, date))),
      {
        maxKm: NEAR_KM,
        that: `still reports ${series(wanted)} and has at least ${LONG_RECORD_YEARS} years of ${wanted.length > 1 ? 'each' : 'it'}${date === undefined ? '' : `, back to ${date} or earlier`}`,
      },
    );
  const reporting = (rest: Pick<ChoiceRule, 'anyHeight' | 'maxKm'>): ChoiceRule =>
    rule([first], (span) => isReporting(span, interval, now), {
      ...rest,
      that: `still reports ${series([first])}`,
    });

  const wantedInTurn = others.length > 0 ? [elements, [first]] : [elements];
  return {
    mostMetresAbove: MOST_METRES_ABOVE,
    noun: 'station',
    rules: [
      ...wantedInTurn.flatMap(covering),
      ...(target === undefined ? [] : wantedInTurn.map((wanted) => longRecord(wanted, target))),
      // No 10-minute record is that long: the first ones began in November 2001.
      ...(interval === '10min' ? [] : wantedInTurn.map((wanted) => longRecord(wanted))),
      // A short record in the valley comes before a long one on the summit.
      reporting({ maxKm: NEAR_KM }),
      reporting({ anyHeight: true, maxKm: FAR_KM }),
    ],
  };
}

function newestDay(inventory: Inventory): string {
  let newest = '';
  for (const span of inventory.values()) {
    const day = lastDay(span);
    if (day > newest) newest = day;
  }
  return newest;
}

/** Chooses for a place. `undefined` when no candidate meets even the last rule. */
export function chooseStation<T extends Candidate>(
  place: ChoicePlace,
  candidates: Iterable<T>,
  { mostMetresAbove, noun, rules }: ChoiceRules,
): (Located<T> & StationChoice<T>) | undefined {
  const byDistance = sortByDistance(place.point, candidates);
  const isLow = ({ station }: Located<T>) =>
    place.lowestGroundM === undefined ||
    station.elevationM <= place.lowestGroundM + mostMetresAbove;

  /** The first rule, once it has found nothing. */
  let missed: Miss | undefined;
  for (const rule of rules) {
    const { fits, maxKm = Number.POSITIVE_INFINITY } = rule;
    const fitting = byDistance.filter(
      (candidate) =>
        roundKm(candidate.distanceKm) <= maxKm && (fits?.(candidate.station.id) ?? true),
    );
    const [nearest] = fitting;
    const chosen = rule.anyHeight ? nearest : fitting.find(isLow);
    if (chosen && nearest) {
      return {
        ...chosen,
        alternatives: fitting.filter((other) => other !== chosen).slice(0, MOST_ALTERNATIVES),
        because: explain({
          chosen,
          isLow: isLow(chosen),
          missed,
          mostMetresAbove,
          nearest,
          noun,
          rule,
        }),
      };
    }
    missed ??= { onlyHigh: nearest !== undefined, rule };
  }
  return;
}

/** Keeps the station a caller named. The alternatives are what would have been chosen in its stead. */
export function keepRequested<T extends Candidate>(
  station: T,
  place: ChoicePlace | undefined,
  candidates: Iterable<T>,
  rules: ChoiceRules,
): StationChoice<T> {
  return keepStation(station, place, candidates, rules, 'This station was requested.');
}

function keepStation<T extends Candidate>(
  station: T,
  place: ChoicePlace | undefined,
  candidates: Iterable<T>,
  rules: ChoiceRules,
  because: string,
): StationChoice<T> {
  const others = [...candidates].filter(({ id }) => id !== station.id);
  const instead = chooseStation(place ?? { point: station.point }, others, rules);
  return {
    alternatives: instead
      ? [
          { distanceKm: instead.distanceKm, station: instead.station },
          ...instead.alternatives.slice(0, MOST_ALTERNATIVES - 1),
        ].sort((a, b) => a.distanceKm - b.distanceKm)
      : [],
    because,
    station,
    ...(place && { distanceKm: distanceKm(place.point, station.point) }),
  };
}

export interface EndedOwnChoice<T extends Candidate> {
  readonly choice: StationChoice<T>;
  readonly span: RecordSpan;
}

/**
 * Uses the synoptic station named as the place when its own long record of the first element has ended and still covers
 * `target` (or no `target` was sent). `alternatives` are the reporting stations that would have been chosen instead.
 */
export function chooseEndedOwnStation<T extends Candidate>(
  place: ChoicePlace,
  stations: ReadonlyMap<string, T>,
  need: Pick<ClimateNeed, 'elements' | 'interval' | 'inventories' | 'target'>,
  rules: ChoiceRules,
  now: Date = new Date(),
): EndedOwnChoice<T> | undefined {
  if (place.stationId === undefined) return;
  const own = stations.get(place.stationId);
  if (!own) return;
  const [element] = need.elements;
  const span = need.inventories.get(element)?.get(own.id);
  if (!span || !hasYears(span, LONG_RECORD_YEARS) || isReporting(span, need.interval, now)) {
    return;
  }
  if (need.target !== undefined && need.target > lastDay(span)) return;
  const choice = keepStation(
    own,
    place,
    stations.values(),
    rules,
    `This is the station named as the place; its ${INTERVAL_WORDS[need.interval]} ${element} record ended on ${span.last}.`,
  );
  return { choice, span };
}

export interface PassedOverStation<T extends Candidate> {
  readonly element: ElementName;
  readonly span: RecordSpan;
  readonly station: T;
}

/**
 * An ended station of the place that was passed over because it no longer reports, to name in `notice`.
 * For a synoptic station named as the place, inspects that station across `elements` in order (first ended element
 * decides). For towns, villages and coordinates, finds the nearest unused station (unrounded km) within 5 km or
 * matching the place name within 20 km, strictly nearer than `chosen`, within 300 m above `lowestGroundM` when known,
 * with an ended 30-year record of the first element starting before `chosen`'s record.
 */
export function findPassedOverEndedStation<T extends Candidate>(
  place: ChoicePlace,
  chosen: Located<T>,
  stations: ReadonlyMap<string, T>,
  need: Pick<ClimateNeed, 'elements' | 'interval' | 'inventories'>,
  now: Date = new Date(),
): PassedOverStation<T> | undefined {
  const { elements, interval, inventories } = need;
  if (place.stationId !== undefined) {
    if (chosen.station.id === place.stationId) return;
    const own = stations.get(place.stationId);
    if (!own) return;
    for (const element of elements) {
      const span = inventories.get(element)?.get(own.id);
      if (span && !isReporting(span, interval, now)) {
        return { element, span, station: own };
      }
    }
    return;
  }

  const [firstElement] = elements;
  const inventory = inventories.get(firstElement);
  const chosenSpan = inventory?.get(chosen.station.id);
  if (!inventory || !chosenSpan) return;
  const chosenFirst = firstDay(chosenSpan);
  const placeName = placeNameOf(place);
  const nameKey = placeName === undefined ? '' : placeKey(placeName);
  const maxElevation =
    place.lowestGroundM === undefined
      ? Number.POSITIVE_INFINITY
      : place.lowestGroundM + MOST_METRES_ABOVE;

  let best:
    | { readonly distanceKm: number; readonly span: RecordSpan; readonly station: T }
    | undefined;
  for (const station of stations.values()) {
    if (station.id === chosen.station.id) continue;
    if (station.elevationM > maxElevation) continue;
    const span = inventory.get(station.id);
    if (!span || !hasYears(span, LONG_RECORD_YEARS) || isReporting(span, interval, now)) {
      continue;
    }
    if (firstDay(span) >= chosenFirst) continue;
    const km = distanceKm(place.point, station.point);
    if (km >= chosen.distanceKm) continue;
    if (
      best &&
      (km > best.distanceKm || (km === best.distanceKm && station.id >= best.station.id))
    ) {
      continue;
    }
    const isNear =
      km <= NEAR_ENDED_KM ||
      (nameKey !== '' && km <= OWN_STATION_KM && placeKey(station.name) === nameKey);
    if (!isNear) continue;
    best = { distanceKm: km, span, station };
  }
  return best && { element: firstElement, span: best.span, station: best.station };
}

function placeNameOf({ name, resolved }: ChoicePlace): string | undefined {
  if (name !== undefined) return name;
  return resolved && resolved.kind !== 'point' ? resolved.name : undefined;
}

function sortByDistance<T extends Candidate>(
  from: GeoPoint,
  candidates: Iterable<T>,
): Located<T>[] {
  return Array.from(candidates, (station) => ({
    distanceKm: distanceKm(from, station.point),
    station,
  })).sort((a, b) => a.distanceKm - b.distanceKm);
}

interface Miss {
  /** Some candidates met the rule, all of them too far above the place. */
  readonly onlyHigh: boolean;
  readonly rule: ChoiceRule;
}

function explain({
  chosen,
  isLow,
  missed,
  mostMetresAbove,
  nearest,
  noun,
  rule,
}: {
  chosen: Located<Candidate>;
  isLow: boolean;
  missed: Miss | undefined;
  mostMetresAbove: number;
  nearest: Located<Candidate>;
  noun: string;
  rule: ChoiceRule;
}): string {
  const aboveGround = `${mostMetresAbove} m above the lowest ground of the place`;
  const tooHigh = missed?.onlyHigh ? 'higher than that' : `more than ${aboveGround}`;
  const height = isLow ? '' : `, but it is ${tooHigh}`;
  const nearer = nearest === chosen ? '' : `; ${nearest.station.name} is nearer, but ${tooHigh}`;
  const found = `${asked(rule)}, ${roundKm(chosen.distanceKm)} km away${height}${nearer}.`;
  if (!missed) return `Nearest ${noun}${found}`;

  const { maxKm } = missed.rule;
  const wanted = `${noun}${maxKm === undefined ? '' : ` within ${maxKm} km`}${asked(missed.rule)}`;
  const lack = missed.onlyHigh ? `No ${wanted} is at most ${aboveGround}` : `There is no ${wanted}`;
  return `${lack}, so this is the nearest${found}`;
}

/** The condition of a rule, to follow the noun. */
function asked({ that }: ChoiceRule): string {
  return that === undefined ? '' : ` that ${that}`;
}

/** Kilometres as results give them, to 0.1. */
export function roundKm(km: number): number {
  return Math.round(km * 10) / 10;
}

function list(words: readonly string[]): string {
  const last = words.at(-1) ?? '';
  return words.length < 2 ? last : `${words.slice(0, -1).join(', ')} and ${last}`;
}
