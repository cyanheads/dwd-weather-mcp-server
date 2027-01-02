/**
 * @fileoverview Which stations are set side by side, where each stood in the period, and the one request that reads the
 * values of all of them.
 * @module tests/services/climate/station-set.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readValues } from '@/services/climate/series-record.js';
import {
  type SetInterval,
  type StationSelection,
  type StationsOfPeriod,
  selectStations,
} from '@/services/climate/station-set.js';
import { type StepRange, stepText, toStep } from '@/services/climate/time-steps.js';
import { distanceKm, type GeoPoint } from '@/services/places/geo-point.js';
import { findState } from '@/services/places/regions.js';
import type { RecordSpan } from '@/services/stations/inventory.js';
import type { ClimateStation, StationSite } from '@/services/stations/station-index.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  type Measurements,
  measurementAnswer,
  measurementQueries,
  readCondition,
  seededRandom,
  valuesAnswer,
} from '../../helpers/measurement-server.js';
import { northOf } from '../../helpers/points-around.js';
import { CLIMATE, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

const AHRBRUECK: GeoPoint = { latitude: 50.4838, longitude: 6.9845 };

const range = (from: string, to: string, interval: SetInterval): StepRange => ({
  from: toStep(from, interval),
  to: toStep(to, interval),
});

interface StationInput {
  readonly name?: string;
  /** Sites as `[from, to, kilometres north of Ahrbrück]`. One for all time, at Ahrbrück, when left out. */
  readonly sites?: readonly (readonly [from: string, to: string, km: number])[];
  /** First and last value. A station without it never measured the element. */
  readonly span?: readonly [first: string, last: string];
}

function toStation(id: string, { name = id, sites }: StationInput): ClimateStation {
  const placed = (sites ?? [['1900-01-01', '2026-12-31', 0] as const]).map(
    ([from, to, km], index): StationSite => ({
      elevationM: 100 + index,
      from,
      point: northOf(AHRBRUECK, km),
      to,
    }),
  );
  const latest = placed.at(-1);
  if (!latest) throw new Error(`${id} has no site.`);
  return { elevationM: latest.elevationM, id, name, point: latest.point, sites: placed };
}

/** What the lists of DWD say about some stations, by `cdc:` id. */
function listsOf(inputs: Readonly<Record<string, StationInput>>) {
  const entries = Object.entries(inputs);
  return {
    inventory: new Map(
      entries.flatMap(([id, { span }]): [string, RecordSpan][] =>
        span ? [[id, { first: span[0], last: span[1] }]] : [],
      ),
    ),
    stations: new Map(entries.map(([id, input]) => [id, toStation(id, input)])),
  };
}

const circle = (radiusKm = 30): StationSelection => ({ by: 'circle', point: AHRBRUECK, radiusKm });
const idsOf = (list: StationsOfPeriod['listed'] | StationsOfPeriod['outsideRecord']): string[] =>
  list.map(({ station }) => station.id);

const FLOOD = range('2021-07-12', '2021-07-17', 'day');

