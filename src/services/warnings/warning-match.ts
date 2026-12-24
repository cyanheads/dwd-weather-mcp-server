/**
 * @fileoverview Which warnings are in force at a moment, which of them cover a place, and how they are filtered,
 * ordered and counted. Places are matched by the numbers of their warning cells, never by outline.
 * @module services/warnings/warning-match
 */

import type { WarningCell } from '@/services/places/resolve-location.js';
import type { CapArea, CapWarning } from './cap-parser.js';
import {
  type Hazard,
  hazardsOf,
  isHazardUnclear,
  isTestEvent,
  levelOf,
  type WarningLevel,
} from './warning-codes.js';

export interface PlaceWarning {
  /** The cells inside the place that the warning covers; for Germany, all it covers. One or more. */
  readonly areas: readonly CapArea[];
  /** Whether the warning covers every cell of the place. Absent for Germany. */
  readonly coversWholePlace?: boolean;
  readonly warning: CapWarning;
}

/**
 * The warnings in force for a place at a moment.
 * @param cells the cells of the place, or `undefined` for Germany as a whole
 */
export function warningsFor(
  warnings: readonly CapWarning[],
  cells: readonly WarningCell[] | undefined,
  at: Date,
): PlaceWarning[] {
  const inForce = warnings.filter((warning) => isInForce(warning, at));
  if (!cells) return inForce.map((warning) => ({ areas: [...warning.areas.values()], warning }));

  const cellIds = new Set(cells.map(({ id }) => id));
  return inForce.flatMap((warning) => {
    const areas = [...cellIds].flatMap((id) => warning.areas.get(id) ?? []);
    if (areas.length === 0) return [];
    return [{ areas, coversWholePlace: areas.length === cellIds.size, warning }];
  });
}

/** The `status` values with which CAP 1.2 marks a message that nobody is to act on. */
const NOT_ACTUAL: ReadonlySet<string> = new Set(['Draft', 'Exercise', 'System', 'Test']);

/**
 * Whether a warning counts. Only what is known to be a test, a withdrawal or over is left out: a value the CAP standard
 * does not have leaves the warning in.
 */
function isInForce(warning: CapWarning, at: Date): boolean {
  const { expires, messageType, responseType, status } = warning;
  if (NOT_ACTUAL.has(status) || isTestEvent(warning)) return false;
  if (messageType === 'Cancel' || responseType === 'AllClear') return false;
  // Warnings for coast, sea and lakes have no end: they hold until DWD's file no longer has them.
  return expires === undefined || Date.parse(expires) > at.getTime();
}

/** Whether a warning passes the caller's filters. One whose level or hazard is not known passes. */
export function passesFilters(
  { warning }: PlaceWarning,
  { hazard, minLevel }: { hazard?: Hazard | undefined; minLevel: number },
): boolean {
  const level = levelOf(warning.severity);
  if (level !== undefined && level < minLevel) return false;
  return hazard === undefined || hazardsOf(warning).includes(hazard) || isHazardUnclear(warning);
}

/** Above every known level, so that a warning whose level is not known is not overlooked. */
const UNKNOWN_LEVEL = 5;

/** Highest level first, then the one that begins first. */
export function byImportance({ warning: one }: PlaceWarning, { warning: other }: PlaceWarning) {
  return (
    (levelOf(other.severity) ?? UNKNOWN_LEVEL) - (levelOf(one.severity) ?? UNKNOWN_LEVEL) ||
    Date.parse(one.onset) - Date.parse(other.onset) ||
    (one.id < other.id ? -1 : 1)
  );
}

export interface HazardCount {
  readonly count: number;
  /** Absent for warnings of which DWD does not say what they are about. */
  readonly hazard?: string;
  /** Absent for warnings without a level this server knows. */
  readonly level?: WarningLevel;
}

/** How many warnings there are of each hazard and level, in the order of `warnings`. One with two hazards counts twice. */
export function countHazards(warnings: readonly PlaceWarning[]): HazardCount[] {
  const counts = new Map<string, HazardCount>();
  for (const { warning } of warnings) {
    const level = levelOf(warning.severity);
    const hazards = hazardsOf(warning);
    for (const hazard of hazards.length > 0 ? hazards : [undefined]) {
      const key = JSON.stringify([hazard, level]);
      counts.set(key, {
        count: (counts.get(key)?.count ?? 0) + 1,
        ...(hazard !== undefined && { hazard }),
        ...(level !== undefined && { level }),
      });
    }
  }
  return [...counts.values()];
}

export interface HeightRange {
  /** Absent when the warning has no upper limit in some area. */
  readonly maxM?: number;
  /** Absent when the warning reaches down to sea level in some area. */
  readonly minM?: number;
  /** The areas have different limits, and this is the widest range. */
  readonly varies: boolean;
}

export function heightRangeOf(areas: readonly CapArea[]): HeightRange {
  const lowest = areas.map(({ altitudeMinM }) => altitudeMinM ?? Number.NEGATIVE_INFINITY);
  const highest = areas.map(({ altitudeMaxM }) => altitudeMaxM ?? Number.POSITIVE_INFINITY);
  const minM = Math.min(...lowest);
  const maxM = Math.max(...highest);
  return {
    varies: new Set(lowest).size > 1 || new Set(highest).size > 1,
    ...(Number.isFinite(minM) && { minM }),
    ...(Number.isFinite(maxM) && { maxM }),
  };
}
