/**
 * @fileoverview What a station measured of several elements over a period, how complete each one is, and the sentences that
 * say what is missing or could not be read.
 * @module services/climate/observe-station
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { hasReason, isUpstreamFailure, upstreamUnavailable } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { nextTurn } from '@/services/dwd/turns.js';
import { distanceKm } from '@/services/places/geo-point.js';
import {
  type ChosenClimateStation,
  type OtherStation,
  toOtherStation,
} from '@/services/stations/climate-station-choice.js';
import { getClimateStations } from '@/services/stations/station-index.js';
import { describeCoverage, type SeriesCoverage } from './coverage.js';
import { type DayDefinition, getDayDefinitions } from './day-definitions.js';
import {
  type ClimateInterval,
  type ElementName,
  getClimateElement,
  getClimateLayer,
} from './elements.js';
import { findNewestStep, readSeries, type SeriesReading } from './read-series.js';
import { emptyRecord, sliceRecord } from './series-record.js';
import { findNewestSoilStep, isSoilElement } from './soil-daily.js';
import { currentStep, datesOfSteps, INTERVAL_WORDS, type StepRange, toStep } from './time-steps.js';

/** One element that was read. */
export interface ElementObservation {
  /** Absent when the inventory could not be read. */
  readonly covered?: SeriesCoverage;
  /** Absent for other intervals than days, and when DWD's definitions could not be read. */
  readonly dayDefinitions?: DayDefinition[];
  readonly element: ElementName;
  /** Only for an element the station never measured: the nearest station that has it. */
  readonly nearest?: OtherStation;
  readonly reading: SeriesReading;
}

export interface StationObservations {
  /** The elements DWD did not deliver, with the reason. */
  readonly failed: ReadonlyMap<ElementName, Error>;
  /** At least one, in the order asked for. */
  readonly observed: readonly ElementObservation[];
}

export interface ObservationRequest {
  readonly chosen: ChosenClimateStation;
  readonly elements: readonly ElementName[];
  readonly interval: ClimateInterval;
  readonly now: Date;
  readonly period: StepRange;
}

/**
 * Reads the elements side by side. One that DWD does not deliver leaves the others as they are.
 * @throws McpError the first upstream failure when no element could be read
 */
export async function observeStation(
  request: ObservationRequest,
  deadline: Deadline,
): Promise<StationObservations> {
  const failed = new Map<ElementName, Error>();
  const results = await Promise.all(
    request.elements.map(async (element) => {
      try {
        return [await observeElement(element, request, deadline)];
      } catch (error) {
        if (!isUpstreamFailure(error)) throw error;
        failed.set(element, error);
        return [];
      }
    }),
  );
  const observed = results.flat();
  const [failure] = failed.values();
  if (observed.length === 0 && failure) throw failure;
  return { failed, observed };
}

async function observeElement(
  element: ElementName,
  { chosen, elements, interval, now, period }: ObservationRequest,
  deadline: Deadline,
): Promise<ElementObservation> {
  const stationId = chosen.choice.station.id;
  const isSoil = isSoilElement(element);
  const inventory = chosen.inventories.get(element);
  const series = { element, interval, now, period, span: inventory?.get(stationId), stationId };
  const isMeasured = isSoil || !inventory || series.span !== undefined;
  const together = elements.filter((name) => chosen.inventories.get(name)?.has(stationId));
  const isArchiveOnly = getClimateLayer(element, interval).property === undefined;
  const read: Promise<SeriesReading> = isMeasured
    ? readSeries({ ...series, together }, deadline)
    : Promise.resolve({
        record: emptyRecord(interval),
        source: isArchiveOnly ? 'files' : 'wfs',
      });
  const [reading, dayDefinitions] = await Promise.all([
    read,
    interval === 'day' && isMeasured && !isArchiveOnly
      ? ifReadable(
          getDayDefinitions({ element, stationId }, datesOfSteps(period, interval), deadline),
        )
      : undefined,
  ]);
  if (!isSoil && !inventory && sliceRecord(reading.record, period).steps.length === 0) {
    throw upstreamUnavailable(
      `DWD has no values of ${element} for this period, and its inventory, which tells the reason, could not be read.`,
    );
  }
  // Hours of a long period are many, and the elements of all calls can come at the same moment.
  if (interval === 'hour') await nextTurn(deadline);
  const effectiveSpan = isSoil ? reading.span : series.span;
  const hasCoverage = isSoil || inventory !== undefined;
  const covered = hasCoverage
    ? describeCoverage({ ...series, record: reading.record, span: effectiveSpan })
    : undefined;
  const nearest =
    covered?.status === 'not_measured'
      ? await findNearest(element, chosen, series, deadline)
      : undefined;
  return {
    element,
    reading,
    ...(covered && { covered }),
    ...(dayDefinitions && { dayDefinitions }),
    ...(nearest && { nearest }),
  };
}

