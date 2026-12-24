/**
 * @fileoverview The five ways a tool asks for a place, with the whole `resolved` block, the notices, the credits and the
 * requests each one costs. Coordinates, cells and heights are those of the rows in `data/` and of DWD's own answers.
 * @module tests/services/places/resolve-location.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { beforeAll, describe, expect, it } from 'vitest';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';
import { getPlaceIndex } from '@/services/places/place-index.js';
import {
  type LocationQuery,
  resolveArea,
  resolvePoint,
  resolvePointAnywhere,
  resolvePointOrState,
  resolveState,
} from '@/services/places/resolve-location.js';
import { csvAnswer, htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  askedPoints,
  BACKUP_MAPS,
  type CellsAtPoint,
  cellsAnswer,
  MAPS,
  mapFailure,
  useColdCaches,
} from '../../helpers/fake-map.js';
import { STATION_LIST, stationListAnswer } from '../../helpers/station-list.js';
import { CLIMATE, climateAnswer, type SiteRow } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track } from '../../helpers/tracked-call.js';

useColdCaches();
const dwd = useFakeDwd();

/** The files of the index are read before the clock stops. */
beforeAll(async () => {
  await getPlaceIndex();
});

const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const FREIBURG_CREDIT = '© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)';
const NO_ANSWER_NOTICE = "DWD's map server did not say which municipality this point is in.";

const at = (latitude: number, longitude: number): LocationQuery => ({
  by: 'point',
  point: { latitude, longitude },
});
const called = (place: string): LocationQuery => ({ by: 'place', place });

const FREIBURG_EAST = at(47.995, 7.85);
const ZURICH = at(47.38, 8.54);

const RESOLVERS = {
  area: resolveArea,
  point: resolvePoint,
  pointAnywhere: resolvePointAnywhere,
  pointOrState: resolvePointOrState,
  state: resolveState,
} as const;
type Resolver = keyof typeof RESOLVERS;

const resolve = <R extends Resolver>(
  resolver: R,
  query: LocationQuery | string,
): ReturnType<(typeof RESOLVERS)[R]> =>
  RESOLVERS[resolver](
    typeof query === 'string' ? called(query) : query,
    startCall().deadline,
  ) as ReturnType<(typeof RESOLVERS)[R]>;

async function failureOf(resolver: Resolver, query: LocationQuery | string): Promise<McpError> {
  const error: unknown = await resolve(resolver, query).then(
    ({ resolved }) => new Error(`resolved to ${resolved.name}`),
    (reason: unknown) => reason,
  );
  if (error instanceof McpError) return error;
  throw error;
}

const answerCells = (cells: CellsAtPoint = {}): void => dwd.answer(MAPS, cellsAnswer(cells));
const answerStations = (): void => dwd.answer(STATION_LIST, stationListAnswer());

const GARMISCH_ROW = '809180117,Gemeinde Garmisch-Partenkirchen';
const FREIBURG_EAST_ROW = '708311002,Freiburg-Ost mit Schwarzwald';
const ids = (cells: readonly { readonly id: string }[] | undefined) => cells?.map(({ id }) => id);

