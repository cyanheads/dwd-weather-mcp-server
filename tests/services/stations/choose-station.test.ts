/**
 * @fileoverview Which station stands for a place: every rule with a candidate on each side of each limit, and the
 * sentence that says what decided. Places and stations of the real cases are rows of DWD's lists of December 2026, with
 * distances worked out apart from the server. For the limits, stations stand on a line north of the place.
 * @module tests/services/stations/choose-station.test
 */

import { describe, expect, it, vi } from 'vitest';
import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { distanceKm } from '@/services/places/geo-point.js';
import {
  type Candidate,
  type ChoicePlace,
  type ChoiceRules,
  type ClimateNeed,
  chooseEndedOwnStation,
  chooseStation,
  climateStationRules,
  FORECAST_POINT_RULES,
  findPassedOverEndedStation,
  forecastTownRules,
  keepRequested,
  REPORT_POINT_RULES,
  roundKm,
} from '@/services/stations/choose-station.js';
import type { Inventory } from '@/services/stations/inventory.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');

const KM_PER_DEGREE = (6371.0088 * Math.PI) / 180;

/** A town whose lowest ground is at 100 m, so 400 m is the highest a station may stand. */
const TOWN: ChoicePlace = { lowestGroundM: 100, point: { latitude: 50, longitude: 8 } };
/** The same point sent as coordinates. */
const POINT: ChoicePlace = { point: TOWN.point };

/** A candidate `km` north of the town. Its name is its id. */
const at = (id: string, km: number, elevationM = 100): Candidate => ({
  elevationM,
  id,
  name: id,
  point: { latitude: 50 + km / KM_PER_DEGREE, longitude: 8 },
});

/** The choice in short, the same whatever order the candidates come in. */
function choose(place: ChoicePlace, candidates: readonly Candidate[], rules: ChoiceRules) {
  const [choice, reversed] = [candidates, candidates.toReversed()].map((inOrder) => {
    const found = chooseStation(place, inOrder, rules);
    return (
      found && {
        alternatives: found.alternatives.map(({ station }) => station.id),
        because: found.because,
        id: found.station.id,
        km: roundKm(found.distanceKm),
      }
    );
  });
  expect(reversed).toEqual(choice);
  return choice;
}

const real = (
  id: string,
  name: string,
  latitude: number,
  longitude: number,
  elevationM: number,
) => ({
  elevationM,
  id,
  name,
  point: { latitude, longitude },
});

/** Oberried in the Black Forest, a valley town below the Schauinsland. */
const OBERRIED: ChoicePlace = {
  lowestGroundM: 410,
  point: { latitude: 47.9325, longitude: 7.9458 },
};
const FORECAST_POINTS = [
  real('mosmix:K2360', 'SCHAUINSLAND', 47 + 55 / 60, 7 + 55 / 60, 1205),
  real('mosmix:P0254', 'KIRCHZARTEN', 47 + 58 / 60, 7 + 57 / 60, 388),
  real('mosmix:P0484', 'HOLZSCHLAEGERMATTE', 47 + 55 / 60, 7 + 53 / 60, 1000),
  real('mosmix:Q811', 'Buchenbach', 47.96248, 7.998337, 445),
  real('mosmix:10908', 'Feldberg/Schwarzwald', 47.874842, 8.003793, 1486),
];

describe('a forecast point for a town', () => {
  it('is the one in the valley, not the nearer one on the mountain', () => {
    expect(choose(OBERRIED, FORECAST_POINTS, FORECAST_POINT_RULES)).toMatchObject({
      because:
        'Nearest forecast point, 3.8 km away; SCHAUINSLAND is nearer, but more than 300 m above the lowest ground of the place.',
      id: 'mosmix:P0254',
      km: 3.8,
    });
  });

  it('is the nearest whatever its height when coordinates were sent', () => {
    const { point } = OBERRIED;
    expect(choose({ point }, FORECAST_POINTS, FORECAST_POINT_RULES)).toEqual({
      alternatives: ['mosmix:P0254', 'mosmix:P0484', 'mosmix:Q811'],
      because: 'Nearest forecast point, 2.8 km away.',
      id: 'mosmix:K2360',
      km: 2.8,
    });
  });

  it('may stand 300 m above the lowest ground, and no more', () => {
    const rest = at('Valley', 20);
    expect(choose(TOWN, [at('Slope', 5, 400), rest], FORECAST_POINT_RULES)?.id).toBe('Slope');
    expect(choose(TOWN, [at('Slope', 5, 400.01), rest], FORECAST_POINT_RULES)?.id).toBe('Valley');
  });

  it('may stand far below the place', () => {
    const town: ChoicePlace = { ...TOWN, lowestGroundM: 900 };
    expect(choose(town, [at('Valley', 5, 100), at('Hill', 6, 900)], FORECAST_POINT_RULES)).toEqual({
      alternatives: ['Hill'],
      because: 'Nearest forecast point, 5 km away.',
      id: 'Valley',
      km: 5,
    });
  });

  it('measures the height from ground below the sea', () => {
    const marsh: ChoicePlace = { ...TOWN, lowestGroundM: -4 };
    const rest = at('Dyke', 20, 0);
    expect(choose(marsh, [at('Tower', 5, 296), rest], FORECAST_POINT_RULES)?.id).toBe('Tower');
    expect(choose(marsh, [at('Tower', 5, 296.01), rest], FORECAST_POINT_RULES)?.id).toBe('Dyke');
  });

  it('is up to 40 km away before the height stops counting', () => {
    const summit = at('Summit', 10, 401);
    expect(choose(TOWN, [summit, at('Valley', 39.999)], FORECAST_POINT_RULES)).toMatchObject({
      because:
        'Nearest forecast point, 40 km away; Summit is nearer, but more than 300 m above the lowest ground of the place.',
      id: 'Valley',
    });
    expect(choose(TOWN, [summit, at('Valley', 40.06)], FORECAST_POINT_RULES)).toEqual({
      alternatives: ['Valley'],
      because:
        'No forecast point within 40 km is at most 300 m above the lowest ground of the place, so this is the nearest, 10 km away, but it is higher than that.',
      id: 'Summit',
      km: 10,
    });
  });

  it('is the nearest of all when none is within 40 km', () => {
    expect(choose(TOWN, [at('Valley', 41), at('Far', 90)], FORECAST_POINT_RULES)).toEqual({
      alternatives: ['Far'],
      because: 'There is no forecast point within 40 km, so this is the nearest, 41 km away.',
      id: 'Valley',
      km: 41,
    });
    expect(
      choose(TOWN, [at('Summit', 41, 401), at('Valley', 42)], FORECAST_POINT_RULES),
    ).toMatchObject({
      because:
        'There is no forecast point within 40 km, so this is the nearest, 41 km away, but it is more than 300 m above the lowest ground of the place.',
      id: 'Summit',
    });
  });

  it('is nothing when there are none', () => {
    expect(choose(TOWN, [], FORECAST_POINT_RULES)).toBeUndefined();
  });
});

