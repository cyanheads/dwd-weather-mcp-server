/**
 * @fileoverview How long a request to DWD may take, what is asked a second time, who waits for whom, and what a
 * cancelled call leaves behind. The clock stands still unless a test moves it, so every time here is exact.
 * @module tests/services/dwd/dwd-client-time.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DeadlineLimits } from '@/services/dwd/deadline.js';
import { type DwdRequest, fetchDwd } from '@/services/dwd/dwd-client.js';
import { type DwdSource, listSourceStatus } from '@/services/dwd/source-status.js';
import { dataMissingRefusal, htmlPage } from '../../helpers/dwd-answers.js';
import {
  type Answer,
  delayed,
  never,
  noConnection,
  streamed,
  useFakeDwd,
} from '../../helpers/fake-dwd.js';
import { startCall, type TestCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();
const dwd = useFakeDwd();

const OPENDATA = 'opendata.dwd.de/file';
const CDC = 'cdc.dwd.de/file';
const MAPS = 'maps.dwd.de/file';

const started: TestCall[] = [];

/**
 * Starts one request in a call of its own. It is cancelled when the test ends, so that it holds no place after it. An
 * archive is asked for once, however slow it is; `dwd-client-again.test.ts` has the files that are asked for twice.
 */
function begin(more: Partial<DwdRequest<string>> = {}, limits?: DeadlineLimits) {
  const own = startCall(limits);
  started.push(own);
  const request: DwdRequest<string> = {
    limit: 'hourly_zip',
    parse: (body) => body.utf8(),
    path: '/file',
    source: 'hourly_archive',
    ...more,
  };
  const call = track(fetchDwd(request, own.deadline));
  return { call, cancel: own.cancel, deadline: own.deadline };
}

afterEach(async () => {
  for (const { cancel } of started.splice(0)) cancel();
  await pass(0);
  expect(vi.getTimerCount(), 'timers left running after every call has ended').toBe(0);
});

const text = (value = 'text') => new Response(value);
const times = (count: number, answer: Answer): Answer[] =>
  Array.from({ length: count }, () => answer);
const sentAt = () => dwd.sent.map(({ atMs }) => atMs);
const statusOf = (source: DwdSource) => listSourceStatus().find((row) => row.source === source);

