/**
 * @fileoverview Runs of 10-minute values for tests, as rows of the climate map server and as the file with the last
 * hours.
 * @module tests/helpers/ten-minute-values
 */

import { type NowGroup, nowArchive, zipAnswer } from './climate-files.js';
import type { MeasuredRow } from './measurement-server.js';

/** One value. `stamp` is the end of its 10 minutes in UTC, such as `2026-12-24T08:10:00`. */
export interface TenMinuteValue {
  readonly stamp: string;
  readonly value: number;
}

/**
 * A value every 10 minutes from one time to another, both included.
 * @param other values that differ from `usual`, by time to the minute. `null` leaves one out.
 */
export function tenMinutes(
  from: string,
  to: string,
  {
    other = {},
    usual = 5,
  }: { other?: Readonly<Record<string, number | null>>; usual?: number } = {},
): TenMinuteValue[] {
  const values: TenMinuteValue[] = [];
  for (let ms = Date.parse(`${from}Z`); ms <= Date.parse(`${to}Z`); ms += 600_000) {
    const stamp = new Date(ms).toISOString().slice(0, 19);
    const value = other[stamp.slice(0, 16)];
    if (value !== null) values.push({ stamp, value: value ?? usual });
  }
  return values;
}

/**
 * Rows of the map server for Freiburg, which has hardly checked such values.
 * @param flags quality flags other than 1, by time to the minute
 */
export const measuredTenMinutes = (
  values: readonly TenMinuteValue[],
  flags: Readonly<Record<string, number>> = {},
): MeasuredRow[] =>
  values.map(({ stamp, value }) => ({
    code: '1443',
    flag: flags[stamp.slice(0, 16)] ?? 1,
    level: 1,
    stamp,
    value,
  }));

/** The fields of a row, with the value in the columns that the elements of a day are read from. */
const FIELDS = {
  extrema_temp: (value: number) => [value, -999, value, 1],
  extrema_wind: (value: number) => [value, 1, 1, 200],
  nieder: (value: number) => [10, value, 1],
} as const satisfies Partial<Record<NowGroup, (value: number) => readonly number[]>>;

/** The file with the last hours of Freiburg. */
export const newestTenMinutes = (
  group: keyof typeof FIELDS,
  values: readonly TenMinuteValue[],
): Response =>
  zipAnswer(
    nowArchive({
      group,
      rows: values.map(({ stamp, value }) => [
        stamp.replaceAll(/\D/g, '').slice(0, 12),
        ...FIELDS[group](value),
      ]),
      station: '1443',
    }),
  );