it('follows the same rule for current reports, and names them', () => {
  const summit = at('Summit', 10, 401);
  expect(choose(TOWN, [summit, at('Valley', 39.999)], REPORT_POINT_RULES)).toMatchObject({
    because:
      'Nearest station with current reports, 40 km away; Summit is nearer, but more than 300 m above the lowest ground of the place.',
    id: 'Valley',
  });
  expect(choose(TOWN, [summit, at('Valley', 40.06)], REPORT_POINT_RULES)?.id).toBe('Summit');
});

describe('a town of the UV index', () => {
  const RULES = forecastTownRules('town with a UV index');

  it('is the nearest that is low enough, however far', () => {
    const towns = [at('Zugspitze', 6, 2956), at('Muenchen', 480, 400)];
    expect(choose(TOWN, towns, RULES)).toEqual({
      alternatives: ['Zugspitze'],
      because:
        'Nearest town with a UV index, 480 km away; Zugspitze is nearer, but more than 600 m above the lowest ground of the place.',
      id: 'Muenchen',
      km: 480,
    });
  });

  it('may stand 600 m above the lowest ground, and no more', () => {
    const valley = at('Valley', 90, 100);
    expect(choose(TOWN, [at('Hill', 20, 700), valley], RULES)?.id).toBe('Hill');
    expect(choose(TOWN, [at('Hill', 20, 701), valley], RULES)?.id).toBe('Valley');
  });

  it('is the nearest summit when all are too high', () => {
    expect(choose(TOWN, [at('Low', 9, 701), at('High', 8, 2000)], RULES)).toMatchObject({
      because:
        'No town with a UV index is at most 600 m above the lowest ground of the place, so this is the nearest, 8 km away, but it is higher than that.',
      id: 'High',
    });
  });

  it('is the nearest for coordinates', () => {
    const towns = [at('Zugspitze', 6, 2956), at('Muenchen', 480, 400)];
    expect(choose(POINT, towns, RULES)?.id).toBe('Zugspitze');
  });
});

/** First and last value by station. */
type Spans = Readonly<Record<string, readonly [first: string, last: string]>>;

const inventoryOf = (spans: Spans): Inventory =>
  new Map(Object.entries(spans).map(([id, [first, last]]) => [id, { first, last }]));

const TODAY = '2026-12-22';
const LONG = ['1950-01-01', TODAY] as const;
const SHORT = ['2015-01-01', TODAY] as const;

/** Rules for one element unless `also` has a second one. */
const climateRules = (
  spans: Spans,
  {
    also,
    closureOf = () => undefined,
    element = 'temperature',
    interval = 'day',
    period,
    target,
  }: {
    also?: Spans;
    closureOf?: ClimateNeed['closureOf'];
    element?: ElementName;
    interval?: ClimateInterval;
    period?: readonly [from: string, to?: string];
    target?: string;
  } = {},
): ChoiceRules =>
  climateStationRules({
    closureOf,
    elements: also ? [element, 'precipitation'] : [element],
    interval,
    inventories: new Map([
      [element, inventoryOf(spans)],
      ...(also ? [['precipitation', inventoryOf(also)] as const] : []),
    ]),
    ...(period && { period: { from: period[0], to: period[1] } }),
    target,
  });

