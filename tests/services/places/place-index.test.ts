/**
 * @fileoverview The index of places against the package's own lists in `data/`, counted and added up apart from the
 * code, and its rules for names, quarters, uninhabited areas and heights on small lists.
 * @module tests/services/places/place-index.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { placeKey } from '@/services/places/normalize-name.js';
import {
  buildPlaceIndex,
  getPlaceIndex,
  getWarningCells,
  type Place,
  type PlaceIndex,
} from '@/services/places/place-index.js';
import {
  cellRowsOf,
  indexOf,
  municipalityRowOf,
  placesOf,
  readCellRows,
  readMunicipalityRows,
  type TownInput,
} from '../../helpers/place-rows.js';

let index: PlaceIndex;
beforeAll(async () => {
  index = await getPlaceIndex();
});

/** What a name finds, as `kind name`, with the way it was found. */
const found = (places: PlaceIndex, name: string): string[] =>
  (places.names.get(placeKey(name)) ?? []).map(
    ({ by, place }) => `${by}: ${place.kind} ${place.name}`,
  );

function only(places: PlaceIndex, name: string): Place {
  const entries = places.names.get(placeKey(name)) ?? [];
  expect(entries, name).toHaveLength(1);
  return (entries[0] as { place: Place }).place;
}

describe('the lists that come with the package', () => {
  it('hold as many places of each kind as DWD has', () => {
    const byKind = Map.groupBy(placesOf(index), ({ kind }) => kind);
    const counts = Array.from(byKind, ([kind, places]) => [kind, places.length]);
    expect(Object.fromEntries(counts)).toEqual({
      coast: 8,
      district: 294,
      // The 23 cells, and the three parts of Lake Constance together.
      lake: 24,
      municipality: 10_997,
      // 245 cells in 28 cities, 7 of which are the city itself.
      quarter: 238,
      sea: 20,
      state: 16,
    });
  });

  it('lead from every cell to the place it is or belongs to', async () => {
    const ids = readCellRows().map(({ WARNCELLID }) => WARNCELLID);
    const cells = await getWarningCells();
    expect(ids).toHaveLength(11_214);
    expect(ids.filter((id) => !cells.has(id) || !index.placesByCell.has(id))).toEqual([]);
    // With 20 sea areas, 8 coasts and 23 lakes.
    expect(cells.size).toBe(11_265);
    expect(index.placesByCell.size).toBe(11_265);
    for (const [id, place] of index.placesByCell) {
      expect(place.cells.map((cell) => cell.id)).toContain(id);
    }
  });

  it('give every state the inhabitants and municipalities the rows add up to', () => {
    const states = Array.from(index.states.values(), ({ cells, name, population, state }) => {
      const places = cells.map(({ id }) => index.placesByCell.get(id));
      const towns = new Set(places.map((place) => place?.city ?? place));
      return [state?.key, name, population, towns.size];
    });
    expect(states.toSorted()).toEqual([
      ['01', 'Schleswig-Holstein', 2_903_773, 1108],
      ['02', 'Hamburg', 1_847_253, 1],
      ['03', 'Niedersachsen', 7_963_527, 967],
      ['04', 'Bremen', 681_202, 2],
      ['05', 'Nordrhein-Westfalen', 17_947_221, 396],
      ['06', 'Hessen', 6_282_936, 426],
      ['07', 'Rheinland-Pfalz', 4_092_973, 2301],
      ['08', 'Baden-Württemberg', 11_100_394, 1103],
      ['09', 'Bayern', 13_124_737, 2230],
      ['10', 'Saarland', 986_887, 52],
      ['11', 'Berlin', 3_669_491, 1],
      ['12', 'Brandenburg', 2_521_090, 416],
      ['13', 'Mecklenburg-Vorpommern', 1_608_138, 726],
      ['14', 'Sachsen', 4_071_971, 419],
      ['15', 'Sachsen-Anhalt', 2_194_782, 218],
      ['16', 'Thüringen', 2_124_150, 631],
    ]);
  });

  it('give every place a centre in Germany, except districts, states and sea areas', () => {
    for (const { centre, kind, name } of placesOf(index)) {
      if (kind === 'district' || kind === 'sea' || kind === 'state') {
        expect(centre, name).toBeUndefined();
        continue;
      }
      expect(centre?.latitude, name).toBeGreaterThan(47.2);
      expect(centre?.latitude, name).toBeLessThan(55.1);
      expect(centre?.longitude, name).toBeGreaterThan(5.8);
      expect(centre?.longitude, name).toBeLessThan(15.1);
    }
  });

  it('are read once', () => {
    expect(getPlaceIndex()).toBe(getPlaceIndex());
  });
});

