/**
 * @fileoverview Values that many calls share. The loads go through the real client to a fake `fetch`, so that a test
 * sees whether the request itself went on or was aborted.
 * @module tests/services/dwd/shared-load.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeadlineLimits } from '@/services/dwd/deadline.js';
import { fetchDwd, fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import {
  abortSharedLoads,
  freshFor,
  nextClimateUpdate,
  SharedLoad,
  type SharedLoadOptions,
} from '@/services/dwd/shared-load.js';
import { type DwdSource, listSourceStatus } from '@/services/dwd/source-status.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { delayed, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

const MINUTE = 60_000;
const A = 'opendata.dwd.de/a';
const cancelled = { code: JsonRpcErrorCode.RequestCancelled };
const at = (time: string) => new Date(`2026-12-24T${time}Z`);

const unhandled: unknown[] = [];
const noteUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

beforeEach(() => {
  process.on('unhandledRejection', noteUnhandled);
});

afterEach(async () => {
  await abortSharedLoads();
  await pass(0);
  process.off('unhandledRejection', noteUnhandled);
  expect(unhandled.splice(0), 'rejections that nothing handled').toEqual([]);
  expect(vi.getTimerCount(), 'timers left running after every load has ended').toBe(0);
});

/** Files under `/<key>`, asked for once however slow they are, fresh for 10 minutes and served for up to 60 when they cannot be refreshed. */
function sharedFiles(options: Partial<SharedLoadOptions<string>> = {}) {
  const { source = 'hourly_archive' } = options;
  const files = new SharedLoad<string>({
    freshUntil: freshFor(10 * MINUTE),
    keepOldForMs: 60 * MINUTE,
    load: (key, deadline) =>
      fetchDwd(
        { limit: 'hourly_zip', parse: (body) => body.utf8(), path: `/${key}`, source },
        deadline,
      ),
    maxEntries: 3,
    refresh: 'wait',
    source,
    ...options,
  });
  return {
    files,
    /** Asks for a file in a call of its own. */
    ask(key = 'a', limits?: DeadlineLimits) {
      const own = startCall(limits);
      return { call: track(files.get(key, own.deadline)), ...own };
    },
  };
}

const text = (value: string) => new Response(value);
const aborted = () => dwd.sent.map(({ request }) => request.signal.aborted);
const statusOf = (source: DwdSource) => listSourceStatus().find((row) => row.source === source);

