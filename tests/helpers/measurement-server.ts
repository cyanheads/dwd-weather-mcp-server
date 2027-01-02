/**
 * @fileoverview DWD's layers of station values for tests. A table of rows is filtered, sorted and cut as each request
 * asks, and what the server cannot read it refuses. All other lists of the climate server come from `station-server.ts`.
 * @module tests/helpers/measurement-server
 */

import { crlf, wfsRefusal } from './dwd-answers.js';
import type { SentRequest } from './fake-dwd.js';
import { type ClimateLists, climateAnswer } from './station-server.js';

/** A row as DWD stores it. `stamp` may be a date alone, which means midnight. */
export interface MeasuredRow {
  readonly code: string;
  /** 3 when left out. DWD writes an empty field or `-999` when it has none. */
  readonly flag?: number | string;
  /** 10 when left out. */
  readonly level?: number | string;
  /** `Station <code>` when left out. */
  readonly name?: string;
  readonly stamp: string;
  readonly value: number | string;
}

/** Rows by layer, named without the `CDC:OBS_DEU_` in front, such as `P1D_T2M_X`. */
export type Measurements = Readonly<Record<string, readonly MeasuredRow[]>>;

/** By the name after the period. Two layers of 10 minutes and hours go their own way and have their whole name here. */
const UNITS: Readonly<Record<string, string>> = {
  D: 'Grad',
  F: 'm/s',
  F_X: 'm/s',
  'F-K': 'Bft',
  N: '1/8',
  P: 'hPa',
  P0: 'hPa',
  PP: 'hPa',
  PT10M_D: 'm/s',
  PT1H_SD: 'min',
  'RAD-G': 'J/cm²',
  RF: '%',
  RR: 'mm',
  SD: 'h',
  SD_S: 'h',
  SH: 'cm',
  'SH-N': 'cm',
  T2M: '°C',
  T2M_N: '°C',
  T2M_X: '°C',
  T5CM_N: '°C',
  TD: '°C',
  VP: 'hPa',
  'WA-SH': 'mm',
};

const LAYER = 'CDC:OBS_DEU_';
const HEADER = 'FID,SDO_CODE,SDO_NAME,ZEITSTEMPEL,WERT,EINHEIT,QUALITAET_BYTE,QUALITAET_NIVEAU';

/** The parameters of a request, whether they came in the address or as a form. */
export async function parametersOf(request: Request): Promise<URLSearchParams> {
  return request.method === 'POST'
    ? new URLSearchParams(await request.clone().text())
    : new URL(request.url).searchParams;
}

/** What one request for station values asked. */
export interface MeasurementQuery {
  readonly count: string | null;
  readonly filter: string;
  readonly layer: string;
  readonly method: string;
  readonly sortBy: string | null;
}

/** The requests for station values among those sent, in order. */
export async function measurementQueries(
  sent: readonly SentRequest[],
): Promise<MeasurementQuery[]> {
  const all = await Promise.all(
    sent.map(async ({ request }) => {
      const parameters = await parametersOf(request);
      return {
        count: parameters.get('count'),
        filter: parameters.get('CQL_FILTER') ?? '',
        layer: (parameters.get('typeNames') ?? '').replace(LAYER, ''),
        method: request.method,
        sortBy: parameters.get('sortBy'),
      };
    }),
  );
  return all.filter(({ layer }) => !layer.startsWith('CDC:'));
}

type Fields = Readonly<Record<'SDO_CODE' | 'WERT' | 'ZEITSTEMPEL', string>>;
type Condition = (row: Fields) => boolean;

const TOKEN =
  /\s*(?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)|'([^']*)'|(-?\d+(?:\.\d+)?)|([A-Z_]+)|(>=|<=|[(),=]))/y;

