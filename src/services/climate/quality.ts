/**
 * @fileoverview DWD's quality codes for station values: the flag (`QUALITAET_BYTE`) and the control level
 * (`QUALITAET_NIVEAU`). The texts are DWD's own, from the data set descriptions of its climate layers.
 * @module services/climate/quality
 */

/** A code with the text returned beside it. */
export interface QualityCode {
  code: number;
  text: string;
}

export const QUALITY_FLAGS: readonly (QualityCode & {
  /** Doubtful values are never ranked and are listed apart. */
  doubtful: boolean;
})[] = [
  { code: 0, text: 'not flagged', doubtful: false },
  {
    code: 1,
    text: 'no objections; whether the value was checked can only be told from the level',
    doubtful: false,
  },
  { code: 2, text: 'corrected', doubtful: false },
  { code: 3, text: 'confirmed, objection rejected', doubtful: false },
  { code: 4, text: 'added or calculated', doubtful: false },
  { code: 5, text: 'objected to', doubtful: true },
  { code: 6, text: 'only formally checked', doubtful: false },
  { code: 7, text: 'formally objected to', doubtful: true },
];

/** Values up to 1980 reach level 5 at best, later ones level 10. */
export const QUALITY_LEVELS: readonly QualityCode[] = [
  { code: 1, text: 'formal check only' },
  { code: 2, text: 'checked with individually defined criteria' },
  { code: 3, text: 'automatic check and correction' },
  { code: 5, text: 'historic, subjective procedures' },
  { code: 7, text: 'second check done, before correction' },
  { code: 8, text: 'checked outside the routine procedure' },
  { code: 9, text: 'not all parameters corrected' },
  { code: 10, text: 'check finished, all corrections finished' },
];

/** The text of any other code. Daily gusts also carry flag 9, and 10-minute values flags such as 11, 111 and 211. */
export const UNEXPLAINED_CODE = 'not explained by DWD';

/** Goes with every result of 10-minute values. */
export const TEN_MINUTE_FLAGS_NOTICE =
  'DWD does not explain some quality flags of 10-minute values, so doubtful ones may not be picked out.';

const flagsByCode = new Map(QUALITY_FLAGS.map((flag) => [flag.code, flag]));
const levelsByCode = new Map(QUALITY_LEVELS.map((level) => [level.code, level]));

/**
 * Reads a flag or level column.
 * @returns `undefined` when DWD gave none, which it writes as an empty field or `-999`; `NaN` for text that is no number
 */
export function parseQualityCode(text: string): number | undefined {
  const code = text.trim();
  return code === '' || code === '-999' ? undefined : Number(code);
}

export function qualityFlagText(flag: number): string {
  return flagsByCode.get(flag)?.text ?? UNEXPLAINED_CODE;
}

export function qualityLevelText(level: number): string {
  return levelsByCode.get(level)?.text ?? UNEXPLAINED_CODE;
}

/** The flags of values DWD objected to. */
export const DOUBTFUL_FLAGS = QUALITY_FLAGS.filter(({ doubtful }) => doubtful).map(
  ({ code }) => code,
);

/** True for a value DWD objected to. A value without a flag or with an unexplained one is not called doubtful. */
export function isDoubtful(flag: number | undefined): boolean {
  return flag !== undefined && flagsByCode.get(flag)?.doubtful === true;
}

/** {@link isDoubtful} for a whole row, which then is known to have a flag. */
export const isObjectedTo = <T extends { readonly flag?: number }>(
  row: T,
): row is T & { readonly flag: number } => isDoubtful(row.flag);
