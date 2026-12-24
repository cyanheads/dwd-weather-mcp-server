/**
 * @fileoverview How many points the cell map keeps. Apart from the other tests of `cell-map.ts` because filling it takes
 * a thousand requests, all to a server made up here.
 * @module tests/integration/cell-map.int.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { findCells } from '@/services/places/cell-map.js';
import type { GeoPoint } from '@/services/places/geo-point.js';
import { getPlaceIndex } from '@/services/places/place-index.js';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import { cellsAnswer, MAPS, useColdCaches } from '../helpers/fake-map.js';
import { startCall } from '../helpers/test-deadline.js';

useColdCaches();
const dwd = useFakeDwd();

/** The files of the index are read before the clock stops. */
beforeAll(async () => {
  await getPlaceIndex();
});

const askAt = (point: GeoPoint) => findCells('municipalities', point, startCall().deadline);

describe('the points that are kept', () => {
  it('are 1,000, and the next one takes the place of the one used least recently', async () => {
    const points = Array.from({ length: 1001 }, (_, step) => ({
      latitude: 50 + step / 1000,
      longitude: 9,
    }));
    dwd.answer(MAPS, ...points.map(() => cellsAnswer({})));
    const [first, second, ...others] = points as [GeoPoint, GeoPoint, ...GeoPoint[]];
    await askAt(first);
    await askAt(second);
    for (const point of others.slice(0, -1)) await askAt(point);
    // All 1,000 are there. The first is used again, which leaves the second as the oldest.
    await askAt(first);
    expect(dwd.sent).toHaveLength(1000);

    await askAt(others.at(-1) as GeoPoint);
    await askAt(first);
    expect(dwd.sent).toHaveLength(1001);
    dwd.answer(MAPS, cellsAnswer({}));
    await askAt(second);
    expect(dwd.sent).toHaveLength(1002);
  });
});