describe('a load', () => {
  it('is shared by everyone who asks while it runs, and dated by its start', async () => {
    dwd.answer(A, delayed(3000, text('new')));
    const files = sharedFiles();
    const first = files.ask();
    await pass(1000);
    const second = files.ask();
    await pass(2000);
    const value = { loadedAt: at('09:00:00'), stale: false, value: 'new' };
    expect(first.call).toMatchObject({ settledAtMs: 3000, value });
    expect(second.call).toMatchObject({ settledAtMs: 3000, value });
    expect(dwd.sent).toHaveLength(1);
  });

  it('runs once for each key', async () => {
    dwd.answer(A, text('of a'));
    dwd.answer('opendata.dwd.de/b', text('of b'));
    const files = sharedFiles();
    const calls = [files.ask('a'), files.ask('b')];
    await pass(0);
    expect(calls.map(({ call }) => call.value?.value)).toEqual(['of a', 'of b']);
  });

  it('goes on for the others when one caller cancels', async () => {
    dwd.answer(A, delayed(3000, text('new')));
    const files = sharedFiles();
    const beginner = files.ask();
    const other = files.ask();
    await pass(1000);
    beginner.cancel();
    await pass(0);
    expect(beginner.call).toMatchObject({ error: cancelled, settledAtMs: 1000 });
    expect(aborted()).toEqual([false]);
    await pass(2000);
    expect(other.call.value?.value).toBe('new');
  });

  it('is aborted when its last caller cancels, and the next caller begins a new one', async () => {
    dwd.answer(A, never, text('second'));
    const files = sharedFiles({ source: 'pollen' });
    const calls = [files.ask(), files.ask()];
    await pass(1000);
    calls[0]?.cancel();
    await pass(1000);
    expect(aborted()).toEqual([false]);
    calls[1]?.cancel();
    await pass(0);
    expect(aborted()).toEqual([true]);
    expect(calls.map(({ call }) => call)).toMatchObject([
      { error: cancelled, settledAtMs: 1000 },
      { error: cancelled, settledAtMs: 2000 },
    ]);
    expect(statusOf('pollen')).not.toHaveProperty('lastFailure');

    const next = files.ask();
    await pass(0);
    expect(next.call.value?.value).toBe('second');
  });

  it('serves a caller who comes at the moment the last one cancels', async () => {
    dwd.answer(A, delayed(3000, text('new')));
    const files = sharedFiles();
    const leaving = files.ask();
    await pass(1000);
    leaving.cancel();
    const coming = files.ask();
    await pass(2000);
    expect(leaving.call.error).toMatchObject(cancelled);
    expect(coming.call.value?.value).toBe('new');
  });

  it('leaves nothing running for a caller who had cancelled before', async () => {
    dwd.answer(A, never);
    const own = startCall();
    own.cancel();
    const files = new SharedLoad<string>({
      freshUntil: freshFor(MINUTE),
      keepOldForMs: MINUTE,
      load: (_key, deadline) =>
        fetchDwd(
          { limit: 'hourly_zip', parse: () => 'text', path: '/a', source: 'hourly_archive' },
          deadline,
        ),
      maxEntries: 1,
      refresh: 'wait',
      source: 'hourly_archive',
    });
    const call = track(files.get('a', own.deadline));
    await pass(0);
    expect(call).toMatchObject({ error: cancelled, settledAtMs: 0 });
    expect(aborted()).not.toContain(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('that was given up does not replace a newer value when it ends after all', async () => {
    const answers = [
      () => new Promise<string>((resolve) => setTimeout(() => resolve('given up'), 2000)),
      () => Promise.resolve('newer'),
    ];
    const files = sharedFiles({ load: () => answers.shift()?.() ?? Promise.reject(new Error()) });
    const first = files.ask();
    await pass(500);
    first.cancel();
    await pass(500);
    files.ask();
    await pass(2000);
    const later = files.ask();
    await pass(0);
    expect(later.call.value).toEqual({
      loadedAt: at('09:00:01'),
      stale: false,
      value: 'newer',
    });
  });

  it('that failed fails for everyone who waited, and is not kept', async () => {
    dwd.answer(A, delayed(500, htmlPage(500)), text('second'));
    const files = sharedFiles();
    const calls = [files.ask(), files.ask()];
    await pass(500);
    for (const { call } of calls) {
      expect(call).toMatchObject({
        error: { data: { reason: 'upstream_unavailable' } },
        settledAtMs: 500,
      });
    }
    const next = files.ask();
    await pass(0);
    expect(next.call.value?.value).toBe('second');
  });
});

describe('a caller whose time runs out', () => {
  it('gets upstream_timeout, while the load goes on for the next call', async () => {
    dwd.answer(A, delayed(20_000, text('new')));
    const files = sharedFiles();
    const first = files.ask();
    await pass(14_999);
    expect(first.call.status).toBe('pending');
    await pass(1);
    expect(first.call).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'upstream_timeout', source: 'hourly_archive' },
        message: 'Archive of hourly measurements: DWD did not finish answering in time.',
      },
      settledAtMs: 15_000,
    });
    const second = files.ask();
    await pass(5000);
    expect(second.call).toMatchObject({ settledAtMs: 20_000, value: { value: 'new' } });
    expect(dwd.sent).toHaveLength(1);
  });

  it('finds the value on a repeated call even if nobody waited for it to arrive', async () => {
    dwd.answer(A, delayed(20_000, text('new')));
    const files = sharedFiles();
    files.ask();
    await pass(30_000);
    const repeated = files.ask();
    await pass(0);
    expect(repeated.call).toMatchObject({
      settledAtMs: 30_000,
      value: { loadedAt: at('09:00:00'), stale: false, value: 'new' },
    });
  });

  it('keeps the load running even when another caller cancels after it', async () => {
    dwd.answer(A, delayed(20_000, text('new')));
    const files = sharedFiles();
    files.ask();
    await pass(15_000);
    const second = files.ask();
    await pass(1000);
    second.cancel();
    await pass(0);
    expect(aborted()).toEqual([false]);
    await pass(4000);
    const third = files.ask();
    await pass(0);
    expect(third.call.value?.value).toBe('new');
  });

  it('waits no longer than what is left of the call', async () => {
    dwd.answer(A, delayed(20_000, text('new')));
    const { call } = sharedFiles().ask('a', { requestMs: 15_000, totalMs: 4000 });
    await pass(4000);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_timeout' } },
      settledAtMs: 4000,
    });
  });

  it('still gets a kept value', async () => {
    dwd.answer(A, text('new'));
    const files = sharedFiles();
    files.ask();
    await pass(0);
    const late = files.ask('a', { requestMs: 0, totalMs: 0 });
    await pass(0);
    expect(late.call.value?.value).toBe('new');
  });

  it.each([
    ['60 s', {}, 60_000],
    ['the time its owner set', { mostLoadMs: 25_000 }, 25_000],
  ])('does not keep a load alive beyond %s', async (_what, options, endsAt) => {
    dwd.answer(A, never, text('second'));
    const files = sharedFiles(options);
    files.ask();
    await pass(endsAt - 1);
    expect(aborted()).toEqual([false]);
    await pass(1);
    expect(aborted()).toEqual([true]);
    const next = files.ask();
    await pass(0);
    expect(next.call.value?.value).toBe('second');
  });
});