describe('a town as a point', () => {
  it('is its centre, with its cells and lowest ground, without a request', async () => {
    expect(await resolve('point', 'Kiel')).toEqual({
      attribution: [PLACES_CREDIT],
      cells: [{ id: '801002000', kind: 'municipality', name: 'Kiel', population: 246_794 }],
      kind: 'point',
      lowestGroundM: -4,
      notices: [],
      point: { latitude: 54.3218, longitude: 10.1373 },
      resolved: {
        also_matches: [],
        district: 'Kiel',
        input: 'Kiel',
        kind: 'municipality',
        latitude: 54.3218,
        longitude: 10.1373,
        matched_by: 'name',
        name: 'Kiel',
        state: 'Schleswig-Holstein',
      },
    });
    expect(dwd.sent).toEqual([]);
  });

  it('that is divided has all its cells', async () => {
    const { cells, lowestGroundM } = await resolve('point', 'Freiburg im Breisgau');
    expect(ids(cells)).toEqual(['708311001', '708311002']);
    expect(lowestGroundM).toBe(195);
  });

  it('far larger than its namesakes comes with a notice that names them', async () => {
    const { notices, resolved } = await resolve('point', 'Münster');
    expect(notices).toEqual([
      'Read as Münster (Nordrhein-Westfalen). Other towns it could mean: Münster (Hessen); Münster, Donau-Ries.',
    ]);
    expect(resolved).toMatchObject({
      also_matches: ['Münster (Hessen)', 'Münster, Donau-Ries'],
      latitude: 51.9619,
      longitude: 7.6268,
      matched_by: 'name',
      name: 'Münster',
    });
  });

  it('names its district in the notice when that is not the town itself', async () => {
    const { notices } = await resolve('point', 'Friedberg');
    expect(notices).toEqual([
      'Read as Friedberg (Aichach-Friedberg, Bayern). Other towns it could mean: Friedberg (Hessen).',
    ]);
  });

  it('lists a district or state of the name without a notice', async () => {
    const { notices, resolved } = await resolve('point', 'Würzburg');
    expect(resolved.also_matches).toEqual(['Landkreis Würzburg']);
    expect(notices).toEqual([]);
    expect((await resolve('point', 'Bremen')).resolved.also_matches).toEqual(['Land Bremen']);
  });

  it.each([
    ['name', 'Weiden i.d. OPf.', 'Weiden i.d. OPf.'],
    ['short_name', 'Kempten', 'Kempten (Allgäu)'],
    ['alias', 'Munich', 'München'],
    ['spelling', 'Dusseldorf', 'Düsseldorf'],
  ])('says that it was found by %s', async (by, text, name) => {
    const { resolved } = await resolve('point', text);
    expect(resolved).toMatchObject({ input: text, matched_by: by, name });
  });
});

describe('a quarter as a point', () => {
  it('is the middle of its own cell and carries the credit of its boundary', async () => {
    expect(await resolve('point', 'Wannsee, Berlin')).toEqual({
      attribution: [
        PLACES_CREDIT,
        'Geoportal Berlin /Ortsteile von Berlin (2020; Daten modifiziert)',
      ],
      cells: [
        {
          credit: 'Geoportal Berlin /Ortsteile von Berlin (2020; Daten modifiziert)',
          id: '711000607',
          kind: 'quarter',
          name: 'Berlin-Wannsee',
          population: 3_669_491,
        },
      ],
      kind: 'point',
      lowestGroundM: 28,
      notices: [],
      point: { latitude: 52.4203, longitude: 13.1407 },
      resolved: {
        also_matches: [],
        district: 'Berlin',
        input: 'Wannsee, Berlin',
        kind: 'quarter',
        latitude: 52.4203,
        longitude: 13.1407,
        matched_by: 'name',
        name: 'Berlin-Wannsee',
        state: 'Berlin',
      },
    });
  });
});

