/**
 * @fileoverview How long a forecasters' text is kept: for 2 minutes without asking, then by its ETag, and for up to 60
 * minutes with a mark while DWD fails, so that an old bulletin is never served as the newest one.
 * @module tests/services/outlook/outlook-cache.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GERMAN_STATES } from '@/services/places/regions.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  BULLETIN_FILES,
  NO_SEA_WARNING_LINES,
  notModified,
  overview,
  reportAnswer,
  SEA_WARNING_LINES,
  SHORT_RANGE_HEADLINE,
  stateFile,
  stateReport,
  textAnswer,
  transmission,
} from '../../helpers/outlook-files.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

let texts: typeof import('@/services/outlook/outlook-texts.js');
beforeEach(async () => {
  vi.resetModules();
  texts = await import('@/services/outlook/outlook-texts.js');
});

const MINUTE_MS = 60_000;
const LIMITS = { requestMs: 20_000, totalMs: 30_000 };

/** A new call each time, as every caller has a clock of its own. */
const read = () => texts.readBulletin('sea_warnings', 'en', startCall(LIMITS).deadline);
const serve = (...answers: readonly Answer[]) => dwd.answer(BULLETIN_FILES.seaWarnings, ...answers);
/** What each request said about the copy it has. */
const etagsSent = () => dwd.sent.map(({ request }) => request.headers.get('if-none-match'));

const EVENING = {
  file: transmission(SEA_WARNING_LINES),
  issuedAt: new Date('2026-12-23T18:00:00Z'),
  written: 'Wed, 23 Dec 2026 17:45:41 GMT',
};
const MORNING = {
  file: transmission(NO_SEA_WARNING_LINES),
  issuedAt: new Date('2026-12-24T06:00:00Z'),
  written: 'Thu, 24 Dec 2026 05:45:41 GMT',
};
const answerWith = ({ file, written }: typeof EVENING, etag?: string) =>
  textAnswer(file, { lastModified: written, ...(etag !== undefined && { etag }) });

describe('a bulletin that was read', () => {
  it('is asked for again after 2 minutes and not before, by its ETag', async () => {
    serve(answerWith(EVENING, '"6b2cb185-4fb"'), notModified());
    const first = await read();
    await pass(2 * MINUTE_MS - 1);
    expect(await read()).toEqual(first);
    expect(etagsSent()).toEqual([null]);
    await pass(1);
    expect(await read()).toEqual(first);
    expect(etagsSent()).toEqual([null, '"6b2cb185-4fb"']);
  });

  it('is kept as it is by a 304, with its time of issue, however often', async () => {
    serve(answerWith(EVENING, '"a"'), ...Array.from({ length: 40 }, notModified));
    const first = await read();
    expect(first).toMatchObject({ issuedAt: EVENING.issuedAt, stale: false });
    // 80 minutes in all, longer than a copy is kept that DWD does not confirm.
    for (let times = 0; times < 40; times++) {
      await pass(2 * MINUTE_MS);
      expect(await read()).toEqual(first);
    }
    expect(etagsSent()).toEqual([null, ...Array.from({ length: 40 }, () => '"a"')]);
  });

  it('gives way to a new one, whose ETag is the one sent from then on', async () => {
    serve(answerWith(EVENING, '"a"'), answerWith(MORNING, '"b"'), notModified());
    expect((await read()).issuedAt).toEqual(EVENING.issuedAt);
    await pass(2 * MINUTE_MS);
    const second = await read();
    expect(second.issuedAt).toEqual(MORNING.issuedAt);
    expect(second.sections[0]?.text).toBe(NO_SEA_WARNING_LINES.join('\n'));
    await pass(2 * MINUTE_MS);
    expect(await read()).toEqual(second);
    expect(etagsSent()).toEqual([null, '"a"', '"b"']);
  });

  it('is asked for whole each time when DWD sends no ETag', async () => {
    serve(answerWith(EVENING), answerWith(MORNING));
    await read();
    await pass(2 * MINUTE_MS);
    expect((await read()).issuedAt).toEqual(MORNING.issuedAt);
    expect(etagsSent()).toEqual([null, null]);
  });

  it('is loaded once for all who ask at the same time', async () => {
    serve(delayed(3000, answerWith(MORNING)));
    const calls = [track(read()), track(read()), track(read())];
    await pass(3000);
    expect(calls.map(({ status }) => status)).toEqual(['resolved', 'resolved', 'resolved']);
    expect(dwd.sent).toHaveLength(1);
  });
});