describe('a kept value', () => {
  it('is served without a request until it is due, and read again from then on', async () => {
    dwd.answer(A, delayed(2000, text('first')), delayed(2000, text('second')));
    const files = sharedFiles();
    files.ask();
    await pass(10 * MINUTE - 1);
    const before = files.ask();
    await pass(0);
    expect(before.call.value).toEqual({
      loadedAt: at('09:00:00'),
      stale: false,
      value: 'first',
    });
    expect(dwd.sent).toHaveLength(1);

    await pass(1);
    const due = files.ask();
    await pass(2000);
    expect(due.call.value).toEqual({ loadedAt: at('09:10:00'), stale: false, value: 'second' });
  });

  it('is kept for good when it has no date', async () => {
    dwd.answer('cdc.dwd.de/a', text('first'));
    const files = sharedFiles({ freshUntil: () => undefined, source: 'state_outlines' });
    files.ask();
    await pass(400 * 24 * 60 * MINUTE);
    const later = files.ask();
    await pass(0);
    expect(later.call.value).toMatchObject({ stale: false, value: 'first' });
    expect(statusOf('state_outlines')).not.toHaveProperty('nextUpdateAt');
  });

  it('is due by the time its load began, when DWD published something new while it ran', async () => {
    vi.setSystemTime(at('10:14:50'));
    dwd.answer(A, delayed(20_000, text('old')), text('new'));
    const files = sharedFiles({ freshUntil: nextClimateUpdate, source: 'normals' });
    const first = files.ask('a', { requestMs: 50_000, totalMs: 52_000 });
    await pass(20_000);
    expect(first.call.value).toEqual({ loadedAt: at('10:14:50'), stale: false, value: 'old' });
    expect(statusOf('normals')?.nextUpdateAt).toEqual(at('10:15:00'));

    const second = files.ask();
    await pass(0);
    expect(second.call.value).toEqual({ loadedAt: at('10:15:10'), stale: false, value: 'new' });
    expect(statusOf('normals')?.nextUpdateAt).toEqual(at('14:15:00'));
  });

  it('makes room when there are too many: the one unused for the longest time goes', async () => {
    for (const key of ['a', 'b', 'c', 'd']) dwd.answer(`opendata.dwd.de/${key}`, text(key));
    const files = sharedFiles();
    for (const key of ['a', 'b', 'c', 'a', 'd']) {
      files.ask(key);
      await pass(1000);
    }
    expect(dwd.sent).toHaveLength(4);

    for (const key of ['a', 'c', 'd']) files.ask(key);
    await pass(0);
    expect(dwd.sent).toHaveLength(4);
    dwd.answer('opendata.dwd.de/b', text('again'));
    const dropped = files.ask('b');
    await pass(0);
    expect(dropped.call.value?.value).toBe('again');
  });

  it('makes room when all together are too large, and a value too large alone is served and not kept', async () => {
    dwd.answer('opendata.dwd.de/a', text('aaaa'), text('aaaa'));
    dwd.answer('opendata.dwd.de/b', text('bbbb'));
    dwd.answer('opendata.dwd.de/c', text('cccc'));
    dwd.answer('opendata.dwd.de/d', text('d'.repeat(11)), text('d'.repeat(11)));
    const files = sharedFiles({ maxSize: { bytes: 10, sizeOf: (value) => value.length } });
    const askAll = async (...keys: string[]) => {
      for (const key of keys) {
        const { call } = files.ask(key);
        await pass(0);
        expect(call.status).toBe('resolved');
      }
      return dwd.sent.length;
    };
    expect(await askAll('a', 'b', 'a', 'b')).toBe(2);
    // The first one was used longest ago.
    expect(await askAll('c', 'b', 'c')).toBe(3);
    expect(await askAll('a')).toBe(4);
    expect(await askAll('d', 'd')).toBe(6);
  });

  it('is handed to its refresh, which may give it back as unchanged', async () => {
    const etag = '"5270c-65812a8a1d3c0"';
    dwd.answer(
      A,
      new Response('first', { headers: { ETag: etag } }),
      new Response(null, { status: 304 }),
    );
    const files = new SharedLoad<{ etag?: string; text: string }>({
      freshUntil: freshFor(10 * MINUTE),
      keepOldForMs: 60 * MINUTE,
      load: async (key, deadline, previous) => {
        const answer = await fetchDwdIfChanged(
          {
            limit: 'hourly_zip',
            parse: (body) => body.utf8(),
            path: `/${key}`,
            source: 'hourly_archive',
          },
          previous?.value.etag,
          deadline,
        );
        if (answer.changed) return { etag: answer.etag ?? '', text: answer.value };
        if (!previous) throw new Error('unchanged since when?');
        return previous.value;
      },
      maxEntries: 1,
      refresh: 'wait',
      source: 'hourly_archive',
    });
    track(files.get('a', startCall().deadline));
    await pass(15 * MINUTE);
    const refreshed = track(files.get('a', startCall().deadline));
    await pass(0);
    expect(dwd.sent[1]?.request.headers.get('if-none-match')).toBe(etag);
    expect(refreshed.value).toEqual({
      loadedAt: at('09:15:00'),
      stale: false,
      value: { etag, text: 'first' },
    });
    const later = track(files.get('a', startCall().deadline));
    await pass(9 * MINUTE);
    expect(later.value?.stale).toBe(false);
    expect(dwd.sent).toHaveLength(2);
  });
});

