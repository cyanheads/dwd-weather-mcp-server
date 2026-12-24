/**
 * @fileoverview The part of each health forecast that is for a place: pollen region and bioweather zone by DWD's maps,
 * and the nearest town with a UV index or a stress forecast. Rules are those of docs/design.md, tool 5 and "Choosing a
 * station"; distances were worked out apart from the server.
 * @module tests/services/health/health-areas.test
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GeoPoint } from '@/services/places/geo-point.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { MAPS } from '../../helpers/fake-map.js';
import {
  bioweatherFile,
  fileAnswer,
  HEALTH_FILES,
  type HealthMap,
  healthMapAnswer,
  pollenFile,
  STRESS_TOWNS,
  stressFile,
  stressTimes,
  UV_TOWN_ROWS,
  UV_TOWNS,
  uvFile,
} from '../../helpers/health-server.js';
import { northOf } from '../../helpers/points-around.js';
import { STATION_LIST, stationListAnswer } from '../../helpers/station-list.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

beforeAll(async () => {
  const [index, regions] = await Promise.all([
    import('@/services/places/place-index.js'),
    import('@/services/places/regions.js'),
  ]);
  await index.getPlaceIndex();
  // The real modules, kept for every start: reading the lists of places takes longer than a test.
  vi.doMock('@/services/places/place-index.js', () => ({ ...index }));
  vi.doMock('@/services/places/regions.js', () => ({ ...regions }));
});

/** The services of a process that has read nothing from DWD yet. */
let areas: typeof import('@/services/health/health-areas.js');
let places: typeof import('@/services/places/resolve-location.js');
beforeEach(async () => {
  vi.resetModules();
  [areas, places] = await Promise.all([
    import('@/services/health/health-areas.js'),
    import('@/services/places/resolve-location.js'),
  ]);
});

const FREIBURG = { latitude: 47.9948, longitude: 7.8499 };
const newDeadline = () => startCall({ requestMs: 20_000, totalMs: 30_000 }).deadline;

const serveMap = (...maps: readonly HealthMap[]) =>
  dwd.answer(MAPS, ...maps.map((map) => healthMapAnswer(map)));
/** The parameters of each request to the map server. */
const mapQueries = () =>
  dwd.sent.filter(({ url }) => url.pathname.endsWith('/ows')).map(({ url }) => url.searchParams);

describe('pollen region', () => {
  const find = (point: GeoPoint = FREIBURG) => areas.findPollen(point, newDeadline());
  const LEVELS = pollenFile({
    levels: {
      20: { Erle: ['1', '1', '1'] },
      50: { Erle: ['2', '2', '2'] },
      111: { Erle: ['3', '3', '3'] },
      121: { Erle: ['0-1', '0-1', '0-1'] },
    },
  });

  it.each([
    [111, 'Oberrhein und unteres Neckartal', '3'],
    [121, 'Allgäu/Oberbayern/Bay. Wald', '0-1'],
    [20, 'Mecklenburg-Vorpommern', '1'],
    [50, 'Brandenburg und Berlin', '2'],
  ])('%i on the map is %s in the file', async (number, region, alder) => {
    dwd.answer(HEALTH_FILES.pollen, fileAnswer(LEVELS));
    serveMap({ pollenAreas: [number] });
    const found = await find();
    expect(found).toMatchObject({ firstDate: '2026-12-23', region });
    expect(found?.plants.find(({ name }) => name === 'alder')?.days[0]?.level).toBe(alder);
  });

  it('is asked for by the point, latitude first', async () => {
    dwd.answer(HEALTH_FILES.pollen, fileAnswer(LEVELS));
    serveMap({});
    await find({ latitude: 47.995, longitude: 7.85 });
    const [query] = mapQueries();
    expect(query?.get('typeNames')).toBe('dwd:Pollenfluggebiete');
    expect(query?.get('CQL_FILTER')).toBe('INTERSECTS(THE_GEOM,POINT(47.995 7.85))');
  });

  it('is undefined where the map has none', async () => {
    dwd.answer(HEALTH_FILES.pollen, fileAnswer(LEVELS));
    serveMap({ pollenAreas: [] });
    expect(await find()).toBeUndefined();
  });

  it('on a boundary is the same one whichever comes first', async () => {
    const found: (string | undefined)[] = [];
    for (const pollenAreas of [
      [111, 113],
      [113, 111],
    ]) {
      vi.resetModules();
      areas = await import('@/services/health/health-areas.js');
      dwd.answer(HEALTH_FILES.pollen, fileAnswer(LEVELS));
      serveMap({ pollenAreas });
      found.push((await find())?.region);
    }
    expect(found[0]).toBeDefined();
    expect(found[1]).toBe(found[0]);
  });

  it('that the file does not have means that a layout has changed', async () => {
    dwd.answer(HEALTH_FILES.pollen, fileAnswer(LEVELS));
    serveMap({ pollenAreas: [130] });
    await expect(find()).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });

  it('is asked for once in 7 days for a point, and for each point', async () => {
    // One for now and one for a week later, when the first is too old to be asked about.
    dwd.answer(HEALTH_FILES.pollen, fileAnswer(LEVELS), fileAnswer(LEVELS));
    serveMap({ pollenAreas: [111] }, { pollenAreas: [121] }, { pollenAreas: [121] });
    expect((await find())?.region).toBe('Oberrhein und unteres Neckartal');
    expect((await find({ latitude: 47.4924, longitude: 11.0861 }))?.region).toBe(
      'Allgäu/Oberbayern/Bay. Wald',
    );
    // Less than a metre away.
    await find({ latitude: 47.994802, longitude: 7.849901 });
    expect(mapQueries()).toHaveLength(2);

    await pass(7 * 24 * 60 * 60 * 1000 - 1);
    await find();
    expect(mapQueries()).toHaveLength(2);
    await pass(1);
    expect((await find())?.region).toBe('Allgäu/Oberbayern/Bay. Wald');
    expect(mapQueries()).toHaveLength(3);
  });
});

