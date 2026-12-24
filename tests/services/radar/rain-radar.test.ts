/**
 * @fileoverview Rain at a point as the radar service reads it, with DWD's map server as the only fake. Expected values
 * are worked out by hand from the rows served. Every test has a point of its own, because answers are kept by point.
 * @module tests/services/radar/rain-radar.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GeoPoint } from '@/services/places/geo-point.js';
import {
  findChanges,
  getRainSeries,
  peakRate,
  type RainStep,
  totalMm,
} from '@/services/radar/rain-radar.js';
import {
  dataMissingRefusal,
  type FeatureInput,
  featuresAnswer,
  htmlPage,
  timeRefusal,
} from '../../helpers/dwd-answers.js';
import {
  type Answer,
  delayed,
  never,
  noConnection,
  streamed,
  useFakeDwd,
} from '../../helpers/fake-dwd.js';
import {
  askedPeriods,
  MEISSEN_ROWS,
  NO_COVERAGE,
  NO_RAIN,
  RADAR,
  type Rate,
  radarAnswer,
  radarRow,
  rowsFor,
} from '../../helpers/radar-server.js';
import { startCall, type TestCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

/** The first moment at which the measurement of 07:00 is asked for. */
useFakeClock('2026-12-24T07:04:00Z');
const dwd = useFakeDwd();

const RADAR_TIME = '2026-12-24T07:00';
const dry: Rate = () => NO_RAIN;
const dryAnswer = radarAnswer(RADAR_TIME, dry);

let points = 0;
const newPoint = (): GeoPoint => ({ latitude: 50 + ++points / 100, longitude: 10 });

const started: TestCall[] = [];
afterEach(async () => {
  for (const { cancel } of started.splice(0)) cancel();
  await pass(0);
});

/** Starts a call with the limits of the radar tool. */
function ask(point = newPoint(), moment?: Date) {
  const { cancel, deadline } = startCall({ requestMs: 40_000, totalMs: 45_000 });
  started.push({ cancel, deadline });
  return Object.assign(track(getRainSeries(point, moment, deadline)), { cancel });
}

/** What the answers registered here come to. */
async function read(...answers: readonly Answer[]) {
  dwd.answer(RADAR, ...answers);
  const call = ask();
  await pass(0);
  return call;
}

const clock = (at: Date | undefined) => at?.toISOString().slice(11, 16);
/** A step as `07:05 forecast 5 0.3`: its time, how it was made, its minutes from the last measurement, its rate. */
const written = (steps: readonly RainStep[] = []) =>
  steps.map(
    ({ at, kind, minutesFromRadarTime, rateMmPerH }) =>
      `${clock(at)} ${kind} ${minutesFromRadarTime} ${rateMmPerH}`,
  );

describe('the period asked for', () => {
  it.each([
    ['07:03:59', '2026-12-24T05:55:00Z/2026-12-24T09:00:00Z'],
    ['07:04:00', '2026-12-24T06:00:00Z/2026-12-24T09:05:00Z'],
    ['07:08:59', '2026-12-24T06:00:00Z/2026-12-24T09:05:00Z'],
    ['00:02:00', '2026-12-23T22:55:00Z/2026-12-24T02:00:00Z'],
  ])(
    'at %s is an hour before the measurement that is due, two after it and one step more',
    async (time, period) => {
      vi.setSystemTime(new Date(`2026-12-24T${time}Z`));
      await read(featuresAnswer());
      expect(askedPeriods(dwd)).toEqual([period]);
    },
  );

  it.each([
    ['2026-12-21T07:04:00Z', '2026-12-21T06:05:00Z/2026-12-21T08:05:00Z'],
    ['2026-12-23T16:02:29Z', '2026-12-23T15:00:00Z/2026-12-23T17:00:00Z'],
    ['2026-12-23T16:02:30Z', '2026-12-23T15:05:00Z/2026-12-23T17:05:00Z'],
  ])('for %s is the hour before and after the nearest step', async (moment, period) => {
    dwd.answer(RADAR, featuresAnswer());
    ask(newPoint(), new Date(moment));
    await pass(0);
    expect(askedPeriods(dwd)).toEqual([period]);
  });

  it('is for the point sent, latitude first', async () => {
    dwd.answer(RADAR, featuresAnswer());
    ask({ latitude: 54.18, longitude: 7.89 });
    await pass(0);
    expect(dwd.sent[0]?.url.searchParams.get('bbox')).toBe('54.17500,7.88500,54.18500,7.89500');
  });
});

