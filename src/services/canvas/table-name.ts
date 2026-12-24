/**
 * @fileoverview Names of staged tables. The name is all that a caller needs to read a table, so it is random, and a
 * text for one caller must not hold a name that belongs to another.
 * @module services/canvas/table-name
 */

import { randomBytes } from 'node:crypto';

const RANDOM_BYTES = 16;
/** 128 bits in base32 digits, `0` to `9` and `a` to `v`. */
const DIGITS = 26;

const WHOLE_NAME = /^dwd_[0-9a-v]{26}$/;
const NAME_IN_TEXT = /dwd_[0-9a-v]{26}/gi;

/** A new name: `dwd_` and 26 characters. */
export function createTableName(): string {
  const number = BigInt(`0x${randomBytes(RANDOM_BYTES).toString('hex')}`);
  return `dwd_${number.toString(32).padStart(DIGITS, '0')}`;
}

/** Whether a lower-case text has the form of a staged table's name. */
export function isTableName(text: string): boolean {
  return WHOLE_NAME.test(text);
}

/** The text without the names of staged tables that the caller's SQL doesn't have. */
export function hideOtherTables(text: string, sql: string): string {
  const own = sql.toLowerCase();
  return text.replace(NAME_IN_TEXT, (name) =>
    own.includes(name.toLowerCase()) ? name : '(another table)',
  );
}
