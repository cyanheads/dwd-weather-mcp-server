/**
 * @fileoverview Which warning cells lie at a point: what is asked of DWD's map server, how its rows become cells, and
 * how long an answer is kept. How many are kept is in `tests/integration/cell-map.int.test.ts`.
 * @module tests/services/places/cell-map.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { listSourceStatus } from '@/services/dwd/source-status.js';
import { findCells } from '@/services/places/cell-map.js';
import type { GeoPoint } from '@/services/places/geo-point.js';
import { getPlaceIndex } from '@/services/places/place-index.js';
import { csvAnswer, htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  askedPoints,
  BACKUP_MAPS,
  cellsAnswer,
  MAPS,
  mapFailure,
  useColdCaches,
} from '../../helpers/fake-map.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track } from '../../helpers/tracked-call.js';

useColdCaches();
const dwd = useFakeDwd();

/** The files of the index are read before the clock stops. */
beforeAll(async () => {
  await getPlaceIndex();
});

const at = (latitude: number, longitude: number): GeoPoint => ({ latitude, longitude });
const FREIBURG_EAST = at(47.995, 7.85);
const FREIBURG_EAST_ROW = '708311002,Freiburg-Ost mit Schwarzwald';

const municipalitiesAt = (point: GeoPoint) =>
  findCells('municipalities', point, startCall().deadline);

const DAY_MS = 24 * 60 * 60 * 1000;
const letDaysPass = (days: number): void => {
  vi.setSystemTime(Date.now() + days * DAY_MS);
};

describe('the request', () => {
  it('names the latitude first, at Freiburg-Ost in cell 708311002', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [FREIBURG_EAST_ROW] }));
    const cells = await municipalitiesAt(FREIBURG_EAST);
    expect(cells.map(({ id }) => id)).toEqual(['708311002']);
    expect(dwd.sent).toHaveLength(1);
    expect(Object.fromEntries(dwd.sent[0]?.url.searchParams ?? [])).toEqual({
      CQL_FILTER: 'INTERSECTS(SHAPE,POINT(47.995 7.85))',
      outputFormat: 'csv',
      propertyName: 'WARNCELLID,NAME',
      request: 'GetFeature',
      service: 'WFS',
      typeNames: 'dwd:Warngebiete_Gemeinden',
      version: '2.0.0',
    });
  });

  it.each([
    ['municipalities', 'Gemeinden'],
    ['lakes', 'Binnenseen'],
    ['coasts', 'Kueste'],
  ] as const)('asks for %s in their own layer', async (layer, name) => {
    dwd.answer(MAPS, cellsAnswer({}));
    expect(await findCells(layer, at(47.6, 9.45), startCall().deadline)).toEqual([]);
    expect(askedPoints(dwd)).toEqual([`${name} 47.6 9.45`]);
  });

  it('rounds coordinates to five decimals', async () => {
    dwd.answer(MAPS, cellsAnswer({}));
    await municipalitiesAt(at(47.9950049, 7.8499951));
    expect(askedPoints(dwd)).toEqual(['Gemeinden 47.995 7.85']);
  });
});

describe('the cells', () => {
  it('are those of the package, with inhabitants and the credit of a quarter', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [FREIBURG_EAST_ROW] }));
    expect(await municipalitiesAt(FREIBURG_EAST)).toEqual([
      {
        credit: '© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)',
        id: '708311002',
        kind: 'quarter',
        name: 'Freiburg-Ost mit Schwarzwald',
        population: 231_195,
      },
    ]);
  });

  it('come in the order of their ids for a point on a boundary, whatever order DWD sends', async () => {
    const west = '708311001,Freiburg-West';
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [FREIBURG_EAST_ROW, west] }));
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [west, FREIBURG_EAST_ROW] }));
    for (const point of [at(47.99, 7.82), at(47.99, 7.83)]) {
      const cells = await municipalitiesAt(point);
      expect(cells.map(({ name }) => name)).toEqual([
        'Freiburg-West',
        'Freiburg-Ost mit Schwarzwald',
      ]);
    }
  });

  it.each([
    ['municipalities', 'Gemeinden', '816099001,Stadt Neustadt am Test', 'Neustadt am Test'],
    ['lakes', 'Binnenseen', '209999000,Testsee', 'Testsee'],
    ['coasts', 'Kueste', '501000099,Neue Küste', 'Neue Küste'],
  ] as const)('unknown to the package are read off: %s', async (layer, name, row, shown) => {
    dwd.answer(MAPS, cellsAnswer({ [name]: [row] }));
    const kinds = { coasts: 'coast', lakes: 'lake', municipalities: 'municipality' };
    expect(await findCells(layer, at(50.7, 11.6), startCall().deadline)).toEqual([
      { id: row.split(',')[0], kind: kinds[layer], name: shown, population: 0 },
    ]);
  });

  it('are none abroad', async () => {
    dwd.answer(MAPS, cellsAnswer({}));
    expect(await municipalitiesAt(at(47.38, 8.54))).toEqual([]);
  });
});

