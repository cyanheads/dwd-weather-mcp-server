/**
 * @fileoverview The typed arrays that hold a series, and several of them side by side.
 * @module tests/services/climate/series-record.test
 */

import { describe, expect, it } from 'vitest';
import type { ClimateInterval } from '@/services/climate/elements.js';
import {
  joinRecords,
  type NamedRecord,
  toSqlTable,
  unionOfSteps,
} from '@/services/climate/join-records.js';
import {
  emptyRecord,
  RecordBuilder,
  type RecordValue,
  readValues,
  type SeriesRecord,
  sliceRecord,
} from '@/services/climate/series-record.js';
import { toStep } from '@/services/climate/time-steps.js';
import { seededRandom } from '../../helpers/measurement-server.js';

function recordOf(values: readonly RecordValue[], interval: ClimateInterval = 'day'): SeriesRecord {
  const builder = new RecordBuilder(interval);
  for (const value of values) builder.add(value);
  return builder.build();
}

const stepsOf = ({ steps }: SeriesRecord): number[] => [...steps];

describe('a record', () => {
  it('gives back what was added, oldest first, with the codes DWD gave', () => {
    const values: RecordValue[] = [
      { flag: 0, level: 1, step: -91_342, value: -20.5 },
      { step: -1, value: 0 },
      { flag: 211, step: 0, value: -0.1 },
      { level: 10, step: 18_102, value: 42.6 },
    ];
    expect([...readValues(recordOf(values))]).toEqual(values);
    expect([...readValues(recordOf(values.toReversed()))]).toEqual(values);
  });

  it('keeps the value added last where a step comes twice, with its own codes', () => {
    const record = recordOf([
      { flag: 3, level: 10, step: 5, value: 1 },
      { flag: 5, step: -4, value: 2 },
      { step: 5, value: 3 },
      { level: 9, step: -4, value: 4 },
      { flag: 7, level: 1, step: 5, value: 5 },
    ]);
    expect([...readValues(record)]).toEqual([
      { level: 9, step: -4, value: 4 },
      { flag: 7, level: 1, step: 5, value: 5 },
    ]);
  });

  it('is the same for any order of different steps, as DWD sends rows unordered', () => {
    const random = seededRandom(7);
    const values = Array.from({ length: 500 }, (_, at) => ({ step: at * 3 - 700, value: at / 10 }));
    const shuffled = values
      .map((value) => ({ key: random(), value }))
      .sort((a, b) => a.key - b.key)
      .map(({ value }) => value);
    expect(shuffled).not.toEqual(values);
    expect([...readValues(recordOf(shuffled))]).toEqual(values);
  });

  it('takes over another record', () => {
    const builder = new RecordBuilder('hour');
    builder.addAll(recordOf([{ flag: 1, step: 1, value: 1 }], 'hour'));
    builder.addAll(
      recordOf(
        [
          { step: 1, value: 2 },
          { step: 2, value: 3 },
        ],
        'hour',
      ),
    );
    expect([...readValues(builder.build())]).toEqual([
      { step: 1, value: 2 },
      { step: 2, value: 3 },
    ]);
  });

  it('may be empty', () => {
    expect([...readValues(emptyRecord('10min'))]).toEqual([]);
    expect(stepsOf(sliceRecord(emptyRecord('10min'), { from: -5, to: 5 }))).toEqual([]);
  });
});

describe('a part of a record', () => {
  const record = recordOf([-3, -2, 1, 2, 6].map((step) => ({ step, value: step })));
  it.each([
    ['both ends included', -2, 2, [-2, 1, 2]],
    ['all of it', -3, 6, [-3, -2, 1, 2, 6]],
    ['more than it', -100, 100, [-3, -2, 1, 2, 6]],
    ['one step', 1, 1, [1]],
    ['nothing before it', -9, -4, []],
    ['nothing after it', 7, 9, []],
    ['nothing in a gap', 3, 5, []],
    ['nothing in an empty range', 2, 1, []],
  ])('is %s', (_, from, to, expected) => {
    const part = sliceRecord(record, { from, to });
    expect(stepsOf(part)).toEqual(expected);
    expect([...part.values]).toEqual(expected);
  });
});

const MAXIMA: NamedRecord = {
  element: 'temperature_max',
  record: recordOf([
    { flag: 5, level: 3, step: 0, value: 30.1 },
    { flag: 3, level: 10, step: 1, value: 28 },
    { flag: 3, level: 10, step: 4, value: 0 },
  ]),
};
const RAIN: NamedRecord = {
  element: 'precipitation',
  record: recordOf([
    { step: 1, value: 0 },
    { flag: 1, step: 2, value: 12.3 },
    { flag: 1, step: 4, value: 0.4 },
  ]),
};
const SNOW: NamedRecord = { element: 'snow_depth', record: emptyRecord('day') };

