/**
 * @fileoverview DWD's warning files through the real client over a fake `fetch`: the newest one and those of the last two
 * days. An empty list means "no warning in force", so a file that is damaged, incomplete, undated or old has to end in
 * an error, never in an empty list.
 * @module tests/services/warnings/warning-feed.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CAP_FOLDER,
  capAddress,
  capAnswer,
  capBodyAnswer,
  capDocument,
  capFileName,
  capZip,
} from '../../helpers/cap-file.js';
import { directoryListing, htmlPage } from '../../helpers/dwd-answers.js';
import { delayed, never, noConnection, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, type TrackedCall, track, useFakeClock } from '../../helpers/tracked-call.js';
import { zipFile } from '../../helpers/zip-file.js';

type Feed = typeof import('@/services/warnings/warning-feed.js');
type Language = Parameters<Feed['readNewestWarnings']>[0];
type Snapshot = Awaited<ReturnType<Feed['readNewestWarnings']>>;

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

const MINUTE = 60_000;
/** The limits of `dwd_get_warnings`. */
const LIMITS = { requestMs: 20_000, totalMs: 30_000 };
const NEWEST = capAddress();

/** The feed of a process that has just started, which has read nothing yet. */
let feed: Feed;
let endLoads: () => Promise<void>;
beforeEach(async () => {
  vi.resetModules();
  feed = await import('@/services/warnings/warning-feed.js');
  ({ abortSharedLoads: endLoads } = await import('@/services/dwd/shared-load.js'));
});
afterEach(async () => {
  await endLoads();
  await pass(0);
});

/** Starts a call for the newest file. */
function ask(language: Language = 'en') {
  const { cancel, deadline } = startCall(LIMITS);
  return { call: track(feed.readNewestWarnings(language, deadline)), cancel };
}

/** Asks and lets everything run that needs no time. */
async function answerNow(language?: Language): Promise<TrackedCall<Snapshot>> {
  const { call } = ask(language);
  await pass(0);
  return call;
}

const idsOf = ({ value }: TrackedCall<unknown>) =>
  (value as Snapshot | undefined)?.warnings.map(({ id }) => id);
const askedFor = () => dwd.sent.map(({ url }) => `${url.host}${url.pathname}`);

describe('the newest file', () => {
  it('gives every warning in it and the time DWD wrote it', async () => {
    dwd.answer(NEWEST, capAnswer([{ id: 'a' }, { id: 'b' }]));
    const call = await answerNow();
    expect(call.value).toMatchObject({
      stale: false,
      warnings: [
        { event: 'gale-force gusts', id: 'a' },
        { event: 'gale-force gusts', id: 'b' },
      ],
      writtenAt: new Date('2026-12-24T08:55:00Z'),
    });
  });

  it('that holds no warning is an answer, not a failure', async () => {
    dwd.answer(NEWEST, capAnswer([]));
    expect((await answerNow()).value).toEqual({
      stale: false,
      warnings: [],
      writtenAt: new Date('2026-12-24T08:55:00Z'),
    });
  });

  it('is another one for each language', async () => {
    const languages = ['en', 'de', 'es', 'fr'] as const;
    for (const language of languages) {
      dwd.answer(
        capAddress(language.toUpperCase()),
        capAnswer([{ id: language, language: language === 'de' ? 'de-DE' : language }]),
      );
    }
    const calls = await Promise.all(languages.map((language) => answerNow(language)));
    expect(calls.map(idsOf)).toEqual([['en'], ['de'], ['es'], ['fr']]);
    expect(askedFor()).toEqual(['EN', 'DE', 'ES', 'FR'].map((code) => capAddress(code)));
  });
});

