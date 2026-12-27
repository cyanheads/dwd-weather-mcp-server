/**
 * @fileoverview Writes the lists of places in `data/` anew from DWD's map server: `bun run scripts/update-places.ts`. DWD
 * changes these layers about once a year. Read the diff before you commit it.
 * @module scripts/update-places
 */

import { writeFile } from 'node:fs/promises';
import { requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { createDeadline } from '../src/services/dwd/deadline.js';
import { equals, fetchFeatures, fetchRows, type Geometry, oneOf } from '../src/services/dwd/wfs.js';
import { NAMES_OF_DISTANT_STATIONS, OWN_STATION_KM } from '../src/services/places/find-named.js';
import { distanceKm, type GeoPoint } from '../src/services/places/geo-point.js';
import { matchPlace } from '../src/services/places/match-place.js';
import { placeKey } from '../src/services/places/normalize-name.js';
import {
  buildPlaceIndex,
  CELL_COLUMNS,
  CENTRE_COLUMNS,
  type CellRow,
  type CentreRow,
  centreKey,
  MUNICIPALITY_COLUMNS,
  type MunicipalityRow,
  type Place,
  type PlaceIndex,
} from '../src/services/places/place-index.js';
import { getSynopticStations } from '../src/services/stations/synoptic-stations.js';

const deadline = createDeadline(
  requestContextService.createRequestContext({ operation: 'update-places' }),
  { requestMs: 60_000, totalMs: 15 * 60_000 },
  new AbortController().signal,
);

const cells = await readCells();
const municipalities = await readMunicipalities();
const centres = await readCentres(buildPlaceIndex({ cells, centres: [], municipalities }));
await write('warning-cells.csv', CELL_COLUMNS, cells);
await write('municipalities.csv', MUNICIPALITY_COLUMNS, municipalities);
await write('centres.csv', CENTRE_COLUMNS, centres);
await writeFile(
  new URL('../data/extracted-on.txt', import.meta.url),
  `${new Date().toISOString().slice(0, 10)}\n`,
);
await checkDistantStations(buildPlaceIndex({ cells, centres, municipalities }));

/** The credit is kept for quarters only. Every other cell has the one of the map as a whole. */
async function readCells(): Promise<CellRow[]> {
  const rows = await fetchRows(
    { columns: CELL_COLUMNS, layer: 'dwd:Warngebiete_Gemeinden', source: 'places' },
    (answer) => [...answer],
    deadline,
  );
  return rows
    .map((row) => (row.TYPE === '7' ? row : { ...row, COPYRIGHT: '' }))
    .sort((one, other) => one.WARNCELLID.localeCompare(other.WARNCELLID));
}

/** Without the parts of a municipality that lie in the sea, which have rows of their own. */
async function readMunicipalities(): Promise<MunicipalityRow[]> {
  const rows = await fetchRows(
    {
      columns: MUNICIPALITY_COLUMNS,
      filter: equals('GF', 4),
      layer: 'dwd:VG250_Gemeinden',
      source: 'places',
    },
    (answer) => [...answer],
    deadline,
  );
  return rows.sort((one, other) => one.AGS.localeCompare(other.AGS));
}

/** The middle of every quarter, coast, lake and new municipality, worked out from its outline. */
async function readCentres(index: PlaceIndex): Promise<CentreRow[]> {
  const places = new Set([
    ...index.placesByCell.values(),
    ...[...index.names.values()].flat().map(({ place }) => place),
  ]);
  const lacking = [...places].filter(
    ({ centre, kind }) => !centre && kind !== 'district' && kind !== 'sea' && kind !== 'state',
  );
  const outlines = new Map<string, Geometry | null>();
  for (const [layer, members] of Map.groupBy(lacking, layerOf)) {
    const ids = [...new Set(members.flatMap((place) => place.cells.map(({ id }) => id)))];
    for (let at = 0; at < ids.length; at += 25) {
      await fetchFeatures(
        {
          columns: ['WARNCELLID'],
          filter: oneOf('WARNCELLID', ids.slice(at, at + 25).map(Number)),
          geometry: 'SHAPE',
          layer,
          source: 'places',
        },
        (features) => {
          for (const { geometry, properties } of features) {
            outlines.set(String(properties.WARNCELLID), geometry);
          }
        },
        deadline,
      );
    }
  }
  return lacking
    .map((place): CentreRow => {
      const { latitude, longitude } = centroid(
        place.cells.map(({ id }) => outlines.get(id) ?? null),
      );
      return {
        CELLS: centreKey(place.cells),
        LAT_DEZ: String(latitude),
        LON_DEZ: String(longitude),
      };
    })
    .sort((one, other) => one.CELLS.localeCompare(other.CELLS));
}

function layerOf({ kind }: Place) {
  if (kind === 'coast') return 'dwd:Warngebiete_Kueste';
  return kind === 'lake' ? 'dwd:Warngebiete_Binnenseen' : 'dwd:Warngebiete_Gemeinden';
}

async function write<C extends string>(
  file: string,
  columns: readonly C[],
  rows: readonly Readonly<Record<C, string>>[],
): Promise<void> {
  const lines = rows.map((row) => columns.map((column) => toField(row[column])).join(','));
  await writeFile(
    new URL(`../data/${file}`, import.meta.url),
    `${[columns.join(','), ...lines].join('\n')}\n`,
  );
  console.log(`data/${file}: ${rows.length} rows`);
}

function toField(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Says which names `NAMES_OF_DISTANT_STATIONS` should hold when that is no longer what it holds. */
async function checkDistantStations(index: PlaceIndex): Promise<void> {
  const stations = await getSynopticStations(deadline);
  const distant = stations.filter(({ name, point }) => {
    const match = matchPlace(index, name);
    const places =
      match.found === 'place'
        ? [match.place, ...match.others]
        : match.found === 'several'
          ? match.candidates
          : [];
    const towns = places.flatMap(({ centre }) => centre ?? []);
    return towns.length > 0 && towns.every((town) => distanceKm(town, point) > OWN_STATION_KM);
  });
  const names = new Set(distant.map(({ name }) => placeKey(name)));
  if (names.symmetricDifference(NAMES_OF_DISTANT_STATIONS).size > 0) {
    console.log(`NAMES_OF_DISTANT_STATIONS should be: ${[...names].sort().join(', ')}`);
    process.exitCode = 1;
  }
}

type Position = readonly [longitude: number, latitude: number, ...rest: number[]];

/** The centre of gravity of all outlines together, to four decimals like the centres in the municipality layer. */
function centroid(geometries: readonly (Geometry | null)[]): GeoPoint {
  let area = 0;
  let latitude = 0;
  let longitude = 0;
  for (const polygon of geometries.flatMap(toPolygons)) {
    for (const [at, ring] of polygon.entries()) {
      const moments = ringMoments(ring);
      // The first ring is the edge and the others are holes, whichever way round each is drawn.
      const weight = (at === 0 ? 1 : -1) * Math.sign(moments.area);
      area += weight * moments.area;
      latitude += weight * moments.latitude;
      longitude += weight * moments.longitude;
    }
  }
  if (area === 0) throw new Error('A warning cell has no outline.');
  return { latitude: round(latitude / area), longitude: round(longitude / area) };
}

function toPolygons(geometry: Geometry | null): Position[][][] {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  return geometry?.type === 'MultiPolygon' ? geometry.coordinates : [];
}

/**
 * Twice the signed area of a ring, and its centre multiplied by that. Summed over triangles from the first corner,
 * because products of whole coordinates lose the digits that count.
 */
function ringMoments(ring: readonly Position[]): { area: number } & GeoPoint {
  const [first] = ring as readonly [Position, ...Position[]];
  const sum = { area: 0, latitude: 0, longitude: 0 };
  let [x1, y1] = first;
  for (const [x2, y2] of ring) {
    const area = (x1 - first[0]) * (y2 - first[1]) - (x2 - first[0]) * (y1 - first[1]);
    sum.area += area;
    sum.latitude += (area * (first[1] + y1 + y2)) / 3;
    sum.longitude += (area * (first[0] + x1 + x2)) / 3;
    [x1, y1] = [x2, y2];
  }
  return sum;
}

function round(degrees: number): number {
  return Math.round(degrees * 10_000) / 10_000;
}