describe('an answer', () => {
  it('that DWD sent for Meißen is read step by step', async () => {
    vi.setSystemTime(new Date('2026-12-24T07:49:30Z'));
    const { value } = await read(featuresAnswer(...MEISSEN_ROWS));
    expect(value).toMatchObject({
      radarTime: new Date('2026-12-24T07:45:00Z'),
      status: 'rain',
      stepsMissing: 0,
    });
    // DWD sent 0.07 mm for the first 5 minutes, which is 0.84 mm per hour, and so on.
    expect(written(value?.steps)).toEqual([
      '06:45 measured -60 0.84',
      '06:50 measured -55 0.936',
      '06:55 measured -50 0.96',
      '07:00 measured -45 1.488',
      '07:05 measured -40 5.064',
      '07:10 measured -35 5.544',
      '07:15 measured -30 9.204',
      '07:20 measured -25 9.144',
      '07:25 measured -20 7.644',
      '07:30 measured -15 9.216',
      '07:35 measured -10 5.484',
      '07:40 measured -5 3.144',
      '07:45 measured 0 4.968',
      '07:50 forecast 5 4.968',
      '07:55 forecast 10 4.392',
      '08:00 forecast 15 2.784',
      '08:05 forecast 20 3.54',
      '08:10 forecast 25 4.404',
      '08:15 forecast 30 2.304',
      '08:20 forecast 35 0.072',
      '08:25 forecast 40 0.084',
      '08:30 forecast 45 0.108',
      '08:35 forecast 50 0.012',
      '08:40 forecast 55 0.06',
      '08:45 forecast 60 0',
      '08:50 forecast 65 0',
      '08:55 forecast 70 0',
      '09:00 forecast 75 0.444',
      '09:05 forecast 80 1.524',
      '09:10 forecast 85 1.332',
      '09:15 forecast 90 0.048',
      '09:20 forecast 95 0',
      '09:25 forecast 100 0',
      '09:30 forecast 105 0',
      '09:35 forecast 110 0',
      '09:40 forecast 115 0',
      '09:45 forecast 120 0',
    ]);
    // The forecast steps that DWD sent add up to 2.173 mm.
    expect(totalMm(value?.steps.filter(({ kind }) => kind === 'forecast') ?? [])).toBe(2.17);
    expect(peakRate(value?.steps ?? [])).toBe(9.216);
  });

  it('is put in order of time', async () => {
    vi.setSystemTime(new Date('2026-12-24T07:49:30Z'));
    const { value } = await read(featuresAnswer(...MEISSEN_ROWS.toReversed()));
    const times = value?.steps.map(({ at }) => at.getTime()) ?? [];
    expect(times).toHaveLength(37);
    expect(times).toEqual(times.toSorted((a, b) => a - b));
    expect(written(value?.steps)[0]).toBe('06:45 measured -60 0.84');
  });

  it('with rows from before and after a new measurement has the time of the newer one', async () => {
    const { value } = await read(
      featuresAnswer(
        radarRow('2026-12-24T06:55', '2026-12-24T06:55', 0.2),
        radarRow('2026-12-24T07:00', '2026-12-24T07:00', 0.3),
        radarRow('2026-12-24T07:00', '2026-12-24T07:05', 0.4),
      ),
    );
    expect(value?.radarTime).toEqual(new Date('2026-12-24T07:00:00Z'));
    expect(written(value?.steps)).toEqual([
      '06:55 measured -5 2.4',
      '07:00 measured 0 3.6',
      '07:05 forecast 5 4.8',
    ]);
  });

  it('without features means that the point is outside the radar grid', async () => {
    expect((await read(featuresAnswer())).value).toEqual({
      status: 'outside_radar_area',
      steps: [],
      stepsMissing: 37,
    });
  });

  it.each<[string, Rate]>([
    ['rain', () => 2.5],
    ['no rain', dry],
    ['nothing either', () => NO_COVERAGE],
  ])('without a measured value means no coverage, though the forecast has %s', async (_, rate) => {
    const answer = radarAnswer(RADAR_TIME, (minutes) => (minutes > 0 ? rate(minutes) : -999));
    expect((await read(answer)).value).toEqual({
      radarTime: new Date('2026-12-24T07:00:00Z'),
      status: 'no_radar_coverage',
      steps: [],
      stepsMissing: 37,
    });
  });

  it('with one measured value is read, and says how many steps are missing', async () => {
    const answer = radarAnswer(RADAR_TIME, (minutes) => (minutes >= 0 ? NO_RAIN : NO_COVERAGE));
    const { value } = await read(answer);
    expect(value).toMatchObject({ status: 'dry', stepsMissing: 12 });
    expect(written(value?.steps).slice(0, 2)).toEqual(['07:00 measured 0 0', '07:05 forecast 5 0']);
    expect(value?.steps).toHaveLength(25);
  });

  it('loses only the steps without a value, whether marked so or left out', async () => {
    const answer = radarAnswer(RADAR_TIME, (minutes) =>
      minutes === -30 ? NO_COVERAGE : minutes === 45 ? undefined : 0.05,
    );
    const { value } = await read(answer);
    expect(value).toMatchObject({ status: 'dry', stepsMissing: 2 });
    const times = value?.steps.map(({ at }) => clock(at));
    expect(times).toHaveLength(35);
    expect(times).not.toContain('06:30');
    expect(times).not.toContain('07:45');
  });

  it.each([
    [NO_RAIN, 0],
    [-0.0004, 0],
    [-0.999, 0],
    [0, 0],
    [0.0009999999310821295, 0.001],
    [0.09899999946355821, 0.099],
  ])('of %d everywhere is a dry %d', async (value, rate) => {
    const { value: series } = await read(radarAnswer(RADAR_TIME, () => value));
    expect(series).toMatchObject({ status: 'dry', stepsMissing: 0 });
    // Not −0, which `toEqual` tells apart.
    expect([...new Set(series?.steps.map(({ rateMmPerH }) => rateMmPerH))]).toEqual([rate]);
  });

  it.each([
    ['measured', -60],
    ['forecast', 120],
  ])('with a single %s step at the threshold is rain', async (_, wet) => {
    const answer = radarAnswer(RADAR_TIME, (minutes) =>
      minutes === wet ? 0.10000000149011612 : 0.09899999946355821,
    );
    expect((await read(answer)).value?.status).toBe('rain');
  });
});