describe('bioweather zone', () => {
  const find = () => areas.findBioweather(FREIBURG, newDeadline());

  /** Each zone as the map names it, and as the file does. */
  const NAMES = [
    [
      'Schles.-Holst., Hamburg, Bremen, nörd. Niedersach.',
      'Schleswig-Holstein, Hamburg, nördl. Niedersachsen, Bremen',
    ],
    ['Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern'],
    [
      'Südwestliches Niedersachsen, Nordrhein-Westfalen',
      'Südwestliches Niedersachsen, Nordrhein-Westfalen',
    ],
    ['Östliches und südliches Niedersachsen', 'Östliches und südliches Niedersachsen'],
    [
      'Berlin, Brandenburg, nördliches Sachsen-Anhalt',
      'Berlin, Brandenburg und im nördlichen Sachsen-Anhalt',
    ],
    ['Hessen, Rheinland-Pfalz, Saarland', 'Hessen, Rheinland-Pfalz, Saarland'],
    ['Südliches Sachsen-Anhalt, Thüringen, Sachsen', 'südl. Sachsen-Anhalt, Thüringen, Sachsen'],
    ['Baden', 'Baden'],
    [
      'Württemberg, Franken ohne östliches Oberfranken',
      'Württemberg, Franken ohne östl. Oberfranken',
    ],
    [
      'Niederbayern, Oberpfalz, östliches Oberfranken',
      'Niederbayern, Oberpfalz, östl. Oberfranken',
    ],
    ['Schwaben, Oberbayern', 'Schwaben, Oberbayern'],
  ] as const;

  it.each(NAMES)('"%s" on the map is "%s" in the file', async (onMap, inFile) => {
    dwd.answer(HEALTH_FILES.bioweather, fileAnswer(bioweatherFile()));
    serveMap({ bioweatherAreas: [onMap] });
    expect((await find())?.zone).toBe(inFile);
  });

  it('is asked for by name alone, because the two map servers number two zones differently', async () => {
    dwd.answer(HEALTH_FILES.bioweather, fileAnswer(bioweatherFile()));
    serveMap({});
    expect((await find())?.periods).toHaveLength(5);
    const [query] = mapQueries();
    expect(query?.get('typeNames')).toBe('dwd:Biowettergebiete');
    expect(query?.get('propertyName')?.split(',')).not.toContain('GF');
    expect(query?.get('CQL_FILTER')).toBe('INTERSECTS(THE_GEOM,POINT(47.9948 7.8499))');
  });

  it('gets the texts of its own letter', async () => {
    const hot = { today_afternoon: { effects: [['Hessen', 'F']] as const } };
    const cold = { today_afternoon: { effects: [['Sachsen', 'G']] as const } };
    dwd.answer(
      HEALTH_FILES.bioweather,
      fileAnswer(bioweatherFile({ halfDays: { F: hot, G: cold } })),
    );
    serveMap({ bioweatherAreas: ['Südliches Sachsen-Anhalt, Thüringen, Sachsen'] });
    expect((await find())?.periods[0]?.effects).toEqual([
      { name: 'Sachsen', parts: [], value: 'G' },
    ]);
  });

  it.each(['Sachsen', 'baden', 'constructor'])(
    '"%s", a name it does not know, means that a layout has changed',
    async (name) => {
      dwd.answer(HEALTH_FILES.bioweather, fileAnswer(bioweatherFile()));
      serveMap({ bioweatherAreas: [name] });
      await expect(find()).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
    },
  );

  it('is undefined where the map has none', async () => {
    dwd.answer(HEALTH_FILES.bioweather, fileAnswer(bioweatherFile()));
    serveMap({ bioweatherAreas: [] });
    expect(await find()).toBeUndefined();
  });
});