/** A value of 09:00 that is out of date, 15 minutes later, and whose refresh will be answered with `refresh`. */
async function withOldValue(
  options: Partial<SharedLoadOptions<string>>,
  ...refresh: Parameters<typeof dwd.answer>[1][]
) {
  dwd.answer(A, text('old'), ...refresh);
  const files = sharedFiles(options);
  files.ask();
  await pass(15 * MINUTE);
  return files;
}
const NOW_MS = 15 * MINUTE;
const OLD = { loadedAt: at('09:00:00'), stale: true, value: 'old' };

describe('an old value whose callers wait for the new one', () => {
  it('keeps refreshing for another caller after one waiter leaves with the old copy', async () => {
    const files = await withOldValue({ reportRefreshFailure: true }, delayed(4000, text('new')));
    const early = files.ask('a', { requestMs: 1000, totalMs: 1000 });
    const patient = files.ask();
    await pass(1000);
    expect(early.call.value).toEqual({ ...OLD, refreshFailed: true });
    expect([...early.deadline.fallbacks]).toEqual([['hourly_archive', at('09:00:00')]]);
    expect(patient.call.status).toBe('pending');
    await pass(3000);
    expect(patient.call.value).toEqual({ loadedAt: at('09:15:00'), stale: false, value: 'new' });
    expect(patient.deadline.fallbacks.size).toBe(0);
    expect(dwd.sent).toHaveLength(2);
  });

  it('reports a hanging refresh to each timed-out caller without marking the copy for a waiter that succeeds', async () => {
    const files = await withOldValue(
      { mostLoadMs: 60_000, reportRefreshFailure: true },
      delayed(40_000, text('new')),
    );
    const first = files.ask('a', { requestMs: 15_000, totalMs: 15_000 });
    await pass(15_000);
    expect(first.call.value).toEqual({ ...OLD, refreshFailed: true });
    expect([...first.deadline.fallbacks]).toEqual([['hourly_archive', at('09:00:00')]]);

    const second = files.ask('a', { requestMs: 15_000, totalMs: 15_000 });
    await pass(15_000);
    expect(second.call.value).toEqual({ ...OLD, refreshFailed: true });
    expect([...second.deadline.fallbacks]).toEqual([['hourly_archive', at('09:00:00')]]);

    const third = files.ask('a', { requestMs: 20_000, totalMs: 20_000 });
    await pass(10_000);
    expect(third.call.value).toEqual({ loadedAt: at('09:15:00'), stale: false, value: 'new' });
    expect(third.deadline.fallbacks.size).toBe(0);
    expect(dwd.sent).toHaveLength(2);
  });

  it('is replaced by it', async () => {
    const files = await withOldValue({}, delayed(3000, text('new')));
    const { call } = files.ask();
    await pass(2999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value).toEqual({ loadedAt: at('09:15:00'), stale: false, value: 'new' });
  });

  it('is served as old when the refresh fails, and the failure is noted', async () => {
    const files = await withOldValue({ source: 'uv' }, delayed(500, htmlPage(500)), text('new'));
    const { call } = files.ask();
    await pass(500);
    expect(call).toMatchObject({
      settledAtMs: NOW_MS + 500,
      value: { ...OLD, refreshFailed: true },
    });
    expect(statusOf('uv')?.lastFailure).toEqual({
      at: at('09:15:00.500'),
      reason: 'upstream_unavailable',
    });
    const next = files.ask();
    await pass(0);
    expect(next.call.value).toMatchObject({ stale: false, value: 'new' });
  });

  it('is served as old when the time runs out, and the refresh goes on', async () => {
    const files = await withOldValue({}, delayed(20_000, text('new')));
    const { call } = files.ask();
    await pass(15_000);
    expect(call).toMatchObject({
      settledAtMs: NOW_MS + 15_000,
      value: { ...OLD, refreshFailed: true },
    });
    await pass(5000);
    const next = files.ask();
    await pass(0);
    expect(next.call.value).toMatchObject({ stale: false, value: 'new' });
    expect(dwd.sent).toHaveLength(2);
  });

  it('is not served to a caller who cancels, and the refresh ends', async () => {
    const files = await withOldValue({}, never);
    const { call, cancel } = files.ask();
    await pass(1000);
    cancel();
    await pass(0);
    expect(call.error).toMatchObject(cancelled);
    expect(aborted()[1]).toBe(true);
  });

  it('does not hide a fault of this server', async () => {
    let fails = false;
    const files = sharedFiles({
      load: () => {
        if (fails) throw new TypeError('x is not a function');
        return Promise.resolve('old');
      },
    });
    files.ask();
    await pass(15 * MINUTE);
    fails = true;
    const { call } = files.ask();
    await pass(0);
    expect(call.error).toBeInstanceOf(TypeError);
  });

  it.each([
    [60 * MINUTE - 1, true],
    [60 * MINUTE, false],
  ])('may be served at an age of %i ms: %s', async (ageMs, served) => {
    dwd.answer(A, text('old'), htmlPage(500));
    const files = sharedFiles();
    files.ask();
    await pass(ageMs);
    const { call } = files.ask();
    await pass(0);
    if (served) expect(call.value).toEqual({ ...OLD, refreshFailed: true });
    else expect(call.error).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('is no old value while it is not due, however old it is', async () => {
    dwd.answer(A, text('old'));
    const files = sharedFiles({ freshUntil: freshFor(120 * MINUTE) });
    files.ask();
    await pass(119 * MINUTE);
    const { call } = files.ask();
    await pass(0);
    expect(call.value).toMatchObject({ stale: false, value: 'old' });
  });
});

describe('an old value that is refreshed in the background', () => {
  const background = { refresh: 'background' } as const;

  it('keeps a failure local to its copy, including after eviction and explicit removal', async () => {
    dwd.answer(A, text('a'), htmlPage(500), htmlPage(500), text('a2'), htmlPage(500), text('a3'));
    dwd.answer('opendata.dwd.de/b', text('b'), text('b2'));
    const { ask, files } = sharedFiles({
      ...background,
      reportRefreshFailure: true,
      maxEntries: 1,
    });
    ask();
    await pass(11 * MINUTE);
    const started = ask();
    await pass(0);
    expect(started.deadline.fallbacks.size).toBe(0);
    const failed = ask();
    await pass(0);
    expect(failed.deadline.fallbacks.get('hourly_archive')).toEqual(at('09:00:00'));
    files.drop('a');
    const replaced = ask();
    await pass(11 * MINUTE);
    expect(replaced.call.value).toEqual({ loadedAt: at('09:11:00'), stale: false, value: 'a2' });
    const retry = ask();
    await pass(0);
    expect(retry.call.value).not.toHaveProperty('refreshFailed');
    const other = ask('b');
    await pass(11 * MINUTE);
    expect(other.deadline.fallbacks.size).toBe(0);
    const otherRetry = ask('b');
    await pass(0);
    expect(otherRetry.call.value).not.toHaveProperty('refreshFailed');
    const evicted = ask();
    await pass(0);
    expect(evicted.call.value).toEqual({ loadedAt: at('09:33:00'), stale: false, value: 'a3' });
  });

  it('carries the oldest failed dependency to every waiter and later hit of a derived value', async () => {
    dwd.answer(A, text('a'), htmlPage(500), text('a2'));
    dwd.answer('opendata.dwd.de/b', text('b'), htmlPage(500), text('b2'));
    const inner = sharedFiles({ reportRefreshFailure: true });
    inner.ask();
    await pass(MINUTE);
    inner.ask('b');
    await pass(11 * MINUTE);
    const derived = sharedFiles({
      source: 'measurements',
      load: async (_key, deadline) => {
        const rows = await Promise.all(['b', 'a'].map((key) => inner.files.get(key, deadline)));
        return rows.map(({ value }) => value).join(' ');
      },
    });
    const calls = Array.from({ length: 32 }, () => derived.ask());
    await pass(0);
    calls.push(derived.ask());
    await pass(0);
    for (const { call, deadline } of calls) {
      expect(call.value).toMatchObject({ stale: false, value: 'b a' });
      expect([...deadline.fallbacks]).toEqual([['hourly_archive', at('09:00:00')]]);
    }
    expect(dwd.sent).toHaveLength(4);
    await pass(11 * MINUTE);
    const newer = derived.ask();
    await pass(0);
    expect(newer.call.value?.value).toBe('b2 a2');
    expect(newer.deadline.fallbacks.size).toBe(0);
  });

  it('is served at once, marked as old, until the one refresh is through', async () => {
    const files = await withOldValue(background, delayed(3000, text('new')));
    const first = files.ask();
    await pass(1000);
    const second = files.ask();
    await pass(0);
    expect(first.call).toMatchObject({ settledAtMs: NOW_MS, value: OLD });
    expect(second.call).toMatchObject({ settledAtMs: NOW_MS + 1000, value: OLD });
    await pass(2000);
    const third = files.ask();
    await pass(0);
    expect(third.call.value).toEqual({ loadedAt: at('09:15:00'), stale: false, value: 'new' });
    expect(dwd.sent).toHaveLength(2);
  });

  it('is refreshed even when the caller cancels right after', async () => {
    const files = await withOldValue(background, delayed(3000, text('new')));
    const { cancel } = files.ask();
    await pass(100);
    cancel();
    await pass(2900);
    const next = files.ask();
    await pass(0);
    expect(next.call.value).toMatchObject({ stale: false, value: 'new' });
  });

  it('stays quiet while a background refresh hangs, and notes failure only after the load times out', async () => {
    const files = await withOldValue(
      { ...background, reportRefreshFailure: true },
      never,
      never,
      never,
    );
    const first = files.ask();
    await pass(30_000);
    const second = files.ask();
    await pass(0);
    expect(first.call.value).toEqual(OLD);
    expect(first.deadline.fallbacks.size).toBe(0);
    expect(second.call.value).toEqual(OLD);
    expect(second.deadline.fallbacks.size).toBe(0);

    await pass(30_000);
    const afterTimeout = files.ask();
    await pass(0);
    expect(afterTimeout.call.value).toEqual({ ...OLD, refreshFailed: true });
    expect([...afterTimeout.deadline.fallbacks]).toEqual([['hourly_archive', at('09:00:00')]]);
  });

  it('stays, marked as old, when the refresh fails, and the next caller sets off another', async () => {
    const files = await withOldValue(background, htmlPage(500), text('new'));
    files.ask();
    await pass(1000);
    const second = files.ask();
    await pass(0);
    expect(second.call.value).toEqual({ ...OLD, refreshFailed: true });
    const third = files.ask();
    await pass(0);
    expect(third.call.value).toMatchObject({ stale: false, value: 'new' });
  });

  it('is waited for once it is too old to be served', async () => {
    dwd.answer(A, text('old'), delayed(3000, text('new')));
    const files = sharedFiles(background);
    files.ask();
    await pass(60 * MINUTE);
    const { call } = files.ask();
    await pass(2999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value).toMatchObject({ stale: false, value: 'new' });
  });
});

describe('shutdown', () => {
  it('aborts every running load, waited for or not, and is done when all have ended', async () => {
    const waited = sharedFiles();
    const kept = await withOldValue({ refresh: 'background' }, never);
    kept.ask();
    dwd.answer('opendata.dwd.de/b', never);
    const { call } = waited.ask('b');
    await pass(1000);
    expect(aborted()).toEqual([false, false, false]);

    const done = track(abortSharedLoads());
    await pass(0);
    expect(done.status).toBe('resolved');
    expect(aborted().slice(1)).toEqual([true, true]);
    expect(call.error).toMatchObject(cancelled);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for a load that takes a moment to end', async () => {
    const files = sharedFiles({
      load: (_key, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => setTimeout(() => reject(signal.reason), 200));
        }),
    });
    files.ask();
    const done = track(abortSharedLoads());
    await pass(199);
    expect(done.status).toBe('pending');
    await pass(1);
    expect(done.status).toBe('resolved');
  });

  it('has nothing to do when nothing runs', async () => {
    const done = track(abortSharedLoads());
    await pass(0);
    expect(done.status).toBe('resolved');
  });
});

