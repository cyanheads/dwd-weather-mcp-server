/**
 * @fileoverview The failures of the service layer. Codes, retry marks and recovery texts are copied by hand from the
 * tables in `docs/design.md`: § Errors every tool may declare, and the sections of the tools with rows of their own.
 * @module tests/services/dwd/dwd-errors.test
 */

import { JsonRpcErrorCode, McpError, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import * as errors from '@/services/dwd/dwd-errors.js';

const { NotFound, RateLimited, SerializationError, ServiceUnavailable, Timeout, ValidationError } =
  JsonRpcErrorCode;

const HALLE = [
  { latitude: 51.48, longitude: 11.97, name: 'Halle (Saale)' },
  { name: 'Halle (Westf.)' },
];

interface Row {
  readonly code: JsonRpcErrorCode;
  readonly data?: Record<string, unknown>;
  readonly error: McpError;
  readonly hint: string;
  readonly message: string;
  readonly reason: errors.DwdErrorReason;
  readonly retryable?: boolean;
}

const ROWS: readonly Row[] = [
  {
    code: ValidationError,
    error: errors.locationMissing(),
    hint: 'Repeat the call with place (a German town or city quarter) or with both latitude and longitude.',
    message: 'No place or coordinates were given.',
    reason: 'location_missing',
  },
  {
    code: ValidationError,
    error: errors.locationOrStationMissing(),
    hint: 'Repeat the call with place (a German town or city quarter), with both latitude and longitude, or with station_id.',
    message: 'No place, coordinates or station were given.',
    reason: 'location_missing',
  },
  {
    code: ValidationError,
    error: errors.stateConflict('place is Bayern, but state is Hessen.'),
    hint: 'Repeat the call with either place alone or latitude and longitude together, and with the same state wherever state, place or query names one.',
    message: 'place is Bayern, but state is Hessen.',
    reason: 'location_conflict',
  },
  {
    code: ValidationError,
    error: errors.locationConflict('Both were given.'),
    hint: 'Repeat the call with either place alone or latitude and longitude together.',
    message: 'Both were given.',
    reason: 'location_conflict',
  },
  {
    code: ValidationError,
    data: { candidates: HALLE },
    error: errors.placeAmbiguous('Halle', HALLE),
    hint: 'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
    message: 'Several places are called "Halle": Halle (Saale); Halle (Westf.).',
    reason: 'place_ambiguous',
  },
  {
    code: NotFound,
    data: { place: 'Entenhausen' },
    error: errors.placeNotFound('Nothing is called so.', { place: 'Entenhausen' }),
    hint: 'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
    message: 'Nothing is called so.',
    reason: 'place_not_found',
  },
  {
    code: ValidationError,
    data: { candidates: [{ name: 'Husum' }] },
    error: errors.placeTooBroad('Nordfriesland', [{ name: 'Husum' }]),
    hint: 'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
    message:
      '"Nordfriesland" is an area with many towns, and this needs one point. Towns in it: Husum.',
    reason: 'place_too_broad',
  },
  {
    code: ValidationError,
    data: { latitude: 47.5, longitude: 9.5 },
    error: errors.outsideGermany(47.5, 9.5),
    hint: 'No German municipality lies at these coordinates. Send a point on land in Germany or name a town. For a forecast at the same coordinates call dwd_get_weather, which uses DWD forecast points worldwide.',
    message: 'No German municipality lies at 47.5, 9.5.',
    reason: 'outside_germany',
  },
  {
    code: ValidationError,
    data: { latitude: 55, longitude: 5 },
    error: errors.outsideWarningArea(55, 5),
    hint: 'DWD has no warning area at these coordinates. Name a coast or lake instead, such as Nordfriesische Küste; dwd_list_reference with topic regions lists them. For the open sea call dwd_get_outlook with scope sea_warnings.',
    message: 'No DWD warning area lies at 55, 5.',
    reason: 'outside_warning_area',
  },
  {
    code: ValidationError,
    error: errors.placeHasNoState('Deutsche Bucht is a sea area.'),
    hint: 'For all of Germany repeat the call with scope germany_short_range or germany_medium_range, for the sea or a coast with scope sea, coast or sea_warnings, each without a place.',
    message: 'Deutsche Bucht is a sea area.',
    reason: 'place_has_no_state',
  },
  {
    code: NotFound,
    data: { station_id: 'cdc:99999' },
    error: errors.stationNotFound('cdc:99999'),
    hint: 'Find the station with dwd_find_stations and pass its id exactly as returned, for example cdc:1443.',
    message: 'DWD has no station "cdc:99999".',
    reason: 'station_not_found',
  },
  {
    code: ValidationError,
    data: { station_id: '1443' },
    error: errors.stationIdAmbiguous('1443'),
    hint: 'Repeat the call with cdc: in front for the climate station or mosmix: for the forecast point.',
    message: '"1443" is both a climate station and a forecast point, at different sites.',
    reason: 'station_id_ambiguous',
  },
  {
    code: NotFound,
    data: { state: 'Tirol' },
    error: errors.stateNotFound('Tirol'),
    hint: 'Use a state name or code from dwd_list_reference with topic regions.',
    message: '"Tirol" is not a German state.',
    reason: 'state_not_found',
  },
  {
    code: ValidationError,
    error: errors.elementNotInInterval('No hourly snow depth.'),
    hint: 'Choose an interval or period that DWD has for this element. dwd_get_observations serves all of them, and dwd_list_reference with topic elements lists them.',
    message: 'No hourly snow depth.',
    reason: 'element_not_in_interval',
  },
  {
    code: NotFound,
    error: errors.noStationNearby('None within 50 km.'),
    hint: 'Call dwd_find_stations with the element and a larger radius_km to see which stations measure it.',
    message: 'None within 50 km.',
    reason: 'no_station_nearby',
  },
  {
    code: ValidationError,
    error: errors.invalidDate('30 February does not exist.'),
    hint: 'Correct the date as the message says. Dates are YYYY-MM-DD, YYYY-MM or YYYY; a time such as 2026-07-01T17:00 is German time, and 2026-07-01T15:00Z is UTC.',
    message: '30 February does not exist.',
    reason: 'invalid_date',
  },
  {
    code: ValidationError,
    data: { maximum: 366, requested: 400 },
    error: errors.limitTooLarge('days', 400, 366),
    hint: 'Repeat the call with a value at or below the maximum named in the message.',
    message: "days 400 is above this tool's maximum of 366.",
    reason: 'limit_too_large',
  },
  {
    code: ServiceUnavailable,
    error: errors.upstreamUnavailable('No answer.'),
    hint: "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
    message: 'No answer.',
    reason: 'upstream_unavailable',
    retryable: true,
  },
  {
    code: Timeout,
    error: errors.upstreamTimeout('Too slow.'),
    hint: 'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
    message: 'Too slow.',
    reason: 'upstream_timeout',
    retryable: true,
  },
  {
    code: SerializationError,
    error: errors.upstreamChanged('No column WERT.'),
    hint: "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    message: 'No column WERT.',
    reason: 'upstream_changed',
    retryable: false,
  },
  {
    code: RateLimited,
    data: { retryAfter: 7 },
    error: errors.serverBusy(7),
    hint: 'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
    message: 'Too many calls are waiting for DWD. Try again in 7 s.',
    reason: 'server_busy',
    retryable: true,
  },
  {
    code: ServiceUnavailable,
    error: errors.warningsOutOfDate('The newest file is from 07:10.'),
    hint: 'Whether a warning is in force cannot be said right now. Repeat the call in a few minutes, or read https://www.dwd.de/warnungen directly.',
    message: 'The newest file is from 07:10.',
    reason: 'warnings_out_of_date',
    retryable: true,
  },
];

describe('the failures of the service layer', () => {
  it.each(ROWS)('$reason reads as the design has it', (row) => {
    const { code, data, error, hint, message, reason, retryable } = row;
    expect(error).toBeInstanceOf(McpError);
    expect({ code: error.code, data: error.data, message: error.message }).toEqual({
      code,
      data: {
        ...data,
        reason,
        recovery: { hint },
        ...(retryable !== undefined && { retryable }),
      },
      message,
    });
  });

  it('keep their reason and text when the details bring their own', () => {
    const { data } = errors.upstreamChanged('text', {
      reason: 'pacer_shed',
      recovery: { hint: 'other' },
      retryable: true,
    });
    expect(data).toMatchObject({ reason: 'upstream_changed', retryable: false });
    expect(data?.recovery).toEqual({ hint: expect.stringContaining('Repeating will not help') });
  });

  it('keep the error that caused them', () => {
    const cause = new Error('socket hang up');
    expect(errors.upstreamUnavailable('text', {}, { cause }).cause).toBe(cause);
    expect(errors.serverBusy(1, { cause }).cause).toBe(cause);
  });
});

describe('the message of a changed layout, which can repeat what DWD wrote', () => {
  const messageFor = (text: string) => errors.upstreamChanged(`a row has "${text}".`).message;

  it('has at most 300 characters', () => {
    expect(messageFor('x'.repeat(289))).toBe(`a row has "${'x'.repeat(289 - 1)}…`);
    expect(messageFor('x'.repeat(287))).toBe(`a row has "${'x'.repeat(287)}".`);
    expect(messageFor('x'.repeat(100_000))).toHaveLength(300);
  });

  it('is one line', () => {
    expect(messageFor('a\r\n\n## b\t c')).toBe('a row has "a ## b c".');
  });

  it('is not cut inside a character', () => {
    for (const before of [285, 286, 287, 288]) {
      const message = messageFor(`${'x'.repeat(before)}😀😀`);
      expect(message.isWellFormed()).toBe(true);
      expect(message.length).toBeLessThanOrEqual(300);
    }
  });
});

describe('telling failures apart', () => {
  const cancelled = requestCancelled('The call was cancelled.');

  it('hasReason goes by the reason alone', () => {
    expect(errors.hasReason(errors.upstreamChanged('text'), 'upstream_changed')).toBe(true);
    expect(errors.hasReason(errors.upstreamChanged('text'), 'upstream_timeout')).toBe(false);
    for (const other of [cancelled, new Error('upstream_changed'), undefined, null, 'text']) {
      expect(errors.hasReason(other, 'upstream_changed')).toBe(false);
    }
  });

  it('isUpstreamFailure names the four that an old or partial answer may stand in for', () => {
    const reasons = ROWS.filter(({ error }) => errors.isUpstreamFailure(error)).map(
      ({ reason }) => reason,
    );
    expect(reasons.sort()).toEqual([
      'server_busy',
      'upstream_changed',
      'upstream_timeout',
      'upstream_unavailable',
    ]);
    for (const other of [cancelled, new Error('fetch failed'), undefined]) {
      expect(errors.isUpstreamFailure(other)).toBe(false);
    }
  });

  it('isCancelled is true for a cancellation and for none of the failures', () => {
    expect(errors.isCancelled(cancelled)).toBe(true);
    expect(ROWS.filter(({ error }) => errors.isCancelled(error))).toEqual([]);
    expect(errors.isCancelled(new DOMException('aborted', 'AbortError'))).toBe(false);
  });
});