describe('coordinates', () => {
  it('are kept as sent, with the quarter and the credit of the cell they lie in', async () => {
    answerCells({ Gemeinden: [FREIBURG_EAST_ROW] });
    const location = await resolve('point', FREIBURG_EAST);
    expect(location).toEqual({
      attribution: [PLACES_CREDIT, FREIBURG_CREDIT],
      cells: [
        {
          credit: FREIBURG_CREDIT,
          id: '708311002',
          kind: 'quarter',
          name: 'Freiburg-Ost mit Schwarzwald',
          population: 231_195,
        },
      ],
      kind: 'point',
      notices: [],
      point: { latitude: 47.995, longitude: 7.85 },
      resolved: {
        also_matches: [],
        district: 'Freiburg im Breisgau',
        input: '47.995, 7.85',
        kind: 'quarter',
        latitude: 47.995,
        longitude: 7.85,
        matched_by: 'coordinates',
        name: 'Freiburg-Ost mit Schwarzwald',
        state: 'Baden-Württemberg',
      },
    });
    expect(askedPoints(dwd)).toEqual(['Gemeinden 47.995 7.85']);
  });

  it('on a boundary have the cells of both sides', async () => {
    answerCells({ Gemeinden: [FREIBURG_EAST_ROW, '708311001,Freiburg-West'] });
    const { cells, resolved } = await resolve('point', FREIBURG_EAST);
    expect(ids(cells)).toEqual(['708311001', '708311002']);
    expect(resolved.name).toBe('Freiburg-West');
  });

  it('in a municipality that is newer than the package have its name and state from the map', async () => {
    answerCells({ Gemeinden: ['816099001,Stadt Neustadt am Test'] });
    const { attribution, cells, resolved } = await resolve('point', at(50.7, 11.6));
    expect(cells).toEqual([
      { id: '816099001', kind: 'municipality', name: 'Neustadt am Test', population: 0 },
    ]);
    expect(resolved).toEqual({
      also_matches: [],
      input: '50.7, 11.6',
      kind: 'municipality',
      latitude: 50.7,
      longitude: 11.6,
      matched_by: 'coordinates',
      name: 'Neustadt am Test',
      state: 'Thüringen',
    });
    expect(attribution).toEqual([ATTRIBUTION.places]);
  });

  it.each(['point', 'pointOrState', 'state'] as const)(
    'in no German municipality fail for a tool that needs one: %s',
    async (resolver) => {
      answerCells();
      const error = await failureOf(resolver, ZURICH);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toBe('No German municipality lies at 47.38, 8.54.');
      expect(error.data).toEqual({
        latitude: 47.38,
        longitude: 8.54,
        reason: 'outside_germany',
        recovery: {
          hint: 'No German municipality lies at these coordinates. Send a point on land in Germany or name a town. For a forecast at the same coordinates call dwd_get_weather, which uses DWD forecast points worldwide.',
        },
      });
    },
  );

  it('in no German municipality are a point for a tool that works anywhere', async () => {
    answerCells();
    expect(await resolve('pointAnywhere', ZURICH)).toEqual({
      attribution: [],
      cells: [],
      kind: 'point',
      notices: [],
      point: { latitude: 47.38, longitude: 8.54 },
      resolved: {
        also_matches: [],
        input: '47.38, 8.54',
        kind: 'point',
        latitude: 47.38,
        longitude: 8.54,
        matched_by: 'coordinates',
        name: '47.38, 8.54',
      },
    });
  });
});

describe('when DWD’s map servers fail', () => {
  const WITHOUT_CELLS = {
    attribution: [],
    kind: 'point',
    notices: [NO_ANSWER_NOTICE],
    point: { latitude: 47.995, longitude: 7.85 },
    resolved: {
      also_matches: [],
      input: '47.995, 7.85',
      kind: 'point',
      latitude: 47.995,
      longitude: 7.85,
      matched_by: 'coordinates',
      name: '47.995, 7.85',
    },
  };

  it('a tool that works anywhere goes on without cells and says so', async () => {
    dwd.answer(MAPS, htmlPage(503));
    dwd.answer(BACKUP_MAPS, htmlPage(503));
    const call = track(resolve('pointAnywhere', FREIBURG_EAST));
    await pass(1000);
    expect(call.value).toEqual(WITHOUT_CELLS);
    expect(call.value).not.toHaveProperty('cells');
    expect(dwd.sent.map(({ url }) => url.host)).toEqual(['maps.dwd.de', 'brz-maps.dwd.de']);
  });

  it('it goes on as well when the answer cannot be read or does not come in time', async () => {
    dwd.answer(MAPS, csvAnswer('FID,NAME', '1,Freiburg'));
    expect(await resolve('pointAnywhere', FREIBURG_EAST)).toEqual(WITHOUT_CELLS);

    dwd.answer(MAPS, never);
    dwd.answer(BACKUP_MAPS, never);
    const call = track(resolve('pointAnywhere', FREIBURG_EAST));
    await pass(15_000);
    expect(call.value).toEqual(WITHOUT_CELLS);
    // The load runs on for the next caller. It ends here, within its 60 s.
    await pass(60_000);
  });

  it('it keeps the name and position of a station', async () => {
    answerStations();
    dwd.answer(MAPS, mapFailure());
    expect(await resolve('pointAnywhere', 'Zugspitze')).toEqual({
      attribution: [],
      kind: 'point',
      notices: [NO_ANSWER_NOTICE],
      point: { latitude: 47.421037, longitude: 10.984761 },
      resolved: {
        also_matches: [],
        input: 'Zugspitze',
        kind: 'station',
        latitude: 47.421037,
        longitude: 10.984761,
        matched_by: 'station_name',
        name: 'Zugspitze',
      },
      stationId: 'cdc:5792',
    });
  });

  it.each(['area', 'point', 'pointOrState', 'state'] as const)(
    'every other tool fails with DWD’s reason: %s',
    async (resolver) => {
      const requests = resolver === 'area' ? 3 : 1;
      dwd.answer(MAPS, ...Array.from({ length: requests }, mapFailure));
      expect((await failureOf(resolver, FREIBURG_EAST)).data).toMatchObject({
        reason: 'upstream_unavailable',
      });
    },
  );

  it.each(['area', 'point', 'pointAnywhere', 'pointOrState', 'state'] as const)(
    'a cancelled call is an error, never an answer without cells: %s',
    async (resolver) => {
      dwd.answer(MAPS, ...Array.from({ length: resolver === 'area' ? 2 : 1 }, () => never));
      const { cancel, deadline } = startCall();
      const call = track<unknown>(RESOLVERS[resolver](FREIBURG_EAST, deadline));
      await pass(0);
      expect(dwd.sent.length).toBeGreaterThan(0);
      cancel();
      await pass(0);
      expect(call).toMatchObject({
        error: { code: JsonRpcErrorCode.RequestCancelled },
        status: 'rejected',
      });
      expect(dwd.sent.every(({ request }) => request.signal.aborted)).toBe(true);
    },
  );
});