describe('a radar ahead of the clock', () => {
  it('gives the hour before its newer measurement and the two hours after it', async () => {
    vi.setSystemTime(new Date('2026-12-24T07:03:10Z'));
    const { value } = await read(dryAnswer);
    expect(value).toMatchObject({ stepsMissing: 0 });
    const steps = written(value?.steps);
    expect(steps).toHaveLength(37);
    expect([steps[0], steps[36]]).toEqual(['06:00 measured -60 0', '09:00 forecast 120 0']);
  });
});

describe('a radar behind the clock', () => {
  it.each([
    ['2026-12-24T06:55', 5, 36],
    ['2026-12-24T06:50', 10, 35],
    ['2026-12-24T06:00', 60, 25],
  ])('at %s fills the time since with its forecast', async (radarTime, minutes, steps) => {
    const { value } = await read(radarAnswer(radarTime, dry));
    expect(value).toMatchObject({
      radarTime: new Date(`${radarTime}:00Z`),
      status: 'dry',
      stepsMissing: 0,
    });
    // Nothing was asked for before 06:00, and the forecast ends two hours after the last measurement.
    expect(value?.steps).toHaveLength(steps);
    // The forecast still covers two hours, 24 steps, and 07:00 is one of them.
    expect(value?.steps.filter(({ kind }) => kind === 'forecast')).toHaveLength(24);
    expect(written(value?.steps)).toContain(`07:00 forecast ${minutes} 0`);
  });

  it.each<[string, Answer]>([
    ['is more than an hour behind', radarAnswer('2026-12-24T05:55', dry)],
    ['does not have these times', timeRefusal()],
  ])('is unavailable when it %s', async (_, answer) => {
    expect((await read(answer)).error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', source: 'radar' },
      message: 'Rain radar: DWD has no measurements of the last hour.',
    });
  });
});

