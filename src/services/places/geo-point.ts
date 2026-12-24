/**
 * @fileoverview A position on the globe, the two ways DWD writes one, and the distance between two.
 * @module services/places/geo-point
 */

/** Decimal degrees, WGS 84. */
export interface GeoPoint {
  latitude: number;
  longitude: number;
}

const EARTH_RADIUS_KM = 6371.0088;

const DECIMAL = /^[+-]?\d{1,3}(?:\.\d+)?$/;
const DEGREES_MINUTES = /^([+-]?)(\d{1,3})\.(\d{2})$/;

function parseDecimal(text: string): number {
  return DECIMAL.test(text) ? Number(text) : Number.NaN;
}

/**
 * The sign is read from the text, because `-0.30` has no negative number of degrees. DWD rounds to whole minutes without
 * carrying over, so 60 occurs and means the next degree.
 */
function parseDegreesMinutes(text: string): number {
  const match = DEGREES_MINUTES.exec(text);
  if (!match) return Number.NaN;
  const [, sign, degrees, minutes] = match;
  if (Number(minutes) > 60) return Number.NaN;
  const value = Number(degrees) + Number(minutes) / 60;
  return sign === '-' ? -value : value;
}

/** `NaN` fails both comparisons. */
function toPoint(latitude: number, longitude: number): GeoPoint | undefined {
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    ? { latitude, longitude }
    : undefined;
}

/**
 * Reads decimal degrees (`53.541`), as in DWD's station lists, map layers and forecast files.
 * @returns `undefined` when either text is empty, in another form or out of range
 */
export function parseDecimalPoint(latitude: string, longitude: string): GeoPoint | undefined {
  return toPoint(parseDecimal(latitude.trim()), parseDecimal(longitude.trim()));
}

/**
 * Reads degrees and minutes with a point between them, as in the MOSMIX catalogue: `53.41` is 53° 41′, or 53.683°.
 * @returns `undefined` when either text is empty, in another form or out of range
 */
export function parseDegreesMinutesPoint(
  latitude: string,
  longitude: string,
): GeoPoint | undefined {
  return toPoint(parseDegreesMinutes(latitude.trim()), parseDegreesMinutes(longitude.trim()));
}

/** Great-circle distance in kilometres, not rounded. */
export function distanceKm(from: GeoPoint, to: GeoPoint): number {
  const radians = Math.PI / 180;
  const latitudeStep = Math.sin(((to.latitude - from.latitude) * radians) / 2);
  const longitudeStep = Math.sin(((to.longitude - from.longitude) * radians) / 2);
  const chord =
    latitudeStep ** 2 +
    Math.cos(from.latitude * radians) * Math.cos(to.latitude * radians) * longitudeStep ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(chord)));
}
