/**
 * @fileoverview The areas of a warning by names that a caller can send back. Numbers of cells and inhabitants are those
 * of DWD's list of warning cells, read apart from the server.
 * @module tests/services/warnings/warning-areas.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { matchPlace } from '@/services/places/match-place.js';
import { getPlaceIndex, type PlaceIndex } from '@/services/places/place-index.js';
import { nameAreas } from '@/services/warnings/warning-areas.js';

let index: PlaceIndex;
beforeAll(async () => {
  index = await getPlaceIndex();
});

const areasOf = (...cellIds: readonly string[]) =>
  cellIds.map((cellId) => ({ cellId, name: `DWD ${cellId}` }));

/** Consecutive numbers of cells. */
const range = (first: number, count: number) =>
  Array.from({ length: count }, (_, at) => String(first + at));

const STUTTGART = range(708111001, 3);
const FREIBURG = ['708311001', '708311002'];
/** 27,215 inhabitants, and 16,718. */
const GARMISCH = '809180117';
const ALTENA = '805962004';

const STUTTGART_CREDIT =
  '© Daten der Landeshauptstadt Stuttgart / Stadtmessungsamt, dl-de/by-2-0 (www.govdata.de/dl-de/by-2-0) (2021; Daten modifiziert)';

describe('the names of areas', () => {
  it('are those of the towns, largest population first, from either order', async () => {
    const areas = areasOf(ALTENA, GARMISCH, ...STUTTGART);
    const names = ['Stuttgart', 'Garmisch-Partenkirchen', 'Altena'];
    expect((await nameAreas(areas)).names).toEqual(names);
    expect((await nameAreas([...areas].reverse())).names).toEqual(names);
  });

  it('name a city once, with the number of its areas when only some are covered', async () => {
    const { credits, names } = await nameAreas(areasOf(STUTTGART[0] ?? '', ALTENA, ...FREIBURG));
    expect(names).toEqual(['Stuttgart (1 of 3 areas)', 'Freiburg im Breisgau', 'Altena']);
    expect(credits).toEqual([]);
  });

  it('are the quarters when a warning is about parts of one city, with their credit', async () => {
    const { credits, names } = await nameAreas(areasOf('708111003', '708111002'));
    expect(names).toEqual(['Stuttgart-Ost', 'Stuttgart-Süd']);
    expect(credits).toEqual([STUTTGART_CREDIT]);
  });

  it('are the city alone when a warning covers all of it', async () => {
    expect(await nameAreas(areasOf(...STUTTGART))).toEqual({ credits: [], names: ['Stuttgart'] });
  });

  it('are those of lakes and coasts after the towns, by name', async () => {
    const { names } = await nameAreas(areasOf('501000005', '208440000', '208438000', ALTENA));
    expect(names).toEqual(['Altena', 'Bodensee - Mitte', 'Bodensee - Ost', 'Nordfriesische Küste']);
  });

  it('tell a lake or coast from the town of the same name', async () => {
    // Chiemsee and Helgoland are both, and the plain name finds the town.
    for (const cell of ['209913000', '501000002']) {
      const [name = ''] = (await nameAreas(areasOf(cell))).names;
      const match = matchPlace(index, name);
      expect(match, name).toMatchObject({ found: 'place', place: { cells: [{ id: cell }] } });
    }
  });

  it('are DWD’s own for an area this server does not know', async () => {
    expect(await nameAreas(areasOf('899999999', ALTENA))).toEqual({
      credits: [],
      names: ['Altena', 'DWD 899999999'],
    });
  });

  it('keep two unknown areas of one name apart', async () => {
    const areas = ['899999998', '899999999'].map((cellId) => ({ cellId, name: 'New town' }));
    expect((await nameAreas(areas)).names).toEqual(['New town', 'New town']);
  });

  it('find the same town again when they are sent back', async () => {
    // Every inhabited town of Bavaria that is one area: names that several towns share, abbreviations, brackets.
    const cells = [...index.cells.values()].filter(
      ({ id, population }) => id.startsWith('809') && population > 0,
    );
    expect(cells.length).toBeGreaterThan(2000);
    const lost: string[] = [];
    for (const { id } of cells) {
      const [name = ''] = (await nameAreas(areasOf(id))).names;
      const match = matchPlace(index, name);
      if (match.found !== 'place' || match.place.cells[0]?.id !== id) lost.push(`${id} ${name}`);
    }
    expect(lost).toEqual([]);
  });
});
