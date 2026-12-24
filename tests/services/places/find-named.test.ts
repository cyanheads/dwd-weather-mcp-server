/**
 * @fileoverview From a text to the one place, station or country it names, or to an error that says what to send
 * instead, with the requests each case costs. The lists of places are the package's own; the list of stations and the
 * cells at a point are real answers of DWD.
 * @module tests/services/places/find-named.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { beforeAll, describe, expect, it } from 'vitest';
import { findNamed, type Named } from '@/services/places/find-named.js';
import { getPlaceIndex } from '@/services/places/place-index.js';
import { csvAnswer, htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  askedPoints,
  cellsAnswer,
  MAPS,
  mapFailure,
  useColdCaches,
} from '../../helpers/fake-map.js';
import { STATION_LIST, stationListAnswer, stationRow } from '../../helpers/station-list.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track } from '../../helpers/tracked-call.js';

useColdCaches();
const dwd = useFakeDwd();

/** The files of the index are read before the clock stops. */
beforeAll(async () => {
  await getPlaceIndex();
});

/** What the map says at the stations of the list and at one old centre, 24 December 2026. */
const CELLS = {
  FICHTELBERG: '814521440,Stadt Oberwiesenthal',
  HEIDESHEIM: '807339030,Stadt Ingelheim am Rhein',
  LINDENBERG: '812067493,Gemeinde Tauche',
  STOETTEN: '808117010,Gemeinde Böhmenkirch',
  ZUGSPITZE: '809180117,Gemeinde Garmisch-Partenkirchen',
} as const;

const find = (text: string): Promise<Named> => findNamed(text, startCall().deadline);

/** The kind and name of what was found. */
const nameOf = (named: Named): string => {
  if (named.kind === 'germany') return 'germany';
  if (named.kind === 'station') return `station ${named.station.name}`;
  return `${named.found.place.kind} ${named.found.place.name}`;
};

async function failureOf(text: string): Promise<McpError> {
  const error = await find(text).then(
    (named) => new Error(`found ${nameOf(named)}`),
    (reason: unknown) => reason,
  );
  if (error instanceof McpError) return error;
  throw error;
}

/** Whether the list of stations was read, and the points the map was asked about. */
const asked = () => ({
  map: askedPoints(dwd),
  stations: dwd.sent.filter(({ url }) => url.pathname.endsWith('.csv')).length,
});
const NOTHING_ASKED = { map: [], stations: 0 };

const answerStations = (...rows: readonly string[]): void =>
  dwd.answer(STATION_LIST, stationListAnswer(rows.length > 0 ? rows : undefined));
const answerCell = (cell: string): void => dwd.answer(MAPS, cellsAnswer({ Gemeinden: [cell] }));

describe('what needs no question to DWD', () => {
  it.each([
    ['Germany', 'germany'],
    ['Deutschland', 'germany'],
    ['DE', 'germany'],
    ['„Germany“', 'germany'],
    ['Münster', 'municipality Münster'],
    ['Köln-Porz', 'quarter Köln-Porz'],
    ['Bavaria', 'state Bayern'],
    ['Landkreis Harz', 'district Landkreis Harz'],
    ['Müritz', 'lake Müritz'],
    ['Nordfriesische Küste', 'coast Nordfriesische Küste'],
    ['German Bight', 'sea Deutsche Bucht'],
    ['Frankfurt', 'municipality Frankfurt am Main'],
  ])('%s', async (text, name) => {
    expect(nameOf(await find(text))).toBe(name);
    expect(asked()).toEqual(NOTHING_ASKED);
  });
});