describe('a station belongs in a period', () => {
  const listed = (span: readonly [string, string], period: StepRange, interval: SetInterval) => {
    const found = selectStations(circle(), listsOf({ 'cdc:1': { span } }), period, interval);
    expect(idsOf(found.listed).length + idsOf(found.outsideRecord).length).toBe(1);
    return found.listed.length === 1;
  };

  it.each<[string, string, string, boolean]>([
    ['ends on its first day', '1941-01-01', '2021-07-12', true],
    ['ended the day before', '1941-01-01', '2021-07-11', true],
    ['ended 10 days before', '1941-01-01', '2021-07-02', true],
    ['ended 11 days before', '1941-01-01', '2021-07-01', false],
    ['begins on its last day', '2021-07-17', '2026-12-23', true],
    ['begins the day after', '2021-07-18', '2026-12-23', false],
    ['begins and ends inside', '2021-07-14', '2021-07-15', true],
  ])('of days when its record %s', (_, first, last, expected) => {
    expect(listed([first, last], FLOOD, 'day')).toBe(expected);
  });

  it.each<[string, string, string, boolean]>([
    ['ended the month before', '1941-01', '2021-06', true],
    ['ended two months before', '1941-01', '2021-05', false],
    ['begins in its last month', '2021-09', '2026-11', true],
    ['begins the month after', '2021-10', '2026-11', false],
  ])('of months when its record %s', (_, first, last, expected) => {
    expect(listed([first, last], range('2021-07', '2021-09', 'month'), 'month')).toBe(expected);
  });

  it.each<[string, string, string, boolean]>([
    ['ended the year before', '1941', '2017', true],
    ['ended two years before', '1941', '2016', false],
    ['begins in its last year', '2020', '2025', true],
    ['begins the year after', '2021', '2025', false],
  ])('of years when its record %s', (_, first, last, expected) => {
    expect(listed([first, last], range('2018', '2020', 'year'), 'year')).toBe(expected);
  });

  it.each<[string, string, string, boolean]>([
    ['ended the hour before', '2004-06-01T00:00:00Z', '2021-07-13T22:00:00Z', true],
    ['ended 9 days before', '2004-06-01T00:00:00Z', '2021-07-04T12:00:00Z', true],
    ['ended 12 days before', '2004-06-01T00:00:00Z', '2021-07-01T12:00:00Z', false],
    ['begins with its last hour', '2021-07-14T22:00:00Z', '2026-12-23T23:00:00Z', true],
    ['begins the hour after', '2021-07-14T23:00:00Z', '2026-12-23T23:00:00Z', false],
  ])('of hours when its record %s', (_, first, last, expected) => {
    const day = range('2021-07-13T23:00:00Z', '2021-07-14T22:00:00Z', 'hour');
    expect(listed([first, last], day, 'hour')).toBe(expected);
  });

  it.each<[string, string, string, boolean]>([
    ['ended the 10-minute step before', '2001-11-01T00:00:00Z', '2026-12-30T22:50:00Z', true],
    [
      'ended 2 days before (lagging inventory)',
      '2001-11-01T00:00:00Z',
      '2026-12-28T23:50:00Z',
      true,
    ],
    ['ended 10 days before', '2001-11-01T00:00:00Z', '2026-12-20T23:50:00Z', true],
    ['ended 11 days before', '2001-11-01T00:00:00Z', '2026-12-19T23:50:00Z', false],
    ['begins with its last 10-minute step', '2026-12-31T00:00:00Z', '2026-12-31T23:50:00Z', true],
    ['begins the 10-minute step after', '2026-12-31T00:10:00Z', '2026-12-31T23:50:00Z', false],
  ])('of 10-minute values when its record %s', (_, first, last, expected) => {
    const window = range('2026-12-30T23:00:00Z', '2026-12-31T00:00:00Z', '10min');
    expect(listed([first, last], window, '10min')).toBe(expected);
  });
});

const OPEN = ['1941-01-01', '2026-12-23'] as const;

const moving = listsOf({
  'cdc:1': {
    sites: [
      ['1941-01-01', '2021-07-12', 1],
      ['2021-07-13', '2021-07-14', 40],
      ['2021-07-15', '2021-07-16', 3],
      ['2021-07-17', '2026-12-31', 50],
    ],
    span: OPEN,
  },
  'cdc:2': { sites: [['1941-01-01', '2026-12-31', 2]], span: OPEN },
});

it('uses the final site for an explicit id and keeps the order across a move', () => {
  const selection = { by: 'list', stations: [...moving.stations.values()] } as const;
  const { listed } = selectStations(selection, moving, FLOOD, 'day');
  expect(idsOf(listed)).toEqual(['cdc:1', 'cdc:2']);
  expect(listed[0]?.site.elevationM).toBe(103);
});

it('sorts by the last site inside the circle even after a second move out', () => {
  const { listed } = selectStations(circle(), moving, FLOOD, 'day');
  expect(idsOf(listed)).toEqual(['cdc:2', 'cdc:1']);
  expect(listed[1]?.distanceKm).toBeCloseTo(3);
  expect(listed[1]?.site.elevationM).toBe(102);
  expect(listed[1]?.outside).toEqual([
    { from: '2021-07-13', to: '2021-07-14' },
    { from: '2021-07-17', to: '2021-07-17' },
  ]);
});

