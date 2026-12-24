/**
 * @fileoverview How long a health file is kept: asked for again by ETag after 10 minutes and as soon as its
 * `next_update` has passed, and used for up to 2 days while DWD fails (docs/design.md, tool 5, Cache).
 * @module tests/services/health/health-files-cache.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PollenForecast } from '@/services/health/health-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  bioweatherFile,
  fileAnswer,
  HEALTH_FILES,
  pollenFile,
  stressFile,
  unchanged,
  uvFile,
} from '../../helpers/health-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

/** 10:00 in Germany, an hour before the pollen file is due to be replaced. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

let files: typeof import('@/services/health/health-files.js');
beforeEach(async () => {
  vi.resetModules();
  files = await import('@/services/health/health-files.js');
});

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const LIMITS = { requestMs: 20_000, totalMs: 30_000 };

/** A new call each time, as every caller has a clock of its own. */
const read = () => files.getPollenForecast(startCall(LIMITS).deadline);
/** Hazel near Freiburg on the first day, which tells one file from another. */
const levelOf = ({ regions }: PollenForecast) => regions.get(111)?.plants[0]?.days[0]?.level;
const fileWith = (level: string, times: Parameters<typeof pollenFile>[0] = {}) =>
  pollenFile({ ...times, levels: { 111: { Hasel: [level, '0', '0'] } } });
const serve = (...answers: readonly Answer[]) => dwd.answer(HEALTH_FILES.pollen, ...answers);
/** What each request said about the copy it has. */
const etagsSent = () => dwd.sent.map(({ request }) => request.headers.get('if-none-match'));

const NEW_DAY = { lastUpdate: '2026-12-24 11:00 Uhr', nextUpdate: '2026-12-25 11:00 Uhr' };

describe('a file that was read', () => {
  it('is asked for again after 10 minutes and not before, by its ETag', async () => {
    serve(fileAnswer(fileWith('1'), { etag: '"6b2b9b2c-3e72"' }), unchanged());
    expect(levelOf(await read())).toBe('1');
    await pass(10 * MINUTE_MS - 1);
    expect(levelOf(await read())).toBe('1');
    expect(etagsSent()).toEqual([null]);

    await pass(1);
    expect(levelOf(await read())).toBe('1');
    expect(etagsSent()).toEqual([null, '"6b2b9b2c-3e72"']);
  });

  it('is kept as it is by a 304, with its times, and for another 10 minutes', async () => {
    serve(
      fileAnswer(fileWith('1'), {
        etag: '"a"',
        lastModified: 'Wed, 23 Dec 2026 09:58:04 GMT',
      }),
      unchanged(),
      unchanged(),
    );
    const first = await read();
    await pass(10 * MINUTE_MS);
    expect(await read()).toEqual(first);
    expect(first.issuedAt.toISOString()).toBe('2026-12-23T09:58:04.000Z');
    await pass(10 * MINUTE_MS - 1);
    await read();
    expect(etagsSent()).toEqual([null, '"a"']);
    await pass(1);
    expect(await read()).toEqual(first);
    expect(etagsSent()).toEqual([null, '"a"', '"a"']);
  });

  it('gives way to a new one, whose ETag is the one sent from then on', async () => {
    serve(
      fileAnswer(fileWith('1'), { etag: '"a"' }),
      fileAnswer(fileWith('3', NEW_DAY), { etag: '"b"' }),
      unchanged(),
    );
    await read();
    await pass(10 * MINUTE_MS);
    const second = await read();
    expect(levelOf(second)).toBe('3');
    expect(second.firstDate).toBe('2026-12-24');
    await pass(10 * MINUTE_MS);
    expect(levelOf(await read())).toBe('3');
    expect(etagsSent()).toEqual([null, '"a"', '"b"']);
  });

  it('is asked for whole each time when DWD sends no ETag', async () => {
    serve(fileAnswer(fileWith('1')), fileAnswer(fileWith('2')));
    await read();
    await pass(10 * MINUTE_MS);
    expect(levelOf(await read())).toBe('2');
    expect(etagsSent()).toEqual([null, null]);
  });
});