describe('a climate station for a record or a rank', () => {
  describe('of a date', () => {
    const stations = [at('Near', 4), at('Old', 9), at('Oldest', 12)];
    const spans: Spans = {
      Near: ['1990-01-01', TODAY],
      Old: ['1950-01-01', TODAY],
      Oldest: ['1900-01-01', TODAY],
    };

    it('is the nearest long record that goes back to it', () => {
      const rules = climateRules(spans, { target: '1983-07-27' });
      expect(choose(TOWN, stations, rules)).toMatchObject({
        because:
          'Nearest station that still reports daily temperature and has at least 30 years of it, back to 1983-07-27 or earlier, 9 km away.',
        id: 'Old',
      });
      const recent = climateRules(spans, { target: '2003-08-13' });
      expect(choose(TOWN, stations, recent)?.id).toBe('Near');
    });

    it('is not one that was closed on it', () => {
      const closureOf: ClimateNeed['closureOf'] = (id, date) =>
        id === 'Old' && date === '1983-07-27' ? { from: date, to: date } : undefined;
      const rules = climateRules(spans, { closureOf, target: '1983-07-27' });
      expect(choose(TOWN, stations, rules)?.id).toBe('Oldest');
    });

    it('is the nearest long record when none goes back to it', () => {
      const rules = climateRules(spans, { target: '1881-01-01' });
      expect(choose(TOWN, stations, rules)?.id).toBe('Near');
    });
  });

  it('is the nearest that still reports and has 30 years', () => {
    const stations = [at('Closed', 1), at('Short', 2), at('Other', 3), at('Long', 4)];
    const rules = climateRules({ Closed: ['1900-01-01', '2005-12-31'], Long: LONG, Short: SHORT });
    expect(choose(TOWN, stations, rules)).toEqual({
      alternatives: [],
      because:
        'Nearest station that still reports daily temperature and has at least 30 years of it, 4 km away.',
      id: 'Long',
      km: 4,
    });
  });

  it('is not asked for 30 years of 10-minute values, which no station has', () => {
    const stations = [at('Near', 5), at('Older', 6)];
    const first = { Near: '2015-01-01T00:00:00Z', Older: '2001-11-01T00:00:00Z' };
    const last = '2026-12-22T09:50:00Z';
    const rules = climateRules(
      { Near: [first.Near, last], Older: [first.Older, last] },
      { interval: '10min' },
    );
    expect(choose(TOWN, stations, rules)).toMatchObject({
      because: 'Nearest station that still reports 10-minute temperature, 5 km away.',
      id: 'Near',
    });
  });

  it('needs 30 full years, to the day', () => {
    const stations = [at('Near', 5), at('Far', 20)];
    const withNearFrom = (first: string) =>
      choose(TOWN, stations, climateRules({ Far: LONG, Near: [first, TODAY] }))?.id;
    expect(withNearFrom('1996-12-23')).toBe('Near');
    expect(withNearFrom('1996-12-24')).toBe('Far');
  });

  it('needs a value of the last 10 days', () => {
    const stations = [at('Near', 5), at('Far', 20)];
    const withNearUntil = (last: string) =>
      choose(TOWN, stations, climateRules({ Far: LONG, Near: ['1900-01-01', last] }))?.id;
    expect(withNearUntil('2026-12-14')).toBe('Near');
    expect(withNearUntil('2026-12-13')).toBe('Far');
  });

  it('is on the valley floor with a short record before it is on the summit with a long one', () => {
    const stations = [at('Summit', 5, 1500), at('Valley', 25)];
    expect(choose(TOWN, stations, climateRules({ Summit: LONG, Valley: SHORT }))).toEqual({
      alternatives: ['Summit'],
      because:
        'No station within 30 km that still reports daily temperature and has at least 30 years of it is at most 300 m above the lowest ground of the place, so this is the nearest that still reports daily temperature, 25 km away; Summit is nearer, but higher than that.',
      id: 'Valley',
      km: 25,
    });
  });

  it('may have a long record up to 30 km away', () => {
    const stations = (km: number) => [at('Near', 20), at('Long', km)];
    const rules = climateRules({ Long: LONG, Near: SHORT });
    expect(choose(TOWN, stations(29.999), rules)?.id).toBe('Long');
    expect(choose(TOWN, stations(30.06), rules)).toEqual({
      alternatives: [],
      because:
        'There is no station within 30 km that still reports daily temperature and has at least 30 years of it, so this is the nearest that still reports daily temperature, 20 km away.',
      id: 'Near',
      km: 20,
    });
  });

  it('may be on a summit only when the valley has none within 30 km', () => {
    const stations = (km: number) => [at('Summit', 12, 1500), at('Valley', km)];
    const rules = climateRules({ Summit: LONG, Valley: SHORT });
    expect(choose(TOWN, stations(29.999), rules)?.id).toBe('Valley');
    expect(choose(TOWN, stations(30.06), rules)).toEqual({
      alternatives: ['Valley'],
      because:
        'No station within 30 km that still reports daily temperature and has at least 30 years of it is at most 300 m above the lowest ground of the place, so this is the nearest that still reports daily temperature, 12 km away, but it is higher than that.',
      id: 'Summit',
      km: 12,
    });
  });

  it('is at most 100 km away', () => {
    const rules = climateRules({ Island: SHORT });
    expect(choose(TOWN, [at('Island', 99.999)], rules)).toMatchObject({
      because:
        'There is no station within 30 km that still reports daily temperature and has at least 30 years of it, so this is the nearest that still reports daily temperature, 100 km away.',
      id: 'Island',
    });
    expect(choose(TOWN, [at('Island', 100.06)], rules)).toBeUndefined();
  });

  it('is never one that stopped reporting', () => {
    const rules = climateRules({ Closed: ['1900-01-01', '1960-12-31'] });
    expect(choose(TOWN, [at('Closed', 1)], rules)).toBeUndefined();
  });

  it('is the nearest at any height for coordinates', () => {
    const stations = [at('Summit', 5, 1500), at('Valley', 6)];
    expect(choose(POINT, stations, climateRules({ Summit: LONG, Valley: LONG }))).toEqual({
      alternatives: ['Valley'],
      because:
        'Nearest station that still reports daily temperature and has at least 30 years of it, 5 km away.',
      id: 'Summit',
      km: 5,
    });
  });

  it.each([
    ['hour', 'hourly', '2026-12-14T00:00:00Z', '2026-12-13T23:00:00Z'],
    ['month', 'monthly', '2026-10', '2026-09'],
    ['year', 'yearly', '2024', '2023'],
  ] as const)('judges %s values by how often they come', (interval, word, reporting, ended) => {
    const from =
      interval === 'hour' ? '1950-01-01T00:00:00Z' : '1950-01'.slice(0, reporting.length);
    const stations = [at('Near', 5), at('Far', 20)];
    const withNearUntil = (last: string) =>
      choose(
        TOWN,
        stations,
        climateRules({ Far: [from, reporting], Near: [from, last] }, { interval }),
      );
    expect(withNearUntil(reporting)).toMatchObject({
      because: `Nearest station that still reports ${word} temperature and has at least 30 years of it, 5 km away.`,
      id: 'Near',
    });
    expect(withNearUntil(ended)?.id).toBe('Far');
  });
});

