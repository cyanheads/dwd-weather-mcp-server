/**
 * @fileoverview Sets of generated gauges with outages of every length, compared page by page with a plain walk over
 * their values, and the SQL table that holds all of them in the real engine.
 * @module tests/integration/compare-stations.int.test
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  seededRandom,
} from '../helpers/measurement-server.js';
import { northOf } from '../helpers/points-around.js';
import type { SqlServer } from '../helpers/sql-tables.js';
import { CLIMATE, type SeriesRow, type SiteRow, times } from '../helpers/station-server.js';

const dwd = useFakeDwd();

type CompareStations =
  typeof import('@/mcp-server/tools/definitions/compare-stations.tool.js')['compareStations'];
let sql: SqlServer;
let tool: CompareStations;
beforeAll(() => {
  vi.useFakeTimers({ now: new Date('2026-12-24T09:00:00Z'), toFake: ['Date'] });
});
beforeEach(async () => {
  // Each set is read by a server that has kept nothing, and that shares its tables with the helper.
  vi.resetModules();
  const { startSqlTables } = await import('../helpers/sql-tables.js');
  sql = await startSqlTables();
  tool = (await import('@/mcp-server/tools/definitions/compare-stations.tool.js')).compareStations;
  return async () => {
    await sql.stop();
  };
});
afterAll(() => {
  vi.useRealTimers();
});

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const CENTRE = { latitude: 50.4838, longitude: 6.9845 };
const RADIUS_KM = 30;

/** What is compared in a set of gauges. */
interface SetInput {
  readonly element: 'precipitation' | 'sunshine';
  readonly end: string;
  readonly interval: 'day' | 'hour';
  readonly start: string;
}

/** A series, and all times around the period at which it ought to have a value, oldest first. */
interface Clock {
  /** Positions in `stamps` of the first and last time of the period. */
  readonly ends: readonly [first: number, last: number];
  readonly input: SetInput;
  readonly property: string;
  /** Times that count within the days searched to either side. */
  readonly searched: number;
  /** Shortest run of values between two outages. The search in hours can pass over a shorter one. */
  readonly shortestRun: number;
  readonly stamps: readonly string[];
}

/** All times from some days before a period to as many after it, of which only some hours may count. */
function clockOf(
  fields: Omit<Clock, 'ends' | 'stamps'>,
  [from, to]: readonly [string, string],
  marginDays: number,
  counts: (hour: number) => boolean = () => true,
): Clock {
  const stepMs = fields.input.interval === 'day' ? DAY_MS : HOUR_MS;
  const start = Date.parse(`${from}Z`) - marginDays * DAY_MS;
  const end = Date.parse(`${to}Z`) + marginDays * DAY_MS;
  const stamps = Array.from(
    { length: (end - start) / stepMs + 1 },
    (_, step) => new Date(start + step * stepMs),
  )
    .filter((time) => counts(time.getUTCHours()))
    .map((time) => time.toISOString().slice(0, 19));
  const first = stamps.findIndex((stamp) => stamp >= from);
  return { ...fields, ends: [first, stamps.findLastIndex((stamp) => stamp <= to)], stamps };
}

const DAYS = clockOf(
  {
    input: { element: 'precipitation', end: '2021-07-20', interval: 'day', start: '2021-07-01' },
    property: 'P1D_RR',
    searched: 400,
    shortestRun: 1,
  },
  ['2021-07-01T00:00:00', '2021-07-20T00:00:00'],
  430,
);
/** Three German days in summer, from 23 UTC of the evening before. */
const THREE_DAYS = ['2021-07-11T23:00:00', '2021-07-14T22:00:00'] as const;
const HOURS = clockOf(
  {
    input: { element: 'precipitation', end: '2021-07-14', interval: 'hour', start: '2021-07-12' },
    property: 'PT1H_RR',
    searched: Number.POSITIVE_INFINITY,
    shortestRun: 30,
  },
  THREE_DAYS,
  40,
);
const SUNNY_HOURS = clockOf(
  {
    input: { element: 'sunshine', end: '2021-07-14', interval: 'hour', start: '2021-07-12' },
    property: 'PT1H_SD',
    searched: Number.POSITIVE_INFINITY,
    shortestRun: 40,
  },
  THREE_DAYS,
  40,
  (hour) => hour >= 3 && hour <= 20,
);

