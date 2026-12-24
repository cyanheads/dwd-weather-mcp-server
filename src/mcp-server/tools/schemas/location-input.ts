/**
 * @fileoverview The inputs that say where: a place name, coordinates or a station id, and the rule that combines them.
 * @module mcp-server/tools/schemas/location-input
 */

import { z } from '@cyanheads/mcp-ts-core';
import { locationConflict } from '@/services/dwd/dwd-errors.js';
import type { LocationQuery } from '@/services/places/resolve-location.js';
import { optionalText } from './text-input.js';

/** Fields to spread into a tool's input. A tool that reads places differently replaces the description of `place`. */
export const locationInput = {
  place: optionalText.describe(
    'German town, village or city quarter as people write it, such as Freiburg im Breisgau, Köln-Porz or Warnemünde. When several places share the name, add the district or state after a comma: Neuenkirchen, Steinfurt. Leave out when sending coordinates.',
  ),
  latitude: z
    .number()
    .min(-90)
    .max(90)
    .optional()
    .describe('Latitude in decimal degrees (WGS 84), north positive. Needs longitude.'),
  longitude: z
    .number()
    .min(-180)
    .max(180)
    .optional()
    .describe('Longitude in decimal degrees (WGS 84), east positive. Needs latitude.'),
};

/** The `station_id` of tools that let the caller choose the station. It may accompany a place or coordinates. */
export const stationIdInput = optionalText.describe(
  'DWD station, by an id from dwd_find_stations or another result: cdc: and the number of a climate station (cdc:1443), or mosmix: and the id of a forecast point (mosmix:10803). Decides the station, also beside a place or coordinates.',
);

/**
 * Combines the three fields of {@link locationInput}.
 * @returns `undefined` when none was sent. A tool that needs a location then throws `locationMissing()` from
 * `dwd-errors.ts`, unless it has a station id or another input to go by.
 * @throws ValidationError `location_conflict` for a place beside coordinates and for one coordinate alone
 */
export function readLocation({
  latitude,
  longitude,
  place,
}: {
  latitude?: number | undefined;
  longitude?: number | undefined;
  place?: string | undefined;
}): LocationQuery | undefined {
  const hasCoordinate = latitude !== undefined || longitude !== undefined;
  if (place !== undefined) {
    if (hasCoordinate) throw locationConflict('place was sent together with coordinates.');
    return { by: 'place', place };
  }
  if (!hasCoordinate) return;
  if (latitude === undefined) throw locationConflict('longitude was sent without latitude.');
  if (longitude === undefined) throw locationConflict('latitude was sent without longitude.');
  return { by: 'point', point: { latitude, longitude } };
}
