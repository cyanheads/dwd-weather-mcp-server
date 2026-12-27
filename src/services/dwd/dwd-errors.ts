/**
 * @fileoverview One constructor for each failure the service layer reports. Each sets `data.reason`
 * and the recovery text of that reason, which a tool repeats in its own `errors` rows.
 * @module services/dwd/dwd-errors
 */

import {
  type ErrorData,
  type ErrorFactoryOptions,
  JsonRpcErrorCode,
  McpError,
} from '@cyanheads/mcp-ts-core/errors';

const REASONS = {
  element_not_in_interval: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Choose an interval or period that DWD has for this element. dwd_get_observations serves all of them, and dwd_list_reference with topic elements lists them.',
  },
  invalid_date: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Correct the date as the message says. Dates are YYYY-MM-DD, YYYY-MM or YYYY; a time such as 2026-07-01T17:00 is German time, and 2026-07-01T15:00Z is UTC.',
  },
  limit_too_large: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Repeat the call with a value at or below the maximum named in the message.',
  },
  location_conflict: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Repeat the call with either place alone or latitude and longitude together.',
  },
  location_missing: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Repeat the call with place (a German town or city quarter) or with both latitude and longitude.',
  },
  no_station_nearby: {
    code: JsonRpcErrorCode.NotFound,
    hint: 'Call dwd_find_stations with the element and a larger radius_km to see which stations measure it.',
  },
  outside_germany: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'No German municipality lies at these coordinates. Send a point on land in Germany or name a town. For a forecast at the same coordinates call dwd_get_weather, which uses DWD forecast points worldwide.',
  },
  outside_warning_area: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'DWD has no warning area at these coordinates. Name a coast or lake instead, such as Nordfriesische Küste; dwd_list_reference with topic regions lists them. For the open sea call dwd_get_outlook with scope sea_warnings.',
  },
  place_ambiguous: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
  },
  place_has_no_state: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'For all of Germany repeat the call with scope germany_short_range or germany_medium_range, for the sea or a coast with scope sea, coast or sea_warnings, each without a place.',
  },
  place_not_found: {
    code: JsonRpcErrorCode.NotFound,
    hint: 'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
  },
  place_too_broad: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
  },
  server_busy: {
    code: JsonRpcErrorCode.RateLimited,
    hint: 'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
    retryable: true,
  },
  state_not_found: {
    code: JsonRpcErrorCode.NotFound,
    hint: 'Use a state name or code from dwd_list_reference with topic regions.',
  },
  station_id_ambiguous: {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Repeat the call with cdc: in front for the climate station or mosmix: for the forecast point.',
  },
  station_not_found: {
    code: JsonRpcErrorCode.NotFound,
    hint: 'Find the station with dwd_find_stations and pass its id exactly as returned, for example cdc:1443.',
  },
  upstream_changed: {
    code: JsonRpcErrorCode.SerializationError,
    hint: "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    retryable: false,
  },
  upstream_timeout: {
    code: JsonRpcErrorCode.Timeout,
    hint: 'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
    retryable: true,
  },
  upstream_unavailable: {
    code: JsonRpcErrorCode.ServiceUnavailable,
    hint: "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
    retryable: true,
  },
  warnings_out_of_date: {
    code: JsonRpcErrorCode.ServiceUnavailable,
    hint: 'Whether a warning is in force cannot be said right now. Repeat the call in a few minutes, or read https://www.dwd.de/warnungen directly.',
    retryable: true,
  },
} as const satisfies Record<string, { code: JsonRpcErrorCode; hint: string; retryable?: boolean }>;

export type DwdErrorReason = keyof typeof REASONS;

/** A place offered back to the caller. `name`, sent unchanged, finds exactly this place. */
export interface PlaceCandidate {
  readonly latitude?: number;
  readonly longitude?: number;
  readonly name: string;
}

function build(
  reason: DwdErrorReason,
  message: string,
  data?: ErrorData,
  options?: ErrorFactoryOptions,
  /** In place of the shared recovery text, for tools with more inputs to correct. */
  ownHint?: string,
): McpError {
  const { code, hint: sharedHint, ...rest } = REASONS[reason];
  const recovery = { hint: ownHint ?? sharedHint };
  return new McpError(code, message, { ...data, ...rest, reason, recovery }, options);
}

/** Whether `error` was thrown for `reason`. */
export function hasReason<R extends DwdErrorReason>(
  error: unknown,
  reason: R,
): error is McpError & { data: { reason: R } } {
  return error instanceof McpError && error.data?.reason === reason;
}

/** Whether DWD, or the way to it, failed. An older or partial answer may stand in for such a failure. */
export function isUpstreamFailure(error: unknown): error is McpError {
  return (
    hasReason(error, 'server_busy') ||
    hasReason(error, 'upstream_changed') ||
    hasReason(error, 'upstream_timeout') ||
    hasReason(error, 'upstream_unavailable')
  );
}

/** Whether the caller gave up. Such an error is rethrown, never turned into a partial answer. */
export function isCancelled(
  error: unknown,
): error is McpError & { code: JsonRpcErrorCode.RequestCancelled } {
  return error instanceof McpError && error.code === JsonRpcErrorCode.RequestCancelled;
}

