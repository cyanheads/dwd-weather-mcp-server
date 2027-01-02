/**
 * @fileoverview The clock of a tool call. The limits are copied by hand from the table in `docs/design.md`,
 * § Deadlines, in seconds: the whole call, then one request.
 * @module tests/services/dwd/deadline.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { createDeadline, startDeadline, TOOL_LIMITS } from '@/services/dwd/deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();

const LIMITS = [
  ['dwd_get_weather', 40, 15],
  ['dwd_get_rain_radar', 45, 40],
  ['dwd_get_rain_return_periods', 45, 20],
  ['dwd_get_warnings', 30, 20],
  ['dwd_get_outlook', 30, 20],
  ['dwd_get_health_forecast', 30, 20],
  ['dwd_get_regional_climate', 45, 20],
  ['dwd_find_stations', 45, 30],
  ['dwd_compare_stations', 45, 30],
  ['dwd_get_observations', 52, 50],
  ['dwd_get_station_climate', 52, 50],
  ['dwd_rank_stations', 52, 50],
] as const;

describe('startDeadline', () => {
  it.each(LIMITS)('gives %s %i s in all and %i s for one request', (tool, total, request) => {
    expect(startDeadline(tool, createMockContext()).limits).toEqual({
      requestMs: request * 1000,
      totalMs: total * 1000,
    });
  });

  it('has limits for no other tool', () => {
    expect(Object.keys(TOOL_LIMITS).sort()).toEqual(LIMITS.map(([tool]) => tool).sort());
  });

  it('carries the context and the cancellation of the call', () => {
    const controller = new AbortController();
    const ctx = createMockContext({ signal: controller.signal });
    const deadline = startDeadline('dwd_get_weather', ctx);
    expect(deadline.context).toBe(ctx);
    expect(deadline.signal.aborted).toBe(false);
    controller.abort();
    expect(deadline.signal.aborted).toBe(true);
  });
});

describe('the time left', () => {
  it('runs from the start of the call down to 0 and stays there', async () => {
    const { signal } = new AbortController();
    const deadline = createDeadline(
      createMockContext(),
      { requestMs: 1000, totalMs: 5000 },
      signal,
    );
    expect(deadline.remainingMs()).toBe(5000);
    await pass(1999);
    expect(deadline.remainingMs()).toBe(3001);
    await pass(3001);
    expect(deadline.remainingMs()).toBe(0);
    await pass(60_000);
    expect(deadline.remainingMs()).toBe(0);
  });

  it('does not cancel the call when it is up', async () => {
    const { signal } = new AbortController();
    const deadline = createDeadline(createMockContext(), { requestMs: 10, totalMs: 10 }, signal);
    await pass(20);
    expect(deadline.signal.aborted).toBe(false);
  });
});
