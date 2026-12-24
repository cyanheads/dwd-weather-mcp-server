/**
 * @fileoverview Which warning cells lie at a point, asked of DWD's map server and kept.
 * @module services/places/cell-map
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { containsPoint, fetchRows } from '@/services/dwd/wfs.js';
import type { GeoPoint } from './geo-point.js';
import { dropTypeWord } from './place-aliases.js';
import { getPlaceIndex, type WarningCell } from './place-index.js';

const LAYERS = {
  coasts: { layer: 'dwd:Warngebiete_Kueste', source: 'waters' },
  lakes: { layer: 'dwd:Warngebiete_Binnenseen', source: 'waters' },
  municipalities: { layer: 'dwd:Warngebiete_Gemeinden', source: 'places' },
} as const;
type CellLayer = keyof typeof LAYERS;

const KIND_BY_LAYER = {
  coasts: 'coast',
  lakes: 'lake',
  municipalities: 'municipality',
} as const satisfies Record<CellLayer, WarningCell['kind']>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Id and name of the cells at a point, by `layer latitude longitude`, for the layers of one source. */
const cellsAtPoint = (source: (typeof LAYERS)[CellLayer]['source']) =>
  new SharedLoad<readonly { readonly id: string; readonly name: string }[]>({
    freshUntil: freshFor(7 * DAY_MS),
    keepOldForMs: 30 * DAY_MS,
    load: (key, deadline) => {
      const [layer, latitude, longitude] = key.split(' ') as [CellLayer, string, string];
      return fetchRows(
        {
          ...LAYERS[layer],
          columns: ['WARNCELLID', 'NAME'],
          filter: containsPoint('SHAPE', Number(latitude), Number(longitude)),
        },
        (rows) =>
          Array.from(rows, ({ NAME, WARNCELLID }) => ({ id: WARNCELLID, name: NAME })).sort(
            (a, b) => a.id.localeCompare(b.id),
          ),
        deadline,
      );
    },
    maxEntries: 1000,
    refresh: 'wait',
    source,
  });
const cellsBySource = { places: cellsAtPoint('places'), waters: cellsAtPoint('waters') };

/**
 * The cells a point lies in: none abroad, more than one only on a boundary. Coordinates count to five decimals, which
 * is about a metre.
 */
export async function findCells(
  layer: CellLayer,
  { latitude, longitude }: GeoPoint,
  deadline: Deadline,
): Promise<WarningCell[]> {
  const key = `${layer} ${latitude.toFixed(5)} ${longitude.toFixed(5)}`;
  const [{ cells }, { value: found }] = await Promise.all([
    getPlaceIndex(),
    cellsBySource[LAYERS[layer].source].get(key, deadline),
  ]);
  // A municipality formed since `data/` was written has a cell of its own, which only the map knows.
  return found.map(
    ({ id, name }) =>
      cells.get(id) ?? { id, kind: KIND_BY_LAYER[layer], name: dropTypeWord(name), population: 0 },
  );
}