describe('a municipality', () => {
  it('has the data of its row in both layers', () => {
    expect(only(index, 'Markt Schwaben')).toMatchObject({
      cells: [
        { id: '809175127', kind: 'municipality', name: 'Markt Schwaben', population: 13_818 },
      ],
      centre: { latitude: 48.1909, longitude: 11.8654 },
      district: 'Ebersberg',
      kind: 'municipality',
      lowestGroundM: 491,
      name: 'Markt Schwaben',
      population: 13_818,
      state: { code: 'BY' },
    });
  });

  it('keeps a type word that belongs to its name, and loses any other', () => {
    expect(only(index, 'Stadt Wehlen').name).toBe('Stadt Wehlen');
    expect(only(index, 'Markt Wald').name).toBe('Markt Wald');
    expect(found(index, 'Stadt Kiel')).toEqual([]);
    expect(only(index, 'Kiel').name).toBe('Kiel');
  });

  it('counts the inhabitants of a divided city once', () => {
    const berlin = only(index, 'Berlin-Wannsee').city;
    expect(berlin).toMatchObject({ name: 'Berlin', population: 3_669_491 });
    expect(berlin?.cells).toHaveLength(97);
  });

  it.each([
    ['Heuchelheim a.d. Lahn', 'Heuchelheim', '806531007'],
    ['Bischofsheim i.d. Rhön', 'Bischofsheim a.d. Rhön', '809673117'],
    ['Artern', 'Artern/Unstrut', '816065086'],
    ['Alt-Mölln', 'Alt Mölln', '801053002'],
  ])('renamed to %s is still found as %s', (name, older, cell) => {
    const place = index.placesByCell.get(cell);
    expect(place?.name).toBe(name);
    const entries = index.names.get(placeKey(older)) ?? [];
    expect(entries.map((entry) => entry.place)).toContain(place);
  });

  /** The 13 with a cell and no row in the layer of 2019. Four have no count of inhabitants yet. */
  it.each([
    ['803358024', 'Walsrode', 0],
    ['806633030', 'Wesertal', 0],
    ['807132502', 'Neitersen', 0],
    ['813071175', 'Eldetal', 907],
    ['813071176', 'Südmüritz', 892],
    ['813074094', 'Siemz-Niendorf', 635],
    ['813075156', 'Karlsburg', 1824],
    ['813076169', 'Toddin', 932],
    ['816063104', 'Amt Creuzburg', 4748],
    ['816064077', 'Nottertal-Heilinger Höhen', 5760],
    ['816065089', 'Greußen', 0],
    ['816067092', 'Georgenthal', 7261],
    ['816071103', 'Grammetal', 6519],
  ])('formed since 2019 as %s is called %s', (cell, name, population) => {
    const place = index.placesByCell.get(cell);
    expect(place).toMatchObject({ kind: 'municipality', name, population });
    expect(place?.centre).toBeDefined();
  });

  it('that shares name and district with another has the name people use', () => {
    // Anklam lies south of Greifswald.
    expect(only(index, 'Neuenkirchen bei Anklam').centre).toEqual({
      latitude: 53.8005,
      longitude: 13.5689,
    });
    expect(only(index, 'Neuenkirchen bei Greifswald').centre).toEqual({
      latitude: 54.1204,
      longitude: 13.3745,
    });
  });

  it('is never lower than 4 m below the sea, though the list goes down to the bottom of mines', () => {
    // Elsdorf beside the Hambach mine, -291 m in the list; Niederzier, -198 m.
    expect(only(index, 'Niederzier').lowestGroundM).toBe(-4);
    expect(index.placesByCell.get('805362016')).toMatchObject({
      lowestGroundM: -4,
      name: 'Elsdorf',
    });
    expect(only(index, 'Travemünde').lowestGroundM).toBe(-3);
  });

  it('that no longer exists is kept apart, with its old centre', () => {
    expect(new Set([...index.merged.values()].flat()).size).toBe(74);
    expect(index.names.has(placeKey('Heidesheim am Rhein'))).toBe(false);
    expect(index.merged.get(placeKey('Heidesheim am Rhein'))).toMatchObject([
      {
        centre: { latitude: 49.9951, longitude: 8.1143 },
        name: 'Heidesheim am Rhein',
        state: { code: 'RP' },
      },
    ]);
  });
});