describe('a climate station for a period', () => {
  const STATIONS = [at('Near', 5), at('Closed', 10), at('Long', 20)];
  const PERIOD = ['1960-01-01', '1965-12-31'] as const;

  it('is one that covers it, whether or not it still reports', () => {
    const spans = { Closed: PERIOD, Long: LONG, Near: SHORT };
    expect(choose(TOWN, STATIONS, climateRules(spans, { period: PERIOD }))).toEqual({
      alternatives: ['Long'],
      because:
        'Nearest station that has a daily temperature record spanning 1960-01-01 to 1965-12-31, 10 km away.',
      id: 'Closed',
      km: 10,
    });
  });

  it.each([
    ['begins a day late', ['1960-01-02', '1965-12-31']],
    ['ends a day early', ['1960-01-01', '1965-12-30']],
  ] as const)('is not one that %s', (_, closed) => {
    const spans = { Closed: closed, Long: LONG, Near: SHORT };
    expect(choose(TOWN, STATIONS, climateRules(spans, { period: PERIOD }))?.id).toBe('Long');
  });

  it('is not one that was closed at its start or end, though its record goes on later', () => {
    const spans = { Closed: LONG, Long: LONG };
    const closed =
      (from: string, to: string): ClimateNeed['closureOf'] =>
      (id, date) =>
        id === 'Closed' && from <= date && date <= to ? { from, to } : undefined;
    const chosenWith = (closureOf: ClimateNeed['closureOf']) =>
      choose(TOWN, STATIONS, climateRules(spans, { closureOf, period: PERIOD }))?.id;
    expect(chosenWith(closed('1955-01-01', '1970-12-31'))).toBe('Long');
    expect(chosenWith(closed('1959-01-01', '1960-01-01'))).toBe('Long');
    expect(chosenWith(closed('1965-12-31', '1970-12-31'))).toBe('Long');
    // It has values at both ends, and the gap is shown.
    expect(chosenWith(closed('1962-01-01', '1962-12-31'))).toBe('Closed');
    expect(chosenWith(closed('1966-01-01', '1970-12-31'))).toBe('Closed');
  });

  it('is within 30 km and in the valley, or else chosen as for a record', () => {
    const spans = { Closed: PERIOD, Long: ['1990-01-01', TODAY] } as const;
    const rules = climateRules(spans, { period: PERIOD });
    expect(choose(TOWN, [at('Closed', 29.999), at('Long', 20)], rules)?.id).toBe('Closed');
    expect(choose(TOWN, [at('Closed', 30.06), at('Long', 20)], rules)).toMatchObject({
      because:
        'There is no station within 30 km that has a daily temperature record spanning 1960-01-01 to 1965-12-31, so this is the nearest that still reports daily temperature and has at least 30 years of it, 20 km away.',
      id: 'Long',
    });
    expect(choose(TOWN, [at('Closed', 5, 401), at('Long', 20)], rules)).toMatchObject({
      because:
        'No station within 30 km that has a daily temperature record spanning 1960-01-01 to 1965-12-31 is at most 300 m above the lowest ground of the place, so this is the nearest that still reports daily temperature and has at least 30 years of it, 20 km away.',
      id: 'Long',
    });
  });

  it('does not hold days against a station that none has yet', () => {
    const spans = { Late: ['1950-01-01', '2026-12-21'], Newest: ['2026-01-01', TODAY] } as const;
    const stations = [at('Late', 5), at('Newest', 10)];
    const chosenFor = (from: string, to: string) =>
      choose(TOWN, stations, climateRules(spans, { period: [from, to] }));
    expect(chosenFor('2026-12-01', '2026-12-31')).toEqual({
      alternatives: [],
      because:
        'Nearest station that has a daily temperature record spanning 2026-12-01 to the newest date published, 10 km away.',
      id: 'Newest',
      km: 10,
    });
    expect(chosenFor('2026-12-01', '2026-12-22')?.id).toBe('Newest');
    expect(chosenFor('2026-12-01', '2026-12-21')?.id).toBe('Late');
  });

  it('is chosen as for a record when no day of it is published', () => {
    const spans = { Long: LONG, Near: ['2026-01-01', TODAY] } as const;
    const rules = climateRules(spans, { period: ['2026-12-23', '2026-12-31'] });
    expect(choose(TOWN, STATIONS, rules)?.id).toBe('Long');
  });

  it('counts a month or a year as covered to its last day', () => {
    const stations = [at('Near', 5), at('Far', 20)];
    const months = (last: string) =>
      climateRules(
        { Far: ['1950-01', '2026-11'], Near: ['1950-01', last] },
        { interval: 'month', period: ['1960-01-01', '2020-02-29'] },
      );
    expect(choose(TOWN, stations, months('2020-02'))?.id).toBe('Near');
    expect(choose(TOWN, stations, months('2020-01'))?.id).toBe('Far');
    const years = (first: string) =>
      climateRules(
        { Far: ['1950', '2025'], Near: [first, '2025'] },
        { interval: 'year', period: ['1960-01-01', '2020-12-31'] },
      );
    expect(choose(TOWN, stations, years('1960'))?.id).toBe('Near');
    expect(choose(TOWN, stations, years('1961'))?.id).toBe('Far');
  });
});

