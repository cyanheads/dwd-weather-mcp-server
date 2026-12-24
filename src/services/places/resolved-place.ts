/**
 * @fileoverview What an input was taken to mean, in the shape every tool returns as `resolved`.
 * @module services/places/resolved-place
 */

export const PLACE_KINDS = [
  'municipality',
  'quarter',
  'district',
  'state',
  'lake',
  'coast',
  'sea',
  'station',
  'point',
  'germany',
] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** How the input led to the place. `spelling` is a name with its umlauts written as bare vowels. */
export const PLACE_MATCHES = [
  'name',
  'short_name',
  'alias',
  'spelling',
  'station_name',
  'coordinates',
  'station_id',
] as const;
export type PlaceMatch = (typeof PLACE_MATCHES)[number];

/** Field names are those of the output, so the object goes into a result unchanged. */
export interface ResolvedPlace {
  /** Names of other places the input could have meant. Empty when there are none. */
  also_matches: string[];
  /** Absent for sea areas and points abroad, like `state`. */
  district?: string;
  /** As sent. */
  input: string;
  kind: PlaceKind;
  latitude?: number;
  longitude?: number;
  matched_by: PlaceMatch;
  /** The municipality that took in the one named. */
  merged_into?: string;
  name: string;
  state?: string;
}
