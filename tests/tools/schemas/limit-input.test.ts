/**
 * @fileoverview The clamp of `limit` and `days`, on and off: what the schema takes and publishes, and what a call is
 * served with. Each case loads the module anew, because the setting is read while tool definitions load.
 * @module tests/tools/schemas/limit-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockLogger } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publishedInput } from '../../helpers/published-schema.js';

/** What the counters recorded. Only the edge to the metrics backend is replaced. */
const recorded = vi.hoisted(() => [] as { attributes: unknown; name: string; value: number }[]);

vi.mock('@cyanheads/mcp-ts-core/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@cyanheads/mcp-ts-core/utils')>()),
  createCounter: (name: string) => ({
    add: (value: number, attributes: unknown) => {
      recorded.push({ attributes, name, value });
    },
  }),
}));

const CAP = 200;

async function load(clampLimits: string) {
  vi.resetModules();
  vi.stubEnv('DWD_CLAMP_LIMITS', clampLimits);
  const { applyLimit, limitInput, offsetInput } = await import(
    '@/mcp-server/tools/schemas/limit-input.js'
  );
  const input = z.object({
    limit: limitInput({ cap: CAP, defaultValue: 25, description: 'Rows on a page.' }),
    offset: offsetInput(),
  });
  return { applyLimit, input };
}

beforeEach(() => {
  recorded.length = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each([
  ['on', 'true'],
  ['off', 'false'],
])('the schema with clamping %s', (_, setting) => {
  it.each([1, 25, CAP, CAP + 1, 5000, 1e20])('takes %d', async (limit) => {
    const { input } = await load(setting);
    expect(input.parse({ limit })).toEqual({ limit, offset: 0 });
  });

  it('serves 25 when no limit is sent', async () => {
    const { input } = await load(setting);
    expect(input.parse({})).toEqual({ limit: 25, offset: 0 });
  });

  it.each([
    [1.5, { code: 'invalid_type', expected: 'int' }],
    [200.5, { code: 'invalid_type', expected: 'int' }],
    [0, { code: 'too_small', minimum: 1 }],
    [-1, { code: 'too_small', minimum: 1 }],
    [Number.POSITIVE_INFINITY, { code: 'invalid_type' }],
    [Number.NaN, { code: 'invalid_type' }],
    ['25', { code: 'invalid_type' }],
    [null, { code: 'invalid_type' }],
  ])('refuses %j', async (limit, issue) => {
    const { input } = await load(setting);
    const result = input.safeParse({ limit });
    expect(result.error?.issues).toEqual([expect.objectContaining({ ...issue, path: ['limit'] })]);
  });

  it.each([
    [0, true],
    [1e20, true],
    [-1, false],
    [2.5, false],
  ])('takes offset %d: %s', async (offset, accepted) => {
    const { input } = await load(setting);
    expect(input.safeParse({ offset }).success).toBe(accepted);
  });

  it('publishes a whole number from 0 for the offset, without a maximum', async () => {
    const { input } = await load(setting);
    expect(publishedInput(input).properties.offset).toEqual({
      default: 0,
      description:
        'Skips this many of what limit counts. Send next_offset from the previous page to continue.',
      minimum: 0,
      type: 'integer',
    });
  });
});

describe('with clamping on', () => {
  it('publishes the default and the minimum, and states the cap in words only', async () => {
    const { input } = await load('true');
    const published = publishedInput(input);
    expect(published.required).toBeUndefined();
    expect(published.properties.limit).toEqual({
      default: 25,
      description: 'Rows on a page. A value above 200 is served as that maximum, with a notice.',
      minimum: 1,
      type: 'integer',
    });
  });

  it.each([1, CAP - 1, CAP])('serves %i as sent, and records nothing', async (requested) => {
    const { applyLimit } = await load('true');
    const log = createMockLogger();
    expect(applyLimit({ cap: CAP, requested, tool: 'dwd_find_stations' }, { log })).toEqual({
      value: requested,
    });
    expect(log.calls).toEqual([]);
    expect(recorded).toEqual([]);
  });

  it.each([
    [CAP + 1, '201'],
    [5000, '5000'],
    [1e20, '100000000000000000000'],
  ])('serves %d at the cap and says so', async (requested, written) => {
    const { applyLimit } = await load('true');
    const log = createMockLogger();
    const applied = applyLimit({ cap: CAP, requested, tool: 'dwd_find_stations' }, { log });
    expect(applied.value).toBe(CAP);
    expect(applied.notice?.(200)).toBe(
      `limit ${written} is above this tool's maximum of 200; 200 were returned.`,
    );
    expect(applied.notice?.(17)).toBe(
      `limit ${written} is above this tool's maximum of 200; 17 were returned.`,
    );
    expect(log.calls).toHaveLength(1);
    expect(log.calls[0]).toMatchObject({
      data: { cap: CAP, name: 'limit', requested, tool: 'dwd_find_stations' },
      level: 'info',
    });
    expect(recorded).toEqual([
      { attributes: { tool: 'dwd_find_stations' }, name: 'dwd.limit.clamped', value: 1 },
    ]);
  });

  it('names days when that is what was lowered', async () => {
    const { applyLimit } = await load('true');
    const applied = applyLimit(
      { cap: 10, name: 'days', requested: 14, tool: 'dwd_get_weather' },
      { log: createMockLogger() },
    );
    expect(applied.value).toBe(10);
    expect(applied.notice?.(10)).toBe(
      "days 14 is above this tool's maximum of 10; 10 were returned.",
    );
  });
});

describe('with clamping off', () => {
  it('publishes the cap as the maximum', async () => {
    const { input } = await load('false');
    expect(publishedInput(input).properties.limit).toEqual({
      default: 25,
      description: 'Rows on a page. At most 200.',
      maximum: 200,
      minimum: 1,
      type: 'integer',
    });
  });

  it('serves the cap itself', async () => {
    const { applyLimit } = await load('false');
    const request = { cap: CAP, requested: CAP, tool: 'dwd_find_stations' };
    expect(applyLimit(request, { log: createMockLogger() })).toEqual({ value: CAP });
  });

  it.each([
    [CAP + 1, 'limit', "limit 201 is above this tool's maximum of 200."],
    [1e20, 'limit', "limit 100000000000000000000 is above this tool's maximum of 200."],
    [CAP + 1, 'days', "days 201 is above this tool's maximum of 200."],
  ] as const)('refuses %d as %s', async (requested, name, message) => {
    const { applyLimit } = await load('false');
    const request = { cap: CAP, name, requested, tool: 'dwd_find_stations' };
    let thrown: unknown;
    try {
      applyLimit(request, { log: createMockLogger() });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        maximum: CAP,
        reason: 'limit_too_large',
        recovery: {
          hint: 'Repeat the call with a value at or below the maximum named in the message.',
        },
        requested,
      },
      message,
    });
    expect(recorded).toEqual([]);
  });
});