describe('the stations of a circle', () => {
  it('come nearest first, whatever the order of the inventory, and by name at one distance', () => {
    const at = (km: number, name?: string): StationInput => ({
      sites: [['1900-01-01', '2026-12-31', km]],
      span: OPEN,
      ...(name !== undefined && { name }),
    });
    const inputs = {
      'cdc:1': at(12),
      'cdc:2': at(-3),
      'cdc:3': at(29.9),
      'cdc:4': at(5, 'Ohlsbach'),
      'cdc:5': at(5, 'Öhringen'),
      'cdc:6': at(5, 'Oberstdorf'),
      'cdc:7': at(5, 'Pforzheim'),
    };
    const nearestFirst = ['cdc:2', 'cdc:6', 'cdc:4', 'cdc:5', 'cdc:7', 'cdc:1', 'cdc:3'];
    for (const entries of [Object.entries(inputs), Object.entries(inputs).reverse()]) {
      const found = selectStations(circle(), listsOf(Object.fromEntries(entries)), FLOOD, 'day');
      expect(idsOf(found.listed)).toEqual(nearestFirst);
      expect(found.listed.map(({ distanceKm: km }) => km?.toFixed(1))).toEqual([
        '3.0',
        '5.0',
        '5.0',
        '5.0',
        '5.0',
        '12.0',
        '29.9',
      ]);
      expect(found).not.toHaveProperty('nearest');
      expect(found).not.toHaveProperty('unplaced');
    }
  });

  it('reach to the radius itself', () => {
    const lists = listsOf({
      'cdc:1': { sites: [['1900-01-01', '2026-12-31', 20]], span: OPEN },
      'cdc:2': { sites: [['1900-01-01', '2026-12-31', 20.001]], span: OPEN },
    });
    const radiusKm = distanceKm(AHRBRUECK, northOf(AHRBRUECK, 20));
    expect(idsOf(selectStations(circle(radiusKm), lists, FLOOD, 'day').listed)).toEqual(['cdc:1']);
    expect(idsOf(selectStations(circle(radiusKm - 1e-6), lists, FLOOD, 'day').listed)).toEqual([]);
  });

  it('are those that stood in it during the period, not today', () => {
    const lists = listsOf({
      // Moved out of the circle in 2022.
      'cdc:1': {
        sites: [
          ['1941-01-01', '2021-12-31', 8],
          ['2022-01-01', '2026-12-31', 80],
        ],
        span: OPEN,
      },
      // Moved into it in 2022.
      'cdc:2': {
        sites: [
          ['1941-01-01', '2021-12-31', 90],
          ['2022-01-01', '2026-12-31', 4],
        ],
        span: OPEN,
      },
      // Moved on 15 July: the site it had last counts.
      'cdc:3': {
        sites: [
          ['1941-01-01', '2021-07-14', 95],
          ['2021-07-15', '2021-07-31', 6],
          ['2021-08-01', '2026-12-31', 97],
        ],
        span: OPEN,
      },
    });
    const { listed, outsideRecord } = selectStations(circle(), lists, FLOOD, 'day');
    expect(idsOf(listed)).toEqual(['cdc:3', 'cdc:1']);
    expect(listed.map(({ site }) => site.elevationM)).toEqual([101, 100]);
    expect(listed[1]?.site.point).toEqual(northOf(AHRBRUECK, 8));
    expect(outsideRecord).toEqual([]);
  });

  it('stand at the latest site when DWD has none for the period', () => {
    const lists = listsOf({
      'cdc:1': { sites: [['2022-01-01', '2026-12-31', 7]], span: OPEN },
    });
    const [only] = selectStations(circle(), lists, FLOOD, 'day').listed;
    expect(only?.site.point).toEqual(northOf(AHRBRUECK, 7));
  });

  it('are apart from those that were closed between two sites for all of the period', () => {
    const between = (closedOn: string, openedOn: string): StationInput => ({
      sites: [
        ['1941-01-01', closedOn, 3],
        [openedOn, '2026-12-31', 5],
      ],
      span: OPEN,
    });
    const lists = listsOf({
      'cdc:1': between('2002-03-31', '2022-03-10'),
      'cdc:2': between('2021-07-01', '2021-07-18'),
      // A gauge that failed up to 10 days before the period belongs in it, as one without a later site does.
      'cdc:3': between('2021-07-02', '2021-12-01'),
      'cdc:4': between('2002-03-31', '2021-07-17'),
      'cdc:5': between('2021-07-12', '2022-03-10'),
    });
    const { listed, outsideRecord } = selectStations(circle(), lists, FLOOD, 'day');
    expect(idsOf(listed).toSorted()).toEqual(['cdc:3', 'cdc:4', 'cdc:5']);
    expect(outsideRecord.map(({ closure, station }) => [station.id, closure])).toEqual([
      ['cdc:1', { from: '2002-04-01', to: '2022-03-09' }],
      ['cdc:2', { from: '2021-07-02', to: '2021-07-17' }],
    ]);
    // A list gives the same answer.
    const stations = [...lists.stations.values()];
    const asked = selectStations({ by: 'list', stations }, lists, FLOOD, 'day');
    expect(idsOf(asked.outsideRecord)).toEqual(['cdc:1', 'cdc:2']);
  });

  it('are apart from those whose record does not reach the period', () => {
    const lists = listsOf({
      'cdc:1': { span: OPEN },
      'cdc:2': { span: ['1931-01-01', '1999-12-31'] },
      'cdc:3': {},
      'cdc:4': { sites: [['1900-01-01', '2026-12-31', 50]], span: ['1931-01-01', '1999-12-31'] },
    });
    const found = selectStations(circle(), lists, FLOOD, 'day');
    expect(idsOf(found.listed)).toEqual(['cdc:1']);
    // The third never measured the element, and the fourth stands outside the circle.
    expect(idsOf(found.outsideRecord)).toEqual(['cdc:2']);
  });

  it('give way to the nearest one of the period outside when there is none', () => {
    const at = (km: number, span: readonly [string, string]): StationInput => ({
      sites: [['1900-01-01', '2026-12-31', km]],
      span,
    });
    const lists = listsOf({
      'cdc:1': at(70, OPEN),
      'cdc:2': at(45, OPEN),
      'cdc:3': at(35, ['1931-01-01', '1999-12-31']),
      'cdc:4': at(10, ['1931-01-01', '1999-12-31']),
    });
    const found = selectStations(circle(), lists, FLOOD, 'day');
    expect(found.listed).toEqual([]);
    expect(found.nearest?.station.id).toBe('cdc:2');
    expect(found.nearest?.distanceKm).toBeCloseTo(45, 2);
    expect(idsOf(found.outsideRecord)).toEqual(['cdc:4']);
  });
});

