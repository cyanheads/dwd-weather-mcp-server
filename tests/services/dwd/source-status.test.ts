/**
 * @fileoverview What is remembered about each DWD source. The records last as long as the process, so each test uses
 * sources of its own.
 * @module tests/services/dwd/source-status.test
 */

import { describe, expect, it } from 'vitest';
import {
  type DwdSource,
  listSourceStatus,
  recordFailure,
  recordNextUpdate,
  recordRead,
} from '@/services/dwd/source-status.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');

const statusOf = (source: DwdSource) => listSourceStatus().find((row) => row.source === source);
const at = (time: string) => new Date(`2026-12-24T${time}Z`);

describe('the list of sources', () => {
  it('names each once, in alphabetical order, with a host the design allows and a title', () => {
    const list = listSourceStatus();
    const names = list.map(({ source }) => source);
    expect(names).toEqual([...names].sort());
    expect(new Set(names).size).toBe(names.length);
    expect(new Set(list.map(({ title }) => title)).size).toBe(names.length);
    expect([...new Set(list.map(({ host }) => host))].sort()).toEqual([
      'cdc.dwd.de',
      'maps.dwd.de',
      'opendata.dwd.de',
      'www.dwd.de',
    ]);
  });

  it('includes a source that was never read, without any time', () => {
    expect(statusOf('synoptic_stations')).toEqual({
      host: 'opendata.dwd.de',
      source: 'synoptic_stations',
      title: 'List of weather stations',
    });
  });
});

describe('what is remembered about a source', () => {
  it('is its last reading and its last failure, side by side', async () => {
    recordRead('radar');
    await pass(60_000);
    recordFailure('radar', 'upstream_timeout');
    expect(statusOf('radar')).toEqual({
      host: 'maps.dwd.de',
      lastFailure: { at: at('09:01:00'), reason: 'upstream_timeout' },
      lastReadAt: at('09:00:00'),
      source: 'radar',
      title: 'Rain radar',
    });

    await pass(60_000);
    recordRead('radar');
    recordFailure('radar', 'upstream_unavailable');
    expect(statusOf('radar')).toMatchObject({
      lastFailure: { at: at('09:02:00'), reason: 'upstream_unavailable' },
      lastReadAt: at('09:02:00'),
    });
  });

  it('is not mixed with that of another source', () => {
    recordRead('uv');
    expect(statusOf('uv_towns')).not.toHaveProperty('lastReadAt');
  });

  it('is the soonest next update of its copies that is still to come', async () => {
    recordNextUpdate('forecasts', at('09:30:00'));
    recordNextUpdate('forecasts', at('09:40:00'));
    expect(statusOf('forecasts')?.nextUpdateAt).toEqual(at('09:30:00'));

    recordNextUpdate('forecasts', at('09:20:00'));
    expect(statusOf('forecasts')?.nextUpdateAt).toEqual(at('09:20:00'));

    await pass(20 * 60_000);
    recordNextUpdate('forecasts', at('09:50:00'));
    expect(statusOf('forecasts')?.nextUpdateAt).toEqual(at('09:50:00'));
    recordRead('forecasts');
    expect(statusOf('forecasts')).toMatchObject({
      lastReadAt: at('09:20:00'),
      nextUpdateAt: at('09:50:00'),
    });
  });
});