describe('a village known by its climate station', () => {
  const TODTNAUBERG: SiteRow = [
    '7134',
    'Todtnau-Todtnauberg',
    '2004-02-01',
    '2013-02-11',
    '7.9491',
    '47.8563',
    '1047.4',
  ];
  const TODTNAU: CellsAtPoint = { Gemeinden: ['808336087,Stadt Todtnau'] };
  const NOTICE =
    '"Todtnauberg" is in none of DWD\'s lists of places. The position used is that of DWD\'s climate station Todtnau-Todtnauberg (cdc:7134, 1047 m), in Todtnau. There can be other places of this name, where DWD never had a station.';
  const answerVillages = (...sites: readonly SiteRow[]): void =>
    dwd.answer(CLIMATE, climateAnswer({ sites }));

  it('is at that station, at its height, without stationId, and the notice says where that comes from', async () => {
    answerStations();
    answerVillages(TODTNAUBERG);
    answerCells(TODTNAU);
    const location = await resolve('point', 'Todtnauberg');
    expect(location).toMatchObject({
      attribution: [PLACES_CREDIT],
      cells: [{ id: '808336087' }],
      lowestGroundM: 1047.4,
      notices: [NOTICE],
      point: { latitude: 47.8563, longitude: 7.9491 },
      resolved: {
        also_matches: [],
        district: 'Lörrach',
        input: 'Todtnauberg',
        kind: 'station',
        latitude: 47.8563,
        longitude: 7.9491,
        matched_by: 'station_name',
        name: 'Todtnau-Todtnauberg',
        state: 'Baden-Württemberg',
      },
    });
    expect(location).not.toHaveProperty('stationId');
  });

  it('is there without its municipality when the map fails', async () => {
    answerStations();
    answerVillages(TODTNAUBERG);
    dwd.answer(MAPS, mapFailure());
    const { notices } = await resolve('pointAnywhere', 'Todtnauberg');
    expect(notices).toEqual([NO_ANSWER_NOTICE, NOTICE.replace(', in Todtnau', '')]);
  });

  it('gives the state and the warning cells of where it lies, with the notice', async () => {
    answerStations();
    answerVillages(TODTNAUBERG);
    answerCells(TODTNAU);
    expect(await resolve('state', 'Todtnauberg')).toMatchObject({
      notices: [NOTICE],
      state: { code: 'BW' },
    });
    dwd.answer(MAPS, cellsAnswer({}), cellsAnswer({}));
    const { cells, notices } = await resolve('area', 'Todtnauberg');
    expect(ids(cells)).toEqual(['808336087']);
    expect(notices).toEqual([NOTICE]);
  });

  const NORDDEICH: SiteRow = [
    '3629',
    'Norden-Norddeich',
    '1986-07-01',
    '1999-03-31',
    '7.1642',
    '53.6159',
    '1',
  ];

  it.each(['area', 'point', 'state'] as const)(
    'with the name of a small municipality gives way to it, and the notice says how to get it: %s',
    async (resolver) => {
      answerVillages(NORDDEICH);
      const { notices, resolved } = await resolve(resolver, 'Norddeich');
      expect(resolved).toMatchObject({
        also_matches: ['Norden-Norddeich'],
        district: 'Dithmarschen',
        kind: 'municipality',
        name: 'Norddeich',
      });
      expect(notices).toEqual([
        "Read as the municipality Norddeich (Dithmarschen, Schleswig-Holstein). Villages or quarters elsewhere have the name too, going by DWD's climate stations: Norden-Norddeich. If one of them is meant, send its name as written here.",
      ]);
    },
  );

  it('may exist beside a small municipality while the list of stations cannot be read', async () => {
    dwd.answer(CLIMATE, htmlPage(504));
    const { notices, resolved } = await resolve('point', 'Norddeich');
    expect(resolved.also_matches).toEqual([]);
    expect(notices).toEqual([
      "Read as the municipality Norddeich (Dithmarschen, Schleswig-Holstein). There may also be a village or quarter of this name elsewhere: DWD's list of climate stations, which names them, could not be read.",
    ]);
  });
});