describe('the stations of a list', () => {
  const lists = listsOf({
    'cdc:1': { span: OPEN },
    'cdc:2': { span: OPEN },
    'cdc:3': { span: ['1931-01-01', '1999-12-31'] },
    'cdc:4': {},
    'cdc:5': { span: OPEN },
  });
  const select = (...ids: readonly string[]) => {
    const stations = ids.flatMap((id) => lists.stations.get(id) ?? []);
    return selectStations({ by: 'list', stations }, lists, FLOOD, 'day');
  };

  it('keep the order they were sent in, each once', () => {
    const found = select('cdc:5', 'cdc:1', 'cdc:5', 'cdc:2', 'cdc:1');
    expect(idsOf(found.listed)).toEqual(['cdc:5', 'cdc:1', 'cdc:2']);
    expect(found.listed.every((one) => !('distanceKm' in one))).toBe(true);
  });

  it('are told apart from those without values, with their record', () => {
    const found = select('cdc:4', 'cdc:2', 'cdc:3');
    expect(idsOf(found.listed)).toEqual(['cdc:2']);
    expect(found.outsideRecord.map(({ span, station }) => [station.id, span])).toEqual([
      ['cdc:4', undefined],
      ['cdc:3', { first: '1931-01-01', last: '1999-12-31' }],
    ]);
  });
});

