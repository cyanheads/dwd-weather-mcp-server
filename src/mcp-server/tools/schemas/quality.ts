/**
 * @fileoverview The `quality` input, and how a result gives DWD's rating of a measured value.
 * @module mcp-server/tools/schemas/quality
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { isDoubtful, qualityFlagText, qualityLevelText } from '@/services/climate/quality.js';
import type { qualityOutput } from './climate-output.js';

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
    ...(flag !== undefined && { flag, flag_text: qualityFlagText(flag) }),
    ...(level !== undefined && { level, level_text: qualityLevelText(level) }),
  };
}
