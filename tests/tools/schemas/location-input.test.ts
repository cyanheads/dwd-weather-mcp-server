/**
 * @fileoverview The inputs that say where, and the rule that combines them.
 * @module tests/tools/schemas/location-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  locationInput,
  readLocation,
  stationIdInput,
} from '@/mcp-server/tools/schemas/location-input.js';
import { publishedInput } from '../../helpers/published-schema.js';

const input = z.object({ ...locationInput, station_id: stationIdInput });

/** Through the schema first, as a call goes. */
function read(sent: Record<string, unknown>) {
  return readLocation(input.parse(sent));
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected an error, but the call returned.');
}

describe('readLocation', () => {
  it.each([
    [{ place: 'Freiburg im Breisgau' }, { by: 'place', place: 'Freiburg im Breisgau' }],
    [{ place: 'Neuenkirchen, Steinfurt' }, { by: 'place', place: 'Neuenkirchen, Steinfurt' }],
    // A station may be named beside a place.
    [
      { place: 'Essen', station_id: 'cdc:1443' },
      { by: 'place', place: 'Essen' },
    ],
  ])('reads the place in %j', (sent, location) => {
    expect(read(sent)).toEqual(location);
  });

  it.each([
    [{ latitude: 47.995, longitude: 7.85 }],
    // Zero is a coordinate.
    [{ latitude: 0, longitude: 0 }],
    [{ latitude: 51.48, longitude: 0 }],
  ])('reads the coordinates %j, also beside a blank place or a station', (point) => {
    const location = { by: 'point', point };
    expect(read(point)).toEqual(location);
    expect(read({ ...point, place: ' ' })).toEqual(location);
    expect(read({ ...point, station_id: 'cdc:1443' })).toEqual(location);
  });

  it.each([{}, { place: '' }, { place: ' \n' }, { station_id: 'cdc:1443' }])(
    'finds no location in %j',
    (sent) => {
      expect(read(sent)).toBeUndefined();
    },
  );

  it.each([
    [
      { place: 'Köln', latitude: 50.94, longitude: 6.96 },
      'place was sent together with coordinates.',
    ],
    [{ place: 'Köln', latitude: 0 }, 'place was sent together with coordinates.'],
    [{ place: 'Köln', longitude: 6.96 }, 'place was sent together with coordinates.'],
    [{ latitude: 50.94 }, 'latitude was sent without longitude.'],
    [{ longitude: 6.96 }, 'longitude was sent without latitude.'],
    [{ latitude: 0 }, 'latitude was sent without longitude.'],
    [{ place: ' ', longitude: 0 }, 'longitude was sent without latitude.'],
  ])('refuses %j', (sent, message) => {
    expect(thrownBy(() => read(sent))).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      data: {
        reason: 'location_conflict',
        recovery: {
          hint: 'Repeat the call with either place alone or latitude and longitude together.',
        },
      },
      message,
    });
  });
});

describe('the schema', () => {
  it.each([
    [{ latitude: 90, longitude: 180 }, true],
    [{ latitude: -90, longitude: -180 }, true],
    [{ latitude: 90.01, longitude: 7 }, false],
    [{ latitude: -90.01, longitude: 7 }, false],
    [{ latitude: 47, longitude: 180.01 }, false],
    [{ latitude: 47, longitude: -180.01 }, false],
    [{ latitude: '47.995', longitude: 7.85 }, false],
  ])('takes %j: %s', (sent, accepted) => {
    expect(input.safeParse(sent).success).toBe(accepted);
  });

  it('requires nothing, publishes the ranges, and describes each field', () => {
    const { properties, required } = publishedInput(input);
    expect(required).toBeUndefined();
    expect(Object.keys(properties)).toEqual(['place', 'latitude', 'longitude', 'station_id']);
    expect(properties.latitude).toMatchObject({ maximum: 90, minimum: -90, type: 'number' });
    expect(properties.longitude).toMatchObject({ maximum: 180, minimum: -180, type: 'number' });
    expect(properties.place).toMatchObject({ type: 'string' });
    expect(properties.station_id).toMatchObject({ type: 'string' });
    expect(Object.values(properties).filter(({ description }) => !description)).toEqual([]);
  });

  it('reads a blank station id as not sent', () => {
    expect(input.parse({ station_id: ' ' }).station_id).toBeUndefined();
    expect(input.parse({ station_id: 'mosmix:E897' }).station_id).toBe('mosmix:E897');
  });
});