describe('the stations of a state', () => {
  const state = findState('BW');
  if (!state) throw new Error('There is no such state');
  /** Everything south of 50.6° is in the state. */
  const selection: StationSelection = {
    by: 'state',
    state,
    stateOf: ({ point }) => (point.latitude < 50.6 ? state : undefined),
  };

  it('come in the order of the German alphabet', () => {
    const names = ['Zwiefalten', 'Überlingen', 'Ulm', 'Öhringen', 'Ohlsbach', 'Ottobeuren', 'Ähn'];
    const inputs = names.map((name, index): [string, StationInput] => [
      `cdc:${index + 1}`,
      { name, span: OPEN },
    ]);
    for (const entries of [inputs, inputs.toReversed()]) {
      const found = selectStations(selection, listsOf(Object.fromEntries(entries)), FLOOD, 'day');
      expect(found.listed.map(({ station }) => station.name)).toEqual([
        'Ähn',
        'Ohlsbach',
        'Öhringen',
        'Ottobeuren',
        'Überlingen',
        'Ulm',
        'Zwiefalten',
      ]);
    }
  });

  it('are those that stood in it during the period', () => {
    const lists = listsOf({
      'cdc:1': {
        sites: [
          ['1941-01-01', '2021-12-31', 5],
          ['2022-01-01', '2026-12-31', 80],
        ],
        span: OPEN,
      },
      'cdc:2': {
        sites: [
          ['1941-01-01', '2021-12-31', 80],
          ['2022-01-01', '2026-12-31', 5],
        ],
        span: OPEN,
      },
      'cdc:3': { span: ['1931-01-01', '1999-12-31'] },
    });
    const found = selectStations(selection, lists, FLOOD, 'day');
    expect(idsOf(found.listed)).toEqual(['cdc:1']);
    expect(idsOf(found.outsideRecord)).toEqual(['cdc:3']);
  });

  it('come with the ids of those in the period that DWD gives no place for', () => {
    const { inventory, stations } = listsOf({
      'cdc:1': { span: OPEN },
      'cdc:5171': { span: ['1951-01-01', '2002-10-16'] },
      'cdc:6000': { span: ['1951-01-01', '2021-07-12'] },
    });
    stations.delete('cdc:5171');
    stations.delete('cdc:6000');
    const select = (chosen: StationSelection) =>
      selectStations(chosen, { inventory, stations }, FLOOD, 'day');
    expect(select(selection).unplaced).toEqual(['cdc:6000']);
    expect(select(circle())).not.toHaveProperty('unplaced');
  });
});

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let set: typeof import('@/services/climate/station-set.js');
beforeEach(async () => {
  vi.resetModules();
  set = await import('@/services/climate/station-set.js');
});

const serve = (measurements: Measurements, count = 1): void => {
  const answer = measurementAnswer(measurements, { random: seededRandom(16) });
  dwd.answer(CLIMATE, ...times(count, answer));
};

/** The values read, as `time value` by station. */
async function read(
  series: Parameters<typeof set.readStationSet>[0],
  ids: readonly string[],
  period: StepRange,
): Promise<Record<string, string[]>> {
  const records = await set.readStationSet(series, ids, period, startCall().deadline);
  return Object.fromEntries(
    Array.from(records, ([id, record]) => [
      id,
      Array.from(
        readValues(record),
        ({ step, value }) => `${stepText(step, series.interval)} ${value}`,
      ),
    ]),
  );
}

const RAIN = { element: 'precipitation', interval: 'day' } as const;
const RAIN_TEN_MIN = { element: 'precipitation', interval: '10min' } as const;
const RAIN_HOURS = { element: 'precipitation', interval: 'hour' } as const;
const RAIN_MONTHS = { element: 'precipitation', interval: 'month' } as const;
const RAIN_YEARS = { element: 'precipitation', interval: 'year' } as const;