describe('a file that cannot be trusted is an error', () => {
  const good = capZip([capDocument({ id: 'a' }), capDocument({ id: 'b' })]);
  const cutXml = capDocument().slice(0, -40);

  it.each([
    ['an empty body', capBodyAnswer('')],
    ['a zip without its last byte', capBodyAnswer(good.slice(0, -1))],
    ['a zip cut in the middle', capBodyAnswer(good.slice(0, good.byteLength / 2))],
    ['text that is no zip', capBodyAnswer('No warnings.')],
    [
      'one warning cut off among good ones',
      capBodyAnswer(capZip([capDocument({ id: 'a' }), cutXml, capDocument({ id: 'b' })])),
    ],
    [
      'an empty warning among good ones',
      capBodyAnswer(capZip([capDocument({ id: 'a' }), '', capDocument({ id: 'b' })])),
    ],
    [
      'a warning without cells among good ones',
      capAnswer([{ id: 'a' }, { areas: [{ cells: [] }] }]),
    ],
    [
      'something else than a warning among good ones',
      capBodyAnswer(
        zipFile([
          { content: capDocument(), name: 'a.xml' },
          { content: 'read me', name: 'README.txt' },
        ]),
      ),
    ],
    ['the text of another language', capAnswer([{ language: 'de-DE' }])],
    ['no time of writing', capAnswer([], { writtenAt: null })],
    [
      'a time of writing that is no time',
      new Response(capZip([]), { headers: { 'Last-Modified': 'yesterday' } }),
    ],
    ['a claim to be unchanged on the first read', new Response(null, { status: 304 })],
  ])('for %s', async (_what, answer) => {
    dwd.answer(NEWEST, answer);
    const call = await answerNow();
    expect(call).toMatchObject({
      error: {
        code: JsonRpcErrorCode.SerializationError,
        data: { reason: 'upstream_changed' },
      },
      status: 'rejected',
    });
  });

  const statusOfWarnings = async () => {
    const { listSourceStatus } = await import('@/services/dwd/source-status.js');
    return listSourceStatus().find(({ source }) => source === 'warnings');
  };

  it('is noted for data_status, where the error sends the caller', async () => {
    dwd.answer(NEWEST, capBodyAnswer(''));
    await answerNow();
    expect(await statusOfWarnings()).toMatchObject({ lastFailure: { reason: 'upstream_changed' } });
    expect(await statusOfWarnings()).not.toHaveProperty('lastReadAt');
  });

  it('is noted for data_status when it has no time of writing', async () => {
    dwd.answer(NEWEST, capAnswer([], { writtenAt: null }));
    await answerNow();
    expect(await statusOfWarnings()).toMatchObject({ lastFailure: { reason: 'upstream_changed' } });
  });

  it.each([
    ['an HTML page in its place', () => htmlPage(200, 'Maintenance')],
    ['a failed connection', noConnection],
  ])('for %s, after a second try', async (_what, answer) => {
    dwd.answer(NEWEST, answer, answer);
    const { call } = ask();
    await pass(999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call).toMatchObject({
      error: { data: { reason: 'upstream_unavailable', source: 'warnings' } },
      status: 'rejected',
    });
  });

  it.each([404, 504])('for status %i', async (status) => {
    dwd.answer(NEWEST, htmlPage(status));
    expect(await answerNow()).toMatchObject({
      error: { data: { reason: 'upstream_unavailable', source: 'warnings' } },
      status: 'rejected',
    });
  });
});

describe('the age of the newest file', () => {
  it.each([
    ['59 minutes', '2026-12-24T08:01:00Z'],
    ['60 minutes', '2026-12-24T08:00:00Z'],
  ])('may be %s', async (_age, writtenAt) => {
    dwd.answer(NEWEST, capAnswer([], { writtenAt }));
    expect((await answerNow()).value).toEqual({
      stale: false,
      warnings: [],
      writtenAt: new Date(writtenAt),
    });
  });

  it('may not be a millisecond over 60 minutes', async () => {
    await pass(1);
    dwd.answer(NEWEST, capAnswer([], { writtenAt: '2026-12-24T08:00:00Z' }));
    expect(await answerNow()).toMatchObject({
      error: { data: { reason: 'warnings_out_of_date' } },
      status: 'rejected',
    });
  });

  it.each([
    ['a second over 60 minutes', '2026-12-24T07:59:59Z', '2026-12-24T08:59:59+01:00'],
    ['61 minutes', '2026-12-24T07:59:00Z', '2026-12-24T08:59:00+01:00'],
    ['a day', '2026-12-23T09:00:00Z', '2026-12-23T10:00:00+01:00'],
  ])('may not be %s, with or without warnings in it', async (_age, writtenAt, german) => {
    dwd.answer(NEWEST, capAnswer([{ expires: null }], { writtenAt }));
    expect(await answerNow()).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'warnings_out_of_date' },
        message: `The newest warning file of DWD that could be read is from ${german}, over an hour before 2026-12-24T10:00:00+01:00.`,
      },
      status: 'rejected',
    });
  });
});

