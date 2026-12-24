/**
 * @fileoverview The state of a station from the outlines of the sixteen states: inside one, in a hole, on an island,
 * beside the border, at sea and abroad. The outlines are boxes with known corners, so that distances from an edge can be
 * worked out by hand.
 * @module tests/services/stations/state-outlines.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Deadline } from '@/services/dwd/deadline.js';
import type { StateLookup } from '@/services/stations/state-outlines.js';
import { featuresAnswer } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  area,
  box,
  CLIMATE,
  type ClimateLists,
  climateAnswer,
  type Geometry,
  SITES,
  STATE_AREAS,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { track } from '../../helpers/tracked-call.js';

const dwd = useFakeDwd();

/** The outlines are kept as long as the process runs, so each test reads the module anew. */
let getStateLookup: (deadline: Deadline) => Promise<StateLookup>;
beforeEach(async () => {
  vi.resetModules();
  ({ getStateLookup } = await import('@/services/stations/state-outlines.js'));
});

async function lookupWith(changed: ClimateLists['outlines'] = {}): Promise<StateLookup> {
  dwd.answer(CLIMATE, climateAnswer({ outlines: { ...STATE_AREAS, ...changed } }));
  return await getStateLookup(startCall().deadline);
}

const codeAt = (lookup: StateLookup, latitude: number, longitude: number): string | undefined =>
  lookup({ point: { latitude, longitude } })?.code;

describe('a station inside an outline', () => {
  it('is in that state', async () => {
    const lookup = await lookupWith();
    const state = lookup({ point: { latitude: 48.0232, longitude: 7.8343 } });
    expect(state).toMatchObject({ code: 'BW', name: 'Baden-Württemberg' });
  });

  it('is told for every station of the list, and left open at sea and in Austria', async () => {
    const lookup = await lookupWith();
    const latest = new Map(
      SITES.toSorted((a, b) => (a[3] < b[3] ? -1 : 1)).map((site) => [site[1], site]),
    );
    const found = [...latest].map(([name, [, , , , longitude, latitude]]) => [
      name,
      codeAt(lookup, Number(latitude), Number(longitude)),
    ]);
    expect(Object.fromEntries(found)).toEqual({
      Buchenbach: 'BW',
      'Feldberg/Schwarzwald': 'BW',
      Freiburg: 'BW',
      'Freiburg im Breisgau-Herdern': 'BW',
      'Garmisch-Partenkirchen': 'BY',
      'Gramais/Österreich': undefined,
      'Harzburg, Bad': 'NI',
      Helgoland: 'SH',
      Jestetten: 'BW',
      'Muskau, Bad': 'SN',
      Regensburg: 'BY',
      'UFS Deutsche Bucht': undefined,
      'Winterbach/Remstal': 'BW',
      Zugspitze: 'BY',
    });
  });

  it('is in the city state that fills a hole of the state around it', async () => {
    const lookup = await lookupWith();
    expect(codeAt(lookup, 52.5, 13.4)).toBe('BE');
    expect(codeAt(lookup, 52.8, 13.4)).toBe('BB');
    expect(codeAt(lookup, 53.1, 8.8)).toBe('HB');
    expect(codeAt(lookup, 52.4, 9.7)).toBe('NI');
  });

  it('is in the state of its island', async () => {
    const islands: Geometry = {
      coordinates: [[box(53.9, 9, 55, 11)], [box(54.85, 8.2, 55.05, 8.5)]],
      type: 'MultiPolygon',
    };
    const lookup = await lookupWith({ SH: islands });
    expect(codeAt(lookup, 55.0111, 8.4125)).toBe('SH');
    expect(codeAt(lookup, 54.5, 9.5)).toBe('SH');
    expect(codeAt(lookup, 54.95, 8.75)).toBeUndefined();
  });

  it('is found level with a corner of the outline', async () => {
    const diamond = area([
      [6.9, 49.1],
      [7.4, 49.35],
      [6.9, 49.6],
      [6.4, 49.35],
      [6.9, 49.1],
    ]);
    const lookup = await lookupWith({ SL: diamond });
    expect(codeAt(lookup, 49.35, 6.9)).toBe('SL');
    expect(codeAt(lookup, 49.35, 6.3)).toBeUndefined();
    expect(codeAt(lookup, 49.35, 7.45)).toBeUndefined();
  });
});

