/**
 * @fileoverview Observations where they are heavy: a long archive of hours, whose work has to grow in step with its
 * length and leave turns to other calls, and all rows of a period in a table of the real SQL engine.
 * @module tests/integration/observations.int.test
 */

import { setImmediate } from 'node:timers/promises';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readHourlyArchive } from '@/services/climate/hourly-archive.js';
import { toStep } from '@/services/climate/time-steps.js';
import {
  hourlyArchive,
  notFound,
  nowArchive,
  nowFile,
  pastFileName,
  pastFolder,
  pastListing,
  recentFile,
  zipAnswer,
} from '../helpers/climate-files.js';
import { GROWTH_FACTOR, IN_STEP } from '../helpers/cpu-growth.js';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import { measurementAnswer } from '../helpers/measurement-server.js';
import { type SqlServer, startSqlTables } from '../helpers/sql-tables.js';
import { CLIMATE, times } from '../helpers/station-server.js';
import { startCall } from '../helpers/test-deadline.js';
import { watchDecoding } from '../helpers/watch-decoding.js';

const dwd = useFakeDwd();
const HOUR_MS = 3_600_000;

/** Answers with an archive of so many hours from 1951 on. */
function serveHours(station: string, count: number): void {
  const first = Date.UTC(1951, 0, 1);
  const rows = Array.from({ length: count }, (_, hour) => {
    const stamp = new Date(first + hour * HOUR_MS).toISOString().slice(0, 13);
    return [stamp.replaceAll(/[-T]/g, ''), 10, (hour % 300) / 10, 80] as const;
  });
  const name = pastFileName('TU', station);
  dwd.answer(
    `${pastFolder('TU')}${name}`,
    zipAnswer(
      hourlyArchive({ clock: [{ column: 'TT_TU', from: '19510101' }], group: 'TU', rows, station }),
    ),
  );
  dwd.answer(recentFile('TU', station), notFound());
}

const read = (station: string, call = startCall({ requestMs: 50_000, totalMs: 52_000 })) =>
  readHourlyArchive(
    { element: 'temperature', stationId: `cdc:${station}` },
    {
      period: {
        from: toStep('1951-01-01T00:00:00Z', 'hour'),
        to: toStep('2025-12-31T23:00:00Z', 'hour'),
      },
      span: { first: '1951-01-01T00:00:00Z', last: '2025-12-31T23:00:00Z' },
    },
    call.deadline,
  );

describe('a long archive of hours', () => {
  it('is read with work in step with its length, and stops when the caller leaves', async () => {
    const SMALL = 40_000;
    const [small, large, left] = ['1443', '3987', '403'];
    const names = [small, large, left].map((station) => pastFileName('TU', station));
    dwd.answer(pastFolder('TU'), pastListing('TU', names));
    serveHours(small, SMALL);
    serveHours(large, SMALL * GROWTH_FACTOR);
    serveHours(left, SMALL);

    const cpuOf = async (station: string, count: number): Promise<number> => {
      const before = process.threadCpuUsage();
      const { record = null } = (await read(station)) ?? {};
      const { system, user } = process.threadCpuUsage(before);
      expect(record?.steps).toHaveLength(count);
      return system + user;
    };
    const smallMicros = await cpuOf(small, SMALL);
    expect((await cpuOf(large, SMALL * GROWTH_FACTOR)) / smallMicros).toBeLessThan(IN_STEP);

    // Other work gets a turn before the last row, so a caller can leave in the middle.
    const call = startCall({ requestMs: 50_000, totalMs: 52_000 });
    const decoded = watchDecoding();
    const reading = expect(read(left, call)).rejects.toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    await decoded.reaches(100_000);
    call.cancel();
    await reading;
    const { total } = decoded;
    for (let turn = 0; turn < 20; turn++) await setImmediate();
    decoded.stop();
    // One piece can be under way. The whole file has 1.9 MB.
    expect(decoded.total - total).toBeLessThan(70_000);
  });
});