describe('the values of a set', () => {
  const row = (code: string, stamp: string, value: number): MeasuredRow => ({ code, stamp, value });

  it('are those of each station and day, from rows in any order', async () => {
    const rows = ['105', '3490', '4219'].flatMap((code, station) =>
      [11, 12, 13, 14, 15, 16, 17, 18].map((day) =>
        row(code, `2021-07-${day}`, day + (station + 1) / 10),
      ),
    );
    serve({ P1D_RR: [...rows, row('6327', '2021-07-12', 99)] });
    const period = range('2021-07-12', '2021-07-14', 'day');
    expect(await read(RAIN, ['cdc:4219', 'cdc:105'], period)).toEqual({
      'cdc:105': ['2021-07-12 12.1', '2021-07-13 13.1', '2021-07-14 14.1'],
      'cdc:4219': ['2021-07-12 12.3', '2021-07-13 13.3', '2021-07-14 14.3'],
    });
  });

  it('are empty for a station without a row, not lacking it', async () => {
    serve({ P1D_RR: [row('105', '2021-07-12', 0)] });
    expect(await read(RAIN, ['cdc:105', 'cdc:3490'], FLOOD)).toEqual({
      'cdc:105': ['2021-07-12 0'],
      'cdc:3490': [],
    });
  });

  it('lack a row without a number', async () => {
    const empty = { code: '105', stamp: '2021-07-13', value: '' };
    serve({ P1D_RR: [row('105', '2021-07-12', 5), empty] });
    expect(await read(RAIN, ['cdc:105'], FLOOD)).toEqual({ 'cdc:105': ['2021-07-12 5'] });
  });

  it('take in snow, whose days are stamped at six or seven', async () => {
    serve({
      P1D_SH: ['11T07', '12T06', '13T07', '14T06', '15T06'].map((day) =>
        row('1346', `2021-02-${day}:00:00`, Number(day.slice(0, 2))),
      ),
    });
    const period = range('2021-02-12', '2021-02-14', 'day');
    expect(await read({ element: 'snow_depth', interval: 'day' }, ['cdc:1346'], period)).toEqual({
      'cdc:1346': ['2021-02-12 12', '2021-02-13 13', '2021-02-14 14'],
    });
  });

  it('are those of whole months and years', async () => {
    serve(
      {
        P1M_RR: ['2020-11', '2020-12', '2021-01', '2021-02'].map((month, index) =>
          row('105', `${month}-01`, index),
        ),
        P1Y_RR: ['2018', '2019', '2020', '2021'].map((year, index) =>
          row('105', `${year}-01-01`, index),
        ),
      },
      2,
    );
    const months = range('2020-12', '2021-01', 'month');
    expect(await read(RAIN_MONTHS, ['cdc:105'], months)).toEqual({
      'cdc:105': ['2020-12 1', '2021-01 2'],
    });
    const years = range('2019', '2020', 'year');
    expect(await read(RAIN_YEARS, ['cdc:105'], years)).toEqual({
      'cdc:105': ['2019 1', '2020 2'],
    });
  });

  it('are those of the hours asked for, both ends included', async () => {
    const hours = Array.from({ length: 8 }, (_, index) => 20 + index);
    serve({
      PT1H_RR: hours.map((hour) =>
        row('105', new Date(Date.UTC(2021, 6, 13, hour)).toISOString().slice(0, 19), hour),
      ),
    });
    const period = range('2021-07-13T22:00:00Z', '2021-07-14T01:00:00Z', 'hour');
    expect(await read(RAIN_HOURS, ['cdc:105'], period)).toEqual({
      'cdc:105': [
        '2021-07-13T22:00:00Z 22',
        '2021-07-13T23:00:00Z 23',
        '2021-07-14T00:00:00Z 24',
        '2021-07-14T01:00:00Z 25',
      ],
    });
  });

  it('come in the unit of the result', async () => {
    serve({ P1D_F_X: [row('105', '2021-07-14', 12.3)] });
    const gusts = { element: 'wind_gust_max', interval: 'day' } as const;
    // 12.3 m/s times 3.6 is 44.28 km/h.
    expect(await read(gusts, ['cdc:105'], FLOOD)).toEqual({ 'cdc:105': ['2021-07-14 44.3'] });
  });

  it('are those of 10-minute steps across UTC midnight, both ends included', async () => {
    const stamps = [
      '2026-12-23T23:30:00',
      '2026-12-23T23:40:00',
      '2026-12-23T23:50:00',
      '2026-12-24T00:00:00',
      '2026-12-24T00:10:00',
    ];
    serve(
      {
        PT10M_RR: stamps.map((stamp, index) => row('105', stamp, index / 10)),
        PT10M_D: [row('105', '2026-12-24T00:00:00', 270)],
        PT10M_F: [row('105', '2026-12-24T00:00:00', 5)],
      },
      3,
    );
    const period = range('2026-12-23T23:40:00Z', '2026-12-24T00:00:00Z', '10min');
    expect(await read(RAIN_TEN_MIN, ['cdc:105'], period)).toEqual({
      'cdc:105': [
        '2026-12-23T23:40:00Z 0.1',
        '2026-12-23T23:50:00Z 0.2',
        '2026-12-24T00:00:00Z 0.3',
      ],
    });
    const atMidnight = range('2026-12-24T00:00:00Z', '2026-12-24T00:00:00Z', '10min');
    expect(
      await read({ element: 'wind_direction', interval: '10min' }, ['cdc:105'], atMidnight),
    ).toEqual({ 'cdc:105': ['2026-12-24T00:00:00Z 270'] });
    expect(
      await read({ element: 'wind_speed', interval: '10min' }, ['cdc:105'], atMidnight),
    ).toEqual({ 'cdc:105': ['2026-12-24T00:00:00Z 18'] });
  });
});

