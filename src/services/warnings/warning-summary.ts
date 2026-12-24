/**
 * @fileoverview How many official warnings are in force for a place, for tools that only point to them.
 * @module services/warnings/warning-summary
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import type { WarningCell } from '@/services/places/resolve-location.js';
import { levelOf } from './warning-codes.js';
import { mayLackWarnings, readNewestWarnings } from './warning-feed.js';
import { type PlaceWarning, warningsFor } from './warning-match.js';

export interface WarningSummary {
  readonly count: number;
  /** 1 to 4. Absent when none is in force, and when DWD gave none of them a level this server knows. */
  readonly highestLevel?: number;
  /** DWD may have issued another warning since the file was written. */
  readonly isOld: boolean;
  /** When DWD wrote the file this was read from. */
  readonly snapshotTime: Date;
}

/**
 * A count of 0 means that no warning is in force. That holds for land, coasts and lakes: DWD's files leave out the open
 * sea, so don't pass cells of the kind `sea`.
 * @throws McpError `warnings_out_of_date` when the newest file read is too old to say, and the upstream reasons
 */
export async function getWarningSummary(
  cells: readonly WarningCell[],
  deadline: Deadline,
): Promise<WarningSummary> {
  const snapshot = await readNewestWarnings('en', deadline);
  const now = new Date();
  const inForce = warningsFor(snapshot.warnings, cells, now);
  const highestLevel = highestLevelOf(inForce);
  return {
    count: inForce.length,
    isOld: mayLackWarnings(snapshot, now),
    snapshotTime: snapshot.writtenAt,
    ...(highestLevel !== undefined && { highestLevel }),
  };
}

/** `undefined` when no warning has a level this server knows. */
export function highestLevelOf(warnings: readonly PlaceWarning[]): number | undefined {
  const levels = warnings.flatMap(({ warning }) => levelOf(warning.severity) ?? []);
  return levels.length > 0 ? Math.max(...levels) : undefined;
}
