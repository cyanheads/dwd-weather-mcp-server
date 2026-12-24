/**
 * @fileoverview The clock of a tool call for tests that call a service directly.
 * @module tests/helpers/test-deadline
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { createDeadline, type Deadline, type DeadlineLimits } from '@/services/dwd/deadline.js';

export interface TestCall {
  /** Cancels the call, as a client does. */
  readonly cancel: () => void;
  readonly deadline: Deadline;
}

/** Starts a call. Without limits it has those of `dwd_get_weather`. */
export function startCall(
  limits: DeadlineLimits = { requestMs: 15_000, totalMs: 40_000 },
): TestCall {
  const controller = new AbortController();
  const { signal } = controller;
  return {
    cancel: () => controller.abort(),
    deadline: createDeadline(createMockContext({ signal }), limits, signal),
  };
}
