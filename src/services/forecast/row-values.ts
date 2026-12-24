/**
 * @fileoverview The last step from a computed value to a field of a forecast row: rounding, and leaving out what DWD did
 * not give.
 * @module services/forecast/row-values
 */

/** Adding 0 turns -0 into 0. */
function round(value: number | undefined, decimals: number): number | undefined {
  return value === undefined ? undefined : Number(value.toFixed(decimals)) + 0;
}

export const toTenths = (value: number | undefined) => round(value, 1);
export const toWhole = (value: number | undefined) => round(value, 0);

/** The row without its `undefined` fields. */
export function leaveOutAbsent<T extends object>(row: T): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as T;
}