describe('a file read before', () => {
  const NEW = '"new"';
  const etagsSent = () => dwd.sent.map(({ request }) => request.headers.get('If-None-Match'));

  /** Reads the file with one warning that DWD wrote at 08:55 UTC, at 09:00. */
  async function readFirst(etag?: string) {
    dwd.answer(NEWEST, capAnswer([{ id: 'old' }], etag === undefined ? {} : { etag }));
    expect(idsOf(await answerNow())).toEqual(['old']);
  }

  it('is not asked for again within 2 minutes', async () => {
    await readFirst();
    await pass(2 * MINUTE - 1);
    expect(await answerNow()).toMatchObject({ value: { stale: false } });
    expect(dwd.sent).toHaveLength(1);
  });

  it('gives way to a newer one after 2 minutes, warnings and time', async () => {
    await readFirst(NEW);
    await pass(2 * MINUTE);
    const newer = capAnswer([{ id: 'b' }, { id: 'c' }], { writtenAt: '2026-12-24T09:01:00Z' });
    dwd.answer(NEWEST, newer);
    const call = await answerNow();
    expect(idsOf(call)).toEqual(['b', 'c']);
    expect(call.value).toMatchObject({ stale: false, writtenAt: new Date('2026-12-24T09:01:00Z') });
    expect(etagsSent()).toEqual([null, NEW]);
  });

  it('loses a warning that the newer one does not have: that warning is over', async () => {
    await readFirst(NEW);
    await pass(2 * MINUTE);
    dwd.answer(NEWEST, capAnswer([], { writtenAt: '2026-12-24T09:01:00Z' }));
    expect((await answerNow()).value).toMatchObject({ stale: false, warnings: [] });
  });

  it('stays when DWD says that it is unchanged, and is again fresh for 2 minutes', async () => {
    await readFirst(NEW);
    await pass(2 * MINUTE);
    dwd.answer(NEWEST, new Response(null, { status: 304 }));
    expect((await answerNow()).value).toMatchObject({
      stale: false,
      warnings: [{ id: 'old' }],
      writtenAt: new Date('2026-12-24T08:55:00Z'),
    });
    await pass(2 * MINUTE - 1);
    await answerNow();
    expect(dwd.sent).toHaveLength(2);
  });

  it('is asked for without a condition when it came without an ETag', async () => {
    await readFirst();
    await pass(2 * MINUTE);
    dwd.answer(NEWEST, capAnswer([]));
    await answerNow();
    expect(etagsSent()).toEqual([null, null]);
  });

  it('is too old an hour after it was written although DWD calls it unchanged', async () => {
    await readFirst(NEW);
    await pass(55 * MINUTE);
    dwd.answer(NEWEST, new Response(null, { status: 304 }));
    expect((await answerNow()).value).toMatchObject({ warnings: [{ id: 'old' }] });
    await pass(2 * MINUTE);
    dwd.answer(NEWEST, new Response(null, { status: 304 }));
    expect(await answerNow()).toMatchObject({
      error: { data: { reason: 'warnings_out_of_date' } },
      status: 'rejected',
    });
  });

  it.each([
    ['cannot be read again', () => htmlPage(504)],
    ['is replaced by a damaged one', () => capBodyAnswer('')],
  ])('is served as old for an hour from its writing when it %s, then no more', async (_, bad) => {
    await readFirst(NEW);
    // 08:55 to 09:05, to 09:55 and to 09:56.
    await pass(5 * MINUTE);
    dwd.answer(NEWEST, bad(), bad(), bad());
    expect((await answerNow()).value).toMatchObject({
      stale: true,
      warnings: [{ id: 'old' }],
      writtenAt: new Date('2026-12-24T08:55:00Z'),
    });
    await pass(50 * MINUTE);
    expect((await answerNow()).value).toMatchObject({ stale: true, warnings: [{ id: 'old' }] });
    await pass(MINUTE);
    expect(await answerNow()).toMatchObject({
      error: { data: { reason: 'warnings_out_of_date' } },
      status: 'rejected',
    });
  });

  it('is good again as soon as DWD can be read', async () => {
    await readFirst(NEW);
    await pass(70 * MINUTE);
    dwd.answer(NEWEST, htmlPage(504));
    expect((await answerNow()).status).toBe('rejected');
    dwd.answer(NEWEST, capAnswer([{ id: 'b' }], { writtenAt: '2026-12-24T10:09:00Z' }));
    const call = await answerNow();
    expect(call.value).toMatchObject({ stale: false });
    expect(idsOf(call)).toEqual(['b']);
  });
});

