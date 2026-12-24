/**
 * @fileoverview Counts the bytes that are turned into text, and how many of them in one pass of the event loop. It shows
 * how work on a long file is cut up, without a look at the clock.
 * @module tests/helpers/watch-decoding
 */

import { setImmediate } from 'node:timers/promises';
import { vi } from 'vitest';

export interface DecodingWatch {
  /** The most bytes of one pass. */
  readonly mostInOneTurn: number;
  /** Resolves when so many bytes were decoded, and throws when that does not happen. */
  reaches(bytes: number): Promise<void>;
  stop(): void;
  readonly total: number;
}

export function watchDecoding(): DecodingWatch {
  const { decode } = TextDecoder.prototype;
  let inThisTurn = 0;
  let isRunning = true;
  let mostInOneTurn = 0;
  let total = 0;
  const spy = vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (
    this: TextDecoder,
    ...args
  ) {
    const bytes = args[0]?.byteLength ?? 0;
    total += bytes;
    inThisTurn += bytes;
    mostInOneTurn = Math.max(mostInOneTurn, inThisTurn);
    return decode.apply(this, args);
  });
  void (async () => {
    while (isRunning) {
      await setImmediate();
      inThisTurn = 0;
    }
  })();
  return {
    get mostInOneTurn() {
      return mostInOneTurn;
    },
    async reaches(bytes) {
      for (let turn = 0; total < bytes; turn++) {
        if (turn === 100_000) throw new Error(`Only ${total} bytes were decoded.`);
        await setImmediate();
      }
    },
    stop() {
      isRunning = false;
      spy.mockRestore();
    },
    get total() {
      return total;
    },
  };
}
