/**
 * @fileoverview Which stations a search finds: every filter with a station on each side of its limit, the order of the
 * hits, names as people type them, and the station to name when nothing matches. The names are real ones from DWD's
 * list; positions and records are chosen for the case.
 * @module tests/services/stations/search-stations.test
 */

import { describe, expect, it } from 'vitest';
import type { ElementName } from '@/services/climate/elements.js';
import { findState } from '@/services/places/regions.js';
import {
  findNearMiss,
  type SearchedElement,
  type StationSearch,
  searchStations,
} from '@/services/stations/search-stations.js';
import type { ClimateStation } from '@/services/stations/station-index.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');

const KM_PER_DEGREE = (6371.0088 * Math.PI) / 180;
const HERE = { latitude: 50, longitude: 8 };

/** A station `km` north of {@link HERE}. */
const station = (id: string, name: string, km = 0): ClimateStation => ({
  elevationM: 100,
  id,
  name,
  point: { latitude: 50 + km / KM_PER_DEGREE, longitude: 8 },
  sites: [],
});

const spans = (
  element: ElementName,
  records: Readonly<Record<string, readonly [first: string, last: string]>>,
): SearchedElement => [
  element,
  new Map(Object.entries(records).map(([id, [first, last]]) => [id, { first, last }])),
];

const ANY: StationSearch = {
  activeOnly: false,
  elements: [],
  interval: 'day',
  withoutElements: true,
};

const search = (
  stations: readonly ClimateStation[],
  wanted: Partial<StationSearch>,
  stateOf?: Parameters<typeof searchStations>[2],
) => searchStations(stations, { ...ANY, withoutElements: false, ...wanted }, stateOf);

const idsOf = (hits: ReturnType<typeof searchStations>) => hits.map((hit) => hit.station.id);

describe('words of a name', () => {
  const NAMES = [
    'Feldberg',
    'Feldberg/Mecklenburg',
    'Feldberg/Schwarzwald',
    'Frankfurt/Main',
    'Frankfurt/Main-Goldstein',
    'Frankfurt/Oder',
    'Freiburg',
    'Freiburg im Breisgau-Herdern',
    'Garmisch-Partenkirchen',
    'Halle/Saale-Kröllwitz',
    'Hörnum/Sylt',
    'Kiel-Holtenau',
    'Kohlgrub, Bad (Rosshof)',
    'Köln/Bonn',
    'List auf Sylt',
    'Muskau, Bad',
    'Öhringen',
    'Sankt Peter-Ording',
    'St. Blasien',
    'Weidenbach, Kr.Ansbach',
  ];
  const STATIONS = NAMES.map((name, index) => station(`cdc:${index + 1}`, name));
  const named = (query: string) =>
    searchStations(STATIONS, { ...ANY, query }, undefined).map((hit) => hit.station.name);

  it.each([
    ['Muskau, Bad', 'Muskau, Bad'],
    ['Bad Muskau', 'Muskau, Bad'],
    ['bad muskau', 'Muskau, Bad'],
    ['Muskau', 'Muskau, Bad'],
    ['Muskau Bad', 'Muskau, Bad'],
    ['„Bad Muskau“', 'Muskau, Bad'],
    ['Bad Kohlgrub', 'Kohlgrub, Bad (Rosshof)'],
    ['Kohlgrub (Rosshof)', 'Kohlgrub, Bad (Rosshof)'],
    ['Köln/Bonn', 'Köln/Bonn'],
    ['Köln – Bonn', 'Köln/Bonn'],
    ['Ko\u0308ln Bonn', 'Köln/Bonn'],
    ['Koeln Bonn', 'Köln/Bonn'],
    ['KOLN', 'Köln/Bonn'],
    ['Ohringen', 'Öhringen'],
    ['Oehringen', 'Öhringen'],
    ['Holtenau Kiel', 'Kiel-Holtenau'],
    ['Kiel\u2011Holtenau', 'Kiel-Holtenau'],
    ['St. Peter-Ording', 'Sankt Peter-Ording'],
    ['Sankt Blasien', 'St. Blasien'],
    ['Partenkirchen', 'Garmisch-Partenkirchen'],
    ['Freiburg Herdern', 'Freiburg im Breisgau-Herdern'],
    ['Herdern, Freiburg i. Br.', 'Freiburg im Breisgau-Herdern'],
    ['Frankfurt an der Oder', 'Frankfurt/Oder'],
    ['Halle (Saale) Kröllwitz', 'Halle/Saale-Kröllwitz'],
    ['Weidenbach Ansbach', 'Weidenbach, Kr.Ansbach'],
  ])('%j finds %s alone', (query, name) => {
    expect(named(query)).toEqual([name]);
  });

  it('finds every station that has them all', () => {
    expect(named('Feldberg')).toEqual(['Feldberg', 'Feldberg/Mecklenburg', 'Feldberg/Schwarzwald']);
    expect(named('Frankfurt am Main')).toEqual(['Frankfurt/Main', 'Frankfurt/Main-Goldstein']);
    expect(named('Sylt')).toEqual(['Hörnum/Sylt', 'List auf Sylt']);
  });

  it.each([
    ['auf Sylt', ['Hörnum/Sylt', 'List auf Sylt']],
    ['im Breisgau', ['Freiburg im Breisgau-Herdern']],
    ['am Main', ['Frankfurt/Main', 'Frankfurt/Main-Goldstein']],
  ])('%j finds the names it is a part of', (query, names) => {
    expect(named(query)).toEqual(names);
  });

  it('spells an abbreviation out at the start of the query too', () => {
    const both = [station('cdc:1', 'Freudenberg/Westf.'), station('cdc:2', 'Freudenberg/Main')];
    expect(idsOf(searchStations(both, { ...ANY, query: 'Westf. Freudenberg' }, undefined))).toEqual(
      ['cdc:1'],
    );
  });

  it.each(['Feldb', 'am', 'Freiburg Kiel', 'Muskau Bad Kiel', '79098', '---', ', ,'])(
    '%j finds none',
    (query) => {
      expect(named(query)).toEqual([]);
    },
  );

  it('takes a bare vowel for an umlaut only where no name has the word as sent', () => {
    const both = [station('cdc:1', 'Bohmen'), station('cdc:2', 'Böhmen')];
    const find = (query: string) => idsOf(searchStations(both, { ...ANY, query }, undefined));
    expect(find('Bohmen')).toEqual(['cdc:1']);
    expect(find('Böhmen')).toEqual(['cdc:2']);
  });
});