describe('the one retry', () => {
  it.each([
    ['a failed connection', () => noConnection],
    [
      'a connection that breaks off in the body',
      () => streamed([new Uint8Array(3)], { ending: 'break' }).answer,
    ],
    ['status 429', () => htmlPage(429)],
    ['status 502', () => htmlPage(502)],
    ['status 503', () => htmlPage(503)],
  ])('follows %s after 1 s, at the same host', async (_what, failure) => {
    dwd.answer(OPENDATA, failure(), text());
    const { call } = begin();
    await pass(999);
    expect(sentAt()).toEqual([0]);
    await pass(1);
    expect(sentAt()).toEqual([0, 1000]);
    expect(call).toMatchObject({ settledAtMs: 1000, value: 'text' });
  });

  it('is the only one', async () => {
    dwd.answer(OPENDATA, htmlPage(503), htmlPage(502));
    const { call } = begin();
    await pass(1000);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_unavailable', status: 502 } },
      settledAtMs: 1000,
    });
    await pass(39_000);
    expect(dwd.sent).toHaveLength(2);
  });

  it('says what failed when no connection could be made twice', async () => {
    dwd.answer(OPENDATA, noConnection, noConnection);
    const { call } = begin();
    await pass(1000);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', retryable: true, source: 'hourly_archive' },
      message: 'Archive of hourly measurements: the connection to DWD failed.',
    });
  });

  it.each([
    ['5', 5000],
    ['39', 39_000],
    ['0', 1000],
    ['', 1000],
  ])('waits as long as Retry-After "%s" asks, and never under 1 s', async (header, waitMs) => {
    dwd.answer(OPENDATA, htmlPage(429, 'Too Many Requests', { 'Retry-After': header }), text());
    const { call } = begin();
    await pass(waitMs - 1);
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(sentAt()).toEqual([0, waitMs]);
    expect(call.value).toBe('text');
  });

  it('waits until the date that Retry-After names', async () => {
    const headers = { 'Retry-After': 'Thu, 24 Dec 2026 09:00:05 GMT' };
    dwd.answer(OPENDATA, htmlPage(503, 'Service Unavailable', headers), text());
    begin();
    await pass(5000);
    expect(sentAt()).toEqual([0, 5000]);
  });

  it('is left out when the wait asked for does not fit in the time left', async () => {
    dwd.answer(OPENDATA, htmlPage(429, 'Too Many Requests', { 'Retry-After': '40' }));
    const { call } = begin();
    await pass(0);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_unavailable', status: 429 } },
      settledAtMs: 0,
    });
    await pass(40_000);
    expect(dwd.sent).toHaveLength(1);
  });

  it.each([
    [9000, 1],
    [8999, 2],
  ])('after a failure at %i ms of 10 s makes it %i requests', async (failsAt, requests) => {
    dwd.answer(OPENDATA, delayed(failsAt, htmlPage(503)), ...(requests === 2 ? [text()] : []));
    const { call } = begin({}, { requestMs: 10_000, totalMs: 10_000 });
    await pass(10_000);
    expect(dwd.sent).toHaveLength(requests);
    expect(call.status).toBe(requests === 2 ? 'resolved' : 'rejected');
  });

  // DWD sends this text with status 200. § Client rules goes by the text alone.
  it.each([200, 400])(
    'comes after 8 s when the map server has no data just now, status %i',
    async (status) => {
      dwd.answer(MAPS, dataMissingRefusal(status), text());
      const { call } = begin({ source: 'radar' });
      await pass(7999);
      expect(dwd.sent).toHaveLength(1);
      await pass(1);
      expect(sentAt()).toEqual([0, 8000]);
      expect(call.value).toBe('text');
    },
  );

  it('does not keep a place at the host while it waits', async () => {
    dwd.answer(OPENDATA, htmlPage(503), htmlPage(503), text('third'), text(), text());
    begin();
    begin();
    const { call } = begin();
    await pass(0);
    expect(call).toMatchObject({ settledAtMs: 0, value: 'third' });
    await pass(1000);
    expect(dwd.sent).toHaveLength(5);
  });
});

describe('the time limits', () => {
  it('end a request without an answer at the limit for one request, and it is not repeated', async () => {
    dwd.answer(OPENDATA, never);
    const { call } = begin();
    await pass(14_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'upstream_timeout', retryable: true, source: 'hourly_archive' },
        message: 'Archive of hourly measurements: DWD did not finish answering in time.',
      },
      settledAtMs: 15_000,
    });
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
    await pass(25_000);
    expect(dwd.sent).toHaveLength(1);
    expect(statusOf('hourly_archive')?.lastFailure?.reason).toBe('upstream_timeout');
  });

  it('hold while the body is read', async () => {
    dwd.answer(OPENDATA, streamed([new Uint8Array(3)], { ending: 'stall' }).answer);
    const { call } = begin();
    await pass(14_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 15_000,
    });
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
  });

  it('leave a retry only what is left of the call', async () => {
    dwd.answer(OPENDATA, delayed(14_000, htmlPage(503)), never);
    const { call } = begin({}, { requestMs: 15_000, totalMs: 20_000 });
    await pass(19_999);
    expect(sentAt()).toEqual([0, 15_000]);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 20_000,
    });
  });

  it('count the time in the queue: a request sent late has only the rest', async () => {
    dwd.answer(OPENDATA, delayed(30_000, text()), never, never);
    begin({}, { requestMs: 50_000, totalMs: 52_000 });
    begin({}, { requestMs: 50_000, totalMs: 52_000 });
    const { call } = begin();
    await pass(30_000);
    expect(sentAt()).toEqual([0, 0, 30_000]);
    await pass(9999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 40_000,
    });
  });

  it('end the wait in the queue, and the request is never sent', async () => {
    dwd.answer(OPENDATA, never, never);
    begin({}, { requestMs: 50_000, totalMs: 52_000 });
    begin({}, { requestMs: 50_000, totalMs: 52_000 });
    const { call } = begin({ source: 'uv' });
    await pass(39_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { code: JsonRpcErrorCode.RateLimited, data: { reason: 'server_busy' } },
      settledAtMs: 40_000,
    });
    await pass(12_000);
    expect(dwd.sent).toHaveLength(2);
    expect(statusOf('uv')).not.toHaveProperty('lastFailure');
  });

  it('stop a call that has no time left before anything is sent', async () => {
    const own = startCall();
    await pass(40_000);
    const request: DwdRequest<string> = {
      limit: 'hourly_zip',
      parse: (body) => body.utf8(),
      path: '/file',
      source: 'normals',
    };
    const call = track(fetchDwd(request, own.deadline));
    await pass(0);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'upstream_timeout', source: 'normals' },
      message: 'Climate normals of the stations: no time was left to ask DWD.',
    });
    expect(dwd.sent).toHaveLength(0);
    expect(statusOf('normals')).not.toHaveProperty('lastFailure');
  });
});