describe('an answer that is kept', () => {
  const KIEL = at(54.3218, 10.1373);
  const ROW = '801002000,Stadt Kiel';

  it('serves every point that agrees to five decimals, and no other', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [ROW] }), cellsAnswer({}));
    await municipalitiesAt(KIEL);
    expect(await municipalitiesAt(at(54.321_804, 10.137_296))).toHaveLength(1);
    expect(dwd.sent).toHaveLength(1);
    expect(await municipalitiesAt(at(54.32181, 10.1373))).toEqual([]);
    expect(askedPoints(dwd)).toEqual(['Gemeinden 54.3218 10.1373', 'Gemeinden 54.32181 10.1373']);
  });

  it('holds for one layer only', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [ROW] }), cellsAnswer({}));
    await municipalitiesAt(KIEL);
    expect(await findCells('coasts', KIEL, startCall().deadline)).toEqual([]);
    expect(dwd.sent).toHaveLength(2);
  });

  it('is also that no cell lies there', async () => {
    dwd.answer(MAPS, cellsAnswer({}));
    await municipalitiesAt(KIEL);
    expect(await municipalitiesAt(KIEL)).toEqual([]);
    expect(dwd.sent).toHaveLength(1);
  });

  it('is asked for once by two calls at the same time', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [ROW] }));
    const both = await Promise.all([municipalitiesAt(KIEL), municipalitiesAt(KIEL)]);
    expect(both.map((cells) => cells.map(({ name }) => name))).toEqual([['Kiel'], ['Kiel']]);
    expect(dwd.sent).toHaveLength(1);
  });

  it('is asked for again after 7 days', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [ROW] }));
    await municipalitiesAt(KIEL);
    letDaysPass(7 - 1 / DAY_MS);
    await municipalitiesAt(KIEL);
    expect(dwd.sent).toHaveLength(1);

    vi.setSystemTime(Date.now() + 1);
    dwd.answer(MAPS, cellsAnswer({}));
    expect(await municipalitiesAt(KIEL)).toEqual([]);
  });

  it.each([
    ['municipalities', 'places'],
    ['lakes', 'waters'],
    ['coasts', 'waters'],
  ] as const)('counts for its own source: %s for %s', async (layer, source) => {
    dwd.answer(MAPS, cellsAnswer({}));
    await findCells(layer, KIEL, startCall().deadline);
    const dueInAWeek = listSourceStatus().filter(
      ({ nextUpdateAt }) => nextUpdateAt?.getTime() === Date.now() + 7 * DAY_MS,
    );
    expect(dueInAWeek.map((status) => status.source)).toEqual([source]);
  });

  it('stands in for up to 30 days while DWD fails', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: [ROW] }), mapFailure(), mapFailure());
    await municipalitiesAt(KIEL);
    letDaysPass(29);
    expect(await municipalitiesAt(KIEL)).toHaveLength(1);
    letDaysPass(1);
    await expect(municipalitiesAt(KIEL)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
    expect(dwd.sent).toHaveLength(3);
  });
});

describe('a question that DWD does not answer', () => {
  const BONN = at(50.7348, 7.0986);

  it('goes to the backup server', async () => {
    dwd.answer(MAPS, htmlPage(503));
    dwd.answer(BACKUP_MAPS, cellsAnswer({ Gemeinden: ['805314000,Stadt Bonn'] }));
    const call = track(municipalitiesAt(BONN));
    await pass(1000);
    expect(call.value?.map(({ name }) => name)).toEqual(['Bonn']);
  });

  it('fails when both servers do', async () => {
    dwd.answer(MAPS, htmlPage(503));
    dwd.answer(BACKUP_MAPS, htmlPage(503));
    const call = track(municipalitiesAt(BONN));
    await pass(1000);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });
  });

  it('fails when a column is missing, and names it', async () => {
    dwd.answer(MAPS, csvAnswer('FID,WARNCELLID', 'Warngebiete_Gemeinden.805314000,805314000'));
    await expect(municipalitiesAt(BONN)).rejects.toMatchObject({
      data: { column: 'NAME', reason: 'upstream_changed' },
    });
  });

  it('that takes too long is named by its own source', async () => {
    dwd.answer(MAPS, never);
    dwd.answer(BACKUP_MAPS, never);
    const call = track(findCells('lakes', BONN, startCall().deadline));
    await pass(120_000);
    expect(call.error).toMatchObject({
      data: { reason: 'upstream_timeout', source: 'waters' },
      message: expect.stringContaining('Coastal and lake warning areas'),
    });
  });

  it('ends with the call that is cancelled', async () => {
    dwd.answer(MAPS, never);
    const { cancel, deadline } = startCall();
    const call = track(findCells('municipalities', BONN, deadline));
    await pass(0);
    expect(dwd.sent).toHaveLength(1);
    cancel();
    await pass(0);
    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
  });
});