describe('a climate station for a period without an end', () => {
  const FROM = '2026-11-24';
  const near = (last: string, first = '1950-01-01') =>
    ({ Far: LONG, Near: [first, last] }) as const;
  const stations = [at('Near', 5), at('Far', 20)];
  const chosenFor = (spans: Spans, from = FROM, options = {}) =>
    choose(TOWN, stations, climateRules(spans, { ...options, period: [from] }));

  it('may be late by a quarter of the days published, which the reason says', () => {
    // 29 days, November 24 to December 22.
    expect(chosenFor(near('2026-12-15'))).toEqual({
      alternatives: ['Far'],
      because:
        'Nearest station that has a daily temperature record spanning 2026-11-24 to the newest date published, delays of up to 7 days aside, 5 km away.',
      id: 'Near',
      km: 5,
    });
    expect(chosenFor(near('2026-12-14'))?.id).toBe('Far');
    // 4 days.
    expect(chosenFor(near('2026-12-21'), '2026-12-19')).toMatchObject({
      because: expect.stringContaining('delays of up to 1 day aside,'),
      id: 'Near',
    });
    expect(chosenFor(near('2026-12-20'), '2026-12-19')?.id).toBe('Far');
  });

  it('is not late at all in a period of three days or fewer', () => {
    expect(chosenFor(near('2026-12-21'), '2026-12-20')).toMatchObject({
      because:
        'Nearest station that has a daily temperature record spanning 2026-12-20 to the newest date published, 20 km away.',
      id: 'Far',
    });
    expect(chosenFor(near(TODAY), '2026-12-22')?.id).toBe('Near');
  });

  it('is at most 10 days late, however long the period', () => {
    expect(chosenFor(near('2026-12-14'), '2026-01-01')).toMatchObject({
      because: expect.stringContaining('delays of up to 10 days aside,'),
      id: 'Near',
    });
    expect(chosenFor(near('2026-12-13'), '2026-01-01')?.id).toBe('Far');
  });

  it('is the one with the newest values among those equally far away', () => {
    const spans = { Current: LONG, Late: ['1950-01-01', '2026-12-21'] } as const;
    const chosenAt = (late: number, current: number, place = TOWN) =>
      choose(
        place,
        [at('Late', late), at('Current', current)],
        climateRules(spans, { period: [FROM] }),
      );
    expect(chosenAt(5, 5)).toMatchObject({ alternatives: ['Late'], id: 'Current' });
    // Both are 5 km away in the result.
    expect(chosenAt(4.96, 5.04)).toMatchObject({
      because: expect.stringMatching(/aside, 5 km away\.$/),
      id: 'Current',
    });
    expect(chosenAt(5, 5.1)?.id).toBe('Late');
  });

  it('has a record that goes back to the start', () => {
    expect(chosenFor(near('2026-12-21', FROM))?.id).toBe('Near');
    expect(chosenFor(near('2026-12-21', '2026-11-25'))?.id).toBe('Far');
  });

  it('is not one that is closed at the start or today', () => {
    const closed =
      (on: string): ClimateNeed['closureOf'] =>
      (id, date) =>
        id === 'Near' && date === on ? { from: on, to: on } : undefined;
    const chosenWith = (on: string) =>
      chosenFor(near('2026-12-21'), FROM, { closureOf: closed(on) })?.id;
    expect(chosenWith(FROM)).toBe('Far');
    expect(chosenWith('2026-12-24')).toBe('Far');
    expect(chosenWith('2026-12-01')).toBe('Near');
  });

  it('is up to date by the month and year, where a value missing for longer is a gap', () => {
    const chosenBy = (interval: 'month' | 'year', newest: string, last: string) => {
      const first = '1950-01'.slice(0, last.length);
      return choose(
        TOWN,
        stations,
        climateRules(
          { Far: [first, newest], Near: [first, last] },
          { interval, period: ['2000-01-01'] },
        ),
      )?.id;
    };
    // It is December 24. November was over for 24 days, the year 2025 for almost a year.
    expect(chosenBy('month', '2026-11', '2026-10')).toBe('Far');
    expect(chosenBy('year', '2025', '2024')).toBe('Far');
    expect(chosenBy('month', '2026-11', '2026-11')).toBe('Near');
    // What no station has yet is not held against one, however late it is.
    expect(chosenBy('year', '2024', '2024')).toBe('Near');
  });

  it('may lack a month that is a quarter of the period, and the reason speaks of delays only then', () => {
    vi.setSystemTime('2027-01-06T09:00:00Z');
    const chosenSince = (from: string) =>
      choose(
        TOWN,
        stations,
        climateRules(
          { Far: ['1950-01', '2026-12'], Near: ['1950-01', '2026-11'] },
          { interval: 'month', period: [from] },
        ),
      );
    expect(chosenSince('2026-08-01')).toMatchObject({
      because: expect.stringContaining('newest date published, delays of up to 10 days aside,'),
      id: 'Near',
    });
    expect(chosenSince('2026-10-01')).toMatchObject({
      because: expect.stringContaining('newest date published, 20 km away.'),
      id: 'Far',
    });
  });

  it('is chosen as for a record when none has a value since the start', () => {
    expect(chosenFor(near('2026-12-21'), '2026-12-24')).toMatchObject({
      because:
        'There is no station within 30 km that has a daily temperature record spanning 2026-12-24 to the newest date published, so this is the nearest that still reports daily temperature and has at least 30 years of it, 5 km away.',
      id: 'Near',
    });
  });

  it('is held to the newest date when an end is sent', () => {
    const rules = climateRules(near('2026-12-21'), { period: [FROM, '2026-12-24'] });
    expect(choose(TOWN, stations, rules)?.id).toBe('Far');
  });
});