export const locationMissing = (): McpError =>
  build('location_missing', 'No place or coordinates were given.');

/** {@link locationMissing} for the tools that also take a `station_id`. */
export const locationOrStationMissing = (): McpError =>
  build(
    'location_missing',
    'No place, coordinates or station were given.',
    undefined,
    undefined,
    'Repeat the call with place (a German town or city quarter), with both latitude and longitude, or with station_id.',
  );

/** `message` says what clashes: place with coordinates, or one coordinate without the other. */
export const locationConflict = (message: string): McpError => build('location_conflict', message);

/** For inputs that name different states. `message` says which ones. */
export const stateConflict = (message: string): McpError =>
  build(
    'location_conflict',
    message,
    undefined,
    undefined,
    'Repeat the call with either place alone or latitude and longitude together, and with the same state wherever state, place or query names one.',
  );

export const invalidDate = (message: string): McpError => build('invalid_date', message);

export const limitTooLarge = (
  name: 'days' | 'limit',
  requested: number,
  maximum: number,
): McpError =>
  build('limit_too_large', `${name} ${requested} is above this tool's maximum of ${maximum}.`, {
    maximum,
    requested,
  });

export const elementNotInInterval = (message: string, data?: ErrorData, hint?: string): McpError =>
  build('element_not_in_interval', message, data, undefined, hint);

/** Lists the candidates in the message as well as in `data.candidates`. */
export const placeAmbiguous = (place: string, candidates: readonly PlaceCandidate[]): McpError =>
  build(
    'place_ambiguous',
    `Several places are called "${place}": ${listNames(candidates)}.`,
    { candidates },
    { literals: candidates.map(({ name }) => name) },
  );

/** For Germany as a whole and for water, where one state is needed. */
export const placeHasNoState = (message: string): McpError => build('place_has_no_state', message);

/** `message` says whether the name itself or its qualifier was not found. */
export const placeNotFound = (message: string, data?: ErrorData): McpError =>
  build('place_not_found', message, data);

/** Lists towns of the area in the message as well as in `data.candidates`. */
export const placeTooBroad = (place: string, candidates: readonly PlaceCandidate[]): McpError =>
  build(
    'place_too_broad',
    `"${place}" is an area with many towns, and this needs one point. Towns in it: ${listNames(candidates)}.`,
    { candidates },
    { literals: candidates.map(({ name }) => name) },
  );

export const outsideGermany = (latitude: number, longitude: number): McpError =>
  build('outside_germany', `No German municipality lies at ${latitude}, ${longitude}.`, {
    latitude,
    longitude,
  });

/** For coordinates in no municipality, coast or lake cell. */
export const outsideWarningArea = (latitude: number, longitude: number): McpError =>
  build('outside_warning_area', `No DWD warning area lies at ${latitude}, ${longitude}.`, {
    latitude,
    longitude,
  });

export const stationNotFound = (
  stationId: string,
  message = `DWD has no station "${stationId}".`,
): McpError => build('station_not_found', message, { station_id: stationId });

export const stationIdAmbiguous = (stationId: string): McpError =>
  build(
    'station_id_ambiguous',
    `"${stationId}" is both a climate station and a forecast point, at different sites.`,
    { station_id: stationId },
  );

export const stateNotFound = (state: string): McpError =>
  build('state_not_found', `"${state}" is not a German state.`, { state });

export const noStationNearby = (message: string, data?: ErrorData): McpError =>
  build('no_station_nearby', message, data);

export const upstreamUnavailable = (
  message: string,
  data?: ErrorData,
  options?: ErrorFactoryOptions,
): McpError => build('upstream_unavailable', message, data, options);

export const upstreamTimeout = (
  message: string,
  data?: ErrorData,
  options?: ErrorFactoryOptions,
): McpError => build('upstream_timeout', message, data, options);

/**
 * For an answer that arrived but does not read as it should. Any `parse` function may throw it. `message` may quote
 * what DWD wrote: it becomes one line of at most 300 characters.
 */
export const upstreamChanged = (
  message: string,
  data?: ErrorData,
  options?: ErrorFactoryOptions,
): McpError => build('upstream_changed', toShortLine(message), data, options);

export const serverBusy = (retryAfterSeconds: number, options?: ErrorFactoryOptions): McpError =>
  build(
    'server_busy',
    `Too many calls are waiting for DWD. Try again in ${retryAfterSeconds} s.`,
    { retryAfter: retryAfterSeconds },
    options,
  );

/** `message` names the time of the newest warning file that could be read. */
export const warningsOutOfDate = (message: string): McpError =>
  build('warnings_out_of_date', message);

const LONGEST_LINE = 300;

function toShortLine(text: string): string {
  const line = text.replace(/\s+/g, ' ');
  return line.length <= LONGEST_LINE ? line : `${line.slice(0, LONGEST_LINE - 1).toWellFormed()}…`;
}

function listNames(candidates: readonly PlaceCandidate[]): string {
  return candidates.map(({ name }) => name).join('; ');
}