describe('nextClimateUpdate', () => {
  it.each([
    ['2026-12-24T00:00:00.000Z', '2026-12-24T10:15:00.000Z'],
    ['2026-12-24T10:14:59.999Z', '2026-12-24T10:15:00.000Z'],
    ['2026-12-24T10:15:00.000Z', '2026-12-24T14:15:00.000Z'],
    ['2026-12-24T14:14:59.999Z', '2026-12-24T14:15:00.000Z'],
    ['2026-12-24T14:15:00.000Z', '2026-12-24T20:15:00.000Z'],
    ['2026-12-24T20:14:59.999Z', '2026-12-24T20:15:00.000Z'],
    ['2026-12-24T20:15:00.000Z', '2026-12-25T10:15:00.000Z'],
    ['2026-12-24T23:59:59.999Z', '2026-12-25T10:15:00.000Z'],
    ['2026-12-31T22:00:00.000Z', '2027-01-01T10:15:00.000Z'],
    ['2028-02-28T21:00:00.000Z', '2028-02-29T10:15:00.000Z'],
    // The days on which clocks change in Germany: DWD's times are in UTC.
    ['2026-03-29T00:30:00.000Z', '2026-03-29T10:15:00.000Z'],
    ['2026-10-25T00:30:00.000Z', '2026-10-25T10:15:00.000Z'],
  ])('after %s is %s', (after_, next) => {
    expect(nextClimateUpdate(new Date(after_)).toISOString()).toBe(next);
  });
});

describe('freshFor', () => {
  it('counts from the start of the load', () => {
    expect(freshFor(90_000)(at('23:59:00'))).toEqual(new Date('2026-12-25T00:00:30Z'));
  });
});
