/**
 * @fileoverview The climate station behind a call, from DWD's lists to the `station` block of a result: named by the
 * caller or chosen for a place, with a list missing, with none in reach, and cancelled.
 * @module tests/services/stations/climate-station-choice.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClimateStationRequest } from '@/services/stations/climate-station-choice.js';
import {
  type SoilStationRow,
  soilStationListAnswer,
  soilStationListFile,
} from '../../helpers/climate-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { STATION_LIST, stationListAnswer } from '../../helpers/station-list.js';
import {
  CATALOGUE,
  CLIMATE,
  type ClimateLists,
  catalogueAnswer,
  climateAnswer,
  listAsked,
  PAIRS,
  times,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let choice: typeof import('@/services/stations/climate-station-choice.js');
beforeEach(async () => {
  vi.resetModules();
  choice = await import('@/services/stations/climate-station-choice.js');
});

/** Oberried in the Black Forest. Buchenbach is 5.1 km away, the Feldberg 7.7 km, Freiburg 13.1 km. */
const OBERRIED = { lowestGroundM: 410, point: { latitude: 47.9325, longitude: 7.9458 } };
/** On the way up from Garmisch-Partenkirchen, 6.2 km from its station and 2.8 km from the Zugspitze. */
const EIBSEE = { lowestGroundM: 674, point: { latitude: 47.44, longitude: 11.01 } };

const TEMPERATURE = { elements: ['temperature'], interval: 'day' } as const;

const answer = (requests: number, lists?: ClimateLists) =>
  dwd.answer(CLIMATE, ...times(requests, climateAnswer(lists)));

const choose = (request: ClimateStationRequest, deadline = startCall().deadline) =>
  choice.chooseClimateStation(request, deadline);

/** The choice as a result shows it. */
async function blockFor(request: ClimateStationRequest) {
  const { deadline } = startCall();
  const chosen = await choose(request, deadline);
  const { block, notices } = await choice.describeChoice(chosen, request.elements[0], deadline);
  return { ...block, notices };
}

describe('a station for a place', () => {
  it('is written out with its state, distance, reason and alternatives', async () => {
    answer(3);
    expect(await blockFor({ ...TEMPERATURE, place: OBERRIED })).toEqual({
      alternatives: [
        {
          distance_km: 7.7,
          elevation_m: 1486.07,
          first: '1945-01-01',
          id: 'cdc:1346',
          last: '2026-12-23',
          name: 'Feldberg/Schwarzwald',
        },
        {
          distance_km: 13.1,
          elevation_m: 236.46,
          first: '1874-01-01',
          id: 'cdc:1443',
          last: '2026-12-23',
          name: 'Freiburg',
        },
      ],
      chosen_because:
        'Nearest station that still reports daily temperature and has at least 30 years of it, 5.1 km away.',
      distance_km: 5.1,
      elevation_m: 445,
      id: 'cdc:757',
      latitude: 47.9625,
      longitude: 7.9983,
      name: 'Buchenbach',
      notices: [],
      state: 'Baden-Württemberg',
    });
  });

  it('skips the summit for a town below it, and not for its coordinates', async () => {
    answer(2);
    const forTown = await choose({ ...TEMPERATURE, place: EIBSEE });
    expect(forTown.choice).toMatchObject({
      because:
        'Nearest station that still reports daily temperature and has at least 30 years of it, 6.2 km away; Zugspitze is nearer, but more than 300 m above the lowest ground of the place.',
      station: { id: 'cdc:1550' },
    });
    const forPoint = await choose({ ...TEMPERATURE, place: { point: EIBSEE.point } });
    expect(forPoint.choice).toMatchObject({
      because:
        'Nearest station that still reports daily temperature and has at least 30 years of it, 2.8 km away.',
      station: { id: 'cdc:5792' },
    });
  });

  it('may be a closed one that covers the period', async () => {
    answer(2);
    const { choice: chosen } = await choose({
      ...TEMPERATURE,
      period: { from: '1950-01-01', to: '1980-12-31' },
      place: { lowestGroundM: 195, point: { latitude: 48.013, longitude: 7.8588 } },
    });
    expect(chosen).toMatchObject({
      because:
        'Nearest station that has a daily temperature record spanning 1950-01-01 to 1980-12-31, 0 km away.',
      station: { id: 'cdc:1447' },
    });
  });

  it('fails when none within 100 km reports, and names element and interval', async () => {
    answer(2);
    const hof = { lowestGroundM: 400, point: { latitude: 50.32, longitude: 11.92 } };
    await expect(choose({ ...TEMPERATURE, place: hof })).rejects.toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      data: {
        element: 'temperature',
        interval: 'day',
        reason: 'no_station_nearby',
        recovery: {
          hint: 'Call dwd_find_stations with the element and a larger radius_km to see which stations measure it.',
        },
      },
      message: 'No station within 100 km still reports temperature for the interval day.',
    });
  });

  it('is not chosen without the inventory', async () => {
    answer(2, { down: ['series'] });
    await expect(choose({ ...TEMPERATURE, place: OBERRIED })).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('has no state when the outlines cannot be read', async () => {
    answer(3, { down: ['outlines'] });
    const block = await blockFor({ ...TEMPERATURE, place: OBERRIED });
    expect(block.id).toBe('cdc:757');
    expect(block).not.toHaveProperty('state');
    expect(block.notices).toEqual([
      "state is missing, because DWD's state boundaries could not be read.",
    ]);
  });
});

