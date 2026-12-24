/**
 * @fileoverview The credit lines of a result, and the output field that carries them.
 * @module mcp-server/tools/schemas/attribution
 */

import { z } from '@cyanheads/mcp-ts-core';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';

/**
 * The credit lines of a result of values, each once.
 * @param place what was resolved for the call, with the credits that came along
 * @param usesBoundaries whether the result shows anything taken from the places and warning areas
 */
export function dataAttribution({
  place,
  usesBoundaries = false,
}: {
  place?: { readonly attribution: readonly string[] } | undefined;
  usesBoundaries?: boolean;
}): string[] {
  return [
    ...new Set([
      ATTRIBUTION.data,
      ...(usesBoundaries ? [ATTRIBUTION.places] : []),
      ...(place?.attribution ?? []),
    ]),
  ];
}

/** The `attribution` field of every data tool. */
export const attributionOutput = z
  .array(z.string().describe('One credit line.'))
  .describe('Credit lines for this result. Keep them when you pass the data on.');