const resolve = (place: string) => places.resolvePoint({ by: 'place', place }, newDeadline());
const resolveAt = (point: GeoPoint) => places.resolvePoint({ by: 'point', point }, newDeadline());

describe('UV town', () => {
  const serve = (uvTowns: readonly string[] = UV_TOWN_ROWS, more: HealthMap = {}) => {
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile()));
    serveMap({ ...more, uvTowns });
  };

  it('for a valley town is not on the summit above it', async () => {
    serve();
    const { distanceKm, isNearerTooHigh, metresApart, town } = await areas.findUv(
      await resolve('Garmisch-Partenkirchen'),
      newDeadline(),
    );
    expect(town).toMatchObject({ elevationM: 515, name: 'München' });
    expect(distanceKm).toBeCloseTo(82.156, 2);
    expect(isNearerTooHigh).toBe(true);
    // The lowest ground of Garmisch-Partenkirchen is 674 m.
    expect(metresApart).toBe(159);
  });

  it('for a village is compared with the height of its climate station', async () => {
    serve();
    const munich = await resolve('München');
    const village = {
      ...munich,
      lowestGroundM: 1000,
      resolved: { ...munich.resolved, kind: 'station' as const },
    };
    const { metresApart, town } = await areas.findUv(village, newDeadline());
    expect(town).toMatchObject({ elevationM: 515, name: 'München' });
    expect(metresApart).toBe(485);
  });

  it('for a station on the summit is the summit', async () => {
    dwd.answer(STATION_LIST, stationListAnswer());
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile()));
    serveMap({ cells: { Gemeinden: ['809180118,Gemeinde Grainau'] } }, {});
    const { distanceKm, isNearerTooHigh, metresApart, town } = await areas.findUv(
      await resolve('Zugspitze'),
      newDeadline(),
    );
    expect(town).toMatchObject({ elevationM: 2960, name: 'Zugspitze' });
    expect(distanceKm).toBeCloseTo(0.195, 2);
    expect(isNearerTooHigh).toBe(false);
    expect(metresApart).toBe(4);
  });

  it('for coordinates is the nearest at any height, measured from the ground of the municipality', async () => {
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile()));
    serveMap({ cells: { Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] } }, {});
    const { distanceKm, metresApart, town } = await areas.findUv(
      await resolveAt({ latitude: 47.4917, longitude: 11.0955 }),
      newDeadline(),
    );
    expect(town.name).toBe('Zugspitze');
    expect(distanceKm).toBeCloseTo(11.253, 2);
    expect(metresApart).toBe(2286);
  });

  const at = (name: string, elevationM: number, km: number) => {
    const { latitude, longitude } = northOf(FREIBURG, km);
    return `${name},${elevationM},${latitude},${longitude}`;
  };
  /** With only these towns in the file and in the list. */
  const nearestTo = async (...rows: readonly string[]) => {
    const towns = Object.fromEntries(
      rows.map((row) => [row.slice(0, row.indexOf(',')), [0, 0, 0] as const]),
    );
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile({ towns })));
    serveMap({ uvTowns: rows });
    return areas.findUv(await resolve('Freiburg im Breisgau'), newDeadline());
  };

  it('may stand 600 m above the lowest ground, and not a metre more', async () => {
    // The lowest ground of Freiburg is 195 m.
    expect(await nearestTo(at('Ulm', 795, 10), at('Kiel', 200, 20))).toMatchObject({
      isNearerTooHigh: false,
      town: { name: 'Ulm' },
    });
    vi.resetModules();
    areas = await import('@/services/health/health-areas.js');
    expect(await nearestTo(at('Ulm', 796, 10), at('Kiel', 200, 20))).toMatchObject({
      isNearerTooHigh: true,
      town: { name: 'Kiel' },
    });
  });

  it('may be as far away as it has to be', async () => {
    const found = await nearestTo(at('Ulm', 796, 1), at('Kiel', 200, 700));
    expect(found.town.name).toBe('Kiel');
    expect(found.distanceKm).toBeCloseTo(700, 1);
  });

  it('is the nearest one when every town is too high', async () => {
    expect(await nearestTo(at('Ulm', 1500, 30), at('Kiel', 900, 40))).toMatchObject({
      isNearerTooHigh: false,
      metresApart: 1305,
      town: { name: 'Ulm' },
    });
  });

  it('comes from the list of German towns, which is asked for once in 30 days', async () => {
    serve();
    const location = await resolve('Freiburg im Breisgau');
    await areas.findUv(location, newDeadline());
    dwd.answer(HEALTH_FILES.thermal_stress, fileAnswer(stressFile()));
    await areas.findStress(location, newDeadline());
    expect(mapQueries().map((query) => query.get('typeNames'))).toEqual(['dwd:Uv_Stationen']);

    await pass(30 * 24 * 60 * 60 * 1000 - 1);
    serve();
    await areas.findUv(location, newDeadline());
    expect(mapQueries()).toHaveLength(1);
    await pass(1);
    await areas.findUv(location, newDeadline());
    expect(mapQueries()).toHaveLength(2);
  });

  it('is found among the others when the file names one that no list has', async () => {
    dwd.answer(
      HEALTH_FILES.uv,
      fileAnswer(uvFile({ towns: { Wolkenkuckucksheim: [9, 9, 9], ...UV_TOWNS } })),
    );
    serveMap({});
    const { town } = await areas.findUv(await resolve('Freiburg im Breisgau'), newDeadline());
    expect(town.name).toBe('Freiburg');
  });

  it('that the list has lost is the largest municipality of its name', async () => {
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile({ towns: { Seehausen: [0, 0, 0] } })));
    serveMap({ uvTowns: UV_TOWN_ROWS.filter((row) => !row.startsWith('Seehausen')) });
    const { town } = await areas.findUv(await resolve('Stendal'), newDeadline());
    // The town near Stendal, not the smaller one near Murnau.
    expect(town).toMatchObject({
      elevationM: 17,
      point: { latitude: 52.8904, longitude: 11.7532 },
    });
  });

  it('is none when no list has any town of the file', async () => {
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile({ towns: { Wolkenkuckucksheim: [9, 9, 9] } })));
    serveMap({});
    await expect(
      areas.findUv(await resolve('Freiburg im Breisgau'), newDeadline()),
    ).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });

  it.each([
    ['Ulm,,48.38,9.95', 'height'],
    ['Ulm,571,,9.95', 'latitude'],
  ])('fails when the list gives a town no %s', async (row) => {
    serve([row]);
    await expect(
      areas.findUv(await resolve('Freiburg im Breisgau'), newDeadline()),
    ).rejects.toMatchObject({ data: { reason: 'upstream_changed', source: 'uv_towns' } });
  });

  it('is not there without the list', async () => {
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile()));
    dwd.answer(MAPS, htmlPage(504));
    await expect(
      areas.findUv(await resolve('Freiburg im Breisgau'), newDeadline()),
    ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable', source: 'uv_towns' } });
  });
});

