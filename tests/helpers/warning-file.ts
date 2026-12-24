/**
 * @fileoverview DWD's newest warning file for tests that only need some warning to be in force. `cap-file.ts` has the
 * form in which every element of a warning can be chosen.
 * @module tests/helpers/warning-file
 */

import { capAddress, capAnswer } from './cap-file.js';

/** The newest file in English. */
export const WARNINGS = capAddress();

export interface WarningInput {
  /** Numbers of the warning cells. */
  readonly cells: readonly string[];
  /** With offset. */
  readonly expires: string;
  readonly severity: 'Extreme' | 'Minor' | 'Moderate' | 'Severe';
}

/** The file DWD wrote at `writtenAt`, with these warnings. */
export const warningsAnswer = (writtenAt: string, warnings: readonly WarningInput[]): Response =>
  capAnswer(
    warnings.map(({ cells, ...warning }, index) => ({
      ...warning,
      areas: cells.map((cell) => ({ cells: [cell], name: `Area ${cell}` })),
      id: `2.49.0.0.276.0.DWD.PVW.${index}`,
    })),
    { writtenAt },
  );
