/**
 * @fileoverview Count inputs (`limit`, `days`, `offset`) and the cap a handler applies to them.
 * @module mcp-server/tools/schemas/limit-input
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { getRegistrationFlags, getServerConfig } from '@/config/server-config.js';
import { limitTooLarge } from '@/services/dwd/dwd-errors.js';

const clamped = createCounter(
  'dwd.limit.clamped',
  'Calls whose limit or days value was lowered to the maximum of the tool',
  '{call}',
);

/** `z.number().int()` publishes and enforces the largest safe integer, so whole numbers are checked here. */
function wholeNumber(minimum: number) {
  return z
    .number()
    .min(minimum)
    .check(({ issues, value }) => {
      if (!Number.isInteger(value)) {
        issues.push({ code: 'invalid_type', expected: 'int', input: value });
      }
    });
}

/**
 * A count of 1 or more for `limit` or `days`. The schema accepts any size, and {@link applyLimit} applies the cap in
 * the handler. A `maximum` is published only while `DWD_CLAMP_LIMITS` is `false`.
 */
export function limitInput({
  cap,
  capText = String(cap),
  defaultValue,
  description,
}: {
  cap: number;
  /** What to say of the cap where it depends on another input. `cap` is then the largest one. */
  capText?: string;
  defaultValue: number;
  /** What is counted, as a full sentence. A sentence on the cap is added. */
  description: string;
}) {
  const { clampLimits } = getRegistrationFlags();
  return wholeNumber(1)
    .meta({ type: 'integer', ...(clampLimits ? {} : { maximum: cap }) })
    .default(defaultValue)
    .describe(
      clampLimits
        ? `${description} A value above ${capText} is served as that maximum, with a notice.`
        : `${description} At most ${capText}.`,
    );
}

/** How many to skip, 0 when left out. An offset past the end is valid and gives an empty page. */
export function offsetInput() {
  return wholeNumber(0)
    .meta({ type: 'integer' })
    .default(0)
    .describe(
      'Skips this many of what limit counts. Send next_offset from the previous page to continue.',
    );
}

/** The count a call is served with. */
export interface AppliedLimit {
  /** Present only when the requested value was above the cap. Takes the number of rows the page holds. */
  notice?: (returned: number) => string;
  value: number;
}

/**
 * Lowers a requested count to the cap, with a log line and a count in `dwd.limit.clamped`.
 * @throws ValidationError `limit_too_large` when the value is above the cap and `DWD_CLAMP_LIMITS` is `false`
 */
export function applyLimit(
  {
    cap,
    name = 'limit',
    requested,
    tool,
  }: { cap: number; name?: 'days' | 'limit'; requested: number; tool: string },
  ctx: Pick<Context, 'log'>,
): AppliedLimit {
  if (requested <= cap) return { value: requested };
  if (!getServerConfig().clampLimits) throw limitTooLarge(name, requested, cap);
  ctx.log.info('Served a count at its cap', { cap, name, requested, tool });
  clamped.add(1, { tool });
  return {
    notice: (returned) =>
      `${name} ${requested} is above this tool's maximum of ${cap}; ${returned} were returned.`,
    value: cap,
  };
}