describe('a past moment', () => {
  it('has 25 steps, all measured, and still names the newest measurement', async () => {
    dwd.answer(
      RADAR,
      radarAnswer(RADAR_TIME, () => 1.2),
    );
    const call = ask(newPoint(), new Date('2026-12-21T16:00:00Z'));
    await pass(0);
    expect(call.value).toMatchObject({
      radarTime: new Date('2026-12-24T07:00:00Z'),
      status: 'rain',
      stepsMissing: 0,
    });
    const steps = written(call.value?.steps);
    expect(steps).toHaveLength(25);
    // Two days, 16 hours before the newest measurement, and two hours less.
    expect([steps[0], steps[24]]).toEqual(['15:00 measured -3840 1.2', '17:00 measured -3720 1.2']);
    expect(call.value?.steps.every(({ kind }) => kind === 'measured')).toBe(true);
  });

  it('20 minutes ago has forecast steps after the last measurement', async () => {
    dwd.answer(RADAR, dryAnswer);
    const call = ask(newPoint(), new Date('2026-12-24T06:44:00Z'));
    await pass(0);
    expect(askedPeriods(dwd)).toEqual(['2026-12-24T05:45:00Z/2026-12-24T07:45:00Z']);
    expect(call.value?.steps.filter(({ kind }) => kind === 'measured')).toHaveLength(16);
    expect(call.value?.steps.filter(({ kind }) => kind === 'forecast')).toHaveLength(9);
  });

  it('that the layer does not have is undefined', async () => {
    dwd.answer(RADAR, timeRefusal());
    const call = ask(newPoint(), new Date('2026-12-21T07:04:00Z'));
    await pass(0);
    expect(call).toMatchObject({ status: 'resolved' });
    expect(call.value).toBeUndefined();
  });
});

describe('a row that cannot be right', () => {
  /** A dry answer in which the row for 06:30 is replaced by others. */
  const instead =
    (...rows: readonly FeatureInput[]): Answer =>
    (request) =>
      featuresAnswer(
        ...rowsFor(request, RADAR_TIME, (minutes) => (minutes === -30 ? undefined : NO_RAIN)),
        ...rows,
      );
  const row = (value: unknown, time = '2026-12-24T06:30') => radarRow(RADAR_TIME, time, value);

  it.each<[string, readonly FeatureInput[], string]>([
    ['the value null', [row(null)], 'the answer could not be read.'],
    ['a value in quotes', [row('0.5')], 'the answer could not be read.'],
    ['a word', [row('NaN')], 'the answer could not be read.'],
    ['−5', [row(-5)], 'a step has the rain rate -5.'],
    ['−1', [row(-1)], 'a step has the rain rate -1.'],
    ['nearly −999', [row(-998.9)], 'a step has the rain rate -998.9.'],
    [
      'a step before the period',
      [row(0, '2026-12-24T05:55')],
      'a step is for 2026-12-24T05:55:00Z, outside the period.',
    ],
    [
      'a step after the period',
      [row(0, '2026-12-24T09:10')],
      'a step is for 2026-12-24T09:10:00Z, outside the period.',
    ],
    [
      'a step of another day without a value',
      [row(NO_COVERAGE, '2026-12-23T06:30')],
      'a step is for 2026-12-23T06:30:00Z, outside the period.',
    ],
    [
      'a step between two full 5 minutes',
      [row(0, '2026-12-24T06:32')],
      'a step is for 2026-12-24T06:32:00Z, which is not a full 5 minutes.',
    ],
    [
      'two steps with the same time',
      [row(1), row(3)],
      'there are two steps for 2026-12-24T06:30:00Z.',
    ],
    ['no time', [row(0, 'yesterday')], 'the answer could not be read.'],
    [
      'no value',
      [{ properties: { REFERENCE_TIME: `${RADAR_TIME}:00Z`, TIME: '2026-12-24T06:30:00Z' } }],
      'the column RV_ANALYSIS is missing.',
    ],
  ])('fails for %s', async (_, rows, message) => {
    expect((await read(instead(...rows))).error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed', source: 'radar' },
      message: `Rain radar: ${message}`,
    });
  });
});