describe('one climate station for several elements', () => {
  /** Farther away the better it fits, so that each rule decides only once those before it find nothing. */
  const ALL_OVER_PERIOD = at('AllOverPeriod', 25);
  const FIRST_OVER_PERIOD = at('FirstOverPeriod', 24);
  const ALL_LONG = at('AllLong', 23);
  const FIRST_LONG = at('FirstLong', 22);
  const FIRST_SHORT = at('FirstShort', 21);
  const SECOND_ONLY = at('SecondOnly', 1);
  const PERIOD = ['1960-01-01', '1965-12-31'] as const;
  const SINCE_1990 = ['1990-01-01', TODAY] as const;
  const rules = () =>
    climateRules(
      {
        AllLong: SINCE_1990,
        AllOverPeriod: PERIOD,
        FirstLong: SINCE_1990,
        FirstOverPeriod: PERIOD,
        FirstShort: SHORT,
      },
      {
        also: { AllLong: SINCE_1990, AllOverPeriod: PERIOD, FirstLong: SHORT, SecondOnly: LONG },
        period: PERIOD,
      },
    );
  const BY_RULE = [ALL_OVER_PERIOD, FIRST_OVER_PERIOD, ALL_LONG, FIRST_LONG, FIRST_SHORT];
  const WITHOUT =
    'There is no station within 30 km that has a daily temperature and precipitation record spanning 1960-01-01 to 1965-12-31, so this is the nearest that';

  it.each([
    [
      0,
      'Nearest station that has a daily temperature and precipitation record spanning 1960-01-01 to 1965-12-31, 25 km away.',
    ],
    [1, `${WITHOUT} has a daily temperature record spanning 1960-01-01 to 1965-12-31, 24 km away.`],
    [
      2,
      `${WITHOUT} still reports daily temperature and precipitation and has at least 30 years of each, 23 km away.`,
    ],
    [3, `${WITHOUT} still reports daily temperature and has at least 30 years of it, 22 km away.`],
    [4, `${WITHOUT} still reports daily temperature, 21 km away.`],
  ])('follows rule %i when no station meets an earlier one', (rule, because) => {
    const left = BY_RULE.slice(rule);
    expect(choose(TOWN, [...left, SECOND_ONLY], rules())).toMatchObject({
      because,
      id: left[0]?.id,
    });
  });

  it('never is one without the first element', () => {
    expect(choose(TOWN, [SECOND_ONLY], rules())).toBeUndefined();
  });

  it('names three elements in a row', () => {
    const inventory = inventoryOf({ Long: LONG });
    const rules = climateStationRules({
      closureOf: () => undefined,
      elements: ['temperature', 'precipitation', 'sunshine'],
      interval: 'day',
      inventories: new Map([
        ['temperature', inventory],
        ['precipitation', inventory],
        ['sunshine', inventory],
      ]),
    });
    expect(choose(TOWN, [at('Long', 3)], rules)?.because).toBe(
      'Nearest station that still reports daily temperature, precipitation and sunshine and has at least 30 years of each, 3 km away.',
    );
  });
});

describe('the alternatives', () => {
  it('are the three nearest others', () => {
    const points = ['E', 'D', 'C', 'B', 'A'].map((id, index) => at(id, 5 - index));
    expect(choose(TOWN, points, FORECAST_POINT_RULES)).toMatchObject({
      alternatives: ['B', 'C', 'D'],
      id: 'A',
    });
  });

  it('keep the distance unrounded', () => {
    const [other] = chooseStation(TOWN, [at('A', 1), at('B', 2.345)], FORECAST_POINT_RULES)
      ?.alternatives ?? [expect.fail('no alternative')];
    expect(other?.distanceKm).toBeCloseTo(2.345, 9);
  });

  it('meet what the rule asks of the record and the distance', () => {
    const stations = [
      at('Chosen', 1),
      at('Closed', 2),
      at('Short', 3),
      at('Long', 29),
      at('Beyond', 31),
    ];
    const rules = climateRules({
      Beyond: LONG,
      Chosen: LONG,
      Closed: ['1900-01-01', '2000-12-31'],
      Long: LONG,
      Short: SHORT,
    });
    expect(choose(TOWN, stations, rules)?.alternatives).toEqual(['Long']);
  });
});

describe('a requested station', () => {
  const SUMMIT = at('Summit', 5, 1500);
  const STATIONS = [SUMMIT, at('Valley', 8), at('Hill', 9), at('Marsh', 10), at('Shore', 11)];

  it('is kept whatever the rules say, with its distance from the place', () => {
    const kept = keepRequested(SUMMIT, TOWN, STATIONS, FORECAST_POINT_RULES);
    expect(kept.station).toBe(SUMMIT);
    expect(kept.because).toBe('This station was requested.');
    expect(kept.distanceKm).toBeCloseTo(5, 9);
    expect(kept.alternatives.map(({ station }) => station.id)).toEqual(['Valley', 'Hill', 'Marsh']);
  });

  it('has no distance without a place, and those around itself as alternatives', () => {
    const kept = keepRequested(SUMMIT, undefined, STATIONS.toReversed(), FORECAST_POINT_RULES);
    expect(kept).not.toHaveProperty('distanceKm');
    expect(kept.because).toBe('This station was requested.');
    expect(kept.alternatives.map(({ station }) => station.id)).toEqual(['Valley', 'Hill', 'Marsh']);
    expect(kept.alternatives[0]?.distanceKm).toBeCloseTo(3, 9);
  });

  it('has its alternatives nearest first', () => {
    const [, valley, , , shore] = STATIONS;
    if (!valley || !shore) throw new Error('no such station');
    const kept = keepRequested(shore, TOWN, [SUMMIT, valley, shore], FORECAST_POINT_RULES);
    expect(kept.alternatives.map(({ station }) => station.id)).toEqual(['Summit', 'Valley']);
  });

  it('has the station that would have been chosen among them, behind three summits', () => {
    const summits = [at('A', 1, 1500), at('B', 2, 1500), at('C', 3, 1500)];
    const stations = [SUMMIT, ...summits, at('Valley', 4)];
    expect(choose(TOWN, stations, FORECAST_POINT_RULES)?.id).toBe('Valley');
    const kept = keepRequested(SUMMIT, TOWN, stations, FORECAST_POINT_RULES);
    expect(kept.alternatives.map(({ station }) => station.id)).toContain('Valley');
  });

  it('stands alone when nothing else meets a rule', () => {
    const rules = climateRules({ Summit: LONG });
    expect(keepRequested(SUMMIT, TOWN, STATIONS, rules).alternatives).toEqual([]);
    expect(keepRequested(SUMMIT, TOWN, [SUMMIT], FORECAST_POINT_RULES).alternatives).toEqual([]);
  });
});

it('rounds kilometres to one decimal', () => {
  expect([0, 0.04, 0.05, 3.849, 41, 99.96].map(roundKm)).toEqual([0, 0, 0.1, 3.8, 41, 100]);
});

