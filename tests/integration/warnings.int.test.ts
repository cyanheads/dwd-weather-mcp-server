/**
 * @fileoverview The work of reading large warnings: it grows in step with the text and with the number of areas. The
 * documents come from outside, and a storm over all of Germany makes them largest when they are needed most.
 * @module tests/integration/warnings.int.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { getPlaceIndex, type PlaceIndex } from '@/services/places/place-index.js';
import { parseWarning } from '@/services/warnings/cap-parser.js';
import { nameAreas } from '@/services/warnings/warning-areas.js';
import { warningsFor } from '@/services/warnings/warning-match.js';
import { capDocument } from '../helpers/cap-file.js';
import { cpuGrowth, IN_STEP } from '../helpers/cpu-growth.js';

const encoder = new TextEncoder();
const read = (xml: string) => parseWarning(encoder.encode(xml), 'en');

describe('the work of the reader grows in step', () => {
  it.each([
    ['document 1', (size: number) => capDocument({ description: 'Gusts. '.repeat(size) })],
    ['document 2', (size: number) => capDocument({ description: '<&>'.repeat(size) })],
    [
      'document 3',
      (size: number) =>
        capDocument({ description: 'TEXT' }).replace('TEXT', '<![CDATA[a]]>'.repeat(size)),
    ],
    [
      'document 4',
      (size: number) =>
        capDocument({ description: 'TEXT' }).replace('TEXT', `<![CDATA[${']'.repeat(size)}]]>`),
    ],
    [
      'document 5',
      (size: number) =>
        capDocument({ areas: [{ cells: Array.from({ length: size }, (_, at) => `8${at}`) }] }),
    ],
    [
      'document 6',
      (size: number) =>
        capDocument().replace(
          '<area>',
          `<area><areaDesc>x</areaDesc><polygon>${'47.99,7.85 '.repeat(size)}</polygon></area><area>`,
        ),
    ],
  ])('with %s', (_what, build) => {
    expect(cpuGrowth(read, build)).toBeLessThan(IN_STEP);
  });
});

describe('a warning for all of Germany', () => {
  let index: PlaceIndex;
  beforeAll(async () => {
    index = await getPlaceIndex();
  });

  it('is read, matched and named with every one of its areas', async () => {
    const land = [...index.cells.values()].filter(({ id }) => /^[78]/.test(id));
    // Counted in DWD's list.
    expect(land).toHaveLength(11_214);
    const warning = read(
      capDocument({ areas: land.map(({ id }) => ({ altitude: '1968.50394', cells: [id] })) }),
    );
    const [found] = warningsFor([warning], land, new Date('2026-12-24T09:00:00Z'));
    expect(found).toMatchObject({ coversWholePlace: true });
    expect(found?.areas).toHaveLength(11_214);
    const { names } = await nameAreas(found?.areas ?? []);
    // The five largest cities, each once.
    expect(names.slice(0, 5)).toEqual([
      'Berlin',
      'Hamburg',
      'München',
      'Köln',
      'Frankfurt am Main',
    ]);
    expect(names.filter((name) => name.includes('areas)'))).toEqual([]);
  });
});
