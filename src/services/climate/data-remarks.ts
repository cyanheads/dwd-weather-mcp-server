/**
 * @fileoverview DWD's remarks on its own data, such as the rain gauges that gave wrong values in 2021. They come in German
 * inside the definition of a day and often concern a part of it only, so a result points to those that matter to it.
 * @module services/climate/data-remarks
 */

import type { DayDefinition } from './day-definitions.js';

/** What stands before a remark in `DayDefinition.text`. */
export const REMARK_HEADING = 'Considerations:';

const REMARK = new RegExp(`^${REMARK_HEADING} (.+)$`, 'm');
const ADDRESS = /https?:\/\/\S+/g;
/** `1.3.2021 - 30.9.2021`, also with a clock time after the first date. */
const DATES =
  /(\d{1,2})\.(\d{1,2})\.(\d{4})(?: \d{1,2}:\d{2} Uhr)?\s*-\s*(\d{1,2})\.(\d{1,2})\.(\d{4})/g;
const WINTER = /Winter (\d{4})\/(\d{4})/g;
const YEAR = /\b(?:1[789]|20)\d\d\b/;

const isoDate = (day = '', month = '', year = ''): string =>
  `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;

/**
 * Whether a definition has a remark that may concern a period. Only one that names nothing but ranges of dates, none of
 * them in the period, is passed over. Dates are `YYYY-MM-DD`.
 */
export function hasRemarkOn(
  { text }: Pick<DayDefinition, 'text'>,
  { first, last }: { first: string; last: string },
): boolean {
  const remark = REMARK.exec(text)?.[1]?.replaceAll(ADDRESS, '');
  if (remark === undefined) return false;
  const ranges = [
    ...Array.from(remark.matchAll(DATES), ([, d1, m1, y1, d2, m2, y2]) => ({
      from: isoDate(d1, m1, y1),
      to: isoDate(d2, m2, y2),
    })),
    ...Array.from(remark.matchAll(WINTER), ([, y1, y2]) => ({
      from: `${y1}-10-01`,
      to: `${y2}-04-30`,
    })),
  ];
  const rest = remark.replaceAll(DATES, '').replaceAll(WINTER, '');
  if (ranges.length === 0 || YEAR.test(rest)) return true;
  return ranges.some(({ from, to }) => from <= last && to >= first);
}
