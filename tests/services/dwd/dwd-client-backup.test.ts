/**
 * @fileoverview Requests that DWD's backup map server can answer too. The first answer counts, the other request ends
 * with it, and a failure is told as the first host gave it.
 * @module tests/services/dwd/dwd-client-backup.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeadlineLimits } from '@/services/dwd/deadline.js';
import { fetchDwd } from '@/services/dwd/dwd-client.js';
import { type DwdSource, listSourceStatus } from '@/services/dwd/source-status.js';
import { htmlPage, wfsRefusal } from '../../helpers/dwd-answers.js';
import { delayed, never, noConnection, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall, type TestCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();
const dwd = useFakeDwd();

const FIRST = 'maps.dwd.de/file';
const BACKUP = 'brz-maps.dwd.de/file';

const started: TestCall[] = [];
const unhandled: unknown[] = [];
const noteUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

beforeEach(() => {
  process.on('unhandledRejection', noteUnhandled);
});

afterEach(async () => {
  for (const { cancel } of started.splice(0)) cancel();
  await pass(0);
  process.off('unhandledRejection', noteUnhandled);
  expect(unhandled.splice(0), 'rejections that nothing handled').toEqual([]);
});

const askBoth = (source: DwdSource, { deadline }: TestCall) =>
  track(
    fetchDwd(
      {
        backupHost: 'brz-maps.dwd.de',
        limit: 'map_answer',
        parse: (body) => body.utf8(),
        path: '/file',
        source,
      },
      deadline,
    ),
  );

function begin(source: DwdSource = 'places', limits?: DeadlineLimits) {
  const own = startCall(limits);
  started.push(own);
  return { call: askBoth(source, own), cancel: own.cancel };
}

const first = () => new Response('first');
const backup = () => new Response('backup');
const sent = () => dwd.sent.map(({ atMs, url }) => [url.host, atMs]);
const aborted = () => dwd.sent.map(({ request }) => request.signal.aborted);
const statusOf = (source: DwdSource) => listSourceStatus().find((row) => row.source === source);

describe('a request that the backup host can answer too', () => {
  it('goes to the first host alone while that answers within 2 s', async () => {
    dwd.answer(FIRST, delayed(1999, first()));
    const { call } = begin();
    await pass(1999);
    expect(call).toMatchObject({ settledAtMs: 1999, value: 'first' });
    expect(vi.getTimerCount()).toBe(0);
    await pass(40_000);
    expect(sent()).toEqual([['maps.dwd.de', 0]]);
  });

  it('goes to the backup after 2 s without an answer, whose answer ends the slow request', async () => {
    dwd.answer(FIRST, never);
    dwd.answer(BACKUP, delayed(300, backup()));
    const { call } = begin('waters');
    await pass(1999);
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(sent()).toEqual([
      ['maps.dwd.de', 0],
      ['brz-maps.dwd.de', 2000],
    ]);
    expect(aborted()).toEqual([false, false]);
    await pass(300);
    expect(call).toMatchObject({ settledAtMs: 2300, value: 'backup' });
    expect(aborted()[0]).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(statusOf('waters')).toEqual({
      host: 'maps.dwd.de',
      lastReadAt: new Date('2026-12-24T09:00:02.300Z'),
      source: 'waters',
      title: 'Coastal and lake warning areas',
    });
  });

  it('takes the first host when it answers after all, and ends the request to the backup', async () => {
    dwd.answer(FIRST, delayed(2500, first()));
    dwd.answer(BACKUP, never);
    const { call } = begin();
    await pass(2500);
    expect(call).toMatchObject({ settledAtMs: 2500, value: 'first' });
    expect(aborted()[1]).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('gives the places at both hosts back once it has its answer', async () => {
    dwd.answer(FIRST, never, never);
    dwd.answer(BACKUP, backup(), backup());
    begin();
    begin();
    await pass(2000);
    dwd.answer(FIRST, first(), first());
    const next = [begin(), begin()];
    await pass(0);
    expect(next.map(({ call }) => call.value)).toEqual(['first', 'first']);
  });

  it.each([
    ['a failed connection', noConnection],
    ['status 503', htmlPage(503)],
    ['status 429', htmlPage(429)],
  ])('goes to the backup in place of the retry, 1 s after %s', async (_what, failure) => {
    dwd.answer(FIRST, failure);
    dwd.answer(BACKUP, backup());
    const { call } = begin();
    await pass(999);
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(call).toMatchObject({ settledAtMs: 1000, value: 'backup' });
    await pass(40_000);
    expect(sent()).toEqual([
      ['maps.dwd.de', 0],
      ['brz-maps.dwd.de', 1000],
    ]);
  });

  it('goes to the backup no later than after 2 s, however long the first host asks to wait', async () => {
    dwd.answer(FIRST, htmlPage(429, 'Too Many Requests', { 'Retry-After': '20' }));
    dwd.answer(BACKUP, backup());
    const { call } = begin();
    await pass(2000);
    expect(call).toMatchObject({ settledAtMs: 2000, value: 'backup' });
    expect(vi.getTimerCount()).toBe(0);
    await pass(40_000);
    expect(dwd.sent).toHaveLength(2);
  });

  it('goes to the backup when the first host asks to wait longer than the call lasts', async () => {
    dwd.answer(FIRST, htmlPage(429, 'Too Many Requests', { 'Retry-After': '60' }));
    dwd.answer(BACKUP, backup());
    const { call } = begin();
    await pass(2000);
    expect(call.value).toBe('backup');
  });

  it.each([
    ['the map server refuses it', () => wfsRefusal(), 'upstream_changed'],
    ['the gateway gave up', () => htmlPage(504), 'upstream_unavailable'],
    ['the layer is not there', () => htmlPage(404), 'upstream_unavailable'],
  ])('is not asked again when %s', async (_what, answer, reason) => {
    dwd.answer(FIRST, delayed(100, answer()));
    const { call } = begin();
    await pass(100);
    expect(call).toMatchObject({ error: { data: { reason } }, settledAtMs: 100 });
    expect(vi.getTimerCount()).toBe(0);
    await pass(40_000);
    expect(dwd.sent).toHaveLength(1);
  });

  it('waits for the first host when the backup refuses', async () => {
    dwd.answer(FIRST, delayed(5000, first()));
    dwd.answer(BACKUP, wfsRefusal());
    const { call } = begin();
    await pass(5000);
    expect(call).toMatchObject({ settledAtMs: 5000, value: 'first' });
  });

  it('waits for the backup when the first host refuses after 2 s', async () => {
    dwd.answer(FIRST, delayed(3000, wfsRefusal()));
    dwd.answer(BACKUP, delayed(2000, backup()));
    const { call } = begin();
    await pass(4000);
    expect(call).toMatchObject({ settledAtMs: 4000, value: 'backup' });
  });
});

describe('when both hosts fail', () => {
  it('the failure of the first host is told, which failed first', async () => {
    dwd.answer(FIRST, htmlPage(503));
    dwd.answer(BACKUP, htmlPage(500));
    const { call } = begin('pollen_areas');
    await pass(1000);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_unavailable', source: 'pollen_areas', status: 503 } },
      settledAtMs: 1000,
    });
    expect(dwd.sent).toHaveLength(2);
    expect(statusOf('pollen_areas')?.lastFailure?.reason).toBe('upstream_unavailable');
  });

  it('the failure of the first host is told, which failed last', async () => {
    dwd.answer(FIRST, never);
    dwd.answer(BACKUP, wfsRefusal());
    const { call } = begin();
    await pass(14_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { code: JsonRpcErrorCode.Timeout, data: { reason: 'upstream_timeout' } },
      settledAtMs: 15_000,
    });
  });

  it('each host has the limit for one request, and the call its own over both', async () => {
    dwd.answer(FIRST, never, never);
    dwd.answer(BACKUP, never, never);
    const inside = begin('places', { requestMs: 15_000, totalMs: 40_000 });
    const over = begin('places', { requestMs: 15_000, totalMs: 16_000 });
    await pass(16_999);
    expect(over.call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 16_000,
    });
    expect(inside.call.status).toBe('pending');
    await pass(1);
    expect(inside.call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 17_000,
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the backup is left out when the call ends before 2 s', async () => {
    dwd.answer(FIRST, never);
    const { call } = begin('places', { requestMs: 15_000, totalMs: 1500 });
    await pass(1500);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 1500,
    });
    await pass(1000);
    expect(dwd.sent).toHaveLength(1);
  });
});

describe('a call cancelled', () => {
  const cancelled = { code: JsonRpcErrorCode.RequestCancelled };

  it('while both hosts are asked ends both requests and notes nothing', async () => {
    dwd.answer(FIRST, never);
    dwd.answer(BACKUP, never);
    const { call, cancel } = begin('bioweather_areas');
    await pass(3000);
    expect(aborted()).toEqual([false, false]);
    cancel();
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 3000 });
    expect(aborted()).toEqual([true, true]);
    expect(vi.getTimerCount()).toBe(0);
    expect(statusOf('bioweather_areas')).toEqual({
      host: 'maps.dwd.de',
      source: 'bioweather_areas',
      title: 'Bioweather areas',
    });
  });

  it('before the backup was asked never asks it', async () => {
    dwd.answer(FIRST, never);
    const { call, cancel } = begin();
    await pass(1000);
    cancel();
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 1000 });
    expect(vi.getTimerCount()).toBe(0);
    await pass(40_000);
    expect(dwd.sent).toHaveLength(1);
  });

  it('while it waits to ask the backup in place of a retry never asks it', async () => {
    dwd.answer(FIRST, htmlPage(503));
    const { call, cancel } = begin();
    await pass(500);
    cancel();
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 500 });
    expect(vi.getTimerCount()).toBe(0);
    await pass(40_000);
    expect(dwd.sent).toHaveLength(1);
  });

  it('before it began asks nobody', async () => {
    const own = startCall();
    own.cancel();
    const call = askBoth('places', own);
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 0 });
    await pass(40_000);
    expect(dwd.sent).toHaveLength(0);
  });

  it('before it began leaves no timer running', async () => {
    const own = startCall();
    own.cancel();
    askBoth('places', own);
    await pass(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