interface Gauge {
  readonly code: string;
  readonly northKm: number;
  /** Position of the first and last value. */
  readonly span: readonly [first: number, last: number];
  /** The value at each position, `undefined` where there is none. Tenths of a millimetre, or minutes. */
  readonly values: readonly (number | undefined)[];
}

const GAUGES = 40;

function gaugesOf(clock: Clock, seed: number): Gauge[] {
  const {
    ends: [begin, end],
    shortestRun,
    stamps,
  } = clock;
  const random = seededRandom(seed);
  const whole = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const last = stamps.length - 1;
  const perDay = stamps.filter((stamp) => stamp.startsWith('2021-07-05')).length;

  /** Most gauges have all years. Some begin or end in the period, ended just before it, or have no part in it. */
  const spans = [
    () => [whole(begin + 1, end), last],
    () => [0, whole(begin, end - 1)],
    () => [0, begin - whole(1, 8) * perDay],
    () => [0, begin - whole(13, 20) * perDay],
    () => [end + whole(1, 20), last],
  ] as const satisfies readonly (() => [number, number])[];

  /** Short outages are frequent. Long ones reach over the whole period, and for days beyond those searched. */
  const findOutages = (): boolean[] => {
    const isSilent = Array<boolean>(stamps.length).fill(false);
    for (let at = whole(0, 60); at <= last; ) {
      const longest = random() < 0.7 ? 12 : random() < 0.5 ? 60 : 900;
      const until = at + whole(1, longest);
      isSilent.fill(true, at, until);
      at = until + shortestRun + whole(0, random() < 0.5 ? 6 : 200);
    }
    // The run before the first outage and the one after the last are as long as the others.
    isSilent.fill(false, 0, shortestRun);
    isSilent.fill(false, last - shortestRun);
    return isSilent;
  };

  return Array.from({ length: GAUGES }, (_, index) => {
    const span = spans[whole(0, 9)]?.() ?? ([0, last] as const);
    const values = findOutages().map((isSilent, at) => {
      const isInside = at > span[0] && at < span[1] && !isSilent;
      const hasValue = isInside || at === span[0] || at === span[1];
      return hasValue ? (random() < 0.4 ? 0 : whole(1, 60)) : undefined;
    });
    // Each at another distance, in no order, to the north or the south.
    const km = 0.5 + ((index * 17) % GAUGES) * 1.1;
    return { code: String(20_000 + index), northKm: random() < 0.5 ? km : -km, span, values };
  });
}

interface Gap {
  from?: string | undefined;
  missing: number;
  open: boolean;
  to?: string | undefined;
}

/** What the tool ought to say of a gauge, found by walking from one time to the next. */
function describeGauge({ code, northKm, values }: Gauge, clock: Clock) {
  const {
    ends: [begin, end],
    input: { element, interval },
    searched,
    stamps,
  } = clock;
  const text = (at: number) => (interval === 'day' ? stamps[at]?.slice(0, 10) : `${stamps[at]}Z`);
  const isMissing = (at: number) => values[at] === undefined;
  const gaps: Gap[] = [];
  for (let at = begin; at <= end; at++) {
    if (!isMissing(at)) continue;
    let first = at;
    while (at < end && isMissing(at + 1)) at++;
    let last = at;
    const missing = last - first + 1;
    if (first === begin) {
      while (first > Math.max(0, begin - searched) && isMissing(first - 1)) first--;
    }
    if (last === end) {
      while (last < Math.min(stamps.length, end + searched) && isMissing(last + 1)) last++;
    }
    gaps.push({
      ...(!isMissing(first - 1) && { from: text(first) }),
      ...(!isMissing(last + 1) && { to: text(last) }),
      missing,
      open: isMissing(last + 1),
    });
  }
  const shown = new Map<string | undefined, number | null>();
  for (let at = begin; at <= end; at++) {
    const value = values[at];
    const served = element === 'sunshine' ? (value ?? 0) / 60 : (value ?? 0) / 10;
    shown.set(text(at), value === undefined ? null : Number(served.toFixed(2)));
  }
  return { gaps, id: `cdc:${code}`, northKm, values: shown };
}