describe('a station as a place', () => {
  it('has its own position, stationId and the municipality it stands in, at any height', async () => {
    answerStations();
    answerCells({ Gemeinden: [GARMISCH_ROW] });
    const location = await resolve('point', 'Zugspitze');
    expect(location).toEqual({
      attribution: [PLACES_CREDIT],
      cells: [
        {
          id: '809180117',
          kind: 'municipality',
          name: 'Garmisch-Partenkirchen',
          population: 27_215,
        },
      ],
      kind: 'point',
      notices: [],
      point: { latitude: 47.421037, longitude: 10.984761 },
      resolved: {
        also_matches: [],
        district: 'Garmisch-Partenkirchen',
        input: 'Zugspitze',
        kind: 'station',
        latitude: 47.421037,
        longitude: 10.984761,
        matched_by: 'station_name',
        name: 'Zugspitze',
        state: 'Bayern',
      },
      stationId: 'cdc:5792',
    });
  });

  it('omits stationId when the synoptic list has no climate id for it', async () => {
    dwd.answer(
      STATION_LIST,
      stationListAnswer([
        ';0-20000-0-99998;99998;Testgipfel;AMDA II;15;01.01.1990;47.421037;10.984761;2000.0;2000;;2000;0;2;0.05;2;;1;2.5;2.3;10;;;0;1.55',
      ]),
    );
    answerCells({ Gemeinden: [GARMISCH_ROW] });
    const location = await resolve('point', 'Testgipfel');
    expect(location.resolved).toMatchObject({ kind: 'station', name: 'Testgipfel' });
    expect(location).not.toHaveProperty('stationId');
  });

  it('gives way to a town of the name, and the notice says how to get it', async () => {
    answerStations();
    answerCells({ Gemeinden: ['814521440,Stadt Oberwiesenthal'] });
    const { notices, point, resolved } = await resolve('point', 'Fichtelberg');
    expect(point).toEqual({ latitude: 49.9994, longitude: 11.8511 });
    expect(resolved).toMatchObject({
      also_matches: ['Fichtelberg, Sachsen (cdc:1358, 1213 m)'],
      kind: 'municipality',
      name: 'Fichtelberg',
      state: 'Bayern',
    });
    expect(notices).toEqual([
      'Read as the town Fichtelberg (Bayreuth, Bayern), not the weather station Fichtelberg (cdc:1358, 1213 m), which is 92 km away. For the station send Fichtelberg, Sachsen.',
    ]);
  });

  it('that cannot be looked up is mentioned beside the town of the name', async () => {
    dwd.answer(STATION_LIST, htmlPage(504));
    const { notices, resolved } = await resolve('point', 'Fichtelberg');
    expect(resolved).toMatchObject({ also_matches: [], name: 'Fichtelberg', state: 'Bayern' });
    expect(notices).toEqual([
      'Read as the town Fichtelberg (Bayreuth, Bayern). There may also be a weather station of this name elsewhere: it could not be looked up at DWD.',
    ]);
  });

  it('at sea is in no municipality', async () => {
    answerStations();
    answerCells();
    expect((await failureOf('point', 'UFS Deutsche Bucht')).data).toMatchObject({
      latitude: 54.179583,
      longitude: 7.458717,
      reason: 'outside_germany',
    });
    const { cells, resolved } = await resolve('pointAnywhere', 'UFS Deutsche Bucht');
    expect(cells).toEqual([]);
    expect(resolved).not.toHaveProperty('state');
    expect(resolved).toMatchObject({ kind: 'station', name: 'UFS Deutsche Bucht' });
  });
});