/** One degree of latitude is 111.2 km. At 54.5° north one of longitude is 64.6 km. */
describe('a station outside every outline', () => {
  it.each([
    ['north', 0.99 / 111.2, 0],
    ['east', 0, 0.99 / 64.6],
  ])('is in the state up to 1 km %s of it', async (_, north, east) => {
    const lookup = await lookupWith({ SH: area(box(54, 8, 54.5, 9)) });
    const edge = { latitude: north > 0 ? 54.5 : 54.4999, longitude: east > 0 ? 9 : 8.5 };
    expect(codeAt(lookup, edge.latitude + north, edge.longitude + east)).toBe('SH');
    expect(
      codeAt(lookup, edge.latitude + (north * 1.01) / 0.99, edge.longitude + (east * 1.01) / 0.99),
    ).toBeUndefined();
  });

  it('is measured from the corner, not from the lines through it', async () => {
    const lookup = await lookupWith({ SH: area(box(54, 8, 54.5, 9)) });
    // 0.8 km north and 0.8 km east of the corner are 1.13 km from it.
    expect(codeAt(lookup, 54.5 + 0.8 / 111.2, 9 + 0.8 / 64.6)).toBeUndefined();
    expect(codeAt(lookup, 54.5 + 0.6 / 111.2, 9 + 0.6 / 64.6)).toBe('SH');
  });

  it('is in the nearer of two states', async () => {
    // A strip of 0.01°, 1.1 km, between the two.
    const lookup = await lookupWith({
      SL: area(box(49, 6.4, 49.3, 7.4)),
      RP: area(box(49.31, 6.4, 50.3, 7.4)),
    });
    expect(codeAt(lookup, 49.303, 7)).toBe('SL');
    expect(codeAt(lookup, 49.307, 7)).toBe('RP');
  });
});

describe('the request', () => {
  it('asks for the sixteen states alone, once for the life of the process', async () => {
    const lookup = await lookupWith({ BBBE: STATE_AREAS.BB ?? null });
    expect(codeAt(lookup, 52.8, 13.4)).toBe('BB');
    const again = await getStateLookup(startCall().deadline);
    expect(again).toBe(lookup);
    expect(dwd.sent).toHaveLength(1);
    const { searchParams } = dwd.sent[0]?.url ?? new URL('about:blank');
    expect(Object.fromEntries(searchParams)).toEqual({
      CQL_FILTER:
        "DWD_CODE IN ('BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH')",
      outputFormat: 'application/json',
      propertyName: 'DWD_CODE,GEOM',
      request: 'GetFeature',
      service: 'WFS',
      typeNames: 'CDC:BKG_VG1000_LAN_DWD',
      version: '2.0.0',
    });
  });

  it('is refused as changed when a state is missing', async () => {
    const { TH: _, ...fifteen } = STATE_AREAS;
    dwd.answer(CLIMATE, climateAnswer({ outlines: fifteen }));
    await expect(getStateLookup(startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining('the outline of a state is missing.'),
    });
  });

  it.each([
    ['no geometry', null],
    ['no rings', { coordinates: [], type: 'Polygon' }],
    ['a point', { coordinates: [9, 50], type: 'Point' }],
  ] as const)('is refused as changed when a state has %s', async (_, geometry) => {
    dwd.answer(
      CLIMATE,
      featuresAnswer(
        ...Object.entries(STATE_AREAS).map(([code, outline]) => ({
          geometry: code === 'TH' ? geometry : outline,
          properties: { DWD_CODE: code },
        })),
      ),
    );
    await expect(getStateLookup(startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining('a state has no outline.'),
    });
  });

  it('is aborted when the only caller gives up', async () => {
    const { cancel, deadline } = startCall();
    dwd.answer(CLIMATE, never);
    const call = track(getStateLookup(deadline));
    await vi.waitFor(() => expect(dwd.sent).toHaveLength(1));
    cancel();
    await vi.waitFor(() => expect(call.status).toBe('rejected'));
    expect(call.error).toMatchObject({ message: 'The call was cancelled.' });
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true]);
  });
});
