/**
 * @fileoverview The station behind an id. DWD's two numbering systems overlap: 10510 is the climate station Winterbach
 * and the forecast point of the Nürburgring, 10803 is the forecast point of Freiburg and once was the climate station
 * Jestetten. The rows are those DWD served on 24 December 2026.
 * @module tests/services/stations/find-station.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { STATION_LIST, stationListAnswer } from '../../helpers/station-list.js';
import {
  CATALOGUE,
  CATALOGUE_ROWS,
  CLIMATE,
  catalogueAnswer,
  climateAnswer,
  PAIRS,
  SITES,
  type SiteRow,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let find: typeof import('@/services/stations/find-station.js');
beforeEach(async () => {
  vi.resetModules();
  find = await import('@/services/stations/find-station.js');
});

interface Lists {
  readonly catalogue?: readonly string[];
  readonly pairs?: readonly string[];
  readonly sites?: readonly SiteRow[];
}

function answerLists({ catalogue, pairs = PAIRS, sites = SITES }: Lists = {}): void {
  dwd.answer(CLIMATE, climateAnswer({ sites }));
  dwd.answer(CATALOGUE, catalogueAnswer(catalogue));
  dwd.answer(STATION_LIST, stationListAnswer(pairs));
}

const climateStation = async (id: string, lists?: Lists) => {
  answerLists(lists);
  return (await find.findClimateStation(id, startCall().deadline)).id;
};

const forecastPlace = async (id: string, lists?: Lists) => {
  answerLists(lists);
  const place = await find.findForecastPlace(id, startCall().deadline);
  return place.kind === 'forecast_point' ? place.point.id : place.station.id;
};

const NOT_FOUND = {
  code: JsonRpcErrorCode.NotFound,
  data: {
    reason: 'station_not_found',
    recovery: {
      hint: 'Find the station with dwd_find_stations and pass its id exactly as returned, for example cdc:1443.',
    },
  },
};
const ambiguous = (id: string) => ({
  code: JsonRpcErrorCode.ValidationError,
  data: {
    reason: 'station_id_ambiguous',
    recovery: {
      hint: 'Repeat the call with cdc: in front for the climate station or mosmix: for the forecast point.',
    },
    station_id: id,
  },
  message: `"${id}" is both a climate station and a forecast point, at different sites.`,
});

/** A climate station whose number is the code of its own forecast point. DWD's lists have none at present. */
const ONE_NUMBER: Lists = {
  catalogue: ['01443 ---- FREIBURG              48.01    7.50   236'],
  pairs: PAIRS.filter((row) => row.startsWith('1443;')).map((row) =>
    row.replace('10803;Freiburg', '01443;Freiburg'),
  ),
};

describe('a climate station', () => {
  it.each([
    ['cdc:1443', 'cdc:1443'],
    ['CDC:01443', 'cdc:1443'],
    ['1443', 'cdc:1443'],
    ['01443', 'cdc:1443'],
    ['cdc:10510', 'cdc:10510'],
    ['cdc:10803', 'cdc:10803'],
  ])('is found by its number: %s', async (id, expected) => {
    expect(await climateStation(id)).toBe(expected);
  });

  it.each([
    ['mosmix:10803', 'cdc:1443'],
    ['mosmix:E897', 'cdc:2039'],
    ['e897', 'cdc:2039'],
    ['10961', 'cdc:5792'],
    ['mosmix:q375', 'cdc:10510'],
  ])('is found by the forecast point DWD pairs with it: %s', async (id, expected) => {
    expect(await climateStation(id)).toBe(expected);
  });

  it.each(['10510', '10803'])('is not guessed from %s, which two stations have', async (id) => {
    await expect(climateStation(id)).rejects.toMatchObject(ambiguous(id));
  });

  it('is used when one number is the same station in both systems', async () => {
    expect(await climateStation('01443', ONE_NUMBER)).toBe('cdc:1443');
  });

  it.each(['cdc:99999', '99999', 'cdc:10961', 'mosmix:99999', 'mosmix:01001'])(
    'is missing for %s',
    async (id) => {
      await expect(climateStation(id)).rejects.toMatchObject(NOT_FOUND);
    },
  );

  it('names the forecast point that has no climate station', async () => {
    await expect(climateStation('mosmix:K2360')).rejects.toMatchObject({
      ...NOT_FOUND,
      message:
        'No climate station "mosmix:K2360" was found, and DWD pairs no forecast point of this id with one.',
    });
  });

  it.each(['Freiburg', 'cdc:E897', '', '1443,1447'])(
    'is not asked for with %j, which is no id',
    async (id) => {
      await expect(find.findClimateStation(id, startCall().deadline)).rejects.toMatchObject({
        ...NOT_FOUND,
        message: `DWD has no station "${id}".`,
      });
      expect(dwd.sent).toEqual([]);
    },
  );
});

