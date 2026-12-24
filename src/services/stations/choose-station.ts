/**
 * @fileoverview Which station, forecast point or town stands for a place. The nearest one is often on a mountain, so for
 * a named place the height counts too, and the result says in a sentence what decided.
 * @module services/stations/choose-station
 */

import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { INTERVAL_WORDS } from '@/services/climate/time-steps.js';
import { distanceKm, type GeoPoint } from '@/services/places/geo-point.js';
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
  readonly point: GeoPoint;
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
/** The length of a climate normal. */
const LONG_RECORD_YEARS = 30;

export interface ClimateNeed {
  /** When a station, by its id, was closed around a date. */
  readonly closureOf: (id: string, date: string) => Closure | undefined;
  /** Several are looked for at one station. When none has them all, the first one decides. */
  readonly elements: readonly [ElementName, ...ElementName[]];
  readonly interval: ClimateInterval;
  readonly inventories: ReadonlyMap<ElementName, Inventory>;
  /** The dates asked for, `YYYY-MM-DD`. Absent for a record, a rank or the newest values. */
  readonly period?: { readonly from: string; readonly to: string };
}

/** For climate stations, by what the inventory says about their series. */
export function climateStationRules(need: ClimateNeed): ChoiceRules {
  const { closureOf, elements, interval, inventories, period } = need;
  const now = new Date();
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
  const longRecord = (wanted: readonly ElementName[]): ChoiceRule =>
    rule(wanted, (span) => isReporting(span, interval, now) && hasYears(span, LONG_RECORD_YEARS), {
      maxKm: NEAR_KM,
      that: `still reports ${series(wanted)} and has at least ${LONG_RECORD_YEARS} years of ${wanted.length > 1 ? 'each' : 'it'}`,
    });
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
      // No 10-minute record is that long: the first ones began in November 2001.
      ...(interval === '10min' ? [] : wantedInTurn.map(longRecord)),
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
  const others = [...candidates].filter(({ id }) => id !== station.id);
  const instead = chooseStation(place ?? { point: station.point }, others, rules);
  return {
    alternatives: instead
      ? [
          { distanceKm: instead.distanceKm, station: instead.station },
          ...instead.alternatives.slice(0, MOST_ALTERNATIVES - 1),
        ].sort((a, b) => a.distanceKm - b.distanceKm)
      : [],
    because: 'This station was requested.',
    station,
    ...(place && { distanceKm: distanceKm(place.point, station.point) }),
  };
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