describe('a quarter', () => {
  const spellings = ['Wannsee', 'Berlin-Wannsee', 'Berlin Wannsee', 'Wannsee, Berlin'];
  it.each(spellings)('is found as %s', (name) => {
    expect(only(index, name)).toMatchObject({
      cells: [
        {
          credit: 'Geoportal Berlin /Ortsteile von Berlin (2020; Daten modifiziert)',
          kind: 'quarter',
          name: 'Berlin-Wannsee',
        },
      ],
      city: { name: 'Berlin' },
      district: 'Berlin',
      kind: 'quarter',
      name: 'Berlin-Wannsee',
      population: 0,
      state: { code: 'BE' },
    });
  });

  it.each([
    // The prefixes of the cell layer: `Stadt HL-`, `Landau/Pfalz-`, none.
    ['Lübeck-Travemünde', '701003002'],
    ['Landau-Stadtwald', '707313002'],
    ['Potsdam-Marquardt-Fahrland', '712054001'],
    ['Freiburg-Ost mit Schwarzwald', '708311002'],
    ['Bremen-Nord', '704011002'],
    ['Köln-Porz', undefined],
  ])('is called %s', (name, cell) => {
    const place = only(index, name);
    expect(place).toMatchObject({ kind: 'quarter', name });
    if (cell) expect(place.cells.map(({ id }) => id)).toEqual([cell]);
  });

  it('is not made of the cell that is the city itself', () => {
    const cells = readCellRows().filter(({ TYPE }) => TYPE === '7');
    const cities = cells.filter(
      ({ WARNCELLID }) => index.placesByCell.get(WARNCELLID)?.kind === 'municipality',
    );
    expect(new Set(cells.map(({ AGS }) => AGS)).size).toBe(28);
    expect(cities.map(({ NAME }) => NAME).toSorted()).toEqual([
      'Gemeinde Friedrichskoog',
      'Kaiserslautern-Stadt',
      'Landau/Pfalz',
      'Potsdam Stadt',
      'Stadt Bremen',
      'Stadt Bremerhaven',
      'Stadt Lübeck',
    ]);
  });

  it('keeps the credit line of its own cell, which no other kind of cell has', async () => {
    const credits = new Map(readCellRows().map((row) => [row.WARNCELLID, row.COPYRIGHT]));
    for (const cell of (await getWarningCells()).values()) {
      expect(cell.credit, cell.name).toBe(
        cell.kind === 'quarter' ? credits.get(cell.id) : undefined,
      );
    }
  });
});

describe('a district', () => {
  const spellings = ['Landkreis Harz', 'Kreis Harz', 'Harz district', 'Harz, Landkreis', 'Harz'];
  it.each(spellings)('is found as %s', (name) => {
    expect(only(index, name)).toMatchObject({
      district: 'Harz',
      kind: 'district',
      name: 'Landkreis Harz',
      population: 213_310,
      state: { code: 'ST' },
    });
  });

  it.each([
    ['Rhein-Neckar-Kreis', 'Rhein-Neckar-Kreis'],
    ['Region Hannover', 'Region Hannover'],
    ['Wunsiedel i. Fichtelgebirge', 'Landkreis Wunsiedel i. Fichtelgebirge'],
  ])('called %s is shown as %s', (name, shown) => {
    const places = (index.names.get(placeKey(name)) ?? []).map(({ place }) => place);
    const districts = places.filter(({ kind }) => kind === 'district');
    expect(districts.map((district) => district.name)).toEqual([shown]);
  });

  it('has no entry beside the city when it holds that city alone', () => {
    expect(found(index, 'Kiel')).toEqual(['name: municipality Kiel']);
    expect(found(index, 'Landkreis Kiel')).toEqual([]);
    expect(found(index, 'Würzburg')).toEqual([
      'name: municipality Würzburg',
      'name: district Landkreis Würzburg',
    ]);
  });
});

describe('a lake, coast or sea area', () => {
  it('is found by its names in both languages', () => {
    expect(only(index, 'German Bight')).toBe(only(index, 'Deutsche Bucht'));
    expect(only(index, 'Nordfriesische Küste')).toBe(only(index, 'North Frisian coast'));
    expect(only(index, 'Müritz')).toBe(only(index, 'Lake Müritz'));
  });

  it('is all parts together under the name they share', () => {
    const together = only(index, 'Lake Constance');
    expect(together).toMatchObject({ kind: 'lake', name: 'Bodensee' });
    expect(together.cells.map(({ id }) => id)).toEqual(['208438000', '208439000', '208440000']);
    expect(only(index, 'Bodensee - Ost').cells.map(({ id }) => id)).toEqual(['208440000']);
  });
});