/** Reads a filter in DWD's language into a condition. Throws on anything it does not know. */
export function readCondition(cql: string): Condition {
  const tokens: { kind: 'number' | 'sign' | 'text' | 'time' | 'word'; text: string }[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < cql.length) {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(cql);
    if (!match) throw new Error(`Unreadable filter at "${cql.slice(start, start + 40)}"`);
    const [, time, text, number, word, sign = ''] = match;
    if (time !== undefined) tokens.push({ kind: 'time', text: time });
    else if (text !== undefined) tokens.push({ kind: 'text', text });
    else if (number !== undefined) tokens.push({ kind: 'number', text: number });
    else if (word !== undefined) tokens.push({ kind: 'word', text: word });
    else tokens.push({ kind: 'sign', text: sign });
  }
  let index = 0;
  const isNext = (text: string) =>
    tokens[index]?.text === text && ['sign', 'word'].includes(tokens[index]?.kind ?? '');
  const accept = (text: string) => isNext(text) && ++index > 0;
  const expect = (text: string) => {
    if (!accept(text)) throw new Error(`Expected ${text} at token ${index} of the filter`);
  };
  const take = (kind: (typeof tokens)[number]['kind']) => {
    const token = tokens[index++];
    if (token?.kind !== kind) throw new Error(`Expected a ${kind} at token ${index} of the filter`);
    return token.text;
  };

  const readAny = (): Condition => {
    const parts = [readAll()];
    while (accept('OR')) parts.push(readAll());
    return (row) => parts.some((meets) => meets(row));
  };
  const readAll = (): Condition => {
    const parts = [readOne()];
    while (accept('AND')) parts.push(readOne());
    return (row) => parts.every((meets) => meets(row));
  };
  const readOne = (): Condition => {
    if (accept('NOT')) {
      const inner = readOne();
      return (row) => !inner(row);
    }
    if (accept('(')) {
      const inner = readAny();
      expect(')');
      return inner;
    }
    const column = take('word');
    if (column === 'SDO_CODE') {
      if (accept('=')) {
        const only = take('text');
        return (row) => row.SDO_CODE === only;
      }
      expect('IN');
      expect('(');
      const codes = new Set([take('text')]);
      while (accept(',')) codes.add(take('text'));
      expect(')');
      return (row) => codes.has(row.SDO_CODE);
    }
    if (column === 'ZEITSTEMPEL') {
      if (accept('IN')) {
        expect('(');
        const stamps = new Set([take('text')]);
        while (accept(',')) stamps.add(take('text'));
        expect(')');
        return ({ ZEITSTEMPEL }) => stamps.has(ZEITSTEMPEL);
      }
      expect('BETWEEN');
      const from = take('time');
      expect('AND');
      const to = take('time');
      return ({ ZEITSTEMPEL }) => `${ZEITSTEMPEL}Z` >= from && `${ZEITSTEMPEL}Z` <= to;
    }
    if (column !== 'WERT') throw new Error(`Unknown column ${column}`);
    const isAtLeast = accept('>=');
    if (!isAtLeast) expect('<=');
    const bound = Number(take('number'));
    return ({ WERT }) => (isAtLeast ? Number(WERT) >= bound : Number(WERT) <= bound);
  };

  const condition = readAny();
  if (index < tokens.length) throw new Error(`Text after the end of the filter: ${cql}`);
  return condition;
}

const csvField = (value: string): string =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** Rows of a layer as an answer of DWD, in the order given. */
export function valuesAnswer(
  layer: string,
  rows: readonly MeasuredRow[],
  unit = UNITS[layer] ?? UNITS[layer.slice(layer.indexOf('_') + 1)] ?? '',
): Response {
  const lines = rows.map(({ code, flag = 3, level = 10, name, stamp, value }, index) =>
    [
      `OBS_DEU_${layer}.fid-${index}`,
      code,
      csvField(name ?? `Station ${code}`),
      stamp.length === 10 ? `${stamp}T00:00:00` : stamp,
      value,
      unit,
      flag,
      level,
    ].join(),
  );
  return new Response(crlf(HEADER, ...lines), {
    headers: { 'Content-Type': 'text/csv;charset=UTF-8' },
  });
}

/** Numbers from 0 to 1 that are the same in every run. */
export function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * One answer of the climate server.
 * @param options.random puts equal values, and rows nobody asked to be sorted, in another order for each request, as DWD
 * may. Without it they stay as in the table.
 */
export const measurementAnswer =
  (
    measurements: Measurements,
    { random, ...lists }: ClimateLists & { readonly random?: () => number } = {},
  ) =>
  async (request: Request): Promise<Response> => {
    const parameters = await parametersOf(request);
    const typeNames = parameters.get('typeNames') ?? '';
    if (!typeNames.startsWith(LAYER)) {
      const { origin, pathname } = new URL(request.url);
      return climateAnswer(lists)(new Request(`${origin}${pathname}?${parameters}`));
    }
    const layer = typeNames.slice(LAYER.length);
    const table = measurements[layer];
    const sort = parameters.get('sortBy');
    if (!table || (sort !== null && !/^WERT [AD]$/.test(sort))) {
      return wfsRefusal({ text: `Unknown layer or order: ${typeNames} ${sort}` });
    }
    let fits: Condition;
    try {
      fits = readCondition(parameters.get('CQL_FILTER') ?? '');
    } catch (error) {
      return wfsRefusal({ text: String(error) });
    }
    const rows = table
      .filter(({ code, stamp, value }) =>
        fits({
          SDO_CODE: code,
          WERT: String(value),
          ZEITSTEMPEL: stamp.length === 10 ? `${stamp}T00:00:00` : stamp,
        }),
      )
      .map((row) => ({ place: random?.() ?? 0, row }))
      .sort((a, b) => a.place - b.place)
      .map(({ row }) => row);
    if (sort) {
      const direction = sort.endsWith('D') ? -1 : 1;
      rows.sort((a, b) => direction * (Number(a.value) - Number(b.value)));
    }
    const count = parameters.get('count');
    return valuesAnswer(layer, count === null ? rows : rows.slice(0, Number(count)));
  };