describe('one request', () => {
  const tenCalls = () => Array.from({ length: 10 }, () => ask().call);

  it('serves ten calls at once', async () => {
    dwd.answer(NEWEST, delayed(3000, capAnswer([{ id: 'a' }])));
    const calls = tenCalls();
    await pass(3000);
    expect(calls.map(idsOf)).toEqual(Array.from({ length: 10 }, () => ['a']));
    expect(dwd.sent).toHaveLength(1);
  });

  it('that gets no answer is sent again after 8 s, and ten calls answer from that', async () => {
    dwd.answer(NEWEST, never, delayed(2000, capAnswer([{ id: 'a' }])));
    const calls = tenCalls();
    await pass(9999);
    expect(new Set(calls.map(({ status }) => status))).toEqual(new Set(['pending']));
    await pass(1);
    expect(calls.map(idsOf)).toEqual(Array.from({ length: 10 }, () => ['a']));
    expect(calls.map(({ settledAtMs }) => settledAtMs)).toEqual(Array(10).fill(10_000));
    expect(dwd.sent.map(({ atMs }) => atMs)).toEqual([0, 8000]);
  });

  it('ends a call after 20 s, goes on, and serves the next call', async () => {
    dwd.answer(NEWEST, never, delayed(15_000, capAnswer([{ id: 'a' }])));
    const first = ask().call;
    await pass(20_000);
    expect(first).toMatchObject({
      error: {
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'upstream_timeout', source: 'warnings' },
      },
      settledAtMs: 20_000,
    });
    const next = ask().call;
    await pass(3000);
    expect(idsOf(next)).toEqual(['a']);
    expect(dwd.sent).toHaveLength(2);
  });

  it('goes on while one of its callers waits, and is aborted when the last one gives up', async () => {
    dwd.answer(NEWEST, never);
    const [first, second] = [ask(), ask()];
    await pass(1000);
    first.cancel();
    await pass(0);
    expect(first.call).toMatchObject({ error: { code: JsonRpcErrorCode.RequestCancelled } });
    expect(second.call.status).toBe('pending');
    expect(dwd.sent[0]?.request.signal.aborted).toBe(false);
    second.cancel();
    await pass(0);
    expect(second.call).toMatchObject({ error: { code: JsonRpcErrorCode.RequestCancelled } });
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
  });
});