/** Those of the circle whose record reaches the period or ended up to ten days before it, nearest first. */
function expectedOf(gauges: readonly Gauge[], clock: Clock) {
  const {
    ends: [begin, end],
    stamps,
  } = clock;
  const dayOf = (at: number) => Date.parse((stamps[at] ?? '').slice(0, 10));
  const inCircle = gauges.filter(({ northKm }) => Math.abs(northKm) <= RADIUS_KM);
  const listed = inCircle.filter(
    ({ span: [first, last] }) => first <= end && dayOf(last) + 10 * DAY_MS >= dayOf(begin),
  );
  return {
    outside: inCircle.length - listed.length,
    stations: listed
      .toSorted((a, b) => Math.abs(a.northKm) - Math.abs(b.northKm))
      .map((gauge) => describeGauge(gauge, clock)),
  };
}

const isObjected = (value: number): boolean => value % 7 === 0;

function serve(gauges: readonly Gauge[], { input, property, stamps }: Clock, seed: number): void {
  const sites = gauges.map(({ code, northKm }): SiteRow => {
    const latitude = northOf(CENTRE, northKm).latitude.toFixed(5);
    const longitude = String(CENTRE.longitude);
    return [code, `Ort ${code}`, '1941-01-01', '2026-12-31', longitude, latitude, '200'];
  });
  const stampAt = (at: number) => stamps[at] ?? '';
  const series = gauges.map(
    ({ code, span }): SeriesRow => [code, property, stampAt(span[0]), stampAt(span[1])],
  );
  // One that reports today, so that the period is over.
  const today: SeriesRow = ['1', property, '1941-01-01T00:00:00', '2026-12-23T00:00:00'];
  const rows = gauges.flatMap(({ code, values }) =>
    values.flatMap((value, at): MeasuredRow[] => {
      if (value === undefined) return [];
      const flag = isObjected(value) ? 5 : 1;
      const served = input.element === 'sunshine' ? value : value / 10;
      return [{ code, flag, level: 9, stamp: stampAt(at), value: served }];
    }),
  );
  const lists = { random: seededRandom(seed), series: [...series, today], sites };
  dwd.answer(CLIMATE, ...times(60, measurementAnswer({ [property]: rows }, lists)));
}

async function compare(input: Record<string, unknown>) {
  const { result } = await sql.call(tool, { place: 'Ahrbrück', radius_km: RADIUS_KM, ...input });
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  return result.structuredContent as Record<string, any>;
}

describe.each([
  ['days', DAYS],
  ['hours', HOURS],
  ['hours of sunshine', SUNNY_HOURS],
])('generated gauges in %s', (_title, clock) => {
  it.each([1, 2, 3, 4])('have the values and gaps a walk over them finds: set %i', async (seed) => {
    const gauges = gaugesOf(clock, seed);
    const { outside, stations } = expectedOf(gauges, clock);
    serve(gauges, clock, seed);

    const pages: Record<string, any>[] = [];
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page = await compare({ ...clock.input, limit: 7, offset });
      pages.push(page);
      offset = page.next_offset;
    }
    const withGaps = stations.filter(({ gaps }) => gaps.length > 0);
    // Enough of each kind to tell a wrong count from a right one.
    expect(stations.length).toBeGreaterThan(14);
    expect(withGaps.length).toBeGreaterThan(2);
    for (const page of pages) {
      expect(page).toMatchObject({
        stations_outside_record: outside,
        stations_total: stations.length,
        stations_with_missing: withGaps.length,
      });
    }

    const all: string[] = pages[0]?.times;
    const found = pages.flatMap(({ stations: shown }) => shown as Record<string, any>[]);
    expect(found.map(({ gaps, id, missing, values }) => ({ gaps, id, missing, values }))).toEqual(
      stations.map(({ gaps, id, values }) => ({
        gaps,
        id,
        missing: [...values.values()].filter((value) => value === null).length,
        // Hours that do not count have no value either.
        values: all.map((time) => values.get(time) ?? null),
      })),
    );
  });
});