describe('a municipality merged away', () => {
  it('is read at its old centre and says what took it in', async () => {
    answerCells({ Gemeinden: ['807339030,Stadt Ingelheim am Rhein'] });
    expect(await resolve('point', 'Heidesheim am Rhein')).toEqual({
      attribution: [PLACES_CREDIT],
      cells: [
        { id: '807339030', kind: 'municipality', name: 'Ingelheim am Rhein', population: 35_193 },
      ],
      kind: 'point',
      lowestGroundM: 79,
      notices: [],
      point: { latitude: 49.9951, longitude: 8.1143 },
      resolved: {
        also_matches: [],
        district: 'Mainz-Bingen',
        input: 'Heidesheim am Rhein',
        kind: 'municipality',
        latitude: 49.9951,
        longitude: 8.1143,
        matched_by: 'name',
        merged_into: 'Ingelheim am Rhein',
        name: 'Ingelheim am Rhein',
        state: 'Rheinland-Pfalz',
      },
    });
  });
});

describe('an area where one point is needed', () => {
  const TOO_BROAD = 'is an area with many towns, and this needs one point. Towns in it:';

  it.each([
    ['Landkreis Harz', 'Halberstadt; Wernigerode; Quedlinburg; Blankenburg (Harz); Thale'],
    ['Hesse', 'Frankfurt am Main; Wiesbaden; Kassel; Darmstadt; Offenbach am Main'],
    ['Germany', 'Berlin; Hamburg; München; Köln; Frankfurt am Main'],
    ['Land Bremen', 'Bremen; Bremerhaven'],
  ])('fails with its largest towns, each once: %s', async (text, towns) => {
    for (const resolver of ['point', 'pointAnywhere'] as const) {
      const error = await failureOf(resolver, text);
      expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
      expect(error.message).toBe(`"${text}" ${TOO_BROAD} ${towns}.`);
      expect(error.data).toMatchObject({
        candidates: towns.split('; ').map((name) => ({ name })),
        reason: 'place_too_broad',
      });
    }
    expect(dwd.sent).toEqual([]);
  });

  it('gives every town offered its centre', async () => {
    const { data } = await failureOf('point', 'Landkreis Harz');
    expect(data).toMatchObject({
      candidates: [
        { latitude: 51.8961, longitude: 11.0473, name: 'Halberstadt' },
        { latitude: 51.8345, longitude: 10.7843, name: 'Wernigerode' },
        { latitude: 51.7893, longitude: 11.144, name: 'Quedlinburg' },
        { latitude: 51.7913, longitude: 10.9526, name: 'Blankenburg (Harz)' },
        { latitude: 51.7509, longitude: 11.0371, name: 'Thale' },
      ],
    });
  });

  it('fails for a sea area, which has no centre', async () => {
    const error = await failureOf('point', 'German Bight');
    expect(error.message).toBe('Deutsche Bucht is a sea area, and this needs one point in it.');
    expect(error.data).toMatchObject({ reason: 'place_not_found' });
  });

  it('is not the case for a lake or coast area, which has a centre', async () => {
    expect((await resolve('point', 'Müritz')).point).toEqual({
      latitude: 53.4212,
      longitude: 12.6894,
    });
    expect((await resolve('point', 'Seegebiet Helgoland')).point).toEqual({
      latitude: 54.1933,
      longitude: 7.8351,
    });
  });
});

