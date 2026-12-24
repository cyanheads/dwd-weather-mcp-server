/**
 * @fileoverview What `data_status` says about a source after each course of events, with every change of unit in its
 * ages. The records last as long as the process, so each test has a source of its own.
 * @module tests/services/reference/source-entries.test
 */

import { describe, expect, it } from 'vitest';
import {
  type DwdSource,
  recordFailure,
  recordNextUpdate,
  recordRead,
  type SourceFailureReason,
} from '@/services/dwd/source-status.js';
import { listSourceEntries, toUtc } from '@/services/reference/source-entries.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const entryOf = (source: DwdSource) =>
  listSourceEntries(new Date()).find(({ code }) => code === source);
/** An update of a source is due that many milliseconds from now. */
const expectUpdate = (source: DwdSource, inMs: number) =>
  recordNextUpdate(source, new Date(Date.now() + inMs));

describe('a source', () => {
  it('that no call has needed says so, and has no time', () => {
    expect(entryOf('synoptic_stations')).toEqual({
      code: 'synoptic_stations',
      description: 'Not read yet: no call has needed it.',
      details: { host: 'opendata.dwd.de', state: 'not read yet' },
      name: 'List of weather stations',
    });
  });

  it('that was read works, with its age and when its next update is due', async () => {
    recordRead('radar');
    expectUpdate('radar', 5 * MINUTE);
    await pass(3 * MINUTE);
    expect(entryOf('radar')).toEqual({
      code: 'radar',
      description: 'Last read 3 minutes ago. Next update expected in 2 minutes.',
      details: {
        host: 'maps.dwd.de',
        last_read: '2026-12-24T09:00:00Z',
        next_update: '2026-12-24T09:05:00Z',
        state: 'working',
      },
      name: 'Rain radar',
    });
  });

  it('whose update is due says that it is read at the next call', async () => {
    recordRead('forecasts');
    expectUpdate('forecasts', HOUR);
    await pass(HOUR - 1);
    expect(entryOf('forecasts')?.description).toBe(
      'Last read 59 minutes ago. Next update expected in less than a minute.',
    );
    await pass(1);
    expect(entryOf('forecasts')?.description).toBe(
      'Last read 1 hour ago. An update is due and is read at the next call that needs it.',
    );
  });

  it.each<[DwdSource, SourceFailureReason, string]>([
    ['pollen', 'upstream_changed', 'its answer did not have the expected layout'],
    ['uv', 'upstream_timeout', 'it did not answer in time'],
    ['bioweather', 'upstream_unavailable', 'it did not answer usably'],
  ])('that only ever failed is failing, with the reason: %s, %s', async (source, reason, text) => {
    recordFailure(source, reason);
    await pass(2 * MINUTE);
    expect(entryOf(source)).toMatchObject({
      description: `The last attempt failed 2 minutes ago: ${text}. It has not been read since this server started. The next call that needs it tries again.`,
      details: {
        failure_reason: reason,
        host: 'opendata.dwd.de',
        last_failure: '2026-12-24T09:00:00Z',
        state: 'failing',
      },
    });
    expect(entryOf(source)?.details).not.toHaveProperty('last_read');
  });

  it('that failed after it was read is failing, and says when it was last read', async () => {
    recordRead('warnings');
    await pass(2 * HOUR);
    recordFailure('warnings', 'upstream_timeout');
    await pass(5 * MINUTE);
    expect(entryOf('warnings')).toMatchObject({
      description:
        'The last attempt failed 5 minutes ago: it did not answer in time. Last read 2 hours ago. The next call that needs it tries again.',
      details: {
        failure_reason: 'upstream_timeout',
        last_failure: '2026-12-24T11:00:00Z',
        last_read: '2026-12-24T09:00:00Z',
        state: 'failing',
      },
    });
  });

  it('that was read after it failed works, and still tells of the failure', async () => {
    recordFailure('measurements', 'upstream_unavailable');
    await pass(HOUR);
    recordRead('measurements');
    expectUpdate('measurements', DAY);
    await pass(MINUTE);
    expect(entryOf('measurements')).toEqual({
      code: 'measurements',
      description:
        'Last read 1 minute ago. Next update expected in 23 hours. It failed before that, 1 hour ago: it did not answer usably.',
      details: {
        failure_reason: 'upstream_unavailable',
        host: 'cdc.dwd.de',
        last_failure: '2026-12-24T09:00:00Z',
        last_read: '2026-12-24T10:00:00Z',
        next_update: '2026-12-25T10:00:00Z',
        state: 'working',
      },
      name: 'Station measurements',
    });
  });

  it('that fails again after that is failing again', async () => {
    recordFailure('normals', 'upstream_unavailable');
    await pass(MINUTE);
    recordRead('normals');
    await pass(MINUTE);
    expect(entryOf('normals')?.details.state).toBe('working');
    recordFailure('normals', 'upstream_changed');
    expect(entryOf('normals')).toMatchObject({
      details: { failure_reason: 'upstream_changed', state: 'failing' },
    });
  });
});

describe('an age', () => {
  it.each([
    [0, 'less than a minute ago'],
    [MINUTE - 1, 'less than a minute ago'],
    [MINUTE, '1 minute ago'],
    [2 * MINUTE - 1, '1 minute ago'],
    [2 * MINUTE, '2 minutes ago'],
    [HOUR - 1, '59 minutes ago'],
    [HOUR, '1 hour ago'],
    [2 * HOUR - 1, '1 hour ago'],
    [DAY - 1, '23 hours ago'],
    [DAY, '1 day ago'],
    [2 * DAY - 1, '1 day ago'],
    [40 * DAY, '40 days ago'],
  ])('of %d ms is given in the largest whole unit: %s', async (ms, text) => {
    recordRead('reports');
    await pass(ms);
    expect(entryOf('reports')?.description).toBe(`Last read ${text}.`);
  });

  it.each([
    [1, 'in less than a minute'],
    [MINUTE - 1, 'in less than a minute'],
    [MINUTE, 'in 1 minute'],
    [HOUR - 1, 'in 59 minutes'],
    [HOUR, 'in 1 hour'],
    [DAY - 1, 'in 23 hours'],
    [DAY, 'in 1 day'],
    [3 * DAY, 'in 3 days'],
  ])('that is still %d ms ahead is told the same way: %s', (ms, text) => {
    // One update, seen from different times: a source keeps the soonest it was told of.
    const updateAt = new Date('2027-06-01T00:00:00Z');
    recordRead('outlooks');
    recordNextUpdate('outlooks', updateAt);
    const seenAt = new Date(updateAt.getTime() - ms);
    const entry = listSourceEntries(seenAt).find(({ code }) => code === 'outlooks');
    expect(entry?.description).toMatch(new RegExp(` Next update expected ${text}\\.$`));
  });
});

describe('the list', () => {
  it('has each of the 27 sources once, in the order of the alphabet, and asks DWD nothing', () => {
    const sources = listSourceEntries(new Date()).map(({ code }) => code);
    expect(sources).toHaveLength(27);
    expect(new Set(sources).size).toBe(27);
    expect(sources).toEqual([...sources].sort());
    expect(dwd.sent).toEqual([]);
  });
});

describe('toUtc', () => {
  it.each([
    ['2026-12-24T09:00:00.000Z', '2026-12-24T09:00:00Z'],
    ['2026-12-24T09:00:00.999Z', '2026-12-24T09:00:00Z'],
    ['2026-03-29T03:30:00+02:00', '2026-03-29T01:30:00Z'],
  ])('writes %s to the second, in UTC', (time, text) => {
    expect(toUtc(new Date(time))).toBe(text);
  });
});
