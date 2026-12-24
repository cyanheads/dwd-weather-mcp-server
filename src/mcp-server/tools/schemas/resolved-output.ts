/**
 * @fileoverview The `resolved` block: what the location a caller sent was taken to mean.
 * @module mcp-server/tools/schemas/resolved-output
 */

import { z } from '@cyanheads/mcp-ts-core';
import { PLACE_KINDS, PLACE_MATCHES } from '@/services/places/resolved-place.js';

/** Filled with a `ResolvedPlace` from `services/places`. */
export const resolvedOutput = z
  .object({
    input: z
      .string()
      .describe('The place, coordinates or station id as sent, without spaces around it.'),
    name: z.string().describe('Name of the place used.'),
    kind: z
      .enum(PLACE_KINDS)
      .describe(
        'What the place is. station is a mountain, village or quarter that DWD knows only by its station there; point stands for bare coordinates.',
      ),
    district: z.string().optional().describe('District (Landkreis) or independent city.'),
    state: z.string().optional().describe('Federal state, in German.'),
    latitude: z.number().optional().describe('Latitude of the point used, decimal degrees.'),
    longitude: z.number().optional().describe('Longitude of the point used, decimal degrees.'),
    matched_by: z
      .enum(PLACE_MATCHES)
      .describe(
        'What the input matched: a full or short name, an alias, coordinates or a station.',
      ),
    merged_into: z
      .string()
      .optional()
      .describe('The municipality that took in the one named, which no longer exists.'),
    also_matches: z
      .array(z.string().describe('Name that finds this other place.'))
      .describe('Other places the input could have meant, empty when none.'),
  })
  .describe('What the location was taken to mean. Check it before using the values.');