describe('the request for a set', () => {
  it('is one, and the next page asks for nothing, in whatever order the ids come', async () => {
    serve({ P1D_RR: [{ code: '105', stamp: '2021-07-12', value: 9.6 }] });
    const ids = ['cdc:4219', 'cdc:105', 'cdc:3490'];
    const first = await read(RAIN, ids, FLOOD);
    const second = await read(RAIN, ids.toReversed(), FLOOD);
    expect(second).toEqual(first);
    expect(Object.keys(second)).toEqual(ids.toReversed());
    expect(dwd.sent).toHaveLength(1);
  });

  it('is another one for another period, element, interval or list', async () => {
    serve({ P1D_RR: [], P1D_T2M: [], P1M_RR: [] }, 5);
    const ids = ['cdc:105', 'cdc:3490'];
    await read(RAIN, ids, FLOOD);
    await read(RAIN, ids, range('2021-07-12', '2021-07-18', 'day'));
    await read(RAIN, ['cdc:105'], FLOOD);
    await read({ element: 'temperature', interval: 'day' }, ids, FLOOD);
    await read(RAIN_MONTHS, ids, range('2021-07', '2021-07', 'month'));
    expect(dwd.sent).toHaveLength(5);
  });

  it('is none without a station', async () => {
    expect(await read(RAIN, [], FLOOD)).toEqual({});
    expect(dwd.sent).toEqual([]);
  });

  it('goes out as a form when the list is long', async () => {
    serve({ P1D_RR: [] }, 2);
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `cdc:${10_000 + index}`);
    await read(RAIN, ids(28), FLOOD);
    await read(RAIN, ids(935), FLOOD);
    const queries = await measurementQueries(dwd.sent);
    expect(queries.map(({ method }) => method)).toEqual(['GET', 'POST']);
    // Every id is in it: a row of the last station meets the filter.
    const fits = readCondition(queries[1]?.filter ?? '');
    const last = { SDO_CODE: '10934', WERT: '0', ZEITSTEMPEL: '2021-07-17T00:00:00' };
    expect(fits(last)).toBe(true);
    expect(fits({ ...last, SDO_CODE: '10935' })).toBe(false);
  });

  it('lists hours one by one, and asks for a range of days', async () => {
    serve({ P1D_RR: [], PT1H_RR: [] }, 2);
    const hours = range('2021-07-13T23:00:00Z', '2021-07-14T01:00:00Z', 'hour');
    await read(RAIN_HOURS, ['cdc:105'], hours);
    await read(RAIN, ['cdc:105'], FLOOD);
    const [byHour, byDay] = await measurementQueries(dwd.sent);
    expect(byHour?.filter).toContain(
      "ZEITSTEMPEL IN ('2021-07-13T23:00:00','2021-07-14T00:00:00','2021-07-14T01:00:00')",
    );
    expect(byDay?.filter).toContain(
      'ZEITSTEMPEL BETWEEN 2021-07-12T00:00:00Z AND 2021-07-17T23:59:59Z',
    );
  });

  it('asks for exact instant endpoints for 10-minute steps, including UTC midnight', () => {
    const window = {
      from: toStep('2026-12-30T23:00:00Z', '10min'),
      to: toStep('2026-12-31T00:00:00Z', '10min'),
    };
    const filter = set.timesIn(window, '10min');
    expect(filter.cql).toBe('ZEITSTEMPEL BETWEEN 2026-12-30T23:00:00Z AND 2026-12-31T00:00:00Z');
    const fits = readCondition(filter.cql);
    expect(fits({ SDO_CODE: '105', WERT: '0', ZEITSTEMPEL: '2026-12-30T22:50:00' })).toBe(false);
    expect(fits({ SDO_CODE: '105', WERT: '0', ZEITSTEMPEL: '2026-12-30T23:00:00' })).toBe(true);
    expect(fits({ SDO_CODE: '105', WERT: '0', ZEITSTEMPEL: '2026-12-31T00:00:00' })).toBe(true);
    expect(fits({ SDO_CODE: '105', WERT: '0', ZEITSTEMPEL: '2026-12-31T00:10:00' })).toBe(false);
  });

  it('keeps daily sets cached until the next climate update at 10:15 UTC', async () => {
    serve({ P1D_RR: [{ code: '105', stamp: '2021-07-12', value: 1 }] }, 2);
    await read(RAIN, ['cdc:105'], FLOOD);
    vi.advanceTimersByTime(60 * 60 * 1000); // 10:00 UTC — still before 10:15 UTC
    await read(RAIN, ['cdc:105'], FLOOD);
    expect(dwd.sent).toHaveLength(1);
    vi.advanceTimersByTime(16 * 60 * 1000); // 10:16 UTC — past 10:15 UTC update
    await read(RAIN, ['cdc:105'], FLOOD);
    expect(dwd.sent).toHaveLength(2);
  });

  it('uses a 10-minute cache TTL for recent 10-minute sets (within 48h, lagged or future)', async () => {
    // Fake clock starts at 2026-12-24T09:00:00Z.
    serve({ PT10M_RR: [{ code: '105', stamp: '2026-12-24T07:00:00', value: 0.4 }] }, 6);
    const laggedStorm = range('2026-12-24T05:00:00Z', '2026-12-24T07:00:00Z', '10min');
    const boundary48h = range('2026-12-22T08:00:00Z', '2026-12-22T09:00:00Z', '10min');
    const futureWindow = range('2026-12-24T06:00:00Z', '2026-12-24T12:00:00Z', '10min');

    await read(RAIN_TEN_MIN, ['cdc:105'], laggedStorm);
    await read(RAIN_TEN_MIN, ['cdc:105'], boundary48h);
    await read(RAIN_TEN_MIN, ['cdc:105'], futureWindow);
    expect(dwd.sent).toHaveLength(3);

    // Verify exact BETWEEN filter over the wire for 10min.
    const [firstQuery] = await measurementQueries(dwd.sent);
    expect(firstQuery?.filter).toContain(
      'ZEITSTEMPEL BETWEEN 2026-12-24T05:00:00Z AND 2026-12-24T07:00:00Z',
    );

    vi.advanceTimersByTime(9 * 60 * 1000); // 09:09 UTC — still fresh (<10 min)
    await read(RAIN_TEN_MIN, ['cdc:105'], laggedStorm);
    await read(RAIN_TEN_MIN, ['cdc:105'], boundary48h);
    await read(RAIN_TEN_MIN, ['cdc:105'], futureWindow);
    expect(dwd.sent).toHaveLength(3);

    vi.advanceTimersByTime(2 * 60 * 1000); // 09:11 UTC — past 10-minute TTL
    await read(RAIN_TEN_MIN, ['cdc:105'], laggedStorm);
    await read(RAIN_TEN_MIN, ['cdc:105'], boundary48h);
    await read(RAIN_TEN_MIN, ['cdc:105'], futureWindow);
    expect(dwd.sent).toHaveLength(6);
  });

  it('keeps older historical 10-minute sets (>48h old) cached until the next climate update', async () => {
    // Fake clock starts at 2026-12-24T09:00:00Z; 48h 10min earlier is 2026-12-22T08:50:00Z.
    serve({ PT10M_RR: [] }, 4);
    const justPast48h = range('2026-12-22T07:00:00Z', '2026-12-22T08:50:00Z', '10min');
    const historical = range('2021-07-14T12:00:00Z', '2021-07-14T18:00:00Z', '10min');

    await read(RAIN_TEN_MIN, ['cdc:105'], justPast48h);
    await read(RAIN_TEN_MIN, ['cdc:105'], historical);
    expect(dwd.sent).toHaveLength(2);

    vi.advanceTimersByTime(60 * 60 * 1000); // 10:00 UTC — past 10 min, before 10:15 UTC
    await read(RAIN_TEN_MIN, ['cdc:105'], justPast48h);
    await read(RAIN_TEN_MIN, ['cdc:105'], historical);
    expect(dwd.sent).toHaveLength(2);

    vi.advanceTimersByTime(16 * 60 * 1000); // 10:16 UTC — past 10:15 UTC climate update
    await read(RAIN_TEN_MIN, ['cdc:105'], justPast48h);
    await read(RAIN_TEN_MIN, ['cdc:105'], historical);
    expect(dwd.sent).toHaveLength(4);
  });

  it('is refused when a row is of a station nobody asked for', async () => {
    const stray = { code: '161', stamp: '2021-07-14', value: 26.1 };
    dwd.answer(CLIMATE, valuesAnswer('P1D_RR', [stray]));
    await expect(read(RAIN, ['cdc:105'], FLOOD)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
    });
  });
});
