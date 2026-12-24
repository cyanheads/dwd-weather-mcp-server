/**
 * @fileoverview Typed requests to DWD's two map servers. They ignore a parameter they don't know and
 * answer unfiltered, so requests are put together only here, and every row that comes back is
 * checked against what was asked for.
 * @module src/services/dwd/wfs
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { Deadline } from './deadline.js';
import { readDelimited } from './delimited-text.js';
import { type DwdBody, fetchDwd, TIME_NOT_AVAILABLE } from './dwd-client.js';
import { hasReason, upstreamChanged } from './dwd-errors.js';
import type { DWD_SOURCES, DwdHost, DwdSource } from './source-status.js';

/** Column names are upper case in every layer. */
export type Column = Uppercase<string>;

/** The geometry column by layer: warning cells and municipalities, health areas, states. */
export type GeometryColumn = 'GEOM' | 'SHAPE' | 'THE_GEOM';

type SourceOn<H extends DwdHost> = {
  [S in DwdSource]: (typeof DWD_SOURCES)[S]['host'] extends H ? S : never;
}[DwdSource];

/** Each server has its own layers; a layer of measurements also needs the unit it is expected in. */
type Layer =
  | {
      readonly layer: `CDC:OBS_DEU_${string}`;
      readonly source: 'measurements';
      /** DWD's unit, such as `°C` or `m/s`. Every row must carry it. */
      readonly unit: string;
    }
  | {
      readonly layer: `CDC:BKG_${string}` | `CDC:WMDR_${string}`;
      readonly source: Exclude<SourceOn<'cdc.dwd.de'>, 'measurements'>;
      readonly unit?: never;
    }
  | {
      readonly layer: `dwd:${string}`;
      readonly source: Exclude<SourceOn<'maps.dwd.de'>, 'radar'>;
      readonly unit?: never;
    };

export type WfsQuery<C extends Column> = Layer & {
  /** The columns to read. The filter's own columns and the unit are asked for and checked anyway. */
  readonly columns: readonly C[];
  /** The most rows to send. */
  readonly count?: number;
  readonly filter?: WfsFilter;
  readonly sortBy?: readonly { readonly column: Column; readonly descending?: boolean }[];
};

/** A condition on rows, made by the functions below. */
export interface WfsFilter {
  readonly cql: string;
  /** The values each returned row may have in a column. */
  readonly expected: ReadonlyMap<Column, ReadonlySet<string>>;
}

type FilterValue = Date | number | string;

const NOTHING_EXPECTED: WfsFilter['expected'] = new Map();

export const equals = (column: Column, value: number | string): WfsFilter => ({
  cql: `${column}=${quote(value)}`,
  expected: new Map([[column, new Set([String(value)])]]),
});

/** `values` must not be empty. */
export function oneOf(column: Column, values: readonly (number | string)[]): WfsFilter {
  if (values.length === 0) throw new Error(`A filter on ${column} needs at least one value.`);
  return {
    cql: `${column} IN (${values.map(quote).join(',')})`,
    expected: new Map([[column, new Set(values.map(String))]]),
  };
}

/** `values` must not be empty. */
export const noneOf = (column: Column, values: readonly (number | string)[]): WfsFilter => ({
  cql: `NOT (${oneOf(column, values).cql})`,
  expected: NOTHING_EXPECTED,
});

/** Both ends included. */
export const between = (column: Column, from: FilterValue, to: FilterValue): WfsFilter => ({
  cql: `${column} BETWEEN ${quote(from)} AND ${quote(to)}`,
  expected: NOTHING_EXPECTED,
});

export const atLeast = (column: Column, value: FilterValue): WfsFilter => ({
  cql: `${column}>=${quote(value)}`,
  expected: NOTHING_EXPECTED,
});

export const atMost = (column: Column, value: FilterValue): WfsFilter => ({
  cql: `${column}<=${quote(value)}`,
  expected: NOTHING_EXPECTED,
});

/** Areas that hold a point. The filter is latitude first, unlike coordinates in GeoJSON. */
export const containsPoint = (
  column: GeometryColumn,
  latitude: number,
  longitude: number,
): WfsFilter => ({
  cql: `INTERSECTS(${column},POINT(${latitude} ${longitude}))`,
  expected: NOTHING_EXPECTED,
});

