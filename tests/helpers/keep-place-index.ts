/**
 * @fileoverview Share the packaged place lists across fresh tool instances in one test file.
 * @module tests/helpers/keep-place-index
 */

import { vi } from 'vitest';
import * as index from '@/services/places/place-index.js';
import * as regions from '@/services/places/regions.js';

/** Keep the real index and the state objects it references together when vi.resetModules clears live DWD caches. */
export async function keepPlaceIndex(): Promise<void> {
  await index.getPlaceIndex();
  vi.doMock('@/services/places/place-index.js', () => ({ ...index }));
  vi.doMock('@/services/places/regions.js', () => ({ ...regions }));
}