describe('the queues', () => {
  it('let 2 requests through to one host, the others in the order they came', async () => {
    dwd.answer(OPENDATA, delayed(100, text('1')), delayed(200, text('2')), text('3'), text('4'));
    const calls = [begin(), begin(), begin(), begin()].map(({ call }) => call);
    await pass(99);
    expect(dwd.sent).toHaveLength(2);
    await pass(1);
    expect(dwd.sent).toHaveLength(4);
    await pass(100);
    expect(calls.map(({ value }) => value)).toEqual(['1', '2', '3', '4']);
  });

  it('let 4 requests through in all', async () => {
    dwd.answer(OPENDATA, never, delayed(100, text()));
    dwd.answer(CDC, never, never);
    dwd.answer(MAPS, text());
    for (const source of [
      'hourly_archive',
      'hourly_archive',
      'measurements',
      'measurements',
    ] as const) {
      begin({ source });
    }
    const { call } = begin({ source: 'radar' });
    await pass(99);
    expect(dwd.sent.map(({ url }) => url.host)).toEqual([
      'opendata.dwd.de',
      'opendata.dwd.de',
      'cdc.dwd.de',
      'cdc.dwd.de',
    ]);
    await pass(1);
    expect(call).toMatchObject({ settledAtMs: 100, value: 'text' });
  });

  it('keep the requests that wait for a slow host out of the way of the other hosts', async () => {
    dwd.answer(OPENDATA, never, never);
    dwd.answer(CDC, text(), text());
    for (let index = 0; index < 10; index++) begin();
    const first = begin({ source: 'measurements' });
    const second = begin({ source: 'inventory' });
    await pass(0);
    expect([first.call.value, second.call.value]).toEqual(['text', 'text']);
  });

  it('turn away the 31st that would wait for a host, at once', async () => {
    dwd.answer(OPENDATA, ...times(2, never));
    for (let index = 0; index < 31; index++) begin();
    const last = begin();
    const over = begin({ source: 'pollen' });
    await pass(0);
    expect(last.call.status).toBe('pending');
    expect(over.call).toMatchObject({
      error: {
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'server_busy', retryAfter: 1, retryable: true },
        message: 'Too many calls are waiting for DWD. Try again in 1 s.',
      },
      settledAtMs: 0,
    });
    expect(statusOf('pollen')).not.toHaveProperty('lastFailure');
  });

  it('end the wait for one of the 4 places with the call', async () => {
    const long = { requestMs: 50_000, totalMs: 52_000 };
    dwd.answer(OPENDATA, never, never);
    dwd.answer(CDC, never, never);
    for (const source of [
      'hourly_archive',
      'hourly_archive',
      'measurements',
      'measurements',
    ] as const) {
      begin({ source }, long);
    }
    const { call } = begin({ source: 'radar' }, { requestMs: 5000, totalMs: 5000 });
    await pass(4999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { data: { reason: 'server_busy' } },
      settledAtMs: 5000,
    });
    expect(dwd.sent).toHaveLength(4);
  });
});