export function allOf(...filters: readonly WfsFilter[]): WfsFilter {
  const expected = new Map<Column, ReadonlySet<string>>();
  for (const [column, values] of filters.flatMap((filter) => [...filter.expected])) {
    expected.set(column, expected.get(column)?.intersection(values) ?? values);
  }
  return { cql: join(filters, 'AND'), expected };
}

/** Rows are not checked against the parts, since each may meet another one. */
export const anyOf = (...filters: readonly WfsFilter[]): WfsFilter => ({
  cql: join(filters, 'OR'),
  expected: NOTHING_EXPECTED,
});

const join = (filters: readonly WfsFilter[], word: 'AND' | 'OR'): string =>
  filters.map(({ cql }) => `(${cql})`).join(` ${word} `);

/** The one place where a value enters a filter. */
function quote(value: FilterValue): string {
  if (value instanceof Date) return value.toISOString().replace(/\.\d+Z$/, 'Z');
  return typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`;
}

/**
 * Reads the rows of a layer as text. `parse` gets them one by one, so a long record need not be held
 * as text, and has to be done with them when it returns.
 */
export function fetchRows<C extends Column, T>(
  query: WfsQuery<C>,
  parse: (rows: Iterable<Record<C, string>>) => T,
  deadline: Deadline,
): Promise<T> {
  const expected = expectedValues(query);
  const columns = [...new Set<Column>([...query.columns, ...expected.keys()])];
  return getFeature(query, columns, 'csv', deadline, (body) => {
    const rows = readDelimited(body.utf8(), ',', columns);
    return parse(checked(rows, expected));
  });
}

function* checked<C extends Column>(
  rows: Iterable<Record<C, string>>,
  expected: WfsFilter['expected'],
): Generator<Record<C, string>> {
  for (const row of rows) {
    checkRow(row, expected);
    yield row;
  }
}

const position = z.tuple([z.number(), z.number()]).rest(z.number());
const geometrySchema = z.discriminatedUnion('type', [
  z.object({ coordinates: position, type: z.literal('Point') }),
  z.object({ coordinates: z.array(z.array(position)), type: z.literal('Polygon') }),
  z.object({ coordinates: z.array(z.array(z.array(position))), type: z.literal('MultiPolygon') }),
]);
const featuresSchema = z.object({
  features: z.array(
    z.object({
      geometry: geometrySchema.nullable(),
      properties: z.record(z.string(), z.json()),
    }),
  ),
});

/** Coordinates are longitude first. */
export type Geometry = z.infer<typeof geometrySchema>;

export interface Feature<C extends Column> {
  /** `null` unless the query named the geometry column. */
  readonly geometry: Geometry | null;
  readonly properties: Readonly<Record<C, z.infer<ReturnType<typeof z.json>>>>;
}

/** Reads the areas of a layer. Name its `geometry` column to get their outlines too. */
export function fetchFeatures<C extends Column, T>(
  query: WfsQuery<C> & { readonly geometry?: GeometryColumn },
  parse: (features: readonly Feature<C>[]) => T,
  deadline: Deadline,
): Promise<T> {
  const expected = expectedValues(query);
  const columns = [...new Set<Column>([...query.columns, ...expected.keys()])];
  const asked = query.geometry ? [...columns, query.geometry] : columns;
  return getFeature(query, asked, 'application/json', deadline, (body) =>
    parse(readFeatures<C>(body, columns, expected)),
  );
}

function readFeatures<C extends Column>(
  body: DwdBody,
  columns: readonly Column[],
  expected: WfsFilter['expected'],
): Feature<C>[] {
  const { features } = featuresSchema.parse(JSON.parse(body.utf8()));
  for (const { properties } of features) {
    const missing = columns.find((column) => !Object.hasOwn(properties, column));
    if (missing) throw upstreamChanged(`the column ${missing} is missing.`, { column: missing });
    checkRow(properties, expected);
  }
  return features as Feature<C>[];
}

/** What every row must hold: the values of the filter and, for measurements, the unit. */
function expectedValues({ filter, unit }: WfsQuery<Column>): WfsFilter['expected'] {
  const expected = filter?.expected ?? NOTHING_EXPECTED;
  // `EINHEIT` is asked for by name, because some layers leave it out otherwise.
  return unit === undefined ? expected : new Map([...expected, ['EINHEIT', new Set([unit])]]);
}

function checkRow(row: Readonly<Record<string, unknown>>, expected: WfsFilter['expected']): void {
  for (const [column, values] of expected) {
    const value = String(row[column]);
    if (!values.has(value)) {
      throw upstreamChanged(`a row has "${value}" in ${column}, which was not asked for.`, {
        column,
      });
    }
  }
}

/** Layers that DWD's backup map server lacks, so a request for one is repeated at the same host. */
const NOT_ON_BACKUP: ReadonlySet<string> = new Set(['dwd:VG250_Gemeinden']);

/** Characters of a filter beyond which the request goes out as a form, not in the address. */
const LONGEST_FILTER_IN_URL = 1000;

function getFeature<T>(
  { count, filter, layer, sortBy, source }: WfsQuery<Column>,
  columns: readonly Column[],
  outputFormat: 'application/json' | 'csv',
  deadline: Deadline,
  parse: (body: DwdBody) => T,
): Promise<T> {
  const parameters = {
    outputFormat,
    propertyName: columns.join(','),
    request: 'GetFeature',
    service: 'WFS',
    typeNames: layer,
    version: '2.0.0',
    ...(filter && { CQL_FILTER: filter.cql }),
    ...(count !== undefined && { count: String(count) }),
    ...(sortBy && {
      sortBy: sortBy.map(({ column, descending }) => `${column} ${descending ? 'D' : 'A'}`).join(),
    }),
  };
  const asForm = (filter?.cql.length ?? 0) > LONGEST_FILTER_IN_URL;
  const onMaps = layer.startsWith('dwd:');
  return fetchDwd(
    {
      limit: 'map_answer',
      parse,
      path: onMaps ? '/geoserver/dwd/ows' : '/geoserver/CDC/ows',
      source,
      ...(asForm ? { form: parameters } : { query: parameters }),
      ...(onMaps && !NOT_ON_BACKUP.has(layer) && { backupHost: 'brz-maps.dwd.de' }),
    },
    deadline,
  );
}

export type RadarStep = Feature<'REFERENCE_TIME' | 'RV_ANALYSIS' | 'TIME'>;

/**
 * Reads the rain radar at one point, one feature for each 5-minute step from `from` to `to`. Gives
 * `undefined` when the layer does not have these times. A range of 24 hours ends in a gateway
 * timeout, so ask for little more than 3 hours at most.
 */
export async function fetchRadarSteps<T>(
  query: {
    readonly from: Date;
    readonly latitude: number;
    readonly longitude: number;
    readonly to: Date;
  },
  parse: (steps: readonly RadarStep[]) => T,
  deadline: Deadline,
): Promise<T | undefined> {
  const { from, latitude, longitude, to } = query;
  // The same data as `dwd:Niederschlagsradar`, which is an alias and took longer in most trials.
  const layer = 'dwd:Radar_rv_product_1x1km_ger';
  // Half a radar cell to each side; the point is the middle one of 3 × 3 pixels.
  const box = [latitude - 0.005, longitude - 0.005, latitude + 0.005, longitude + 0.005];
  try {
    return await fetchDwd(
      {
        limit: 'map_answer',
        parse: (body) =>
          parse(readFeatures(body, ['REFERENCE_TIME', 'RV_ANALYSIS', 'TIME'], NOTHING_EXPECTED)),
        path: '/geoserver/dwd/wms',
        query: {
          bbox: box.map((edge) => edge.toFixed(5)).join(),
          crs: 'EPSG:4326',
          feature_count: '60',
          height: '3',
          i: '1',
          info_format: 'application/json',
          j: '1',
          layers: layer,
          query_layers: layer,
          request: 'GetFeatureInfo',
          service: 'WMS',
          styles: '',
          time: `${quote(from)}/${quote(to)}`,
          version: '1.3.0',
          width: '3',
        },
        source: 'radar',
      },
      deadline,
    );
  } catch (error) {
    const timeRefused =
      hasReason(error, 'upstream_changed') && error.data.exceptionCode === TIME_NOT_AVAILABLE;
    if (timeRefused) return;
    throw error;
  }
}
