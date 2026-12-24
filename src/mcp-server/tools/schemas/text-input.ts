/**
 * @fileoverview How text arrives: blank strings read as unset, and fixed terms matched whatever their case and separators.
 * @module mcp-server/tools/schemas/text-input
 */

import { z } from '@cyanheads/mcp-ts-core';
import { spellingKey } from '@/services/text/spelling-key.js';

function isBlank(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === '';
}

/** Reads a blank string as an input that was not sent. For optional strings and for strings with a default. */
export function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (isBlank(value) ? undefined : value), schema);
}

/** An optional name, id or date, without the spaces and line breaks that a pasted one brings along. */
export const optionalText = blankAsUnset(z.string().trim().max(200).optional());

/**
 * The preprocessing step of an enum input: `z.preprocess(enumText(VALUES), z.enum(VALUES).default('day'))`. It turns
 * `Data-Status`, `data status` and `DATA_STATUS` into `data_status`, and a blank string into an unset input. Text that
 * matches nothing passes unchanged, so the enum's error lists the valid values.
 *
 * The published schema keeps a default set on the inner enum. It omits one set on an array whose items use this step, so
 * such a default belongs in the description of the array.
 * @param spellings further accepted names by {@link spellingKey}
 */
export function enumText<T extends string>(
  values: readonly T[],
  spellings?: ReadonlyMap<string, T>,
): (value: unknown) => unknown {
  const byKey = new Map(values.map((value) => [spellingKey(value), value]));
  return (value) => {
    if (isBlank(value)) return;
    if (typeof value !== 'string') return value;
    const key = spellingKey(value);
    return byKey.get(key) ?? spellings?.get(key) ?? value;
  };
}