describe('an ended long record of the synoptic station named as the place', () => {
  const ZUGSPITZE = real('cdc:5792', 'Zugspitze', 47.421, 10.9848, 2956);
  const EIBSEE = real('cdc:1734', 'Grainau-Eibsee', 47.456, 10.9963, 1008);
  const SYNOPTIC_PLACE: ChoicePlace = {
    point: ZUGSPITZE.point,
    resolved: { kind: 'station', name: 'Zugspitze' },
    stationId: 'cdc:5792',
  };
  const stationMap = (...list: readonly Candidate[]) => new Map(list.map((s) => [s.id, s]));

  const runSwitch = (
    place: ChoicePlace,
    candidates: readonly Candidate[],
    spans: Spans,
    opts: { element?: ElementName; interval?: ClimateInterval; target?: string } = {},
  ) => {
    const { element = 'snow_depth', interval = 'day', target } = opts;
    const need: ClimateNeed = {
      closureOf: () => undefined,
      elements: [element],
      interval,
      inventories: new Map([[element, inventoryOf(spans)]]),
      target,
    };
    const rules = climateStationRules(need);
    return chooseEndedOwnStation(place, stationMap(...candidates), need, rules);
  };

  it('switches when the record is at least 30 years, ended, and has no target or a target on or before lastDay', () => {
    const spans: Spans = {
      'cdc:1734': ['1970-01-01', TODAY],
      'cdc:5792': ['1901-01-01', '2026-02-01'],
    };
    const noTarget = runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], spans);
    expect(noTarget?.choice.station.id).toBe('cdc:5792');
    expect(noTarget?.choice.because).toBe(
      'This is the station named as the place; its daily snow_depth record ended on 2026-02-01.',
    );
    expect(noTarget?.choice.alternatives.map(({ station }) => station.id)).toEqual(['cdc:1734']);
    expect(noTarget?.span).toEqual({ first: '1901-01-01', last: '2026-02-01' });

    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], spans, { target: '2026-02-01' })?.choice
        .station.id,
    ).toBe('cdc:5792');
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], spans, { target: '2026-02-02' }),
    ).toBeUndefined();
  });

  it('switches even when no reporting station exists within 100 km, with empty alternatives', () => {
    const spans: Spans = { 'cdc:5792': ['1901-01-01', '2026-02-01'] };
    const result = runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE], spans);
    expect(result?.choice.station.id).toBe('cdc:5792');
    expect(result?.choice.alternatives).toEqual([]);
  });

  it.each([
    ['a town (no stationId)', { lowestGroundM: 700, name: 'Zugspitze', point: ZUGSPITZE.point }],
    [
      'a village (no stationId)',
      {
        lowestGroundM: 2956,
        resolved: { kind: 'station', name: 'Zugspitze' },
        point: ZUGSPITZE.point,
      },
    ],
    [
      'a synoptic station absent from the climate station map',
      { ...SYNOPTIC_PLACE, stationId: 'cdc:99999' },
    ],
  ] as const)('never switches for %s', (_, place) => {
    const spans: Spans = {
      'cdc:1734': ['1970-01-01', TODAY],
      'cdc:5792': ['1901-01-01', '2026-02-01'],
    };
    expect(runSwitch(place, [ZUGSPITZE, EIBSEE], spans)).toBeUndefined();
  });

  it('does not switch when the own record is under 30 years, still reporting, or absent', () => {
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], {
        'cdc:1734': ['1970-01-01', TODAY],
        'cdc:5792': ['2000-01-01', '2026-02-01'],
      }),
    ).toBeUndefined();
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], {
        'cdc:1734': ['1970-01-01', TODAY],
        'cdc:5792': ['1901-01-01', TODAY],
      }),
    ).toBeUndefined();
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], {
        'cdc:1734': ['1970-01-01', TODAY],
      }),
    ).toBeUndefined();
  });

  it('compares target against lastDay for month and year intervals', () => {
    const monthSpans: Spans = {
      'cdc:1734': ['1970-01', '2026-11'],
      'cdc:5792': ['1901-01', '2025-09'],
    };
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], monthSpans, {
        element: 'sunshine',
        interval: 'month',
        target: '2025-09-01',
      })?.choice.station.id,
    ).toBe('cdc:5792');
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], monthSpans, {
        element: 'sunshine',
        interval: 'month',
        target: '2025-10-01',
      }),
    ).toBeUndefined();

    const yearSpans: Spans = {
      'cdc:1734': ['1970', '2025'],
      'cdc:5792': ['1901', '2023'],
    };
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], yearSpans, {
        element: 'sunshine',
        interval: 'year',
        target: '2023-01-01',
      })?.choice.station.id,
    ).toBe('cdc:5792');
    expect(
      runSwitch(SYNOPTIC_PLACE, [ZUGSPITZE, EIBSEE], yearSpans, {
        element: 'sunshine',
        interval: 'year',
        target: '2024-01-01',
      }),
    ).toBeUndefined();
  });
});

