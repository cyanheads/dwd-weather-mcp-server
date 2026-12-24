/**
 * @fileoverview The `past_time` input: a moment, which needs a time of day.
 * @module mcp-server/tools/schemas/past-time-input
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { hasReason } from '@/services/dwd/dwd-errors.js';
import { type DateValue, parseDateInput } from '@/services/time/date-input.js';

/**
 * The moment that `past_time` names.
 * @param refuse makes the tool's own `invalid_date` error. The shared advice for dates is to send one without a time,
 * which is refused here.
 * @param withoutTime the message for a date without a time of day, given the text as sent in quotes
 */
export function readPastTime(
  text: string,
  {
    now,
    refuse,
    withoutTime,
  }: {
    now: Date;
    refuse: (message: string) => McpError;
    withoutTime: (quoted: string) => string;
  },
): Date {
  let value: DateValue;
  try {
    value = parseDateInput(text, { field: 'past_time', now });
  } catch (error) {
    throw hasReason(error, 'invalid_date') ? refuse(error.message) : error;
  }
  if (value.precision !== 'instant') throw refuse(withoutTime(JSON.stringify(text)));
  return value.instant;
}
