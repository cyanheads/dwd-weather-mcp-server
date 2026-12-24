/**
 * @fileoverview Small files of DWD's file servers, which are asked for a second time when no answer has come after 8 s:
 * they usually arrive in 2 to 5 s, so the connection is stuck. The first answer counts.
 * @module tests/services/dwd/dwd-client-again.test
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type DwdRequest,
  fetchDwd,
  fetchDwdIfChanged,
  fetchDwdIfPresent,
} from '@/services/dwd/dwd-client.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { delayed, never, noConnection, streamed, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall, type TestCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();
const dwd = useFakeDwd();

const OPENDATA = 'opendata.dwd.de/file';
const started: TestCall[] = [];

function begin(more: Partial<DwdRequest<string>> = {}) {
  const own = startCall({ requestMs: 20_000, totalMs: 40_000 });
  started.push(own);
  const request: DwdRequest<string> = {
    limit: 'text_file',
    parse: (body) => body.utf8(),
    path: '/file',
    source: 'reports',
    ...more,
  };
  return { call: track(fetchDwd(request, own.deadline)), cancel: own.cancel };
}

afterEach(async () => {
  for (const { cancel } of started.splice(0)) cancel();
  await pass(0);
  expect(vi.getTimerCount(), 'timers left running after every call has ended').toBe(0);
});

const sentAt = () => dwd.sent.map(({ atMs }) => atMs);
const aborted = () => dwd.sent.map(({ request }) => request.signal.aborted);

describe('a small file', () => {
  it('is asked for once when it arrives within 8 s', async () => {
    dwd.answer(OPENDATA, delayed(7999, new Response('first')));
    const { call } = begin();
    await pass(7999);
    expect(call).toMatchObject({ settledAtMs: 7999, value: 'first' });
    expect(vi.getTimerCount()).toBe(0);
    await pass(40_000);
    expect(sentAt()).toEqual([0]);
  });

  it.each([
    ['no answer comes', never],
    ['its body stops half-way', streamed([new Uint8Array(3)], { ending: 'stall' }).answer],
  ])(
    'is asked for again after 8 s when %s, and the new answer ends the stuck request',
    async (_what, stuck) => {
      dwd.answer(OPENDATA, stuck, delayed(3000, new Response('second')));
      const { call } = begin();
      await pass(8000);
      expect(sentAt()).toEqual([0, 8000]);
      expect(aborted()).toEqual([false, false]);
      await pass(3000);
      expect(call).toMatchObject({ settledAtMs: 11_000, value: 'second' });
      expect(aborted()[0]).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('is taken from the first request when that answers after all', async () => {
    dwd.answer(OPENDATA, delayed(9000, new Response('first')), never);
    const { call } = begin();
    await pass(9000);
    expect(call).toMatchObject({ settledAtMs: 9000, value: 'first' });
    expect(aborted()[1]).toBe(true);
  });

  it('gives its place to those that wait when it is stuck, its second request included', async () => {
    dwd.answer(OPENDATA, never, never);
    dwd.answer('opendata.dwd.de/other', delayed(1000, new Response('other')));
    dwd.answer('opendata.dwd.de/third', new Response('third'));
    begin();
    begin();
    const other = begin({ path: '/other' });
    const third = begin({ path: '/third' });
    // Asked for in turn: the two that waited first, and then the stuck ones again.
    dwd.answer(OPENDATA, never, never);
    await pass(9000);
    expect(other.call).toMatchObject({ settledAtMs: 9000, value: 'other' });
    expect(third.call).toMatchObject({ settledAtMs: 8000, value: 'third' });
    expect(sentAt()).toEqual([0, 0, 8000, 8000, 8000, 9000]);
  });

  it('that arrives gives its place back at once', async () => {
    dwd.answer(OPENDATA, delayed(500, new Response('1')), delayed(500, new Response('2')));
    dwd.answer('opendata.dwd.de/other', new Response('other'));
    begin();
    begin();
    const other = begin({ path: '/other' });
    await pass(500);
    expect(other.call).toMatchObject({ settledAtMs: 500, value: 'other' });
  });

  it('gives both places at the host back once it has its answer', async () => {
    dwd.answer(OPENDATA, never, new Response('second'), ...[1, 2].map(() => new Response('next')));
    begin();
    await pass(8000);
    const next = [begin(), begin()];
    await pass(0);
    expect(next.map(({ call }) => call.value)).toEqual(['next', 'next']);
  });

  it('counts as unchanged or not there as soon as the second request says so', async () => {
    const parse = (body: { utf8: () => string }) => body.utf8();
    const file = { limit: 'text_file', parse, source: 'reports' } as const;
    dwd.answer('opendata.dwd.de/known', never, new Response(null, { status: 304 }));
    dwd.answer('opendata.dwd.de/gone', never, htmlPage(404));
    const own = startCall({ requestMs: 20_000, totalMs: 40_000 });
    started.push(own);
    const known = track(fetchDwdIfChanged({ ...file, path: '/known' }, '"1"', own.deadline));
    await pass(8000);
    expect(known).toMatchObject({ settledAtMs: 8000, value: { changed: false } });
    const gone = track(fetchDwdIfPresent({ ...file, path: '/gone' }, own.deadline));
    await pass(8000);
    expect(gone).toMatchObject({ settledAtMs: 16_000, status: 'resolved', value: undefined });
    expect(aborted().filter(Boolean)).toHaveLength(4);
  });

  it('is never asked for more than twice', async () => {
    dwd.answer(OPENDATA, never, never);
    const { call } = begin();
    await pass(27_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout', source: 'reports' } },
      settledAtMs: 28_000,
    });
    expect(sentAt()).toEqual([0, 8000]);
  });

  it.each([
    ['1 s after a failed connection', noConnection, 1000],
    [
      'after the pause that DWD asks for, although that is longer than 8 s',
      htmlPage(429, 'Too Many Requests', { 'Retry-After': '20' }),
      20_000,
    ],
  ])('is asked for again %s', async (_when, failure, atMs) => {
    dwd.answer(OPENDATA, failure, new Response('second'));
    const { call } = begin();
    await pass(atMs - 1);
    expect(sentAt()).toEqual([0]);
    await pass(1);
    expect(call).toMatchObject({ settledAtMs: atMs, value: 'second' });
  });

  it('is asked for no more once the call was cancelled', async () => {
    dwd.answer(OPENDATA, never);
    const { cancel } = begin();
    await pass(7999);
    cancel();
    await pass(40_000);
    expect(sentAt()).toEqual([0]);
  });
});

describe('an answer that may take longer than 8 s when all is well is asked for once', () => {
  it.each<[string, string, Partial<DwdRequest<string>>]>([
    ['an archive of measurements', OPENDATA, { limit: 'hourly_zip', source: 'hourly_archive' }],
    ['the climate server', 'cdc.dwd.de/file', { limit: 'map_answer', source: 'measurements' }],
    ['the radar', 'maps.dwd.de/file', { limit: 'map_answer', source: 'radar' }],
  ])('%s', async (_what, address, request) => {
    dwd.answer(address, delayed(19_000, new Response('late')));
    const { call } = begin(request);
    await pass(19_000);
    expect(call.value).toBe('late');
    expect(sentAt()).toEqual([0]);
  });
});