describe('a passed-over ended station to name in notice', () => {
  const stationMap = (...list: readonly Candidate[]) => new Map(list.map((s) => [s.id, s]));

  it('for a synoptic place checks elements in order and returns the first ended element when unused', () => {
    const zug = real('cdc:5792', 'Zugspitze', 47.421, 10.9848, 2956);
    const garmisch = real('cdc:1550', 'Garmisch-Partenkirchen', 47.483, 11.0621, 719);
    const place: ChoicePlace = { point: zug.point, stationId: 'cdc:5792' };
    const inventories = new Map<ElementName, Inventory>([
      ['temperature_max', inventoryOf({ 'cdc:1550': LONG, 'cdc:5792': LONG })],
      ['snow_depth', inventoryOf({ 'cdc:1550': LONG, 'cdc:5792': ['1901-01-01', '2026-02-01'] })],
    ]);
    const stations = stationMap(zug, garmisch);

    expect(
      findPassedOverEndedStation(place, { distanceKm: 8.9, station: garmisch }, stations, {
        elements: ['temperature_max', 'snow_depth'],
        interval: 'day',
        inventories,
      }),
    ).toEqual({
      element: 'snow_depth',
      span: { first: '1901-01-01', last: '2026-02-01' },
      station: zug,
    });

    expect(
      findPassedOverEndedStation(place, { distanceKm: 8.9, station: garmisch }, stations, {
        elements: ['snow_depth', 'temperature_max'],
        interval: 'day',
        inventories,
      }),
    ).toMatchObject({ element: 'snow_depth', station: zug });

    // No notice when the synoptic station itself was chosen.
    expect(
      findPassedOverEndedStation(place, { distanceKm: 0, station: zug }, stations, {
        elements: ['snow_depth'],
        interval: 'day',
        inventories,
      }),
    ).toBeUndefined();

    // Fails safely when stationId is absent from the climate stations map.
    expect(
      findPassedOverEndedStation(
        { point: zug.point, stationId: 'cdc:7377' },
        { distanceKm: 8.9, station: garmisch },
        stations,
        { elements: ['snow_depth'], interval: 'day', inventories },
      ),
    ).toBeUndefined();
  });

  it('for a town checks unrounded distance, 5 km proximity, 20 km name cap, height, length and earlier start', () => {
    const place: ChoicePlace = { lowestGroundM: 100, name: 'Grünow', point: TOWN.point };
    const chosen = at('Chosen', 45);
    const endedSpan = ['1930-01-01', '2008-10-31'] as const;
    const chosenSpan = ['1960-01-01', TODAY] as const;

    const find = (
      candidates: readonly Candidate[],
      spans: Spans,
      overridePlace: ChoicePlace = place,
      chosenDist = 45,
    ) => {
      const need = {
        elements: ['temperature_max'] as const,
        interval: 'day' as const,
        inventories: new Map<ElementName, Inventory>([['temperature_max', inventoryOf(spans)]]),
      };
      const fwd = findPassedOverEndedStation(
        overridePlace,
        { distanceKm: chosenDist, station: chosen },
        stationMap(chosen, ...candidates),
        need,
      );
      const rev = findPassedOverEndedStation(
        overridePlace,
        { distanceKm: chosenDist, station: chosen },
        stationMap(...candidates.toReversed(), chosen),
        need,
      );
      expect(rev).toEqual(fwd);
      return fwd;
    };

    // Within 5 km regardless of name; beyond 5 km without name match excluded.
    expect(find([at('Other', 4.999)], { Chosen: chosenSpan, Other: endedSpan })?.station.id).toBe(
      'Other',
    );
    expect(find([at('Other', 5.01)], { Chosen: chosenSpan, Other: endedSpan })).toBeUndefined();

    // Name match works up to 20 km (OWN_STATION_KM), rejected beyond 20 km (Grünow 41.39 km).
    const sameNameAt = (km: number): Candidate => ({ ...at('Own', km), name: 'Grünow' });
    expect(find([sameNameAt(19.999)], { Chosen: chosenSpan, Own: endedSpan })?.station.id).toBe(
      'Own',
    );
    expect(find([sameNameAt(20.01)], { Chosen: chosenSpan, Own: endedSpan })).toBeUndefined();
    expect(find([sameNameAt(41.39)], { Chosen: chosenSpan, Own: endedSpan })).toBeUndefined();

    // Unrounded distance strictly nearer than chosen (Frankfurt am Main: 1.9555 km < 2.0061 km).
    const frankfurtPlace: ChoicePlace = {
      lowestGroundM: 90,
      name: 'Frankfurt am Main',
      point: TOWN.point,
    };
    const atChosen = at('Equal', 2.0061);
    const exactChosenDist = distanceKm(TOWN.point, atChosen.point);
    expect(
      find(
        [at('Older', 1.9555)],
        { Chosen: chosenSpan, Older: endedSpan },
        frankfurtPlace,
        exactChosenDist,
      )?.station.id,
    ).toBe('Older');
    expect(
      find([atChosen], { Chosen: chosenSpan, Equal: endedSpan }, frankfurtPlace, exactChosenDist),
    ).toBeUndefined();

    // Height > 300 m above lowestGroundM excluded (Hohenpeißenberg); bare coordinates ignore height.
    expect(find([at('Summit', 2, 401)], { Chosen: chosenSpan, Summit: endedSpan })).toBeUndefined();
    expect(find([at('Slope', 2, 400)], { Chosen: chosenSpan, Slope: endedSpan })?.station.id).toBe(
      'Slope',
    );
    expect(
      find(
        [at('Summit', 2, 401)],
        { Chosen: chosenSpan, Summit: endedSpan },
        { point: TOWN.point, resolved: { kind: 'point', name: '50, 8' } },
      )?.station.id,
    ).toBe('Summit');

    // Must start strictly before chosen (Freiburg cdc:1447 starts 1947 vs cdc:1443 1881).
    expect(
      find([at('Later', 2)], {
        Chosen: ['1881-01-01', TODAY],
        Later: ['1947-01-01', '1985-06-30'],
      }),
    ).toBeUndefined();
    expect(
      find([at('Same', 2)], { Chosen: ['1947-01-01', TODAY], Same: ['1947-01-01', '1985-06-30'] }),
    ).toBeUndefined();

    // Must have >= 30 years and not be reporting.
    expect(
      find([at('Short', 2)], { Chosen: chosenSpan, Short: ['1950-01-01', '1979-12-30'] }),
    ).toBeUndefined();
    expect(
      find([at('Active', 2)], { Active: ['1900-01-01', TODAY], Chosen: chosenSpan }),
    ).toBeUndefined();

    // Nearest qualifying candidate wins.
    expect(
      find([at('Farther', 4), at('Nearer', 2)], {
        Chosen: chosenSpan,
        Farther: endedSpan,
        Nearer: endedSpan,
      })?.station.id,
    ).toBe('Nearer');
  });
});