describe('a slow or half-finished answer', () => {
  const sentAt = () => dwd.sent.map(({ atMs }) => atMs);

  it('is read after a pause when DWD was exchanging its files', async () => {
    const call = await read(dataMissingRefusal(), dryAnswer);
    expect(call.status).toBe('pending');
    await pass(8000);
    expect(call.value?.status).toBe('dry');
    expect(sentAt()).toEqual([0, 8000]);
  });

  it('is unavailable, with a time to come back, when the files are still missing then', async () => {
    const call = await read(dataMissingRefusal(), dataMissingRefusal());
    await pass(8000);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', retryAfter: 8, retryable: true, source: 'radar' },
      message: "Rain radar: DWD's map server could not read its data just now.",
    });
    expect(sentAt()).toEqual([0, 8000]);
  });

  it('asks for the same period again, though a newer measurement is due by then', async () => {
    vi.setSystemTime(new Date('2026-12-24T07:08:55Z'));
    await read(dataMissingRefusal(), dryAnswer);
    await pass(8000);
    expect(askedPeriods(dwd)).toEqual([
      '2026-12-24T06:00:00Z/2026-12-24T09:05:00Z',
      '2026-12-24T06:00:00Z/2026-12-24T09:05:00Z',
    ]);
  });

  it('fails when the text ends in the middle, and is not asked for again', async () => {
    const whole = await featuresAnswer(...MEISSEN_ROWS).text();
    const call = await read(new Response(whole.slice(0, whole.length / 2)));
    expect(call.error).toMatchObject({
      data: { reason: 'upstream_changed', source: 'radar' },
      message: 'Rain radar: the answer could not be read.',
    });
    expect(sentAt()).toEqual([0]);
  });

  const START = new TextEncoder().encode('{"type":"FeatureCollection","features":[');

  it.each<[string, () => Answer]>([
    ['there is no connection', () => noConnection],
    ['the connection breaks off in the text', () => streamed([START], { ending: 'break' }).answer],
    ['a page comes instead', () => htmlPage(200)],
    ['the gateway fails', () => htmlPage(502)],
  ])('is asked for once more after 1 s when %s', async (_, failure) => {
    const failed = await read(failure(), failure());
    await pass(1000);
    expect(failed.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', source: 'radar' },
    });
    expect(sentAt()).toEqual([0, 1000]);

    const mended = await read(failure(), dryAnswer);
    await pass(1000);
    expect(mended.value?.status).toBe('dry');
  });

  it('is given up at once when the gateway ran out of time', async () => {
    expect((await read(htmlPage(504))).error).toMatchObject({
      data: { reason: 'upstream_unavailable', source: 'radar', status: 504 },
      message: 'Rain radar: DWD answered with an error (status 504).',
    });
    expect(sentAt()).toEqual([0]);
  });

  it('is waited for up to 40 s, and kept for the next call when it comes later', async () => {
    const point = newPoint();
    dwd.answer(RADAR, delayed(50_000, featuresAnswer()));
    const first = ask(point);
    await pass(39_999);
    expect(first.status).toBe('pending');
    await pass(1);
    expect(first.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'upstream_timeout', retryable: true, source: 'radar' },
      message: 'Rain radar: DWD did not finish answering in time.',
    });

    const second = ask(point);
    await pass(9999);
    expect(second.status).toBe('pending');
    await pass(1);
    expect(second.value?.status).toBe('outside_radar_area');
    const third = ask(point);
    await pass(0);
    expect(third.value).toEqual(second.value);
    expect(dwd.sent).toHaveLength(1);
  });

  it('that stops in the middle ends after 60 s, and the next call asks anew', async () => {
    const point = newPoint();
    const stalled = streamed([START], { ending: 'stall' });
    dwd.answer(RADAR, stalled.answer, dryAnswer);
    const first = ask(point);
    await pass(40_000);
    expect(first.error).toMatchObject({ data: { reason: 'upstream_timeout', source: 'radar' } });
    const second = ask(point);
    await pass(20_000);
    expect(second.error).toMatchObject({ data: { reason: 'upstream_timeout', source: 'radar' } });
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);

    const third = ask(point);
    await pass(0);
    expect(third.value?.status).toBe('dry');
  });
});

