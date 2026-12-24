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

/** Collects values in any order. Where a step comes more than once, the value added last counts. */
export class RecordBuilder {
  readonly #flags: number[] = [];
  readonly #interval: ClimateInterval;
  readonly #levels: number[] = [];
  readonly #steps: number[] = [];
  readonly #values: number[] = [];

  constructor(interval: ClimateInterval) {
    this.#interval = interval;
  }

  add({ flag = NO_CODE, level = NO_CODE, step, value }: RecordValue): void {
    this.#steps.push(step);
    this.#values.push(value);
    this.#flags.push(flag);
    this.#levels.push(level);
  }

  addAll(record: SeriesRecord): void {
    for (const value of readValues(record)) this.add(value);
  }

  build(): SeriesRecord {
    const steps = this.#steps;
    const count = steps.length;
    // Step and position in one number each, which sorts a million of them much faster than a comparing function does.
    const order = Float64Array.from(steps, (step, at) => step * count + at).sort();
    // Keeps the last of each run of equal steps.
    const kept = Uint32Array.from(
      order.filter((key, at) => {
        const next = order[at + 1];
        return next === undefined || Math.floor(next / count) !== Math.floor(key / count);
      }),
      (key) => key - Math.floor(key / count) * count,
    );
    return {
      flags: Int16Array.from(kept, (from) => entry(this.#flags, from)),
      interval: this.#interval,
      levels: Int8Array.from(kept, (from) => entry(this.#levels, from)),
      steps: Int32Array.from(kept, (from) => entry(steps, from)),
      values: Float64Array.from(kept, (from) => entry(this.#values, from)),
    };
  }
}

export function emptyRecord(interval: ClimateInterval): SeriesRecord {
  return new RecordBuilder(interval).build();
}

/** The part of a record inside a range. It shares the arrays of the record. */
export function sliceRecord(record: SeriesRecord, { from, to }: StepRange): SeriesRecord {
  const { flags, interval, levels, steps, values } = record;
  const begin = steps.findIndex((step) => step >= from);
  const end = steps.findLastIndex((step) => step <= to) + 1;
  const bounds = begin === -1 || end < begin ? ([0, 0] as const) : ([begin, end] as const);
  return {
    flags: flags.subarray(...bounds),
    interval,
    levels: levels.subarray(...bounds),
    steps: steps.subarray(...bounds),
    values: values.subarray(...bounds),
  };
}

/** The values of a record one by one, oldest first. */
export function* readValues({
  flags,
  levels,
  steps,
  values,
}: SeriesRecord): Generator<RecordValue, undefined> {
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

function entry(numbers: ArrayLike<number>, at: number): number {
  const number = numbers[at];
  if (number === undefined) throw new RangeError(`A record has no entry ${at}.`);
  return number;
}