describe('next_update', () => {
  it('is when the file is asked for again, although less than 10 minutes have passed', async () => {
    await pass(55 * MINUTE_MS);
    serve(
      fileAnswer(fileWith('1'), { etag: '"a"' }),
      fileAnswer(fileWith('3', NEW_DAY), { etag: '"b"' }),
    );
    expect(levelOf(await read())).toBe('1');
    // 10:59:59.999 in Germany.
    await pass(5 * MINUTE_MS - 1);
    expect(levelOf(await read())).toBe('1');
    expect(etagsSent()).toEqual([null]);
    await pass(1);
    expect(levelOf(await read())).toBe('3');
    expect(etagsSent()).toEqual([null, '"a"']);
  });

  it('that passed without a new file leaves 10 minutes between two requests', async () => {
    await pass(59 * MINUTE_MS);
    serve(
      fileAnswer(fileWith('1'), { etag: '"a"' }),
      unchanged(),
      fileAnswer(fileWith('3', NEW_DAY)),
    );
    await read();
    await pass(MINUTE_MS);
    await read();
    await pass(10 * MINUTE_MS - 1);
    expect(levelOf(await read())).toBe('1');
    expect(etagsSent()).toHaveLength(2);
    await pass(1);
    expect(levelOf(await read())).toBe('3');
  });

  it('of a file that was late already does not bring a request for every call', async () => {
    await pass(2 * HOUR_MS);
    serve(fileAnswer(fileWith('1'), { etag: '"a"' }), unchanged());
    await read();
    await pass(10 * MINUTE_MS - 1);
    await read();
    expect(etagsSent()).toHaveLength(1);
    await pass(1);
    await read();
    expect(etagsSent()).toHaveLength(2);
  });
});

describe('while DWD fails', () => {
  it('the old copy is used for less than 2 days after it was read, and none after that', async () => {
    // A 504 is not asked for again within a call.
    serve(
      fileAnswer(fileWith('1'), { etag: '"a"' }),
      htmlPage(504),
      htmlPage(504),
      htmlPage(504),
      fileAnswer(fileWith('2')),
    );
    const first = await read();
    await pass(HOUR_MS);
    expect(await read()).toEqual(first);
    await pass(47 * HOUR_MS - 1);
    expect(await read()).toEqual(first);
    await pass(1);
    await expect(read()).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable', source: 'pollen' },
    });
    // The copy is gone, so the file is asked for whole.
    expect(levelOf(await read())).toBe('2');
    expect(etagsSent()).toEqual([null, '"a"', '"a"', null, null]);
  });

  it('two days count from the last time DWD called the copy unchanged', async () => {
    serve(fileAnswer(fileWith('1'), { etag: '"a"' }), unchanged(), htmlPage(504), htmlPage(504));
    await read();
    await pass(24 * HOUR_MS);
    await read();
    await pass(48 * HOUR_MS - 1);
    expect(levelOf(await read())).toBe('1');
    await pass(1);
    await expect(read()).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('a file of another layout does not replace the copy', async () => {
    serve(
      fileAnswer(fileWith('1'), { etag: '"a"' }),
      fileAnswer({ ...pollenFile(), content: [] }, { etag: '"b"' }),
      fileAnswer(fileWith('2'), { etag: '"c"' }),
    );
    await read();
    await pass(10 * MINUTE_MS);
    expect(levelOf(await read())).toBe('1');
    // Not kept for 10 minutes: the copy is still due.
    expect(levelOf(await read())).toBe('2');
    expect(etagsSent()).toEqual([null, '"a"', '"a"']);
  });

  it('a 304 without a copy is no answer', async () => {
    serve(unchanged());
    await expect(read()).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });
});

describe('several callers', () => {
  it('at the same time share one request for each file', async () => {
    dwd.answer(HEALTH_FILES.pollen, delayed(1000, fileAnswer(pollenFile())));
    dwd.answer(HEALTH_FILES.uv, delayed(1000, fileAnswer(uvFile())));
    dwd.answer(HEALTH_FILES.thermal_stress, delayed(1000, fileAnswer(stressFile())));
    dwd.answer(HEALTH_FILES.bioweather, delayed(1000, fileAnswer(bioweatherFile())));
    const all = () => {
      const { deadline } = startCall(LIMITS);
      return Promise.all([
        files.getPollenForecast(deadline),
        files.getUvForecast(deadline),
        files.getStressForecast(deadline),
        files.getBioweather(deadline),
      ]);
    };
    const [one, other] = [track(all()), track(all())];
    // Two requests at a time go to one host.
    await pass(2000);
    expect(one).toMatchObject({ settledAtMs: 2000, status: 'resolved' });
    expect(other.value).toEqual(one.value);
    expect(dwd.sent.map(({ url }) => url.pathname.split('/').at(-1)).sort()).toEqual([
      'biowetter.json',
      'gt.json',
      's31fg.json',
      'uvi.json',
    ]);
  });

  it('do not lose the request when one of them cancels, and end it when all do', async () => {
    serve(never);
    const [one, other] = [startCall(LIMITS), startCall(LIMITS)];
    const first = track(files.getPollenForecast(one.deadline));
    const second = track(files.getPollenForecast(other.deadline));
    await pass(100);
    one.cancel();
    await pass(0);
    expect([first.status, second.status]).toEqual(['rejected', 'pending']);
    expect(dwd.sent[0]?.request.signal.aborted).toBe(false);
    other.cancel();
    await pass(0);
    expect(second.status).toBe('rejected');
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
  });
});
