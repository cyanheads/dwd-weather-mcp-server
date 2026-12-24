/**
 * @fileoverview What DWD's map server says about a point, and a clock that leaves nothing kept from an earlier test.
 * @module tests/helpers/fake-map
 */

import { beforeEach, vi } from 'vitest';
import { csvAnswer, htmlPage } from './dwd-answers.js';
import type { Answer, FakeDwd } from './fake-dwd.js';
import { useFakeClock } from './tracked-call.js';

export const MAPS = 'maps.dwd.de/geoserver/dwd/ows';
export const BACKUP_MAPS = 'brz-maps.dwd.de/geoserver/dwd/ows';

/** The layers of warning cells, without the `dwd:Warngebiete_` in front. */
type CellLayer = 'Binnenseen' | 'Gemeinden' | 'Kueste';

/** The cells at a point by layer, each as `WARNCELLID,NAME`. A layer left out has none there. */
export type CellsAtPoint = Partial<Record<CellLayer, readonly string[]>>;

/** Answers for whichever layer is asked for, as real answers of 24 December 2026 are written. */
export const cellsAnswer =
  (cells: CellsAtPoint): Answer =>
  (request) => {
    const layer = new URL(request.url).searchParams.get('typeNames')?.replace(/^dwd:/, '') ?? '';
    const rows = cells[layer.replace(/^Warngebiete_/, '') as CellLayer] ?? [];
    return csvAnswer(
      'FID,WARNCELLID,NAME',
      ...rows.map((row) => `${layer}.${row.slice(0, row.indexOf(','))},${row}`),
    );
  };

/** A failure that nothing makes good: after a 504 neither server is asked again, so no time has to pass. */
export const mapFailure = (): Response => htmlPage(504);

/** The layer and point of each request to a map server, as `Gemeinden 47.995 7.85`. */
export const askedPoints = (dwd: FakeDwd): string[] =>
  dwd.sent
    .filter(({ url }) => url.pathname === '/geoserver/dwd/ows')
    .map(({ url: { searchParams } }) => {
      const layer = searchParams.get('typeNames')?.replace('dwd:Warngebiete_', '');
      const filter = searchParams.get('CQL_FILTER') ?? '';
      return `${layer} ${/^INTERSECTS\(SHAPE,POINT\((.+)\)\)$/.exec(filter)?.[1]}`;
    });

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Stops the clock as {@link useFakeClock} does, 31 days later for each test of the file. No copy of anything is kept
 * longer than 30 days.
 */
export function useColdCaches(): void {
  useFakeClock();
  let days = 0;
  beforeEach(() => {
    vi.setSystemTime(Date.now() + days * DAY_MS);
    days += 31;
  });
}
