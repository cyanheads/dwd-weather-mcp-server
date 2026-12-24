/**
 * @fileoverview The values of one element at one station, held in typed arrays: 145 years of days take under 1 MB. Whatever
 * source values come from, they arrive in this form.
 * @module services/climate/series-record
 */

import type { ClimateInterval } from './elements.js';
import type { StepRange } from './time-steps.js';

/** Stands in the arrays for a flag or level that DWD did not give. */
const NO_CODE = -1;

/** The entries at one position of the four arrays belong together. */
export interface SeriesRecord {
  readonly flags: Int16Array;
  readonly interval: ClimateInterval;
  readonly levels: Int8Array;
  /** Ascending, each step once. A step without a value is not in it. `time-steps.ts` gives its time. */
  readonly steps: Int32Array;
  /** In the unit the server returns. */
  readonly values: Float64Array;
}

/** One value with its quality codes, which are absent where DWD gave none. */
export interface RecordValue {
  readonly flag?: number;
  readonly level?: number;
  readonly step: number;
  readonly value: number;
}

type Arrays = Omit<SeriesRecord, 'interval'>;

/** Values a builder has room for at first. It doubles the room when it is full. */
const FIRST_ROOM = 1024;

/** Collects values in any order. Where a step comes more than once, the value added last counts. */
export class RecordBuilder {
  #arrays = makeArrays(FIRST_ROOM);
  #count = 0;
  readonly #interval: ClimateInterval;
  /** Values that come in order of time need no sorting. */
  #isAscending = true;

  constructor(interval: ClimateInterval) {
    this.#interval = interval;
  }

  add({ flag = NO_CODE, level = NO_CODE, step, value }: RecordValue): void {
    const before = this.#count === 0 ? -Infinity : entry(this.#arrays.steps, this.#count - 1);
    if (step < before) this.#isAscending = false;
    const at = step === before ? this.#count - 1 : this.#count;
    if (at === this.#arrays.steps.length) this.#arrays = copyInto(makeArrays(at * 2), this.#arrays);
    const { flags, levels, steps, values } = this.#arrays;
    flags[at] = flag;
    levels[at] = level;
    steps[at] = step;
    values[at] = value;
    this.#count = at + 1;
  }

  /** Values collected in order stay so: what the record overlaps is taken out and added again among the record's own. */
  addAll(record: SeriesRecord): void {
    const collected = this.#collected();
    const [first = Infinity] = record.steps;
    const kept = this.#isAscending ? indexFrom(collected.steps, first) : this.#count;
    const overlapped = copyPart(collected, kept, this.#count);
    this.#count = kept;
    for (const value of readTogether(overlapped, record)) this.add(value);
  }

  build(): SeriesRecord {
    const interval = this.#interval;
    const collected = this.#collected();
    if (this.#isAscending) return { interval, ...copyPart(collected, 0, this.#count) };

    const { flags, levels, steps, values } = collected;
    const count = this.#count;
    // Step and position in one number each, which sorts a million of them much faster than a comparing function does.
    const order = Float64Array.from(steps, (step, at) => step * count + at).sort();
    // Keeps the last of each run of equal steps.
    const last = Uint32Array.from(
      order.filter((key, at) => {
        const next = order[at + 1];
        return next === undefined || Math.floor(next / count) !== Math.floor(key / count);
      }),
      (key) => key - Math.floor(key / count) * count,
    );
    return {
      flags: Int16Array.from(last, (from) => entry(flags, from)),
      interval,
      levels: Int8Array.from(last, (from) => entry(levels, from)),
      steps: Int32Array.from(last, (from) => entry(steps, from)),
      values: Float64Array.from(last, (from) => entry(values, from)),
    };
  }

  /** The arrays without the room that is left. */
  #collected(): Arrays {
    return viewPart(this.#arrays, 0, this.#count);
  }
}

const makeArrays = (length: number): Arrays => ({
  flags: new Int16Array(length),
  levels: new Int8Array(length),
  steps: new Int32Array(length),
  values: new Float64Array(length),
});

function copyInto(target: Arrays, { flags, levels, steps, values }: Arrays): Arrays {
  target.flags.set(flags);
  target.levels.set(levels);
  target.steps.set(steps);
  target.values.set(values);
  return target;
}

const viewPart = ({ flags, levels, steps, values }: Arrays, from: number, to: number): Arrays => ({
  flags: flags.subarray(from, to),
  levels: levels.subarray(from, to),
  steps: steps.subarray(from, to),
  values: values.subarray(from, to),
});

const copyPart = (arrays: Arrays, from: number, to: number): Arrays =>
  copyInto(makeArrays(to - from), viewPart(arrays, from, to));

/** The first position at or after a step, by halving. */
function indexFrom(steps: Int32Array, step: number): number {
  let from = 0;
  let to = steps.length;
  while (from < to) {
    const middle = Math.floor((from + to) / 2);
    if (entry(steps, middle) < step) from = middle + 1;
    else to = middle;
  }
  return from;
}

export function emptyRecord(interval: ClimateInterval): SeriesRecord {
  return new RecordBuilder(interval).build();
}

/** The part of a record inside a range. It shares the arrays of the record. */
export function sliceRecord(record: SeriesRecord, { from, to }: StepRange): SeriesRecord {
  const begin = indexFrom(record.steps, from);
  const end = Math.max(begin, indexFrom(record.steps, to + 1));
  return { interval: record.interval, ...viewPart(record, begin, end) };
}

/** Size of a record in memory: 15 bytes a value. */
export const bytesOf = ({ flags, levels, steps, values }: SeriesRecord): number =>
  flags.byteLength + levels.byteLength + steps.byteLength + values.byteLength;

/** The values of a record one by one, oldest first. */
export function* readValues({
  flags,
  levels,
  steps,
  values,
}: Arrays): Generator<RecordValue, undefined> {
  for (const [at, step] of steps.entries()) {
    const flag = entry(flags, at);
    const level = entry(levels, at);
    yield {
      step,
      value: entry(values, at),
      ...(flag !== NO_CODE && { flag }),
      ...(level !== NO_CODE && { level }),
    };
  }
}

/** The values of two records in order of time. Where both have a step, the one of `later` comes second. */
function* readTogether(earlier: Arrays, later: Arrays): Generator<RecordValue> {
  const others = readValues(later);
  let other = others.next().value;
  for (const value of readValues(earlier)) {
    for (; other && other.step < value.step; other = others.next().value) yield other;
    yield value;
  }
  for (; other; other = others.next().value) yield other;
}

function entry(numbers: ArrayLike<number>, at: number): number {
  const number = numbers[at];
  if (number === undefined) throw new RangeError(`A record has no entry ${at}.`);
  return number;
}