describe('a point or a state', () => {
  it('is the state when the text names one', async () => {
    expect(await resolve('pointOrState', 'Bavaria')).toEqual({
      attribution: [PLACES_CREDIT],
      kind: 'state',
      notices: [],
      resolved: {
        also_matches: [],
        input: 'Bavaria',
        kind: 'state',
        matched_by: 'alias',
        name: 'Bayern',
        state: 'Bayern',
      },
      state: expect.objectContaining({ code: 'BY', name: 'Bayern' }),
    });
  });

  it('is the city for Berlin, Hamburg and Bremen, and the state with Land before it', async () => {
    for (const text of ['Berlin', 'Hamburg', 'Bremen']) {
      expect(await resolve('pointOrState', text)).toMatchObject({
        kind: 'point',
        resolved: { kind: 'municipality', name: text },
      });
    }
    expect(await resolve('pointOrState', 'Land Bremen')).toMatchObject({
      kind: 'state',
      state: { code: 'HB' },
    });
  });

  it('is a point for coordinates, and too broad for a district', async () => {
    answerCells({ Gemeinden: [FREIBURG_EAST_ROW] });
    expect((await resolve('pointOrState', FREIBURG_EAST)).kind).toBe('point');
    expect((await failureOf('pointOrState', 'Landkreis Harz')).data).toMatchObject({
      reason: 'place_too_broad',
    });
  });
});

describe('a state', () => {
  it.each([
    ['Brandenburg', 'BB', 'Brandenburg', 'state'],
    ['NRW', 'NW', 'Nordrhein-Westfalen', 'state'],
    ['Berlin', 'BE', 'Berlin', 'state'],
    ['Hamburg', 'HH', 'Hamburg', 'state'],
    ['Bremen', 'HB', 'Bremen', 'state'],
    ['Bremerhaven', 'HB', 'Bremerhaven', 'municipality'],
    ['Köln-Porz', 'NW', 'Köln-Porz', 'quarter'],
    ['Landkreis Harz', 'ST', 'Landkreis Harz', 'district'],
    ['Friedberg, Hessen', 'HE', 'Friedberg (Hessen)', 'municipality'],
  ])('is found for %s', async (text, code, name, kind) => {
    const location = await resolve('state', text);
    expect(location).toMatchObject({ kind: 'state', resolved: { kind, name }, state: { code } });
    expect(dwd.sent).toEqual([]);
  });

  it('keeps the notice about a town of the same name in another state', async () => {
    const { notices, state } = await resolve('state', 'Frankfurt');
    expect(state.code).toBe('HE');
    expect(notices).toEqual([
      'Read as Frankfurt am Main (Hessen). Other towns it could mean: Frankfurt (Oder).',
    ]);
  });

  it('is found for coordinates and for a station', async () => {
    answerCells({ Gemeinden: [FREIBURG_EAST_ROW] });
    expect(await resolve('state', FREIBURG_EAST)).toMatchObject({
      attribution: [PLACES_CREDIT, FREIBURG_CREDIT],
      resolved: { matched_by: 'coordinates' },
      state: { code: 'BW' },
    });
    answerStations();
    answerCells({ Gemeinden: [GARMISCH_ROW] });
    expect(await resolve('state', 'Zugspitze')).toMatchObject({
      resolved: { kind: 'station', name: 'Zugspitze' },
      state: { code: 'BY' },
    });
  });

  it.each([
    ['Germany', '"Germany" is the whole country, and this needs one of its states.'],
    ['Deutsche Bucht', 'Deutsche Bucht is a sea area, which belongs to no state.'],
    ['North Frisian coast', 'Nordfriesische Küste is a coast area, which belongs to no state.'],
  ])('cannot be said for %s', async (text, message) => {
    const error = await failureOf('state', text);
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe(message);
    expect(error.data).toEqual({
      reason: 'place_has_no_state',
      recovery: {
        hint: 'For all of Germany repeat the call with scope germany_short_range or germany_medium_range, for the sea or a coast with scope sea, coast or sea_warnings, each without a place.',
      },
    });
  });

  // `state` in `regions.ts`: the one DWD assigns a lake to.
  it.each([
    ['Müritz', 'MV'],
    ['Lake Constance', 'BW'],
    ['Lake Starnberg', 'BY'],
  ])('is for the lake %s the one DWD assigns it to', async (text, code) => {
    expect(await resolve('state', text)).toMatchObject({ kind: 'state', state: { code } });
  });
});

