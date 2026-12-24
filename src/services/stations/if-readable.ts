/**
 * @fileoverview For a part of an answer that may be missing when DWD cannot be read.
 * @module services/stations/if-readable
 */

import { isUpstreamFailure } from '@/services/dwd/dwd-errors.js';

/** What `load` gives, or `undefined` when DWD failed. A cancelled call and any other error are thrown. */
export async function ifReadable<T>(load: Promise<T>): Promise<T | undefined> {
  try {
    return await load;
  } catch (error) {
    if (isUpstreamFailure(error)) return;
    throw error;
  }
}