describe('while DWD fails', () => {
  it('the copy is served and marked for up to 60 minutes, and none after', async () => {
    serve(answerWith(MORNING, '"a"'), htmlPage(504), htmlPage(504), htmlPage(504));
    const first = await read();
    await pass(2 * MINUTE_MS);
    expect(await read()).toEqual({ ...first, stale: true });
    await pass(58 * MINUTE_MS - 1);
    expect(await read()).toEqual({ ...first, stale: true });
    await pass(1);
    await expect(read()).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
    // Nothing is left that a 304 could confirm.
    expect(etagsSent()).toEqual([null, '"a"', '"a"', null]);
  });

  it('the mark is gone with the next answer', async () => {
    serve(answerWith(EVENING, '"a"'), htmlPage(504), notModified());
    const first = await read();
    await pass(2 * MINUTE_MS);
    expect((await read()).stale).toBe(true);
    expect(await read()).toEqual(first);
  });

  it.each([
    ['a file without a word in it', () => textAnswer(transmission([]))],
    ['one that does not say when it was issued', () => textAnswer('x', { lastModified: null })],
  ])('that is %s, the copy is marked as well', async (_what, broken) => {
    serve(answerWith(EVENING), broken());
    const first = await read();
    await pass(2 * MINUTE_MS);
    expect(await read()).toEqual({ ...first, stale: true });
  });

  it('a call without a copy ends after 20 s, and the answer that comes later is there for the next', async () => {
    serve(delayed(25_000, answerWith(MORNING)), never);
    const call = track(read());
    await pass(20_000 - 1);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.error).toMatchObject({ data: { reason: 'upstream_timeout', retryable: true } });
    const next = track(read());
    await pass(5000);
    expect(next.value?.issuedAt).toEqual(MORNING.issuedAt);
    // The first request, and the second try for a file that did not arrive in 8 s.
    expect(dwd.sent).toHaveLength(2);
  });
});

describe('everything DWD writes', () => {
  it('is kept side by side: 7 bulletins and 17 state files', async () => {
    const deadline = () => startCall({ requestMs: 60_000, totalMs: 60_000 }).deadline;
    const regions = GERMAN_STATES.flatMap(({ outlookRegions }) => outlookRegions);
    expect(regions).toHaveLength(17);
    for (const address of Object.values(BULLETIN_FILES)) {
      dwd.answer(address, textAnswer(overview(SHORT_RANGE_HEADLINE)));
    }
    for (const region of regions) {
      dwd.answer(stateFile(region), reportAnswer(stateReport({ name: region })));
    }
    const names = regions.map((file) =>
      file.replace('Wuert', 'Würt').replace(/ue(?=ring|dbay)/, 'ü'),
    );
    const readAll = async () => {
      for (const scope of ['sea', 'coast'] as const) {
        await texts.readBulletin(scope, 'de', deadline());
        await texts.readBulletin(scope, 'en', deadline());
      }
      for (const scope of [
        'germany_medium_range',
        'germany_short_range',
        'sea_warnings',
      ] as const) {
        await texts.readBulletin(scope, 'en', deadline());
      }
      const states = [];
      for (const state of GERMAN_STATES) {
        states.push(await texts.readStateOutlooks(state, deadline()));
      }
      return states.flatMap(({ outlooks }) => outlooks.map(({ region }) => region));
    };
    expect(await readAll()).toEqual(names);
    expect(await readAll()).toEqual(names);
    expect(dwd.sent).toHaveLength(24);
  });
});