describe('several elements side by side', () => {
  const rowsOf = (records: readonly NamedRecord[], steps = unionOfSteps(records)) =>
    Array.from(joinRecords(records, steps), ({ isPreliminary, step, values }) => ({
      isPreliminary,
      step,
      values: Object.fromEntries(Array.from(values, ([element, { value }]) => [element, value])),
    }));

  it('have a row for each time at which one of them has a value', () => {
    for (const records of [
      [MAXIMA, RAIN, SNOW],
      [SNOW, MAXIMA, RAIN],
    ]) {
      expect([...unionOfSteps(records)]).toEqual([0, 1, 2, 4]);
      expect(rowsOf(records)).toEqual([
        { isPreliminary: false, step: 0, values: { temperature_max: 30.1 } },
        { isPreliminary: false, step: 1, values: { precipitation: 0, temperature_max: 28 } },
        { isPreliminary: false, step: 2, values: { precipitation: 12.3 } },
        { isPreliminary: false, step: 4, values: { precipitation: 0.4, temperature_max: 0 } },
      ]);
    }
  });

  it('give the same rows for a part of the times as for all of them', () => {
    const records = [MAXIMA, RAIN];
    const steps = unionOfSteps(records);
    const all = rowsOf(records);
    for (let from = 0; from < steps.length; from++) {
      for (let to = from; to <= steps.length; to++) {
        expect(rowsOf(records, steps.subarray(from, to))).toEqual(all.slice(from, to));
      }
    }
  });

  it('are preliminary from the step on at which one of them is', () => {
    const rows = rowsOf([
      { ...MAXIMA, preliminaryFrom: 4 },
      { ...RAIN, preliminaryFrom: 2 },
    ]);
    // At step 1 both are checked, and at step 2 rain alone has a value.
    expect(rows.map(({ isPreliminary }) => isPreliminary)).toEqual([false, false, true, true]);
    expect(
      rowsOf([{ ...MAXIMA, preliminaryFrom: 0 }, RAIN]).map(({ isPreliminary }) => isPreliminary),
    ).toEqual([true, true, false, true]);
  });

  it('are nothing without records or without values', () => {
    expect(rowsOf([])).toEqual([]);
    expect(rowsOf([SNOW])).toEqual([]);
    expect(rowsOf([SNOW, { ...SNOW, element: 'fresh_snow' }])).toEqual([]);
  });
});

describe('the rows of a SQL table', () => {
  it('leave a missing value and a missing flag out, and never write them as 0', () => {
    const records = [MAXIMA, RAIN];
    const table = toSqlTable(records, unionOfSteps(records), {
      interval: 'day',
      stationId: 'cdc:1443',
    });
    expect(table.rowCount).toBe(4);
    expect([...table.rows]).toEqual([
      {
        station_id: 'cdc:1443',
        temperature_max: 30.1,
        temperature_max_flag: 5,
        temperature_max_level: 3,
        time: '1970-01-01',
      },
      {
        precipitation: 0,
        station_id: 'cdc:1443',
        temperature_max: 28,
        temperature_max_flag: 3,
        temperature_max_level: 10,
        time: '1970-01-02',
      },
      {
        precipitation: 12.3,
        precipitation_flag: 1,
        station_id: 'cdc:1443',
        time: '1970-01-03',
      },
      {
        precipitation: 0.4,
        precipitation_flag: 1,
        station_id: 'cdc:1443',
        temperature_max: 0,
        temperature_max_flag: 3,
        temperature_max_level: 10,
        time: '1970-01-05',
      },
    ]);
  });

  it('marks a ten-minute row only when a value present in it is preliminary', () => {
    const records: NamedRecord[] = [
      {
        element: 'temperature',
        preliminaryFrom: 1,
        record: recordOf([{ step: 1, value: 1 }], '10min'),
      },
      {
        element: 'precipitation',
        record: recordOf(
          [
            { step: 1, value: 2 },
            { step: 2, value: 0 },
          ],
          '10min',
        ),
      },
    ];
    const table = toSqlTable(records, unionOfSteps(records), {
      interval: '10min',
      stationId: 'cdc:1443',
    });
    expect([...table.rows].map(({ preliminary }) => preliminary)).toEqual([true, false]);
  });

  it.each([
    ['day', '2024-02-29', 'DATE', '2024-02-29'],
    ['month', '2024-02', 'DATE', '2024-02-01'],
    ['year', '1881', 'DATE', '1881-01-01'],
    ['hour', '2019-07-25T15:00:00Z', 'TIMESTAMP', new Date('2019-07-25T15:00:00Z')],
  ] as const)('have the time of interval %s as %s, a %s', (interval, time, type, expected) => {
    const record = recordOf([{ step: toStep(time, interval), value: 7.5 }], interval);
    const { columns, rows } = toSqlTable([{ element: 'temperature', record }], record.steps, {
      interval,
      stationId: 'cdc:1443',
    });
    expect(columns.map(({ name, type: kind }) => [name, kind])).toEqual([
      ['time', type],
      ['station_id', 'VARCHAR'],
      ['temperature', 'DOUBLE'],
      ['temperature_flag', 'INTEGER'],
      ['temperature_level', 'INTEGER'],
    ]);
    expect(columns[2]).toMatchObject({ unit: '°C' });
    expect([...rows]).toEqual([{ station_id: 'cdc:1443', temperature: 7.5, time: expected }]);
  });
});