describe('the filters on a record', () => {
  it('requires coverage when any coverage filter is set even for direct lookup', () => {
    const stations = [station('1', 'Freiburg')];
    expect(search(stations, ANY)).toHaveLength(1);
    for (const filter of [
      { activeOnly: true },
      { dataAfter: '2025-01-01' },
      { dataBefore: '1900-01-01' },
    ]) {
      expect(search(stations, { ...ANY, ...filter })).toEqual([]);
    }
  });
  const STATIONS = [station('cdc:1', 'A'), station('cdc:2', 'B'), station('cdc:3', 'C')];
  const TEMPERATURE = spans('temperature', {
    'cdc:1': ['1950-01-01', '2026-12-14'],
    'cdc:2': ['1950-01-02', '2026-12-13'],
  });

  it('leave out a station without the element', () => {
    expect(idsOf(search(STATIONS, { elements: [TEMPERATURE] }))).toEqual(['cdc:1', 'cdc:2']);
  });

  it('take a first value on the day, not one after it', () => {
    const withFirstBy = (dataBefore: string) =>
      idsOf(search(STATIONS, { dataBefore, elements: [TEMPERATURE] }));
    expect(withFirstBy('1950-01-02')).toEqual(['cdc:1', 'cdc:2']);
    expect(withFirstBy('1950-01-01')).toEqual(['cdc:1']);
    expect(withFirstBy('1949-12-31')).toEqual([]);
  });

  it('take a last value on the day, not one before it', () => {
    const withLastFrom = (dataAfter: string) =>
      idsOf(search(STATIONS, { dataAfter, elements: [TEMPERATURE] }));
    expect(withLastFrom('2026-12-13')).toEqual(['cdc:1', 'cdc:2']);
    expect(withLastFrom('2026-12-14')).toEqual(['cdc:1']);
    expect(withLastFrom('2026-12-15')).toEqual([]);
  });

  it('count a month and a year from its first day to its last', () => {
    const monthly = spans('temperature', { 'cdc:1': ['1950-03', '2020-02'] });
    const byMonth = (wanted: Partial<StationSearch>) =>
      search(STATIONS, { elements: [monthly], interval: 'month', ...wanted });
    expect(byMonth({ dataBefore: '1950-03-01' })).toHaveLength(1);
    expect(byMonth({ dataBefore: '1950-02-28' })).toHaveLength(0);
    expect(byMonth({ dataAfter: '2020-02-29' })).toHaveLength(1);
    expect(byMonth({ dataAfter: '2020-03-01' })).toHaveLength(0);
    const yearly = spans('temperature', { 'cdc:1': ['1950', '2020'] });
    const byYear = (wanted: Partial<StationSearch>) =>
      search(STATIONS, { elements: [yearly], interval: 'year', ...wanted });
    expect(byYear({ dataAfter: '2020-12-31' })).toHaveLength(1);
    expect(byYear({ dataAfter: '2021-01-01' })).toHaveLength(0);
  });

  it('keep those that still report', () => {
    const hits = search(STATIONS, { elements: [TEMPERATURE] });
    expect(hits.map(({ active }) => active)).toEqual([true, false]);
    expect(idsOf(search(STATIONS, { activeOnly: true, elements: [TEMPERATURE] }))).toEqual([
      'cdc:1',
    ]);
  });

  it('must be met by one series, not by two together', () => {
    const elements = [
      spans('temperature', { 'cdc:1': ['1900-01-01', '1950-12-31'] }),
      spans('precipitation', {
        'cdc:1': ['1980-01-01', '2026-12-22'],
        'cdc:2': ['1900-01-01', '2026-12-22'],
      }),
    ];
    const wanted = { dataAfter: '2000-01-01', dataBefore: '1940-01-01', elements };
    expect(idsOf(search(STATIONS, wanted))).toEqual(['cdc:2']);
  });

  it('show every element searched, those that do not meet them too', () => {
    const elements = [
      spans('temperature', { 'cdc:1': ['1900-01-01', '1950-12-31'] }),
      spans('precipitation', { 'cdc:1': ['1980-01-01', '2026-12-22'] }),
    ];
    const [hit] = search(STATIONS, { activeOnly: true, elements });
    expect(hit).toMatchObject({
      active: true,
      coverage: [
        { element: 'temperature', first: '1900-01-01', interval: 'day', last: '1950-12-31' },
        { element: 'precipitation', first: '1980-01-01', interval: 'day', last: '2026-12-22' },
      ],
    });
  });
});

