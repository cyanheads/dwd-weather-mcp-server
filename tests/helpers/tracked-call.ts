/**
 * @fileoverview A clock that tests move by hand, and a promise watched while it moves.
 * @module tests/helpers/tracked-call
 */

import { afterEach, beforeEach, vi } from 'vitest';

/** What has become of a promise so far. */
export interface TrackedCall<T> {
  error?: unknown;
  /** Reading of `performance.now()` when the promise settled. The clock of {@link useFakeClock} starts at 0. */
  settledAtMs?: number;
  status: 'pending' | 'rejected' | 'resolved';
  value?: T;
}

/** Watches a promise without waiting for it. Its rejection counts as handled. */
export function track<T>(promise: Promise<T>): TrackedCall<T> {
  const call: TrackedCall<T> = { status: 'pending' };
  promise.then(
    (value) =>
      Object.assign(call, { settledAtMs: performance.now(), status: 'resolved' as const, value }),
    (error: unknown) =>
      Object.assign(call, { error, settledAtMs: performance.now(), status: 'rejected' as const }),
  );
  return call;
}

/** Stops the clock in every test of the file, at `now` for dates and at 0 for `performance.now()`. */
export function useFakeClock(now = '2026-12-24T09:00:00Z'): void {
  beforeEach(() => {
    // Only what the server reads: streams and promises keep running on their own.
    vi.useFakeTimers({
      now: new Date(now),
      toFake: ['Date', 'clearTimeout', 'performance', 'setTimeout'],
    });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}

/** Moves the clock and lets everything run that became due. With 0 it only lets started work go on. */
export const pass = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