describe('a requested station', () => {
  it('is taken though it lacks the element', async () => {
    answer(3);
    const block = await blockFor({ ...TEMPERATURE, stationId: 'cdc:10510' });
    expect(block).toMatchObject({
      chosen_because: 'This station was requested.',
      id: 'cdc:10510',
      name: 'Winterbach/Remstal',
      state: 'Baden-Württemberg',
    });
    expect(block).not.toHaveProperty('distance_km');
    expect(block.alternatives).toEqual([]);
  });

  it.each([
    ['mosmix:10803', 'mosmix:10803', 'cdc:1443'],
    [' MOSMIX:q811 ', 'mosmix:Q811', 'cdc:757'],
    ['q811', 'mosmix:Q811', 'cdc:757'],
  ])(
    'is not called the requested one where %j named a forecast point',
    async (stationId, point, id) => {
      answer(3);
      dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
      if (stationId === 'q811') dwd.answer(CATALOGUE, catalogueAnswer());
      const block = await blockFor({ ...TEMPERATURE, stationId });
      expect(block).toMatchObject({
        chosen_because: `DWD pairs this climate station with the requested forecast point ${point}.`,
        id,
      });
    },
  );

  it('has its distance from the place sent with it', async () => {
    answer(3);
    const block = await blockFor({ ...TEMPERATURE, place: OBERRIED, stationId: 'cdc:01443' });
    expect(block).toMatchObject({ distance_km: 13.1, id: 'cdc:1443' });
    expect(block.alternatives.map(({ id }) => id)).toEqual(['cdc:757', 'cdc:1346']);
  });

  it('is taken without the inventory, whose element is then missing', async () => {
    answer(4, { down: ['series'] });
    const chosen = await choose({ ...TEMPERATURE, stationId: 'cdc:1443' });
    expect(chosen.choice).toMatchObject({ alternatives: [], station: { id: 'cdc:1443' } });
    expect(chosen.inventories.size).toBe(0);
  });

  it('keeps the inventory that could be read when another cannot', async () => {
    const respond = (request: Request) => {
      const isRain = listAsked(new URL(request.url)) === 'series' && request.url.includes('_RR');
      return climateAnswer(isRain ? { down: ['series'] } : {})(request);
    };
    dwd.answer(CLIMATE, ...times(3, respond));
    const chosen = await choose({
      elements: ['temperature', 'precipitation'],
      interval: 'day',
      stationId: 'cdc:1443',
    });
    expect([...chosen.inventories.keys()]).toEqual(['temperature']);
  });

  it('fails when nothing has the id', async () => {
    answer(2);
    await expect(choose({ ...TEMPERATURE, stationId: 'cdc:99999' })).rejects.toMatchObject({
      data: { reason: 'station_not_found' },
    });
  });
});