describe('a name that several places share', () => {
  it('fails with every candidate, each with its centre, in the message as in the data', async () => {
    const error = await failureOf('Mülheim');
    expect(error.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(error.message).toBe(
      'Several places are called "Mülheim": Mülheim an der Ruhr; Mülheim an der Mosel; Köln-Mülheim.',
    );
    expect(error.data).toMatchObject({
      candidates: [
        { latitude: 51.4281, longitude: 6.885, name: 'Mülheim an der Ruhr' },
        { latitude: 49.9111, longitude: 7.0072, name: 'Mülheim an der Mosel' },
        { latitude: 50.984, longitude: 7.0305, name: 'Köln-Mülheim' },
      ],
      reason: 'place_ambiguous',
      recovery: {
        hint: 'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
      },
    });
    expect(asked()).toEqual(NOTHING_ASKED);
  });

  it.each(['Neustadt', 'Oberhausen', 'Neuenkirchen', 'Bodensee', 'Sankt Johann', 'Furth'])(
    'offers for %s names that each find one place, and another one each',
    async (text) => {
      const { data } = await failureOf(text);
      const { candidates } = data as { candidates: readonly { name: string }[] };
      const found = await Promise.all(candidates.map(({ name }) => find(name)));
      const places = found.map((named) => (named.kind === 'place' ? named.found.place : named));
      expect(new Set(places).size).toBe(candidates.length);
      expect(candidates.length).toBeGreaterThan(1);
      expect(asked()).toEqual(NOTHING_ASKED);
    },
  );

  it('tells two villages apart that share even the district', async () => {
    const { data } = await failureOf('Neuenkirchen, Vorpommern-Greifswald');
    expect(data).toMatchObject({
      candidates: [
        { latitude: 54.1204, longitude: 13.3745, name: 'Neuenkirchen bei Greifswald' },
        { latitude: 53.8005, longitude: 13.5689, name: 'Neuenkirchen bei Anklam' },
      ],
    });
  });
});

describe('a postcode', () => {
  it.each(['79098', ' 79098 ', 'D-79098', 'D 79098', '01067', '„79098“'])(
    'alone is refused: %j',
    async (text) => {
      const error = await failureOf(text);
      expect(error.code).toBe(JsonRpcErrorCode.NotFound);
      expect(error.message).toBe(`"${text}" is a postcode, and DWD publishes no list of those.`);
      expect(error.data).toMatchObject({ reason: 'place_not_found' });
      expect(asked()).toEqual(NOTHING_ASKED);
    },
  );

  it('before a name is left out', async () => {
    expect(nameOf(await find('01067 Dresden'))).toBe('municipality Dresden');
  });
});

describe('a town with the name of a station far away', () => {
  it('is the town, with the station and the name that finds it', async () => {
    answerStations();
    answerCell(CELLS.FICHTELBERG);
    const named = await find('Fichtelberg');
    expect(nameOf(named)).toBe('municipality Fichtelberg');
    expect(named).toMatchObject({
      distant: {
        nameToSend: 'Fichtelberg, Sachsen',
        station: { climateId: 'cdc:1358', elevationM: 1213, name: 'Fichtelberg' },
      },
    });
    // The list has 50.428295, 12.953583.
    expect(asked()).toEqual({ map: ['Gemeinden 50.42829 12.95358'], stations: 1 });
  });

  it('known by its short name is the town as well', async () => {
    answerStations();
    answerCell(CELLS.STOETTEN);
    const named = await find('Stoetten');
    expect(nameOf(named)).toBe('municipality Stötten a. Auerberg');
    expect(named).toMatchObject({ distant: { nameToSend: 'Stötten, Baden-Württemberg' } });
  });

  it('adds the station to the candidates when several towns have the name', async () => {
    answerStations();
    answerCell(CELLS.LINDENBERG);
    const { data } = await failureOf('Lindenberg');
    expect(data).toMatchObject({
      candidates: [
        { name: 'Lindenberg i. Allgäu' },
        { name: 'Lindenberg, Bad Dürkheim' },
        { name: 'Lindenberg, Mecklenburgische Seenplatte' },
        { latitude: 52.208489, longitude: 14.118032, name: 'Lindenberg, Brandenburg' },
      ],
    });
  });

  it.each([
    ['Fichtelberg, Sachsen', 'Fichtelberg', CELLS.FICHTELBERG],
    ['Lindenberg, Brandenburg', 'Lindenberg', CELLS.LINDENBERG],
    ['Stötten, Baden-Württemberg', 'Stötten', CELLS.STOETTEN],
  ])('offers a name for the station that finds it: %s', async (text, station, cell) => {
    answerStations();
    answerCell(cell);
    expect(nameOf(await find(text))).toBe(`station ${station}`);
  });

  it.each([
    ['its full name', 'Stötten a. Auerberg'],
    ['its district', 'Fichtelberg, Bayreuth'],
    ['its district in brackets', 'Lindenberg (Bad Dürkheim)'],
  ])('called by %s asks for no station', async (_, text) => {
    expect((await find(text)).kind).toBe('place');
    expect(asked()).toEqual(NOTHING_ASKED);
  });

  // The state given is not the station's, so the text cannot mean the station.
  it('called with its state asks for no station', async () => {
    answerStations();
    answerCell(CELLS.FICHTELBERG);
    expect(await find('Fichtelberg, Bayern')).not.toHaveProperty('distant');
  });

  it('is the town, with the station unread, when the list of stations or the map fails', async () => {
    dwd.answer(STATION_LIST, htmlPage(504));
    expect(await find('Fichtelberg')).toMatchObject({ distant: 'unread' });

    answerStations();
    dwd.answer(MAPS, mapFailure());
    const named = await find('Fichtelberg');
    expect(nameOf(named)).toBe('municipality Fichtelberg');
    expect(named).toMatchObject({ distant: 'unread' });
  });

  it.each([
    // The town's centre is 49.9994° north; 0.1798° are 19.99 km and 0.1799° are 20.004 km.
    ['up to 20 km away is the town’s own', 0.1798, false],
    ['farther away is another place', 0.1799, true],
  ])('a station %s', async (_, degrees, isDistant) => {
    const row = { latitude: Number((49.9994 + degrees).toFixed(4)), longitude: 11.8511 };
    answerStations(stationRow({ ...row, name: 'Fichtelberg' }));
    if (isDistant) answerCell(CELLS.FICHTELBERG);
    expect('distant' in (await find('Fichtelberg'))).toBe(isDistant);
  });

  it('ends with the call that is cancelled', async () => {
    dwd.answer(STATION_LIST, never);
    const { cancel, deadline } = startCall();
    const call = track(findNamed('Fichtelberg', deadline));
    await pass(0);
    cancel();
    await pass(0);
    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});

describe('a municipality merged away', () => {
  it('is the one at its old centre', async () => {
    answerCell(CELLS.HEIDESHEIM);
    const named = await find('Heidesheim am Rhein');
    expect(nameOf(named)).toBe('municipality Ingelheim am Rhein');
    expect(named).toMatchObject({
      found: { by: 'name', others: [] },
      oldCentre: { latitude: 49.9951, longitude: 8.1143 },
    });
    expect(asked()).toEqual({ map: ['Gemeinden 49.9951 8.1143'], stations: 0 });
  });

  it('is the city, not a quarter of it', async () => {
    answerCell('716051104,Erfurt-Ost');
    expect(nameOf(await find('Mönchenholzhausen'))).toBe('municipality Erfurt');
  });

  it('is not found when no cell lies at its old centre', async () => {
    dwd.answer(MAPS, cellsAnswer({}));
    const error = await failureOf('Heidesheim am Rhein');
    expect(error.message).toBe('"Heidesheim am Rhein" is no municipality any more.');
    expect(error.data).toMatchObject({ reason: 'place_not_found' });
  });

  it('fails with DWD’s reason when the map does', async () => {
    dwd.answer(MAPS, mapFailure());
    expect((await failureOf('Heidesheim am Rhein')).data).toMatchObject({
      reason: 'upstream_unavailable',
    });
  });
});

describe('a name that no place has', () => {
  it.each(['Zugspitze', 'ZUGSPITZE', 'Brocken', 'Zugspitze, Germany'])(
    'is a station’s: %s',
    async (text) => {
      answerStations();
      const named = await find(text);
      expect(named.kind).toBe('station');
      // Where the station stands matters only when the text says something about it.
      expect(asked()).toEqual({ map: [], stations: 1 });
    },
  );

  it.each(['Zugspitze, Bayern', 'Zugspitze (BY)', 'Zugspitze, Garmisch-Partenkirchen, Germany'])(
    'is a station’s when it stands where the text says: %s',
    async (text) => {
      answerStations();
      answerCell(CELLS.ZUGSPITZE);
      expect(nameOf(await find(text))).toBe('station Zugspitze');
    },
  );

  it('is not a station’s when it stands elsewhere, or in no municipality', async () => {
    answerStations();
    answerCell(CELLS.ZUGSPITZE);
    dwd.answer(MAPS, cellsAnswer({}));
    expect((await failureOf('Zugspitze, Tirol')).message).toBe(
      'No place called "Zugspitze" is in "Tirol". Names that contain it: Zugspitze.',
    );
    expect((await failureOf('UFS Deutsche Bucht, Helgoland')).message).toBe(
      'No place called "UFS Deutsche Bucht" is in "Helgoland". Names that contain it: UFS Deutsche Bucht.',
    );
  });

  it('is open between two stations more than a kilometre apart', async () => {
    const north = { latitude: 51.18, longitude: 8.49, name: 'Kahler Asten' };
    // 0.009° are 1.001 km and 0.0089° are 0.99 km.
    answerStations(
      stationRow({ ...north, id: '10427' }),
      stationRow({ ...north, id: '10428', latitude: 51.171 }),
    );
    expect((await failureOf('Kahler Asten')).data).toMatchObject({
      candidates: [north, { ...north, latitude: 51.171 }],
      reason: 'place_ambiguous',
    });
  });

  it('is the first of two stations at one site', async () => {
    const north = { latitude: 51.18, longitude: 8.49, name: 'Kahler Asten' };
    answerStations(
      stationRow({ ...north, id: '10427' }),
      stationRow({ ...north, id: '10428', latitude: 51.1711 }),
    );
    expect(await find('Kahler Asten')).toMatchObject({ station: { forecastId: 'mosmix:10427' } });
  });

  it.each([
    ['Wien', 'No place in Germany is called "Wien".'],
    ['Zürich, Schweiz', 'No place in Germany is called "Zürich, Schweiz".'],
    ['Nord-Süd-Dorf', 'No place in Germany is called "Nord-Süd-Dorf".'],
    ['...', 'No place in Germany is called "...".'],
  ])('is not found: %s', async (text, message) => {
    answerStations();
    const error = await failureOf(text);
    expect(error.code).toBe(JsonRpcErrorCode.NotFound);
    expect(error.message).toBe(message);
    expect(error.data).toEqual({
      reason: 'place_not_found',
      recovery: {
        hint: 'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
      },
    });
  });

  it('is not found, with the names that contain it', async () => {
    answerStations();
    const error = await failureOf('Garmisch');
    expect(error.message).toBe(
      'No place in Germany is called "Garmisch". Names that contain it: Garmisch-Partenkirchen; Landkreis Garmisch-Partenkirchen.',
    );
    expect(error.data).toMatchObject({
      reason: 'place_not_found',
      suggestions: ['Garmisch-Partenkirchen', 'Landkreis Garmisch-Partenkirchen'],
    });
  });

  it.each([
    ['Hamburg HafenCity', ['Hamburg']],
    ['Hamburg-HafenCity', ['Hamburg']],
    ['HafenCity Hamburg', ['Hamburg']],
    ['Hamburg \u2013 HafenCity', ['Hamburg']],
    ['Frankfurt Höchst', ['Frankfurt am Main', 'Höchst i. Odw.']],
    ['Flughafen Mu\u0308nchen', ['München']],
    ['Universität Heidelberg', ['Heidelberg']],
    ['Flughafen Köln/Bonn', ['Bonn']],
    ['Köln Messe Düsseldorf', ['Köln', 'Düsseldorf']],
  ])('is not found, with the town that the text begins or ends with: %s', async (text, towns) => {
    answerStations();
    const error = await failureOf(text);
    expect(error.message).toBe(
      `No place in Germany is called "${text}". Towns named in it: ${towns.join('; ')}.`,
    );
    expect(error.data).toMatchObject({ reason: 'place_not_found', suggestions: towns });
  });

  it('names no town for a word that many towns share, a sea, or a text without a town', async () => {
    for (const text of ['Neustadt Hinterhof', 'Nordsee Plattform', 'Atlantis Mitte Süd']) {
      answerStations();
      expect((await failureOf(text)).message).toBe(`No place in Germany is called "${text}".`);
    }
  });

  it('names the part that fits nothing, and is never a German town', async () => {
    answerStations();
    const error = await failureOf('Freiburg, Schweiz');
    expect(error.message).toBe(
      'No place called "Freiburg" is in "Schweiz". Names that contain it: Freiburg im Breisgau; Freiburg (Elbe); Freiburg-West; Freiburg-Ost mit Schwarzwald.',
    );
    expect(error.data).toMatchObject({ reason: 'place_not_found' });
  });

  it('is not called unknown while the list of stations cannot be read', async () => {
    dwd.answer(STATION_LIST, htmlPage(504));
    expect((await failureOf('Zugspitze')).data).toMatchObject({ reason: 'upstream_unavailable' });
    dwd.answer(STATION_LIST, csvAnswer('#ID;Stationsname', '5792;Zugspitze'));
    expect((await failureOf('Zugspitze')).data).toMatchObject({ reason: 'upstream_changed' });
  });
});
