/**
 * @fileoverview The `quality` input, and how a result gives DWD's rating of a measured value.
 * @module mcp-server/tools/schemas/quality
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { isDoubtful, qualityFlagText, qualityLevelText } from '@/services/climate/quality.js';
import type { qualityLegendOutput, qualityOutput } from './climate-output.js';

export const QUALITY_CHOICES = ['doubtful', 'all'] as const;

/**
 * The rating of one value, or `undefined` where the result gives none: for a value without one, and with `doubtful` for
 * a value DWD did not object to.
 */
export function shownQuality(
  { flag, level }: { flag?: number | undefined; level?: number | undefined },
  shown: (typeof QUALITY_CHOICES)[number],
): z.infer<typeof qualityOutput> | undefined {
  if (shown === 'doubtful' ? !isDoubtful(flag) : (flag ?? level) === undefined) return;
  return {
    ...(flag !== undefined && { flag }),
    ...(level !== undefined && { level }),
  };
}

/** Explain only the ratings shown on this page, once per code and kind in order of appearance. */
export function qualityLegend(
  ratings: Iterable<z.infer<typeof qualityOutput>>,
): z.infer<typeof qualityLegendOutput> {
  const flags = new Set<number>();
  const levels = new Set<number>();
  for (const { flag, level } of ratings) {
    if (flag !== undefined) flags.add(flag);
    if (level !== undefined) levels.add(level);
  }
  if (flags.size === 0 && levels.size === 0) return;
  return {
    flags: Array.from(flags, (code) => ({ code, text: qualityFlagText(code) })),
    levels: Array.from(levels, (code) => ({ code, text: qualityLevelText(code) })),
  };
}