describe('the warning cells of an area', () => {
  it('are none for Germany, which means all', async () => {
    const germany = { also_matches: [], kind: 'germany', name: 'Deutschland' };
    expect(await resolve('area', 'DE')).toEqual({
      attribution: [],
      kind: 'area',
      notices: [],
      resolved: { ...germany, input: 'DE', matched_by: 'alias' },
    });
    expect((await resolve('area', 'deutschland')).resolved).toEqual({
      ...germany,
      input: 'deutschland',
      matched_by: 'name',
    });
  });

  it.each([
    ['a town and the lake it lies in', 'Chiemsee', ['809187123', '209913000'], 'lake'],
    ['an island and the sea around it', 'Helgoland', ['801056025', '501000002'], 'coast area'],
  ])('are those of %s', async (_, text, cells, water) => {
    const location = await resolve('area', text);
    expect(ids(location.cells)).toEqual(cells);
    expect(location.notices).toEqual([`The ${water} of the same name is included.`]);
    expect(location.resolved).toMatchObject({
      also_matches: [],
      kind: 'municipality',
      name: text,
    });
  });

  it('are those of the city for Bremen, and with Bremerhaven for its state', async () => {
    expect(ids((await resolve('area', 'Bremen')).cells)).toEqual(['704011001', '704011002']);
    expect(ids((await resolve('area', 'Land Bremen')).cells)).toEqual([
      '704011001',
      '704011002',
      '704012000',
    ]);
  });

  it.each([
    ['Landkreis Harz', 20],
    ['Berlin', 97],
    ['Lake Constance', 3],
    ['German Bight', 1],
    ['Köln-Porz', 1],
  ])('are all of %s', async (text, count) => {
    expect((await resolve('area', text)).cells).toHaveLength(count);
    expect(dwd.sent).toEqual([]);
  });

  it('at coordinates are asked of all three layers, since municipalities reach over lakes', async () => {
    const lake: CellsAtPoint = { Binnenseen: ['208438000,Bodensee - Mitte'] };
    dwd.answer(MAPS, cellsAnswer(lake), cellsAnswer(lake), cellsAnswer(lake));
    const location = await resolve('area', at(47.6, 9.45));
    expect(ids(location.cells)).toEqual(['208438000']);
    expect(location.resolved).toMatchObject({
      kind: 'lake',
      matched_by: 'coordinates',
      name: 'Bodensee - Mitte',
      state: 'Baden-Württemberg',
    });
    expect(askedPoints(dwd).toSorted()).toEqual([
      'Binnenseen 47.6 9.45',
      'Gemeinden 47.6 9.45',
      'Kueste 47.6 9.45',
    ]);
  });

  it('at coordinates in a town and on a lake are both, and the town gives the name', async () => {
    const both: CellsAtPoint = {
      Binnenseen: ['209910000,Tegernsee'],
      Gemeinden: ['809182132,Stadt Tegernsee'],
    };
    dwd.answer(MAPS, cellsAnswer(both), cellsAnswer(both), cellsAnswer(both));
    const { cells, resolved } = await resolve('area', at(47.713, 11.75));
    expect(cells?.map(({ id, kind }) => [id, kind])).toEqual([
      ['809182132', 'municipality'],
      ['209910000', 'lake'],
    ]);
    expect(resolved.kind).toBe('municipality');
  });

  it('at a station are those of all three layers as well', async () => {
    const summit: CellsAtPoint = { Gemeinden: [GARMISCH_ROW] };
    answerStations();
    dwd.answer(MAPS, cellsAnswer(summit), cellsAnswer(summit), cellsAnswer(summit));
    const { cells, resolved } = await resolve('area', 'Zugspitze');
    expect(ids(cells)).toEqual(['809180117']);
    expect(resolved).toMatchObject({ kind: 'station', name: 'Zugspitze', state: 'Bayern' });
    expect(askedPoints(dwd)).toHaveLength(3);
  });

  it('at coordinates on the open sea do not exist', async () => {
    dwd.answer(MAPS, cellsAnswer({}), cellsAnswer({}), cellsAnswer({}));
    const error = await failureOf('area', at(55.5, 4));
    expect(error.message).toBe('No DWD warning area lies at 55.5, 4.');
    expect(error.data).toMatchObject({
      latitude: 55.5,
      longitude: 4,
      reason: 'outside_warning_area',
    });
  });

  it('are not said when one of the three layers cannot be read', async () => {
    const answer = cellsAnswer({ Gemeinden: [FREIBURG_EAST_ROW] });
    dwd.answer(MAPS, answer, mapFailure(), answer);
    expect((await failureOf('area', FREIBURG_EAST)).data).toMatchObject({
      reason: 'upstream_unavailable',
    });
  });
});