describe('an uninhabited area', () => {
  /** `gemeindefreies Gebiet` in either layer. */
  function readAreas() {
    const older = new Map(readMunicipalityRows().map((row) => [row.AGS, row]));
    const cells = readCellRows();
    const isArea = ({ AGS, NAME }: (typeof cells)[number]) =>
      older.get(AGS)?.BEZ === 'Gemeindefreies Gebiet' || /^gemeindefreies gebiet /i.test(NAME);
    const nameOf = ({ AGS, NAME }: (typeof cells)[number]) => older.get(AGS)?.GEN ?? NAME;
    return {
      areas: cells.filter(isArea).map((row) => ({ cell: row.WARNCELLID, name: nameOf(row) })),
      townNames: new Set(cells.filter((row) => !isArea(row)).map(nameOf)),
    };
  }

  it('is found by its name unless a municipality has that name too', () => {
    const { areas, townNames } = readAreas();
    expect(areas).toHaveLength(207);
    const found = areas.filter(({ cell, name }) => {
      const place = index.placesByCell.get(cell);
      return (index.names.get(placeKey(name)) ?? []).some((entry) => entry.place === place);
    });
    const without = areas.filter((area) => !found.includes(area));
    expect(without).toEqual(areas.filter(({ name }) => townNames.has(name)));
    expect(without.map(({ name }) => name)).toContain('Helmstedt');
  });

  it('is never what a town’s name finds', () => {
    // The town, its district, and not the forest beside the town.
    expect(found(index, 'Helmstedt')).toEqual([
      'name: municipality Helmstedt',
      'name: district Landkreis Helmstedt',
    ]);
    expect(only(index, 'Fichtelberg').population).toBe(1793);
    expect(found(index, 'Ebersberger Forst')).toEqual(['name: municipality Ebersberger Forst']);
  });
});

describe('names in other languages', () => {
  it.each([
    ['Munich', 'München'],
    ['Cologne', 'Köln'],
    ['Nuremberg', 'Nürnberg'],
    ['Hanover', 'Hannover'],
    ['Brunswick', 'Braunschweig'],
    ['Hamelin', 'Hameln'],
  ])('%s finds what %s finds', (alias, name) => {
    const named = (index.names.get(placeKey(name)) ?? []).filter(({ by }) => by === 'name');
    expect(named.length).toBeGreaterThan(0);
    expect(index.names.get(placeKey(alias))).toEqual(
      named.map(({ place }) => ({ by: 'alias', place })),
    );
  });
});

describe('an index of a few rows', () => {
  const ERGOLDING: TownInput = { key: '09274126', name: 'Ergolding', population: 12_000 };

  it('has the towns, their district and the state, and the waters', () => {
    const small = indexOf(ERGOLDING, { key: '09274120', name: 'Altdorf', population: 11_000 });
    expect(only(small, 'Ergolding').population).toBe(12_000);
    expect(only(small, 'Landkreis Landshut').population).toBe(23_000);
    expect([...small.states.values()].map(({ name }) => name)).toEqual(['Bayern']);
    expect(only(small, 'Müritz').kind).toBe('lake');
  });

  it('gives a place without a row in either list of centres none', () => {
    const cells = cellRowsOf(ERGOLDING);
    const small = buildPlaceIndex({ cells, centres: [], municipalities: [] });
    expect(only(small, 'Ergolding').centre).toBeUndefined();
  });

  it('takes the centre of a new municipality from the third list', () => {
    const centres = [{ CELLS: '809274126', LAT_DEZ: '48.576', LON_DEZ: '12.171' }];
    const small = buildPlaceIndex({ cells: cellRowsOf(ERGOLDING), centres, municipalities: [] });
    expect(only(small, 'Ergolding').centre).toEqual({ latitude: 48.576, longitude: 12.171 });
  });

  it('lets two towns of one name stand side by side', () => {
    const small = indexOf(ERGOLDING, { ...ERGOLDING, district: 'Kelheim', key: '09273999' });
    expect(found(small, 'Ergolding')).toEqual([
      'name: municipality Ergolding',
      'name: municipality Ergolding',
    ]);
  });

  it.each([
    ['a state that does not exist', { BLID: '17' }, 'The key 17 is in no known state.'],
    ['no number of inhabitants', { EWZ_AX_GEM: '' }, '809274126 has "" in EWZ_AX_GEM.'],
    ['a fraction of an inhabitant', { EWZ_AX_GEM: '1.5' }, '809274126 has "1.5" in EWZ_AX_GEM.'],
    ['a word for the height', { MIN_HEIGHT: 'n/a' }, '809274126 has "n/a" in MIN_HEIGHT.'],
  ])('refuses a row with %s', (_, wrong, message) => {
    const cells = cellRowsOf(ERGOLDING).map((row) => ({ ...row, ...wrong }));
    const municipalities = [municipalityRowOf(ERGOLDING)];
    expect(() => buildPlaceIndex({ cells, centres: [], municipalities })).toThrow(message);
  });

  it('refuses a municipality of the past without a centre', () => {
    const municipalities = [{ ...municipalityRowOf(ERGOLDING), LAT_DEZ: '' }];
    expect(() => buildPlaceIndex({ cells: [], centres: [], municipalities })).toThrow(
      'The municipality 09274126 has no centre.',
    );
  });
});
