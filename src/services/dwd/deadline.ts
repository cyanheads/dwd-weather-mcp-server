/**
 * @fileoverview The clock of one tool call: how long the call and a single request may take, and
 * the caller's cancellation. It is passed to every function that can reach DWD.
 * @module services/dwd/deadline
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { RequestContext } from '@cyanheads/mcp-ts-core/utils';
import type { DwdSource } from './source-status.js';

export interface DeadlineLimits {
  /** Longest wait for one request, or for one shared load. */
  readonly requestMs: number;
  /** Longest time for the whole call, with queue waits and the retry. */
  readonly totalMs: number;
}

/** MCP clients commonly give up at 60 s, so every total stays below that. */
export const TOOL_LIMITS = {
  dwd_compare_stations: { requestMs: 30_000, totalMs: 45_000 },
  dwd_find_stations: { requestMs: 30_000, totalMs: 45_000 },
  dwd_get_health_forecast: { requestMs: 20_000, totalMs: 30_000 },
  dwd_get_observations: { requestMs: 50_000, totalMs: 52_000 },
  dwd_get_outlook: { requestMs: 20_000, totalMs: 30_000 },
  dwd_get_rain_radar: { requestMs: 40_000, totalMs: 45_000 },
  dwd_get_rain_return_periods: { requestMs: 20_000, totalMs: 45_000 },
  // A year so far reads up to 13 files, two at a time.
  dwd_get_regional_climate: { requestMs: 20_000, totalMs: 45_000 },
  dwd_get_station_climate: { requestMs: 50_000, totalMs: 52_000 },
  dwd_get_warnings: { requestMs: 20_000, totalMs: 30_000 },
  dwd_get_weather: { requestMs: 15_000, totalMs: 40_000 },
  dwd_rank_stations: { requestMs: 50_000, totalMs: 52_000 },
} as const satisfies Record<string, DeadlineLimits>;

export type DeadlineTool = keyof typeof TOOL_LIMITS;

export interface Deadline {
  /** Log bindings of the call. */
  readonly context: RequestContext;
  /** Oldest copy used after a failed refresh, by source, for this call alone. */
  readonly fallbacks: Map<DwdSource, Date>;
  readonly limits: DeadlineLimits;
  /** Milliseconds left of `limits.totalMs`, never below 0. */
  remainingMs(): number;
  /** Fires when the caller cancels. Running out of time does not fire it: ask `remainingMs()`. */
  readonly signal: AbortSignal;
}

/** Starts the clock of a tool call. Call it once, first thing in the handler. */
export function startDeadline(tool: DeadlineTool, ctx: Context): Deadline {
  return createDeadline(ctx, TOOL_LIMITS[tool], ctx.signal);
}

/** Starts a clock with limits of its own, for work that outlives the call that began it. */
export function createDeadline(
  context: RequestContext,
  limits: DeadlineLimits,
  signal: AbortSignal,
): Deadline {
  const endsAt = performance.now() + limits.totalMs;
  return {
    context,
    fallbacks: new Map(),
    limits,
    remainingMs: () => Math.max(0, endsAt - performance.now()),
    signal,
  };
}

/** Multiple files of one source warrant a single notice naming the earliest read. */
export function noteFallback({ fallbacks }: Deadline, source: DwdSource, readAt: Date): void {
  const oldest = fallbacks.get(source);
  if (!oldest || readAt < oldest) fallbacks.set(source, readAt);
}