describe('a cancelled call', () => {
  const cancelled = { code: JsonRpcErrorCode.RequestCancelled };

  it('sends nothing when it was cancelled before', async () => {
    const own = startCall();
    own.cancel();
    const call = track(
      fetchDwd(
        { limit: 'hourly_zip', parse: () => 'text', path: '/file', source: 'bioweather' },
        own.deadline,
      ),
    );
    await pass(0);
    expect(call.error).toMatchObject(cancelled);
    expect(dwd.sent).toHaveLength(0);
    expect(statusOf('bioweather')).not.toHaveProperty('lastFailure');
  });

  it('leaves the queue of its host, and the next one moves up', async () => {
    dwd.answer(OPENDATA, delayed(1000, text()), delayed(1000, text()), text('fourth'));
    begin();
    begin();
    const third = begin({ source: 'bioweather' });
    const fourth = begin();
    await pass(500);
    third.cancel();
    await pass(0);
    expect(third.call).toMatchObject({ error: cancelled, settledAtMs: 500 });
    await pass(500);
    expect(fourth.call.value).toBe('fourth');
    expect(dwd.sent).toHaveLength(3);
    expect(statusOf('bioweather')).not.toHaveProperty('lastFailure');
  });

  it('leaves the queue for the 4 places, and gives its place at the host back', async () => {
    dwd.answer(OPENDATA, never, delayed(1000, text()));
    dwd.answer(CDC, never, never);
    for (const source of [
      'hourly_archive',
      'hourly_archive',
      'measurements',
      'measurements',
    ] as const) {
      begin({ source });
    }
    const waiting = [begin({ source: 'radar' }), begin({ source: 'radar' })];
    await pass(500);
    for (const { cancel } of waiting) cancel();
    await pass(0);
    expect(waiting.map(({ call }) => call)).toMatchObject([
      { error: cancelled, settledAtMs: 500 },
      { error: cancelled, settledAtMs: 500 },
    ]);
    dwd.answer(MAPS, text());
    const next = begin({ source: 'radar' });
    await pass(500);
    expect(next.call.value).toBe('text');
  });

  it('aborts its request in flight and no other', async () => {
    dwd.answer(OPENDATA, never, delayed(1000, text('other')));
    const mine = begin({ source: 'thermal_stress' });
    const other = begin();
    await pass(300);
    expect(dwd.sent[0]?.request.signal.aborted).toBe(false);
    mine.cancel();
    await pass(0);
    expect(mine.call).toMatchObject({ error: cancelled, settledAtMs: 300 });
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true, false]);
    await pass(700);
    expect(other.call.value).toBe('other');
    expect(statusOf('thermal_stress')).not.toHaveProperty('lastFailure');
  });

  it('gives up the wait before the retry', async () => {
    dwd.answer(OPENDATA, htmlPage(503));
    const { call, cancel } = begin({ source: 'thermal_stress' });
    await pass(400);
    expect(call.status).toBe('pending');
    cancel();
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 400 });
    await pass(40_000);
    expect(dwd.sent).toHaveLength(1);
    expect(statusOf('thermal_stress')).not.toHaveProperty('lastFailure');
  });

  it('aborts its request while the body is read', async () => {
    dwd.answer(OPENDATA, streamed([new Uint8Array(3)], { ending: 'stall' }).answer);
    const { call, cancel } = begin({ source: 'thermal_stress' });
    await pass(400);
    cancel();
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 400 });
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
    expect(statusOf('thermal_stress')).not.toHaveProperty('lastFailure');
  });

  it('ends as cancelled when its answer turns out to be broken afterwards', async () => {
    dwd.answer(OPENDATA, text());
    const { call, cancel } = begin({
      parse: () =>
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('broken')), 100)),
      source: 'thermal_stress',
    });
    await pass(50);
    cancel();
    await pass(50);
    expect(call.error).toMatchObject(cancelled);
    expect(statusOf('thermal_stress')).not.toHaveProperty('lastFailure');
  });
});