describe('the SQL table of a comparison', () => {
  it('keeps the reading and only the site fields that agree during an overlap', async () => {
    const sites: SiteRow[] = [
      ['105', 'Ahrbrück', '2019-01-01', '2026-12-31', '6.9711', '50.4844', '195'],
      ['105', 'Ahrbrück', '2020-02-27', '2020-02-27', '7.1', '51', '270'],
      ['105', 'Ahrbrück', '2020-02-28', '2020-02-28', '7.1', '51', '195'],
      ['105', 'Ahrbrück', '2020-02-29', '2020-02-29', '6.9711', '50.4844', '270'],
      ['105', 'Ahrbrück', '2020-03-01', '2020-03-01', '6.9711', '50.4844', '195'],
    ];
    const series: SeriesRow[] = [['105', 'P1D_RR', '2019-01-01T00:00:00', '2022-01-01T00:00:00']];
    const stamps = [
      '2020-02-26',
      '2020-02-27',
      '2020-02-28',
      '2020-02-29',
      '2020-03-01',
      '2020-03-02',
    ];
    const rows = stamps.map((stamp, value) => ({ code: '105', stamp, value }));
    dwd.answer(CLIMATE, ...times(10, measurementAnswer({ P1D_RR: rows }, { sites, series })));
    const result = await compare({
      element: 'precipitation',
      start: stamps[0],
      end: stamps.at(-1),
      stage: true,
    });
    const table = await sql.query(
      `SELECT latitude, longitude, elevation_m, value FROM ${result.table.name} ORDER BY time`,
    );
    const point = { latitude: 50.4844, longitude: 6.9711 };
    expect(table.rows).toEqual([
      { ...point, elevation_m: 195, value: 0 },
      { latitude: null, longitude: null, elevation_m: null, value: 1 },
      { latitude: null, longitude: null, elevation_m: 195, value: 2 },
      { ...point, elevation_m: null, value: 3 },
      { ...point, elevation_m: 195, value: 4 },
      { ...point, elevation_m: 195, value: 5 },
    ]);
  });

  it.each([
    ['day', 'P1D_RR', ['2020-02-28', '2020-02-29', '2020-03-01'], [1, null, 2]],
    ['month', 'P1M_RR', ['2020-02-01', '2020-03-01'], [1, 2]],
    ['year', 'P1Y_RR', ['2020-01-01', '2021-01-01'], [1, 2]],
    ['hour', 'PT1H_RR', ['2020-03-01T00:00:00', '2020-03-01T01:00:00'], [null, 2]],
  ] as const)(
    'uses each %s’s site even off the page, leaving a leap day gap unknown',
    async (interval, property, stamps, heights) => {
      const sites: SiteRow[] = [
        ['105', 'Ahrbrück', '2019-01-01', '2020-02-28', '6.9711', '50.4844', '1'],
        ['105', 'Ahrbrück', '2020-03-01', '2026-12-31', '7.1', '51', '2'],
      ];
      const series: SeriesRow[] = [['105', property, '2019-01-01T00:00:00', '2022-01-01T00:00:00']];
      const rows = stamps.map((stamp) => ({ code: '105', stamp, value: 3 }));
      dwd.answer(CLIMATE, ...times(10, measurementAnswer({ [property]: rows }, { sites, series })));
      const label = (stamp: string) =>
        interval === 'hour'
          ? `${stamp}Z`
          : stamp.slice(0, interval === 'year' ? 4 : interval === 'month' ? 7 : 10);
      const result = await compare({
        element: 'precipitation',
        interval,
        start: label(stamps[0]),
        end: label(stamps.at(-1) ?? ''),
        offset: 1,
        stage: true,
        radius_km: 100,
      });
      expect(result.stations).toEqual([]);
      expect(result.stations_total).toBe(1);
      expect(result.notice).not.toContain('moved');
      const table = await sql.query(
        `SELECT latitude, longitude, elevation_m, value FROM ${result.table.name} ORDER BY time`,
      );
      expect(table.rows).toEqual(
        heights.map((height) => ({
          latitude: height === null ? null : height === 1 ? 50.4844 : 51,
          longitude: height === null ? null : height === 1 ? 6.9711 : 7.1,
          elevation_m: height,
          value: 3,
        })),
      );
    },
  );

  it.each([
    ['days', DAYS, 'DATE', 'The day.', 'daily precipitation'],
    ['hours', HOURS, 'TIMESTAMP', 'End of the hour, in UTC.', 'hourly precipitation'],
  ] as const)('has every station and time in %s, whatever the page', async (...row) => {
    const [, clock, type, meaning, what] = row;
    const gauges = gaugesOf(clock, 7);
    const { stations } = expectedOf(gauges, clock);
    serve(gauges, clock, 7);
    const result = await compare({ ...clock.input, limit: 2, stage: true });
    const { next_offset, table } = result;
    const all: string[] = result.times;
    expect(next_offset).toBe(2);
    expect(table).toMatchObject({
      columns: [
        { name: 'station_id', type: 'VARCHAR' },
        { name: 'station_name', type: 'VARCHAR' },
        { name: 'latitude', type: 'DOUBLE' },
        { name: 'longitude', type: 'DOUBLE' },
        { name: 'elevation_m', type: 'DOUBLE' },
        { name: 'time', type },
        { name: 'value', type: 'DOUBLE' },
        { name: 'flag', type: 'INTEGER' },
        { name: 'level', type: 'INTEGER' },
      ],
      row_count: stations.length * all.length,
    });

    for (const { id, northKm, values } of stations) {
      const { rows } = await sql.query(
        `SELECT time::VARCHAR AS time, * EXCLUDE (time, station_id)
         FROM ${table.name} WHERE station_id = '${id}' ORDER BY 1`,
        1000,
      );
      const place = {
        elevation_m: 200,
        latitude: Number(northOf(CENTRE, northKm).latitude.toFixed(5)),
        longitude: CENTRE.longitude,
        station_name: `Ort ${id.slice(4)}`,
      };
      expect(rows, id).toEqual(
        all.map((time) => {
          const value = values.get(time) ?? null;
          const codes =
            value === null
              ? { flag: null, level: null }
              : { flag: isObjected(Math.round(value * 10)) ? 5 : 1, level: 9 };
          return { ...place, ...codes, time: time.replace('T', ' ').replace('Z', ''), value };
        }),
      );
    }

    // The page past the end has the whole table too.
    const past = await compare({ ...clock.input, offset: 500, stage: true });
    expect(past).toMatchObject({ stations: [], table: { row_count: table.row_count } });
    expect(past.table.name).not.toBe(table.name);

    const { dataframeDescribe } = await import(
      '@/mcp-server/tools/definitions/dataframe-describe.tool.js'
    );
    const described = await sql.call(dataframeDescribe, { table_name: table.name });
    const { columns, source } = (described.result.structuredContent as Record<string, any>).table;
    expect(source).toContain(`${what} at ${stations.length} stations, ${all[0]} to ${all.at(-1)}`);
    const column = (name: string) =>
      columns.find((one: Record<string, string>) => one.name === name);
    expect(column('time').description).toBe(meaning);
    expect(column('value')).toMatchObject({
      description: expect.stringContaining('NULL when missing, which is not zero'),
      unit: 'mm',
    });
  });

  it('is not made for an empty selection', async () => {
    serve(gaugesOf(DAYS, 7), DAYS, 7);
    const early = { end: '1931-01-02', start: '1931-01-01' };
    const result = await compare({ ...DAYS.input, ...early, stage: true });
    expect(result).toMatchObject({ stations: [], stations_total: 0 });
    expect(result).not.toHaveProperty('table');
  });
});
