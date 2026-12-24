/**
 * @fileoverview Turns for long work. Such work is cut into steps of a few milliseconds, and each step waits for a pass of
 * the event loop of its own, whoever else has long work to do. Other calls go on in between.
 * @module services/dwd/turns
 */

import { setImmediate } from 'node:timers/promises';
import type { Deadline } from './deadline.js';
import { upstreamTimeout } from './dwd-errors.js';

/** The newest turn that was asked for. */
let last: Promise<void> = Promise.resolve();

/**
 * Waits for the next turn. What follows runs in it, up to the next `await`.
 * @param deadline left out for the last steps of an answer, which are taken even when the time is up
 * @throws the reason of the signal when the call was cancelled, and `upstream_timeout` when its time has run out
 */
export async function nextTurn(deadline?: Deadline): Promise<void> {
  last = last.then(() => setImmediate());
  await last;
  deadline?.signal.throwIfAborted();
  if (deadline?.remainingMs() === 0) {
    throw upstreamTimeout('The time ran out while values from DWD were being read.');
  }
}