describe('a SQL table of observations', () => {
  let sql: SqlServer;
  beforeAll(async () => {
    vi.useFakeTimers({ now: new Date('2026-12-24T09:00:00Z'), toFake: ['Date'] });
    sql = await startSqlTables();
  });
  afterAll(async () => {
    await sql.stop();
    vi.useRealTimers();
  });

  it('keeps checked and preliminary ten-minute values together across pages', async () => {
    const { getObservations } = await import(
      '@/mcp-server/tools/definitions/get-observations.tool.js'
    );
    dwd.answer(
      CLIMATE,
      ...times(
        12,
        measurementAnswer(
          {
            PT10M_T2M: [
              { code: '1443', flag: 111, level: 2, stamp: '2026-12-24T07:20:00', value: 4 },
            ],
          },
          { series: [['1443', 'PT10M_T2M', '2001-11-01T00:00:00', '2026-12-23T09:00:00']] },
        ),
      ),
    );
    dwd.answer(
      nowFile('TU', '1443'),
      zipAnswer(
        nowArchive({
          group: 'TU',
          rows: [['202612240730', 1001.4, 7.5, 4.5, 92, 4.1]],
          station: '1443',
        }),
      ),
    );
    const input = {
      elements: ['temperature'],
      end: '2026-12-24T07:30Z',
      interval: '10min',
      stage: true,
      start: '2026-12-24T07:20Z',
      station_id: 'cdc:1443',
    };
    const { result } = await sql.call(getObservations, { ...input, quality: 'all' });
    expect(result.structuredContent).toMatchObject({
      rows: [
        { quality: { temperature: { flag: 111, level: 2 } }, values: { temperature: 4 } },
        { preliminary: true, values: { temperature: 7.5 } },
      ],
      table: { row_count: 2 },
    });
    const { dataframeDescribe } = await import(
      '@/mcp-server/tools/definitions/dataframe-describe.tool.js'
    );
    const page = await sql.call(getObservations, { ...input, limit: 1, offset: 1 });
    for (const response of [result, page.result]) {
      const { table } = getObservations.output.parse(response.structuredContent);
      if (!table) throw new Error('No staged observations');
      expect(table.columns).toContainEqual({ name: 'temperature_level', type: 'INTEGER' });
      expect(table.columns).toContainEqual({ name: 'preliminary', type: 'BOOLEAN' });
      const described = await sql.call(dataframeDescribe, { table_name: table.name });
      expect(described.result.structuredContent).toMatchObject({
        table: {
          columns: expect.arrayContaining([
            expect.objectContaining({
              name: 'temperature_level',
              description: expect.stringContaining('control level'),
            }),
            expect.objectContaining({
              name: 'preliminary',
              description: expect.stringContaining('not checked'),
            }),
          ]),
        },
      });
      for (const { content } of [response, described.result]) {
        const text = content
          .map((block) => ('text' in block ? block.text : ''))
          .join('')
          .replaceAll('\\', '');
        expect(text).toContain('temperature_level');
        expect(text).toContain('preliminary');
      }
      const { rows } = await sql.query(
        `SELECT temperature_flag, temperature_level, preliminary FROM ${table.name} ORDER BY time`,
      );
      expect(rows).toEqual([
        { temperature_flag: 111, temperature_level: 2, preliminary: false },
        { temperature_flag: null, temperature_level: null, preliminary: true },
      ]);
    }
  });

  it('has every row of the period, not the page, and NULL where one element has no value', async () => {
    const { getObservations } = await import(
      '@/mcp-server/tools/definitions/get-observations.tool.js'
    );
    const day = (at: number) => new Date(Date.UTC(2020, 0, 1 + at)).toISOString().slice(0, 10);
    const maxima = Array.from({ length: 366 }, (_, at) => ({
      code: '1443',
      flag: at === 5 ? 5 : 3,
      stamp: day(at),
      value: at / 10,
    }));
    // Rain on every other day, so the days between have a maximum alone. 10 February has neither.
    const rain = maxima.filter((_, at) => at % 2 === 0).map((row) => ({ ...row, flag: '' }));
    const withoutOne = <T extends { stamp: string }>(rows: T[]) =>
      rows.filter(({ stamp }) => stamp !== '2020-02-10');
    const span = ['2000-01-01T00:00:00', '2026-12-23T00:00:00'] as const;
    dwd.answer(
      CLIMATE,
      ...times(
        12,
        measurementAnswer(
          { P1D_RR: withoutOne(rain), P1D_T2M_X: withoutOne(maxima) },
          {
            series: [
              ['1443', 'P1D_RR', ...span],
              ['1443', 'P1D_T2M_X', ...span],
            ],
          },
        ),
      ),
    );
    const { result } = await sql.call(getObservations, {
      elements: ['temperature_max', 'precipitation'],
      end: '2020-12-31',
      limit: 2,
      stage: true,
      start: '2020-01-01',
      station_id: 'cdc:1443',
    });
    const data = result.structuredContent as Record<string, any>;
    expect(data.rows).toHaveLength(2);
    expect(data).toMatchObject({
      next_offset: 2,
      table: {
        columns: [
          { name: 'time', type: 'DATE' },
          { name: 'station_id', type: 'VARCHAR' },
          { name: 'temperature_max', type: 'DOUBLE' },
          { name: 'temperature_max_flag', type: 'INTEGER' },
          { name: 'temperature_max_level', type: 'INTEGER' },
          { name: 'precipitation', type: 'DOUBLE' },
          { name: 'precipitation_flag', type: 'INTEGER' },
          { name: 'precipitation_level', type: 'INTEGER' },
        ],
        name: expect.stringMatching(/^dwd_[0-9a-v]{26}$/),
        row_count: 365,
      },
      totalCount: 365,
    });

    const { name } = data.table;
    const { rows } = await sql.query(
      `SELECT count(*)::INTEGER AS days, count(precipitation)::INTEGER AS wet, count(precipitation_flag)::INTEGER AS flags, count(DISTINCT station_id)::INTEGER AS stations, sum(CASE WHEN temperature_max_flag = 5 THEN 1 ELSE 0 END)::INTEGER AS doubtful FROM ${name}`,
    );
    // 183 even days, less 10 February, which is day 40.
    expect(rows).toEqual([{ days: 365, doubtful: 1, flags: 0, stations: 1, wet: 182 }]);
    const sample = await sql.query(
      `SELECT time::VARCHAR AS time, temperature_max, precipitation FROM ${name} WHERE time BETWEEN DATE '2020-02-09' AND DATE '2020-02-12' ORDER BY time`,
    );
    expect(sample.rows).toEqual([
      { precipitation: null, temperature_max: 3.9, time: '2020-02-09' },
      { precipitation: null, temperature_max: 4.1, time: '2020-02-11' },
      { precipitation: 4.2, temperature_max: 4.2, time: '2020-02-12' },
    ]);
  });
});