/** The nearest station whose record of an element meets the period (or active station for dateless soil). */
async function findNearest(
  element: ElementName,
  { activeStations, choice, inventories }: ChosenClimateStation,
  { interval, period }: { interval: ClimateInterval; period: StepRange },
  deadline: Deadline,
): Promise<OtherStation | undefined> {
  const stations = await getClimateStations(deadline);
  let nearest: OtherStation | undefined;
  let nearestKm = Infinity;
  const dated = inventories.get(element);
  if (dated) {
    for (const [id, span] of dated) {
      const station = stations.get(id);
      const isOutside =
        toStep(span.first, interval) > period.to || toStep(span.last, interval) < period.from;
      if (!station || isOutside) continue;
      const km = distanceKm(choice.station.point, station.point);
      if (km >= nearestKm) continue;
      nearestKm = km;
      nearest = toOtherStation(station, km, span);
    }
    return nearest;
  }
  for (const id of activeStations.get(element) ?? []) {
    if (id === choice.station.id) continue;
    const station = stations.get(id);
    if (!station) continue;
    const km = distanceKm(choice.station.point, station.point);
    if (km >= nearestKm) continue;
    nearestKm = km;
    nearest = toOtherStation(station, km);
  }
  return nearest;
}

/** The step of the newest value of any of the elements, for a period that ends there. */
export async function findNewestOf(
  { chosen, elements, interval, now }: Omit<ObservationRequest, 'period'>,
  deadline: Deadline,
): Promise<number> {
  const stationId = chosen.choice.station.id;
  const newest = await Promise.all(
    elements.map((element) => {
      if (isSoilElement(element)) {
        return ifReadable(findNewestSoilStep(element, stationId, deadline));
      }
      const span = chosen.inventories.get(element)?.get(stationId);
      return span && findNewestStep({ element, interval, now, span, stationId }, deadline);
    }),
  );
  const known = newest.filter((step) => step !== undefined);
  return known.length > 0 ? Math.max(...known) : currentStep(now, interval);
}

/** Sentences on what is missing and why. One that holds for some of the elements only names them. */
export function describeMissing(
  observed: readonly ElementObservation[],
  { interval, stationName }: { interval: ClimateInterval; stationName: string },
): string[] {
  const elementsBySentence = new Map<string, ElementName[]>();
  for (const { covered, element } of observed) {
    for (const sentence of covered?.notices ?? []) {
      elementsBySentence.set(sentence, [...(elementsBySentence.get(sentence) ?? []), element]);
    }
  }
  const isDaily = interval === 'day';
  const neverMeasured = observed
    .filter(({ covered }) => covered?.status === 'not_measured')
    .map(({ element, nearest }) => {
      const isModelled = getClimateElement(element).observationsOnly === true;
      const lack =
        isDaily && !isModelled
          ? `${stationName} has never measured ${element}`
          : `${stationName} has no ${INTERVAL_WORDS[interval]} values of ${element}`;
      if (!nearest) return `${lack}, and no station has any for this period.`;
      const { distance_km, first, id, last, name } = nearest;
      const pronoun = isDaily && !isModelled ? 'it' : 'them';
      const dates = first !== undefined && last !== undefined ? ` from ${first} to ${last}` : '';
      return `${lack}; ${name} (${id}), ${distance_km} km away, has ${pronoun}${dates}.`;
    });
  return [
    ...neverMeasured,
    ...Array.from(elementsBySentence, ([sentence, elements]) =>
      elements.length === observed.length ? sentence : `${elements.join(', ')}: ${sentence}`,
    ),
  ];
}

/** Sentences on what DWD did not deliver. */
export function describeUnread(
  { failed, observed }: StationObservations,
  interval: ClimateInterval,
): string[] {
  const late: ElementName[] = [];
  const unreadable: ElementName[] = [];
  for (const [element, error] of failed) {
    (hasReason(error, 'upstream_timeout') ? late : unreadable).push(element);
  }
  const elementsWhere = (applies: (one: ElementObservation) => boolean | undefined) =>
    observed.filter(applies).map(({ element }) => element);

  const sentences: [ElementName[], (names: string) => string][] = [
    [
      late,
      (names) =>
        `DWD did not deliver ${names} in time; repeat the same call to get the rest, since finished parts are kept.`,
    ],
    [unreadable, (names) => `${names} could not be read from DWD.`],
    [
      elementsWhere(({ covered }) => !covered),
      (names) =>
        `DWD's inventory could not be read, so it is not known whether values of ${names} are missing.`,
    ],
    [
      elementsWhere(({ reading }) => reading.newestUnreadable),
      (names) =>
        `The file with the last hours of ${names} could not be read from DWD, so newer values may exist.`,
    ],
    [
      elementsWhere(
        ({ covered, dayDefinitions, element }) =>
          interval === 'day' &&
          getClimateLayer(element, 'day').property !== undefined &&
          !dayDefinitions &&
          covered?.status !== 'not_measured',
      ),
      (names) => `day_definitions is missing for ${names}, because DWD could not be read.`,
    ],
  ];
  return sentences.flatMap(([elements, sentence]) =>
    elements.length > 0 ? [sentence(elements.join(', '))] : [],
  );
}