describe('a forecast point', () => {
  it.each([
    ['mosmix:10803', 'mosmix:10803'],
    ['mosmix:10510', 'mosmix:10510'],
    ['MOSMIX:e897', 'mosmix:E897'],
    ['E897', 'mosmix:E897'],
    ['01001', 'mosmix:01001'],
    ['K2360', 'mosmix:K2360'],
  ])('is found by its code: %s', async (id, expected) => {
    expect(await forecastPlace(id)).toBe(expected);
  });

  it.each([
    ['cdc:1443', 'mosmix:10803'],
    ['1443', 'mosmix:10803'],
    ['cdc:10510', 'mosmix:Q375'],
  ])('is found by the climate station it stands at: %s', async (id, expected) => {
    expect(await forecastPlace(id)).toBe(expected);
  });

  it.each(['10510', '10803'])('is not guessed from %s, which two stations have', async (id) => {
    await expect(forecastPlace(id)).rejects.toMatchObject(ambiguous(id));
  });

  it('is used when one number is the same station in both systems', async () => {
    expect(await forecastPlace('01443', ONE_NUMBER)).toBe('mosmix:01443');
  });

  it('gives way to the climate station that has none', async () => {
    expect(await forecastPlace('cdc:1447')).toBe('cdc:1447');
    expect(await forecastPlace('1447')).toBe('cdc:1447');
  });

  it('gives way to the climate station when the paired point is not in the catalogue', async () => {
    const without = CATALOGUE_ROWS.filter((row) => !row.startsWith('10803'));
    expect(await forecastPlace('cdc:1443', { catalogue: without })).toBe('cdc:1443');
  });

  it.each(['mosmix:99999', '99999', 'cdc:99999', 'mosmix:1443', 'Z999'])(
    'is missing for %s',
    async (id) => {
      await expect(forecastPlace(id)).rejects.toMatchObject(NOT_FOUND);
    },
  );
});

/** Flensburg has two codes in the synoptic list, and only the second is in the catalogue. */
describe('a station with two codes', () => {
  const FLENSBURG: Lists = {
    catalogue: [' A160 ---- FLENSBURG (SCHAEFERH  54.46    9.23    41'],
    pairs: [
      '1379;0-276-3-1379;10031;Flensburg (Schäferhaus);MODES III W;15,16,320;01.09.1865;54.773679;9.375294;40.5;40.5;;;;;0.05;;;;;;10;;;0;',
      '1379;0-276-3-1379;A160;Flensburg (Schäferhaus);MODES III W;15,16,320;01.09.1865;54.773679;9.375294;40.5;40.5;;;;;0.05;;;;;;10;;;0;',
    ],
    sites: [
      ['1379', 'Flensburg (Schäferhaus)', '2004-10-01', '2026-12-31', '9.3753', '54.7737', '40.5'],
    ],
  };

  it('has the forecast of the code that is in the catalogue', async () => {
    expect(await forecastPlace('cdc:1379', FLENSBURG)).toBe('mosmix:A160');
  });

  it('is found by either', async () => {
    expect(await climateStation('10031', FLENSBURG)).toBe('cdc:1379');
    expect((await find.findClimateStation('A160', startCall().deadline)).id).toBe('cdc:1379');
  });
});

describe('a list that cannot be read', () => {
  it('is no missing station: the pairs are needed for a forecast code', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    dwd.answer(STATION_LIST, htmlPage(504));
    await expect(
      find.findClimateStation('mosmix:10803', startCall().deadline),
    ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('is no ambiguous number either', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, htmlPage(504), htmlPage(504));
    await expect(find.findForecastPlace('10510', startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('leaves a climate station without its forecast point', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, htmlPage(504), htmlPage(504));
    const place = await find.findForecastPlace('cdc:1443', startCall().deadline);
    expect(place).toMatchObject({ kind: 'climate_station', station: { id: 'cdc:1443' } });
  });
});

it('fails when the caller cancels, and does not take the pairs for missing', async () => {
  // All but the pairs is read before, so nothing else can end the call.
  dwd.answer(CLIMATE, climateAnswer());
  dwd.answer(CATALOGUE, catalogueAnswer());
  dwd.answer(STATION_LIST, htmlPage(504), htmlPage(504));
  await find.findForecastPlace('cdc:1443', startCall().deadline);
  const before = dwd.sent.length;

  const { cancel, deadline } = startCall();
  dwd.answer(STATION_LIST, never);
  const call = track(find.findForecastPlace('cdc:1443', deadline));
  await vi.waitFor(() => expect(dwd.sent).toHaveLength(before + 1));
  cancel();
  await vi.waitFor(() => expect(call.status).not.toBe('pending'));
  expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  expect(dwd.sent[before]?.request.signal.aborted).toBe(true);
});
