/**
 * @fileoverview Several elements of one station side by side: one row for each time at which at least one has a value.
 * @module services/climate/join-records
 */

import type { StagedColumn, StagedValue } from '@/services/canvas/staged-tables.js';
import {
  type ClimateInterval,
  type ElementName,
  getClimateElement,
  getClimateLayer,
} from './elements.js';
import { type RecordValue, readValues, type SeriesRecord, sliceRecord } from './series-record.js';
import { datesOfSteps, isClockTime, stepInstant } from './time-steps.js';

export interface NamedRecord {
  readonly element: ElementName;
  /** From this step on DWD has not checked the values. */
  readonly preliminaryFrom?: number | undefined;
  readonly record: SeriesRecord;
}

export interface JoinedRow {
  /** One of the values is preliminary. */
  readonly isPreliminary: boolean;
  readonly step: number;
  /** An element without a value at this step is not in it. */
  readonly values: ReadonlyMap<ElementName, RecordValue>;
}

/** Every step that at least one of the records has, ascending. For a single record these are its own, not a copy. */
export function unionOfSteps(records: readonly NamedRecord[]): Int32Array {
  const [first, ...others] = records;
  if (!first) return new Int32Array();
  if (others.length === 0) return first.record.steps;

  const starts = records.map(({ record }) => record.steps.at(0) ?? Infinity);
  const start = Math.min(...starts);
  const end = Math.max(...records.map(({ record }) => record.steps.at(-1) ?? -Infinity));
  // One mark for each step between the ends takes less time than sorting the steps of all records.
  const isTaken = new Uint8Array(Math.max(0, end - start + 1));
  for (const { record } of records) {
    const { steps } = record;
    for (let at = 0; at < steps.length; at++) isTaken[(steps[at] ?? start) - start] = 1;
  }
  const all = new Int32Array(isTaken.length);
  let size = 0;
  for (let at = 0; at < isTaken.length; at++) if (isTaken[at] === 1) all[size++] = start + at;
  return all.subarray(0, size);
}

/** Goes through the records together, oldest first. `steps` is an unbroken part of {@link unionOfSteps}. */
export function* joinRecords(
  records: readonly NamedRecord[],
  steps: Int32Array,
): Generator<JoinedRow> {
  const [from, to] = [steps.at(0), steps.at(-1)];
  if (from === undefined || to === undefined) return;
  const readers = records.map(({ element, preliminaryFrom = Infinity, record }) => {
    const values = readValues(sliceRecord(record, { from, to }));
    return { element, next: values.next(), preliminaryFrom, values };
  });
  for (const step of steps) {
    const values = new Map<ElementName, RecordValue>();
    let isPreliminary = false;
    for (const reader of readers) {
      if (reader.next.value?.step !== step) continue;
      values.set(reader.element, reader.next.value);
      isPreliminary ||= step >= reader.preliminaryFrom;
      reader.next = reader.values.next();
    }
    yield { isPreliminary, step, values };
  }
}

/** Columns and rows of a SQL table with all steps of the records. */
export function toSqlTable(
  records: readonly NamedRecord[],
  steps: Int32Array,
  { interval, stationId }: { interval: ClimateInterval; stationId: string },
) {
  return {
    columns: [
      timeColumn(interval),
      STATION_COLUMN,
      ...records.flatMap(elementColumns(interval)),
      ...(interval === '10min' ? [PRELIMINARY_COLUMN] : []),
    ],
    rowCount: steps.length,
    rows: toSqlRows(records, steps, { interval, stationId }),
  };
}

const STATION_COLUMN: StagedColumn = {
  name: 'station_id',
  type: 'VARCHAR',
  description: 'Station id with its prefix.',
};

const PRELIMINARY_COLUMN: StagedColumn = {
  name: 'preliminary',
  type: 'BOOLEAN',
  description: 'True when DWD has not checked at least one value in this row.',
};

function timeColumn(interval: ClimateInterval): StagedColumn {
  if (isClockTime(interval)) {
    return { name: 'time', type: 'TIMESTAMP', description: 'End of the interval, in UTC.' };
  }
  const description = interval === 'day' ? 'The day.' : `First day of the ${interval}.`;
  return { name: 'time', type: 'DATE', description };
}

function elementColumns(interval: ClimateInterval) {
  return ({ element }: NamedRecord): StagedColumn[] => [
    {
      name: element,
      type: 'DOUBLE',
      unit: getClimateElement(element).unit,
      description: getClimateLayer(element, interval).meaning,
    },
    {
      name: `${element}_flag`,
      type: 'INTEGER',
      description: `DWD quality flag of ${element}. 5 and 7 mark doubtful values. NULL when DWD gave none.`,
    },
    {
      name: `${element}_level`,
      type: 'INTEGER',
      description: `DWD control level of ${element}, from 1 (formal check only) to 10 (finished). NULL when DWD gave none.`,
    },
  ];
}

function* toSqlRows(
  records: readonly NamedRecord[],
  steps: Int32Array,
  { interval, stationId }: { interval: ClimateInterval; stationId: string },
): Generator<Record<string, StagedValue>> {
  for (const { isPreliminary, step, values } of joinRecords(records, steps)) {
    const row: Record<string, StagedValue> = {
      time: isClockTime(interval)
        ? stepInstant(step, interval)
        : datesOfSteps({ from: step, to: step }, interval).first,
      station_id: stationId,
    };
    if (interval === '10min') row.preliminary = isPreliminary;
    for (const [element, { flag, level, value }] of values) {
      row[element] = value;
      if (flag !== undefined) row[`${element}_flag`] = flag;
      if (level !== undefined) row[`${element}_level`] = level;
    }
    yield row;
  }
}