describe('a place', () => {
  const ALL = spans('temperature', {
    'cdc:1': ['1950-01-01', '2026-12-23'],
    'cdc:2': ['1950-01-01', '1960-12-31'],
    'cdc:3': ['1950-01-01', '2026-12-23'],
  });
  const STATIONS = [
    station('cdc:1', 'Far', 30.001),
    station('cdc:2', 'Near', 5),
    station('cdc:3', 'Middle', 29.999),
  ];

  it('gives distances, nearest first, up to the radius', () => {
    const hits = search(STATIONS, { elements: [ALL], near: { point: HERE, radiusKm: 30 } });
    expect(idsOf(hits)).toEqual(['cdc:2', 'cdc:3']);
    expect(hits[0]?.distanceKm).toBeCloseTo(5, 9);
  });

  it('has no limit without a radius', () => {
    expect(idsOf(search(STATIONS, { elements: [ALL], near: { point: HERE } }))).toEqual([
      'cdc:2',
      'cdc:3',
      'cdc:1',
    ]);
  });

  it('lists several stations at one spot with those still reporting first, then by name', () => {
    const elements = [
      spans('temperature', {
        'cdc:1': ['1950-01-01', '1960-12-31'],
        'cdc:2': ['1950-01-01', '2026-12-23'],
        'cdc:3': ['1950-01-01', '2026-12-23'],
      }),
    ];
    const spot = [station('cdc:1', 'A', 5), station('cdc:2', 'C', 5), station('cdc:3', 'B', 5)];
    expect(idsOf(search(spot, { elements, near: { point: HERE } }))).toEqual([
      'cdc:3',
      'cdc:2',
      'cdc:1',
    ]);
  });
});

it('without a place lists those still reporting first, then by name as in German', () => {
  const names = ['Zwickau', 'Öhringen', 'Oldenburg', 'Aachen', 'Offenbach', 'Ärzen', 'Bonn'];
  const stations = names.map((name, index) => station(`cdc:${index}`, name));
  const closed = new Set(['Aachen', 'Oldenburg']);
  const elements = [
    spans(
      'temperature',
      Object.fromEntries(
        stations.map(({ id, name }) => [
          id,
          ['1950-01-01', closed.has(name) ? '1990-12-31' : '2026-12-23'],
        ]),
      ),
    ),
  ];
  for (const inOrder of [stations, stations.toReversed()]) {
    expect(search(inOrder, { elements }).map((hit) => hit.station.name)).toEqual([
      'Ärzen',
      'Bonn',
      'Offenbach',
      'Öhringen',
      'Zwickau',
      'Aachen',
      'Oldenburg',
    ]);
  }
});