it('needs a place or an id', async () => {
  await expect(choose(TEMPERATURE)).rejects.toMatchObject({
    data: { reason: 'location_missing' },
  });
});

it('refuses an interval DWD has no such series for', async () => {
  answer(1);
  const request = { elements: ['snow_depth'], interval: 'hour', place: OBERRIED } as const;
  await expect(choose(request)).rejects.toMatchObject({
    data: { reason: 'element_not_in_interval' },
  });
});

it('fails when the caller cancels, though the element of a requested station may be missing', async () => {
  // The stations are read before, so only the inventory can end the call.
  answer(2, { down: ['series'] });
  await choose({ ...TEMPERATURE, stationId: 'cdc:1443' });

  const { cancel, deadline } = startCall();
  dwd.answer(CLIMATE, never);
  const call = track(choose({ ...TEMPERATURE, stationId: 'cdc:1443' }, deadline));
  await vi.waitFor(() => expect(dwd.sent).toHaveLength(3));
  cancel();
  await vi.waitFor(() => expect(call.status).not.toBe('pending'));
  expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  expect(dwd.sent[2]?.request.signal.aborted).toBe(true);
});

describe('ended stations of the place asked for', () => {
  const ZUGSPITZE_PLACE = {
    point: { latitude: 47.421037, longitude: 10.984761 },
    resolved: { kind: 'station' as const, name: 'Zugspitze' },
    stationId: 'cdc:5792',
  };
  const KARLSRUHE_PLACE = {
    lowestGroundM: 100,
    point: { latitude: 49.0069, longitude: 8.4037 },
    resolved: { kind: 'municipality' as const, name: 'Karlsruhe' },
  };
  const EXTRA_SITES = [
    ['1734', 'Grainau-Eibsee', '1970-01-01', '2026-12-31', '10.9963', '47.456', '1008'],
    ['2522', 'Karlsruhe', '1876-01-01', '2008-10-31', '8.3627', '49.0382', '112'],
    ['4177', 'Rheinstetten', '1948-01-01', '2026-12-31', '8.3301', '48.9726', '116'],
    ['5792', 'Zugspitze', '2007-10-17', '2026-12-31', '10.9848', '47.421', '2956'],
    ['1550', 'Garmisch-Partenkirchen', '1967-12-28', '2026-12-31', '11.0621', '47.483', '719.25'],
  ] as const;
  const EXTRA_SERIES = [
    ['5792', 'P1D_SH', '1901-01-01T07:00:00', '2026-02-01T07:00:00'],
    ['5792', 'P1D_T2M_X', '1900-08-01T00:00:00', '2026-12-23T00:00:00'],
    ['1734', 'P1D_SH', '1970-01-01T07:00:00', '2026-12-23T07:00:00'],
    ['1550', 'P1D_SH', '1936-01-01T07:00:00', '2026-12-23T07:00:00'],
    ['1550', 'P1D_T2M_X', '1936-01-01T00:00:00', '2026-12-23T00:00:00'],
    ['2522', 'P1D_T2M_X', '1876-01-01T00:00:00', '2008-10-31T00:00:00'],
    ['4177', 'P1D_T2M_X', '1948-01-01T00:00:00', '2026-12-23T00:00:00'],
  ] as const;

  it('switches only when allowEndedOwn is true, and costs zero extra upstream requests', async () => {
    answer(3, { series: EXTRA_SERIES, sites: EXTRA_SITES });
    const switched = await blockFor({
      allowEndedOwn: true,
      elements: ['snow_depth'],
      interval: 'day',
      place: ZUGSPITZE_PLACE,
    });
    expect(switched.id).toBe('cdc:5792');
    expect(switched.chosen_because).toBe(
      'This is the station named as the place; its daily snow_depth record ended on 2026-02-01.',
    );
    expect(switched.alternatives.map(({ id }) => id)).toEqual(['cdc:1734', 'cdc:1550']);
    expect(switched.notices).toEqual([
      'The daily snow_depth record of Zugspitze (cdc:5792) ended on 2026-02-01; dates after that are not covered.',
    ]);
    // Exactly 3 requests: sites, snow_depth inventory, and state outlines (zero extra).
    expect(dwd.sent).toHaveLength(3);
  });

  it('switches before throwing no_station_nearby when no reporting station is within 100 km', async () => {
    answer(3, {
      series: [['5792', 'P1D_SH', '1901-01-01T07:00:00', '2026-02-01T07:00:00']],
      sites: [['5792', 'Zugspitze', '2007-10-17', '2026-12-31', '10.9848', '47.421', '2956']],
    });
    const isolated = await blockFor({
      allowEndedOwn: true,
      elements: ['snow_depth'],
      interval: 'day',
      place: ZUGSPITZE_PLACE,
    });
    expect(isolated.id).toBe('cdc:5792');
    expect(isolated.alternatives).toEqual([]);
    expect(isolated.notices).toEqual([
      'The daily snow_depth record of Zugspitze (cdc:5792) ended on 2026-02-01; dates after that are not covered.',
    ]);
  });

  it('defaults allowEndedOwn off (for dwd_get_observations), emitting notice-only for single and multi-element calls', async () => {
    answer(4, { series: EXTRA_SERIES, sites: EXTRA_SITES });
    const single = await blockFor({
      elements: ['snow_depth'],
      interval: 'day',
      period: { from: '2026-11-24', to: '2026-12-24' },
      place: ZUGSPITZE_PLACE,
    });
    expect(single.id).toBe('cdc:1734');
    expect(single.notices).toEqual([
      'Zugspitze (cdc:5792) has an ended daily snow_depth record from 1901-01-01 to 2026-02-01; send station_id cdc:5792 to read it.',
    ]);

    const multi = await blockFor({
      elements: ['temperature_max', 'snow_depth'],
      interval: 'day',
      period: { from: '2026-11-24', to: '2026-12-24' },
      place: ZUGSPITZE_PLACE,
    });
    expect(multi.id).toBe('cdc:1550');
    expect(multi.notices).toEqual([
      'Zugspitze (cdc:5792) has an ended daily snow_depth record from 1901-01-01 to 2026-02-01; send station_id cdc:5792 to read it.',
    ]);

    // When an explicit period selects Zugspitze itself, no passed-over notice is emitted.
    const covered = await blockFor({
      elements: ['snow_depth'],
      interval: 'day',
      period: { from: '2026-01-01', to: '2026-01-31' },
      place: ZUGSPITZE_PLACE,
    });
    expect(covered.id).toBe('cdc:5792');
    expect(covered.notices).toEqual([]);
  });

  it('emits no ended-station notice when station_id was explicitly requested, even beside a place', async () => {
    answer(3, { series: EXTRA_SERIES, sites: EXTRA_SITES });
    const requested = await blockFor({
      allowEndedOwn: true,
      elements: ['temperature_max'],
      interval: 'day',
      place: KARLSRUHE_PLACE,
      stationId: 'cdc:4177',
    });
    expect(requested.id).toBe('cdc:4177');
    expect(requested.chosen_because).toBe('This station was requested.');
    expect(requested.notices).toEqual([]);
  });

  it('names the nearer ended record for a town without switching', async () => {
    answer(3, { series: EXTRA_SERIES, sites: EXTRA_SITES });
    const block = await blockFor({
      allowEndedOwn: true,
      elements: ['temperature_max'],
      interval: 'day',
      place: KARLSRUHE_PLACE,
    });
    expect(block.id).toBe('cdc:4177');
    expect(block.notices).toEqual([
      'Karlsruhe (cdc:2522) has an ended daily temperature_max record from 1876-01-01 to 2008-10-31; send station_id cdc:2522 to read it.',
    ]);
  });
});

