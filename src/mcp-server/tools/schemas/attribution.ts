/**
 * @fileoverview The credit lines DWD's licence asks for, and the output field that carries them.
 * @module mcp-server/tools/schemas/attribution
 */

import { z } from '@cyanheads/mcp-ts-core';

/**
 * Credit lines by what a result holds. A result that names a city quarter also carries the `COPYRIGHT` value of that
 * quarter's own warning cell, because quarter boundaries come from city sources and OpenStreetMap.
 */
export const ATTRIBUTION = {
  /** Measured, forecast and derived values: everything that is not DWD's own prose. */
  data: 'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.',
  /** Added whenever a place or a warning cell was used. */
  places: 'Places and warning areas: © GeoBasis-DE / BKG (data modified)',
  /** Warnings and outlooks, passed on as DWD wrote them. */
  texts: 'Source: Deutscher Wetterdienst (CC BY 4.0)',
} as const;

/** The `attribution` field of every data tool. */
export const attributionOutput = z
  .array(z.string().describe('One credit line.'))
  .describe('Credit lines for this result. Keep them when you pass the data on.');