describe('a state', () => {
  const HESSEN = findState('Hessen');
  const STATIONS = [station('cdc:1', 'A'), station('cdc:2', 'B'), station('cdc:3', 'C')];
  const elements = [
    spans('temperature', {
      'cdc:1': ['1950-01-01', '2026-12-23'],
      'cdc:2': ['1950-01-01', '2026-12-23'],
      'cdc:3': ['1950-01-01', '2026-12-23'],
    }),
  ];

  it('leaves out stations in another state and in none', () => {
    const states = [HESSEN, findState('Bayern'), undefined];
    const stateOf = (site: object) => states[STATIONS.indexOf(site as ClimateStation)];
    expect(idsOf(search(STATIONS, { elements, state: HESSEN }, stateOf))).toEqual(['cdc:1']);
    expect(idsOf(search(STATIONS, { elements }, stateOf))).toEqual(['cdc:1', 'cdc:2', 'cdc:3']);
  });
});

describe('when nothing matches', () => {
  const OLD = station('cdc:1', 'Old', 10);
  const YOUNG = station('cdc:2', 'Young', 5);
  const FAR = station('cdc:3', 'Far', 60);
  const RAIN = station('cdc:4', 'Rain', 2);
  const WIND = station('cdc:5', 'Wind', 1);
  const ALL = [FAR, OLD, YOUNG, RAIN, WIND];
  const TEMPERATURE = spans('temperature', {
    'cdc:1': ['1900-01-01', '1960-12-31'],
    'cdc:2': ['2015-01-01', '2026-12-23'],
    'cdc:3': ['1900-01-01', '2026-12-23'],
  });
  const PRECIPITATION = spans('precipitation', { 'cdc:4': ['1900-01-01', '2026-12-23'] });
  const near = { point: HERE, radiusKm: 30 };

  async function missOf(
    wanted: Partial<StationSearch>,
    { defaults, stations = ALL }: { defaults?: boolean; stations?: ClimateStation[] } = {},
  ) {
    const asked = { ...ANY, elements: [TEMPERATURE], withoutElements: false, ...wanted };
    expect(searchStations(stations, asked, undefined)).toEqual([]);
    const miss = await findNearMiss(
      stations,
      asked,
      undefined,
      defaults ? async () => [TEMPERATURE, PRECIPITATION] : undefined,
    );
    return miss && [miss.hit.station.name, ...miss.filters];
  }

  it('drops data_before first', async () => {
    const wanted = { dataAfter: '2000-01-01', dataBefore: '1950-01-01', near };
    expect(await missOf(wanted)).toEqual(['Young', 'data_before']);
  });

  it('then data_after', async () => {
    const wanted = { dataAfter: '2000-01-01', dataBefore: '1950-01-01', near };
    expect(await missOf(wanted, { stations: [FAR, OLD] })).toEqual(['Old', 'data_after']);
  });

  it('then active_only', async () => {
    const wanted = { activeOnly: true, dataBefore: '1950-01-01', near };
    expect(await missOf(wanted, { stations: [FAR, OLD] })).toEqual(['Old', 'active_only']);
  });

  it('then the radius', async () => {
    const wanted = { activeOnly: true, dataBefore: '1950-01-01', near };
    expect(await missOf(wanted, { stations: [FAR] })).toEqual(['Far', 'radius_km']);
  });

  it('then the element', async () => {
    const wanted = { activeOnly: true, near };
    expect(await missOf(wanted, { defaults: true, stations: [RAIN, WIND] })).toEqual([
      'Rain',
      'element',
    ]);
  });

  it('then growing runs from the first one on', async () => {
    const closedFar = station('cdc:1', 'Old', 60);
    const wanted = { activeOnly: true, dataAfter: '2000-01-01', near };
    expect(await missOf(wanted, { stations: [closedFar] })).toEqual([
      'Old',
      'data_after',
      'active_only',
      'radius_km',
    ]);
    const closedNear = await missOf(
      { activeOnly: true, dataAfter: '2000-01-01', near },
      { stations: [OLD] },
    );
    expect(closedNear).toEqual(['Old', 'data_after', 'active_only']);
  });

  it('names no filter that was not sent', async () => {
    expect(await missOf({ near }, { stations: [WIND, FAR] })).toEqual(['Far', 'radius_km']);
    expect(await missOf({ activeOnly: true }, { stations: [OLD] })).toEqual(['Old', 'active_only']);
  });

  it('names a station without any of the elements when only such a one fits the rest', async () => {
    expect(await missOf({ activeOnly: true, near, query: 'Wind' })).toEqual(['Wind']);
    expect(await missOf({ query: 'Nowhere' })).toBeUndefined();
  });

  it('gives the distance to the station it names', async () => {
    const miss = await findNearMiss(
      [FAR],
      { ...ANY, elements: [TEMPERATURE], near, withoutElements: false },
      undefined,
      undefined,
    );
    expect(miss?.hit.distanceKm).toBeCloseTo(60, 9);
  });
});