describe('dateless soil station choice and mixing', () => {
  const SOIL_ROWS: readonly SoilStationRow[] = [
    ['757', 445, '47.96', '8.00', 'Buchenbach', 'Baden-Württemberg'],
    ['1443', 237, '48.02', '7.83', 'Freiburg', 'Baden-Württemberg'],
  ];

  async function observationBlockFor(request: ClimateStationRequest) {
    const { deadline } = startCall();
    const chosen = await choose(request, deadline);
    const { block, notices } = await choice.describeObservationChoice(
      chosen,
      request.elements[0],
      deadline,
    );
    return { ...block, notices };
  }

  it('picks from the active soil station list and omits first/last on alternatives without fabricating dates', async () => {
    answer(2);
    dwd.answer(soilStationListFile(), soilStationListAnswer(SOIL_ROWS));
    const block = await observationBlockFor({
      elements: ['soil_moisture'],
      interval: 'day',
      period: { from: '2026-08-01', to: '2026-08-31' },
      place: OBERRIED,
    });
    expect(block.id).toBe('cdc:757');
    expect(block.chosen_because).toBe(
      'Nearest station that still reports daily soil_moisture, 5.1 km away.',
    );
    expect(block.alternatives).toEqual([
      { distance_km: 13.1, elevation_m: 236.46, id: 'cdc:1443', name: 'Freiburg' },
    ]);
    expect(block.alternatives[0]).not.toHaveProperty('first');
    expect(block.alternatives[0]).not.toHaveProperty('last');
    expect(block.notices).toEqual([]);
  });

  it('prefers a shared station within 30 km when mixing soil and measured daily elements in either order', async () => {
    // Only cdc:1443 has BOTH soil_moisture and precipitation; cdc:757 is closer to Oberried with precipitation only.
    answer(6);
    dwd.answer(
      soilStationListFile(),
      soilStationListAnswer([['1443', 237, '48.02', '7.83', 'Freiburg', 'Baden-Württemberg']]),
    );
    const soilFirst = await observationBlockFor({
      elements: ['soil_moisture', 'precipitation'],
      interval: 'day',
      period: { from: '2026-08-01', to: '2026-08-31' },
      place: OBERRIED,
    });
    expect(soilFirst.id).toBe('cdc:1443');
    expect(soilFirst.chosen_because).toContain('precipitation');
    expect(soilFirst.chosen_because).toContain('soil_moisture');

    const precipFirst = await observationBlockFor({
      elements: ['precipitation', 'soil_moisture'],
      interval: 'day',
      period: { from: '2026-08-01', to: '2026-08-31' },
      place: OBERRIED,
    });
    expect(precipFirst.id).toBe('cdc:1443');
  });

  it('falls back to elements[0] when no station within 30 km has both soil and measured daily elements', async () => {
    // Precipitation only at cdc:757; soil only at cdc:1443.
    answer(6, {
      series: [['757', 'P1D_RR', '1990-10-01T00:00:00', '2026-12-23T00:00:00']],
    });
    dwd.answer(
      soilStationListFile(),
      soilStationListAnswer([['1443', 237, '48.02', '7.83', 'Freiburg', 'Baden-Württemberg']]),
    );
    const fallbackSoil = await observationBlockFor({
      elements: ['soil_moisture', 'precipitation'],
      interval: 'day',
      period: { from: '2026-08-01', to: '2026-08-31' },
      place: OBERRIED,
    });
    expect(fallbackSoil.id).toBe('cdc:1443');
    const fallbackPrecip = await observationBlockFor({
      elements: ['precipitation', 'soil_moisture'],
      interval: 'day',
      period: { from: '2026-08-01', to: '2026-08-31' },
      place: OBERRIED,
    });
    expect(fallbackPrecip.id).toBe('cdc:757');
  });

  it('keeps an explicit station_id when the soil station list cannot be read, and refuses non-day intervals for soil', async () => {
    answer(2);
    dwd.answer(soilStationListFile(), htmlPage(504));
    const block = await observationBlockFor({
      elements: ['soil_moisture'],
      interval: 'day',
      stationId: 'cdc:1443',
    });
    expect(block.id).toBe('cdc:1443');
    expect(block.alternatives).toEqual([]);
    expect(block.notices).toContain(
      "No other stations are listed, because DWD's inventory could not be read.",
    );

    await expect(
      choose({ elements: ['soil_moisture'], interval: 'hour', place: OBERRIED }),
    ).rejects.toMatchObject({ data: { available: ['day'], reason: 'element_not_in_interval' } });
  });
});