describe('an answer that several calls share', () => {
  it('takes one request for ten calls', async () => {
    const point = newPoint();
    dwd.answer(RADAR, delayed(6000, featuresAnswer()));
    const calls = Array.from({ length: 10 }, () => ask(point));
    await pass(6000);
    expect(calls.map(({ value }) => value?.status)).toEqual(
      Array.from({ length: 10 }, () => 'outside_radar_area'),
    );
    expect(dwd.sent).toHaveLength(1);
  });

  it('holds for points 0.0004° apart and not for points 0.002° apart', async () => {
    dwd.answer(RADAR, dryAnswer, dryAnswer, dryAnswer);
    for (const [latitude, longitude] of [
      [48.4, 9.99],
      [48.4004, 9.9904],
      [48.402, 9.99],
      [48.4, 9.992],
    ] as const) {
      ask({ latitude, longitude });
      await pass(0);
    }
    expect(dwd.sent.map(({ url }) => url.searchParams.get('bbox'))).toEqual([
      '48.39500,9.98500,48.40500,9.99500',
      '48.39700,9.98500,48.40700,9.99500',
      '48.39500,9.98700,48.40500,9.99700',
    ]);
  });

  it('is kept for 4 minutes', async () => {
    const point = newPoint();
    dwd.answer(RADAR, dryAnswer, radarAnswer('2026-12-24T07:05', dry));
    ask(point);
    await pass(4 * 60_000 - 1);
    const kept = ask(point);
    await pass(0);
    expect(kept.value).toMatchObject({ radarTime: new Date('2026-12-24T07:00:00Z') });
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    const fresh = ask(point);
    await pass(0);
    expect(fresh.value).toMatchObject({ radarTime: new Date('2026-12-24T07:05:00Z') });
    expect(dwd.sent).toHaveLength(2);
  });

  it('is not the answer for another time at the same point', async () => {
    const point = newPoint();
    dwd.answer(RADAR, dryAnswer, dryAnswer, dryAnswer);
    for (const moment of [
      undefined,
      new Date('2026-12-24T03:00:00Z'),
      new Date('2026-12-24T03:02:00Z'),
      new Date('2026-12-24T03:03:00Z'),
    ]) {
      ask(point, moment);
      await pass(0);
    }
    expect(askedPeriods(dwd)).toEqual([
      '2026-12-24T06:00:00Z/2026-12-24T09:05:00Z',
      '2026-12-24T02:00:00Z/2026-12-24T04:00:00Z',
      '2026-12-24T02:05:00Z/2026-12-24T04:05:00Z',
    ]);
  });

  it('does not stand in for a newer one that fails', async () => {
    const point = newPoint();
    dwd.answer(RADAR, dryAnswer, htmlPage(504));
    ask(point);
    await pass(4 * 60_000);
    const next = ask(point);
    await pass(0);
    expect(next.error).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('is asked for anew after a failure', async () => {
    const point = newPoint();
    dwd.answer(RADAR, htmlPage(504), dryAnswer);
    ask(point);
    await pass(0);
    const next = ask(point);
    await pass(0);
    expect(next.value?.status).toBe('dry');
  });

  it('goes on while one call still waits, and is given up with the last', async () => {
    const point = newPoint();
    dwd.answer(RADAR, never);
    const [first, last] = [ask(point), ask(point)];
    await pass(1000);
    const signal = dwd.sent[0]?.request.signal;
    first.cancel();
    await pass(0);
    expect(first.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(last.status).toBe('pending');
    expect(signal?.aborted).toBe(false);
    last.cancel();
    await pass(0);
    expect(last.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(signal?.aborted).toBe(true);
  });
});

/** Steps five minutes apart from 10:00 on. `undefined` stands for one without a value. */
const stepsFrom = (rates: readonly (number | undefined)[], from = '10:00'): RainStep[] =>
  rates.flatMap((rateMmPerH, index) =>
    rateMmPerH === undefined
      ? []
      : {
          at: new Date(Date.parse(`2026-12-24T${from}:00Z`) + index * 300_000),
          kind: 'forecast' as const,
          minutesFromRadarTime: index * 5,
          rateMmPerH,
        },
  );

describe('findChanges', () => {
  const changes = (rates: readonly (number | undefined)[], now = '10:03:20', from?: string) => {
    const { rainingNow, startsAt, stopsAt } = findChanges(
      stepsFrom(rates, from),
      new Date(`2026-12-24T${now}Z`),
    );
    return [rainingNow, clock(startsAt), clock(stopsAt)];
  };

  it.each<[string, (number | undefined)[], ReturnType<typeof changes>]>([
    ['rain that stops and starts again', [1, 1, 0, 0, 2, 0], [true, '10:20', '10:10']],
    ['a dry spell, then rain that stops', [0, 0, 1, 1, 0], [false, '10:10', '10:20']],
    ['two showers, of which the first counts', [0, 1, 0, 1, 0], [false, '10:05', '10:10']],
    ['rain to the end', [1, 1, 1, 1], [true, undefined, undefined]],
    ['rain that begins and does not end', [0, 0, 1, 1], [false, '10:10', undefined]],
    ['no rain at all', [0, 0.099, 0], [false, undefined, undefined]],
    ['one wet step', [0, 0, 0.1, 0], [false, '10:10', '10:15']],
    ['a wet step now', [0.1, 0.099, 0], [true, undefined, '10:05']],
    ['a wet last step', [0, 0, 0.1], [false, '10:10', undefined]],
    ['no value now, then a start', [undefined, 0, 1], [undefined, '10:10', undefined]],
    ['no value now, then a stop', [undefined, 1, 0], [undefined, undefined, '10:10']],
    ['no value where rain begins', [0, undefined, 1], [false, '10:10', undefined]],
    ['no steps', [], [undefined, undefined, undefined]],
  ])('sees %s', (_, rates, expected) => {
    expect(changes(rates)).toEqual(expected);
  });

  it('looks from the step at or just before now, and at none before it', () => {
    // 09:50 to 10:15. Rain ends at 09:55 and 10:05 and begins at 10:00 and 10:10.
    const rates = [1, 0, 1, 0, 1, 1];
    expect(changes(rates, '09:59:59', '09:50')).toEqual([false, '10:00', '10:05']);
    expect(changes(rates, '10:00:00', '09:50')).toEqual([true, '10:10', '10:05']);
    expect(changes(rates, '10:04:59', '09:50')).toEqual([true, '10:10', '10:05']);
    expect(changes(rates, '10:05:00', '09:50')).toEqual([false, '10:10', undefined]);
    expect(changes(rates, '10:20:00', '09:50')).toEqual([undefined, undefined, undefined]);
  });
});

describe('sums', () => {
  it.each([
    // A rate over an hour is as much rain.
    [Array.from({ length: 12 }, () => 1.2), 1.2],
    // 24 × 0.1 / 12
    [Array.from({ length: 24 }, () => 0.1), 0.2],
    // (0.5 + 3 + 12.4 + 7.1 + 0.3) / 12 = 23.3 / 12 = 1.9417
    [[0, 0.5, 3, 12.4, 7.1, 0.3, 0], 1.94],
    // 0.066 / 12 = 0.0055, and 0.054 / 12 = 0.0045
    [[0.066], 0.01],
    [[0.054], 0],
    // A cloudburst: 180 / 12
    [[180], 15],
  ])('of %j come to %d mm', (rates, total) => {
    expect(totalMm(stepsFrom(rates))).toBe(total);
  });

  it('take the highest rate wherever it is', () => {
    expect(peakRate(stepsFrom([0, 12.4, 3]))).toBe(12.4);
    expect(peakRate(stepsFrom([7.125, 0]))).toBe(7.125);
    expect(peakRate(stepsFrom([0, 0]))).toBe(0);
  });
});