describe('the file of a moment', () => {
  /** Newest first, though DWD lists them sorted, so that an order already there hides nothing. */
  const names = (times: readonly string[], language = 'EN') =>
    times.map((time) => capFileName(time, language)).reverse();
  const listing = (files: readonly string[]) =>
    new Response(directoryListing('/weather/alerts/cap/COMMUNEUNION_DWD_STAT/', files), {
      headers: { 'Content-Type': 'text/html' },
    });
  const OTHERS = [
    capFileName('LATEST'),
    capFileName('LATEST', 'MUL'),
    capFileName('20261224081500', 'DE'),
    capFileName('20261224081500', 'MUL'),
    'Z_CAP_C_EDZW_20261224081500_PVW_STATUS_PREMIUMCELLS_COMMUNEUNION_EN.zip',
    'readme.txt',
  ];
  /** 09:00, 09:10 and 09:20 in Germany, and 07:50. */
  const TIMES = ['20261224065000', '20261224080000', '20261224081000', '20261224082000'];

  const askAt = (at: string, language: Language = 'en') =>
    track(feed.readWarningsAt(new Date(at), language, startCall(LIMITS).deadline));
  async function answerAt(at: string, language?: Language) {
    const call = askAt(at, language);
    await pass(0);
    return call;
  }
  /** Serves the files of these times, each with one warning that has the time as its id. */
  const serve = (...times: readonly string[]) => {
    for (const time of times) dwd.answer(capAddress('EN', time), capAnswer([{ id: time }]));
  };

  it.each([
    ['exactly when one was written', '2026-12-24T08:10:00Z', '20261224081000'],
    ['a second before the next one', '2026-12-24T08:19:59Z', '20261224081000'],
    ['with the next one', '2026-12-24T08:20:00Z', '20261224082000'],
    ['now', '2026-12-24T09:00:00Z', '20261224082000'],
    ['with the oldest one', '2026-12-24T06:50:00Z', '20261224065000'],
    ['60 minutes after one', '2026-12-24T07:50:00Z', '20261224065000'],
  ])('is the last one written until then: %s', async (_when, at, time) => {
    dwd.answer(CAP_FOLDER, listing([...OTHERS, ...names(TIMES)]));
    serve(time);
    const call = await answerAt(at);
    expect(call.value).toMatchObject({
      stale: false,
      warnings: [{ id: time }],
      writtenAt: new Date('2026-12-24T08:55:00Z'),
    });
    expect(askedFor()).toEqual([CAP_FOLDER, capAddress('EN', time)]);
  });

  it.each([
    ['a second before the oldest file', '2026-12-24T06:49:59Z'],
    ['a second from now', '2026-12-24T09:00:01Z'],
    ['next year', '2027-01-01T00:00:00Z'],
  ])('does not exist %s, and the answer names the oldest', async (_when, at) => {
    dwd.answer(CAP_FOLDER, listing([...OTHERS, ...names(TIMES)]));
    expect((await answerAt(at)).value).toEqual({
      oldestFileAt: new Date('2026-12-24T06:50:00Z'),
    });
  });

  it('is none when DWD wrote none in the 60 minutes before, and the last one is named', async () => {
    dwd.answer(CAP_FOLDER, listing(names(TIMES)));
    expect((await answerAt('2026-12-24T07:50:01Z')).value).toEqual({
      lastFileAt: new Date('2026-12-24T06:50:00Z'),
    });
  });

  it('is that of the language asked for', async () => {
    dwd.answer(CAP_FOLDER, listing([...names(TIMES), ...names(['20261224083000'], 'DE')]));
    dwd.answer(
      capAddress('DE', '20261224083000'),
      capAnswer([{ id: 'german', language: 'de-DE' }]),
    );
    expect(idsOf(await answerAt('2026-12-24T08:40:00Z', 'de'))).toEqual(['german']);
    expect((await answerAt('2026-12-24T08:29:00Z', 'de')).value).toEqual({
      oldestFileAt: new Date('2026-12-24T08:30:00Z'),
    });
  });

  it('is read once, and the list again after 10 minutes', async () => {
    dwd.answer(CAP_FOLDER, listing(names(TIMES)));
    serve('20261224081000', '20261224082000');
    await answerAt('2026-12-24T08:10:00Z');
    await answerAt('2026-12-24T08:15:00Z');
    await answerAt('2026-12-24T08:20:00Z');
    expect(dwd.sent).toHaveLength(3);
    await pass(10 * MINUTE);
    dwd.answer(CAP_FOLDER, listing(names(TIMES)));
    await answerAt('2026-12-24T08:10:00Z');
    expect(askedFor().slice(3)).toEqual([CAP_FOLDER]);
  });

  it('is looked up in a new list when the moment is later than the list', async () => {
    dwd.answer(CAP_FOLDER, listing(names(TIMES)));
    serve('20261224082000');
    expect(idsOf(await answerAt('2026-12-24T09:00:00Z'))).toEqual(['20261224082000']);
    await pass(5 * MINUTE);
    dwd.answer(CAP_FOLDER, listing(names([...TIMES, '20261224090200'])));
    serve('20261224090200');
    expect(idsOf(await answerAt('2026-12-24T09:03:00Z'))).toEqual(['20261224090200']);
    // One until the list was read needs no new list.
    expect(idsOf(await answerAt('2026-12-24T08:59:00Z'))).toEqual(['20261224082000']);
    expect(askedFor().filter((address) => address === CAP_FOLDER)).toHaveLength(2);
  });

  it.each([
    [
      'the list has none in the language',
      () => dwd.answer(CAP_FOLDER, listing([capFileName('20261224081500', 'DE')])),
      { message: 'the folder lists no warning file in en.', reason: 'upstream_changed' },
    ],
    [
      'the list is empty',
      () => dwd.answer(CAP_FOLDER, listing([])),
      { message: 'the folder lists no warning file in en.', reason: 'upstream_changed' },
    ],
    [
      'the list is cut off',
      () =>
        dwd.answer(
          CAP_FOLDER,
          new Response(directoryListing('/weather/alerts/', names(TIMES)).slice(0, -20)),
        ),
      { message: 'the file list is cut off.', reason: 'upstream_changed' },
    ],
    [
      'the list cannot be read',
      () => dwd.answer(CAP_FOLDER, htmlPage(504)),
      { message: 'DWD answered with an error (status 504).', reason: 'upstream_unavailable' },
    ],
    [
      'the file is gone since the list was read',
      () => {
        dwd.answer(CAP_FOLDER, listing(names(TIMES)));
        dwd.answer(capAddress('EN', '20261224082000'), htmlPage(404));
      },
      { message: 'DWD answered with an error (status 404).', reason: 'upstream_unavailable' },
    ],
    [
      'the file is damaged',
      () => {
        dwd.answer(CAP_FOLDER, listing(names(TIMES)));
        dwd.answer(capAddress('EN', '20261224082000'), capBodyAnswer(''));
      },
      { message: 'the archive is damaged or cut off.', reason: 'upstream_changed' },
    ],
  ])('is an error when %s', async (_what, prepare, { message, reason }) => {
    prepare();
    expect(await answerAt('2026-12-24T09:00:00Z')).toMatchObject({
      error: { data: { reason }, message: expect.stringContaining(message) },
      status: 'rejected',
    });
  });
});