describe('stress town', () => {
  const serve = () => {
    dwd.answer(HEALTH_FILES.thermal_stress, fileAnswer(stressFile()));
    serveMap({});
  };

  it.each([
    // Under another name in the list of towns.
    ['Frankfurt am Main', 'Frankfurt/Main', 112, 9.336],
    ['List auf Sylt', 'List auf Sylt', 26, 1.726],
    // In no list of towns: the middle of the largest municipality of the name, and its lowest ground.
    ['Köln', 'Köln', 35, 0],
    ['Mannheim', 'Mannheim', 86, 0],
    ['Saarbrücken', 'Saarbrücken', 179, 0],
    ['Schwerin', 'Schwerin', 37, 0],
    ['Erfurt', 'Erfurt', 155, 0],
  ])('for %s is %s at %i m', async (place, name, elevationM, km) => {
    serve();
    const { distanceKm, town } = await areas.findStress(await resolve(place), newDeadline());
    expect(town).toMatchObject({ elevationM, name });
    expect(distanceKm).toBeCloseTo(km, 1);
  });

  it('gets the times of its own name in the file', async () => {
    const towns = {
      ...STRESS_TOWNS,
      Frankfurt: stressTimes(['hoch']),
      List: stressTimes(['mittel']),
    };
    dwd.answer(HEALTH_FILES.thermal_stress, fileAnswer(stressFile({ towns })));
    serveMap({});
    const first = async (place: string) =>
      (await areas.findStress(await resolve(place), newDeadline())).rows[0];
    expect(await first('Frankfurt am Main')).toMatchObject({ stress_de: 'hoch' });
    expect(await first('List auf Sylt')).toMatchObject({ stress_de: 'mittel' });
  });

  it('is one of all 34, each of which can be chosen', async () => {
    dwd.answer(HEALTH_FILES.thermal_stress, fileAnswer(stressFile()));
    serveMap({});
    const chosen = new Set<string>();
    const aliases: Record<string, string> = {
      Arkona: 'Putgarten',
      Frankfurt: 'Frankfurt am Main',
      List: 'List auf Sylt',
      Waren: 'Waren (Müritz)',
    };
    for (const town of Object.keys(STRESS_TOWNS)) {
      const location = await resolve(aliases[town] ?? town);
      chosen.add((await areas.findStress(location, newDeadline())).town.id);
    }
    expect([...chosen].sort()).toEqual(Object.keys(STRESS_TOWNS).sort());
  });
});
