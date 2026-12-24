/**
 * @fileoverview `dwd_get_rain_radar` through its whole contract, with DWD's servers as the only fake. Changes and sums
 * are worked out by hand from the rows served, and the text of a result is read back with an independent Markdown
 * parser. Every call has a point or town of its own, because answers are kept by point.
 * @module tests/tools/get-rain-radar.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getRainRadar } from '@/mcp-server/tools/definitions/get-rain-radar.tool.js';
import { getPlaceIndex } from '@/services/places/place-index.js';
import {
  dataMissingRefusal,
  featuresAnswer,
  htmlPage,
  timeRefusal,
} from '../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { BACKUP_MAPS, cellsAnswer, MAPS, mapFailure } from '../helpers/fake-map.js';
import {
  askedPeriods,
  MEISSEN_ROWS,
  NO_COVERAGE,
  NO_RAIN,
  RADAR,
  type Rate,
  radarAnswer,
} from '../helpers/radar-server.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

/** 08:04 in Germany, the first moment at which the measurement of 07:00 UTC is asked for. */
useFakeClock('2026-12-24T07:04:00Z');
const dwd = useFakeDwd();

/** The files of the index are read before the clock stops. */
beforeAll(async () => {
  await getPlaceIndex();
});

type Input = Parameters<typeof runToolContract<typeof getRainRadar>>[1];

const RADAR_TIME = '2026-12-24T07:00';
const dryAnswer = radarAnswer(RADAR_TIME, () => NO_RAIN);

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACE_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const NO_DATA =
  'The radar has no data here, which does not mean it is dry. dwd_get_weather gives the forecast.';
const missing = (steps: number, of: number) =>
  `The radar has no value for ${steps} of ${of} steps; status and summary cover only the others.`;

let points = 0;
const newPoint = () => ({ latitude: 48 + ++points / 100, longitude: 9 });
/** The map says this at every point unless a test says otherwise. */
const inUlm = () => cellsAnswer({ Gemeinden: ['808421000,Stadt Ulm'] });

const controllers: AbortController[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await pass(0);
});

/** Starts a call and leaves it to the test to move the clock. */
function start(input: Input) {
  const controller = new AbortController();
  controllers.push(controller);
  const { signal } = controller;
  const call = runToolContract(getRainRadar, input, { context: { signal } }).then((result) => {
    const [text = '', trailer = ''] = result.content.map((block) =>
      block.type === 'text' ? block.text : '',
    );
    return { data: result.structuredContent as Record<string, any>, result, text, trailer };
  });
  return Object.assign(track(call), { cancel: () => controller.abort() });
}

/** A call that has to succeed at once, at a new point unless `input` names a place. */
async function ask(answer: Answer, input: Input = {}, cells: Answer = inUlm()) {
  dwd.answer(RADAR, answer);
  dwd.answer(MAPS, cells);
  const call = start('place' in input || 'latitude' in input ? input : { ...newPoint(), ...input });
  await pass(0);
  if (!call.value) throw new Error(`The call is ${call.status}: ${call.error}`);
  expect(call.value.result.isError, call.value.text).toBeFalsy();
  return call.value;
}

/** The error of a call as a client gets it, which has to say the same in both places. */
function errorOf({ value }: ReturnType<typeof start>) {
  if (!value) throw new Error('The call has not ended.');
  const { data, result, text } = value;
  expect(result.isError, JSON.stringify(data).slice(0, 300)).toBe(true);
  const { code, data: details, message } = data.error;
  // Without the backslashes that keep a text from being read as Markdown, and the marks around names to send back.
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)|`/g, '');
  expect(plain).toContain(message);
  if (details?.recovery) expect(plain).toContain(details.recovery.hint);
  return { code, details, hint: details?.recovery?.hint, message, reason: details?.reason };
}

async function refusal(input: Input) {
  const call = start(input);
  await pass(0);
  return errorOf(call);
}

const german = (time: string) => `2026-12-24T${time}:00+01:00`;

describe('rain now', () => {
  it('is read from what DWD sent for Meißen', async () => {
    vi.setSystemTime(new Date('2026-12-24T07:49:30Z'));
    const { data } = await ask(
      featuresAnswer(...MEISSEN_ROWS),
      { latitude: 51.16, longitude: 13.47 },
      cellsAnswer({ Gemeinden: ['814627140,Stadt Meißen'] }),
    );
    const { steps, ...rest } = data;
    expect(rest).toEqual({
      attribution: [DATA_CREDIT, PLACE_CREDIT],
      radar_time: german('08:45'),
      rain_threshold_mm_per_h: 0.1,
      resolved: {
        also_matches: [],
        district: 'Meißen',
        input: '51.16, 13.47',
        kind: 'municipality',
        latitude: 51.16,
        longitude: 13.47,
        matched_by: 'coordinates',
        name: 'Meißen',
        state: 'Sachsen',
      },
      status: 'rain',
      steps_missing: 0,
      summary: {
        // 0.768 mm in 5 minutes
        peak_mm_per_h: 9.216,
        raining_now: true,
        // 0.108 mm/h after 0.072 and 0.084, which are below the threshold.
        starts_at: german('09:30'),
        stops_at: german('09:20'),
        total_next_2h_mm: 2.17,
      },
    });
    expect(steps).toHaveLength(37);
    const step = (kind: string, minutes: number, rate: number, time: string) => ({
      kind,
      minutes_from_radar_time: minutes,
      rain_mm_per_h: rate,
      time: german(time),
    });
    expect([steps[0], steps[12], steps[13], steps[36]]).toEqual([
      step('measured', -60, 0.84, '07:45'),
      step('measured', 0, 4.968, '08:45'),
      step('forecast', 5, 4.968, '08:50'),
      step('forecast', 120, 0, '10:45'),
    ]);
  });

  // The measurement of 08:00 stands for now, and minutes count from it.
  it.each<[string, Rate, object]>([
    [
      'it is dry until a shower of half an hour',
      (at) => (at >= 30 && at < 60 ? 2.4 : NO_RAIN),
      {
        peak_mm_per_h: 2.4,
        raining_now: false,
        starts_at: german('08:30'),
        stops_at: german('09:00'),
        total_next_2h_mm: 1.2,
      },
    ],
    [
      'it rains through to the end',
      () => 1.5,
      { peak_mm_per_h: 1.5, raining_now: true, total_next_2h_mm: 3 },
    ],
    [
      'one step is wet',
      (at) => (at === 90 ? 0.6 : 0),
      {
        peak_mm_per_h: 0.6,
        raining_now: false,
        starts_at: german('09:30'),
        stops_at: german('09:35'),
        total_next_2h_mm: 0.05,
      },
    ],
    [
      'it has just stopped',
      (at) => (at < 0 ? 12 : NO_RAIN),
      { peak_mm_per_h: 12, raining_now: false, total_next_2h_mm: 0 },
    ],
  ])('says when it starts and stops and how much falls when %s', async (_, rate, summary) => {
    const { data, trailer } = await ask(radarAnswer(RADAR_TIME, rate));
    expect(data).toMatchObject({ status: 'rain', steps_missing: 0 });
    expect(data.summary).toEqual(summary);
    expect(data).not.toHaveProperty('notice');
    expect(trailer).toBe('');
  });

  it('is dry only where every step has a value below the threshold', async () => {
    const { data } = await ask(radarAnswer(RADAR_TIME, (at) => (at === 60 ? 0.099 : NO_RAIN)));
    expect(data).toMatchObject({ status: 'dry', steps_missing: 0 });
    expect(data.summary).toEqual({
      peak_mm_per_h: 0.099,
      raining_now: false,
      // 0.099 / 12
      total_next_2h_mm: 0.01,
    });
  });

  it('is not known when the current step has no value', async () => {
    const { data, trailer } = await ask(
      radarAnswer(RADAR_TIME, (at) => (at === 0 ? NO_COVERAGE : at < 15 ? 0 : 1.2)),
    );
    expect(data).toMatchObject({ status: 'rain', steps_missing: 1 });
    expect(data.summary).toEqual({
      peak_mm_per_h: 1.2,
      starts_at: german('08:15'),
      // The 22 steps from 08:15 to 10:00.
      total_next_2h_mm: 2.2,
    });
    expect(data.notice).toBe(missing(1, 37));
    expect(trailer).toContain(missing(1, 37));
  });

  it.each<[number, string, Rate, object]>([
    [
      5,
      '2026-12-24T06:55',
      (at) => (at >= 5 && at < 20 ? 2.4 : 0),
      { radar_time: german('07:55'), steps_missing: 0 },
    ],
    [
      10,
      '2026-12-24T06:50',
      (at) => (at >= 10 && at < 25 ? 2.4 : 0),
      { radar_time: german('07:50'), steps_missing: 0 },
    ],
  ])('is forecast by a radar %i minutes behind', async (minutes, radarTime, rate, times) => {
    const { data } = await ask(radarAnswer(radarTime, rate));
    expect(data).toMatchObject(times);
    expect(data.summary).toEqual({
      peak_mm_per_h: 2.4,
      raining_now: true,
      stops_at: german('08:15'),
      total_next_2h_mm: 0.6,
    });
    expect(data.steps.find(({ time }: { time: string }) => time === german('08:00'))).toEqual({
      kind: 'forecast',
      minutes_from_radar_time: minutes,
      rain_mm_per_h: 2.4,
      time: german('08:00'),
    });
  });

  it('counts two hours when DWD published after less than 4 minutes', async () => {
    vi.setSystemTime(new Date('2026-12-24T07:03:40Z'));
    const { data } = await ask(radarAnswer(RADAR_TIME, () => 1.2));
    expect(data.radar_time).toBe(german('08:00'));
    expect(data.summary.total_next_2h_mm).toBe(2.4);
  });
});

describe('a point without data', () => {
  it('outside the radar grid is not called dry', async () => {
    const { data, trailer } = await ask(
      featuresAnswer(),
      { latitude: 40, longitude: -20 },
      cellsAnswer({}),
    );
    expect(data).toEqual({
      attribution: [DATA_CREDIT],
      notice: NO_DATA,
      rain_threshold_mm_per_h: 0.1,
      resolved: {
        also_matches: [],
        input: '40, -20',
        kind: 'point',
        latitude: 40,
        longitude: -20,
        matched_by: 'coordinates',
        name: '40, -20',
      },
      status: 'outside_radar_area',
      steps: [],
      steps_missing: 37,
    });
    expect(trailer).toContain(NO_DATA);
  });

  it.each<[string, Rate, Input]>([
    ['now, with rain in the forecast', (at) => (at > 0 ? 1.2 : NO_COVERAGE), {}],
    ['at a past moment', () => NO_COVERAGE, { past_time: '2026-12-22T12:00' }],
  ])('that no radar covers is not called dry: %s', async (_, rate, input) => {
    const { data } = await ask(radarAnswer(RADAR_TIME, rate), input);
    expect(data).toMatchObject({
      notice: NO_DATA,
      radar_time: german('08:00'),
      status: 'no_radar_coverage',
      steps: [],
      steps_missing: input.past_time ? 25 : 37,
    });
    expect(data).not.toHaveProperty('summary');
  });

  it('in most of the next two hours says so, as DWD answered for Amsterdam', async () => {
    const answer = radarAnswer(RADAR_TIME, (at) => (at > 5 ? NO_COVERAGE : NO_RAIN));
    const { data, trailer } = await ask(answer, {}, cellsAnswer({}));
    expect(data).toMatchObject({
      notice: missing(23, 37),
      status: 'dry',
      steps_missing: 23,
    });
    expect(data.steps).toHaveLength(14);
    expect(trailer).toContain(missing(23, 37));
  });

  it('in the next two hours has no total for them', async () => {
    const { data } = await ask(radarAnswer(RADAR_TIME, (at) => (at > 0 ? NO_COVERAGE : NO_RAIN)));
    expect(data).toMatchObject({ steps_missing: 24 });
    expect(data.summary).not.toHaveProperty('total_next_2h_mm');
  });
});

describe('a named place', () => {
  const centreOf = (name: string) =>
    `Read at the centre of ${name}; send latitude and longitude for an exact spot.`;

  it('is read at its centre, which the result says', async () => {
    dwd.answer(RADAR, dryAnswer);
    const call = start({ place: 'Freiburg im Breisgau' });
    await pass(0);
    // Nothing but the radar is asked, at 47.9948, 7.8499.
    expect(dwd.sent.map(({ url }) => `${url.host}${url.pathname}`)).toEqual([RADAR]);
    expect(dwd.sent[0]?.url.searchParams.get('bbox')).toBe('47.99000,7.84500,48.00000,7.85500');
    expect(call.value?.data).toMatchObject({
      attribution: [DATA_CREDIT, PLACE_CREDIT],
      notice: centreOf('Freiburg im Breisgau'),
      resolved: { latitude: 47.9948, longitude: 7.8499, matched_by: 'name' },
      status: 'dry',
    });
  });

  it.each([
    ['Bad Tölz', '„Bad Tölz“', 'Bad Tölz'],
    ['München', 'Mu\u0308nchen', 'München'],
    ['Köln-Porz', 'Köln–Porz', 'Köln-Porz'],
    ['Jena', '  JENA ', 'Jena'],
  ])('%s is the same point when sent as %s', async (plain, pasted, name) => {
    dwd.answer(RADAR, dryAnswer);
    const [one, other] = [start({ place: plain }), start({ place: pasted })];
    await pass(0);
    expect(one.value?.data.resolved.name).toBe(name);
    expect(one.value?.data.notice).toBe(centreOf(name));
    const { input: _, matched_by: __, ...place } = one.value?.data.resolved ?? {};
    expect(other.value?.data.resolved).toMatchObject(place);
    expect(dwd.sent).toHaveLength(1);
  });

  it('gets its notices in one order: which town, where in it, what is missing', async () => {
    const { data } = await ask(
      radarAnswer(RADAR_TIME, (at) => (at === -30 ? undefined : NO_RAIN)),
      { place: 'Halle' },
    );
    expect(data.notice).toMatch(/^Read as Halle \(Saale\) \(Sachsen-Anhalt\)\. Other towns .+: /);
    expect(data.notice.endsWith(` ${centreOf('Halle (Saale)')} ${missing(1, 37)}`)).toBe(true);
  });

  it('that is a station is an exact spot', async () => {
    dwd.answer(STATION_LIST, stationListAnswer());
    const { data } = await ask(
      dryAnswer,
      { place: 'Zugspitze' },
      cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] }),
    );
    expect(data.resolved).toMatchObject({ kind: 'station', name: 'Zugspitze' });
    expect(data).not.toHaveProperty('notice');
    const sent = dwd.sent.find(({ url }) => url.pathname.endsWith('/wms'));
    // 47.421037, 10.984761
    expect(sent?.url.searchParams.get('bbox')).toBe('47.41600,10.98000,47.42600,10.99000');
  });
});

describe('coordinates', () => {
  it('ask the radar before their municipality is known', async () => {
    dwd.answer(RADAR, dryAnswer);
    dwd.answer(MAPS, never);
    const call = start(newPoint());
    await pass(0);
    expect(dwd.sent.map(({ url }) => url.pathname).toSorted()).toEqual([
      '/geoserver/dwd/ows',
      '/geoserver/dwd/wms',
    ]);
    expect(call.status).toBe('pending');
  });

  it('lose only the name of the place when the map server fails', async () => {
    const answer = radarAnswer(RADAR_TIME, () => 1.2);
    const { latitude, longitude } = newPoint();
    const { data } = await ask(answer, { latitude, longitude }, mapFailure());
    const known = await ask(answer);
    expect(data).toEqual({
      ...known.data,
      attribution: [DATA_CREDIT],
      notice: "DWD's map server did not say which municipality this point is in.",
      resolved: {
        also_matches: [],
        input: `${latitude}, ${longitude}`,
        kind: 'point',
        latitude,
        longitude,
        matched_by: 'coordinates',
        name: `${latitude}, ${longitude}`,
      },
    });
    expect(known.data.resolved.name).toBe('Ulm');
  });

  it('are answered without the name after 15 s when neither map server ever says it', async () => {
    dwd.answer(RADAR, dryAnswer);
    dwd.answer(MAPS, never);
    dwd.answer(BACKUP_MAPS, never);
    const call = start(newPoint());
    await pass(15_000 - 1);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value?.data).toMatchObject({ resolved: { kind: 'point' }, status: 'dry' });
    // The search for the name goes on for the next caller, and holds a place in the queue until it ends.
    await pass(45_000);
  });

  it('abroad have no name, and no notice about it', async () => {
    const { data } = await ask(dryAnswer, {}, cellsAnswer({}));
    expect(data).toMatchObject({ resolved: { kind: 'point' }, status: 'dry' });
    expect(data).not.toHaveProperty('notice');
  });
});

describe('past_time', () => {
  const periodOf = async (past_time: string, radarTime = RADAR_TIME) => {
    const answer = await ask(
      radarAnswer(radarTime, () => 1.2),
      { past_time },
    );
    return { ...answer, period: askedPeriods(dwd).at(-1) };
  };

  it.each([
    '2026-12-21T17:00',
    '2026-12-21 17:00',
    '21.12.2026 17:00',
    '2026-12-21T16:00Z',
    '2026-12-21t16:00z',
    '2026-12-21T18:00+02:00',
    ' 2026-12-21T17:00:00 ',
  ])('%j is Monday at 5 in Germany', async (past_time) => {
    const { data, period } = await periodOf(past_time);
    expect(period).toBe('2026-12-21T15:00:00Z/2026-12-21T17:00:00Z');
    expect(data).toMatchObject({
      radar_time: german('08:00'),
      status: 'rain',
      steps_missing: 0,
      // 25 steps: 30 / 12
      summary: { peak_mm_per_h: 1.2, total_mm: 2.5 },
    });
    expect(Object.keys(data.summary).toSorted()).toEqual(['peak_mm_per_h', 'total_mm']);
    expect(data.steps).toHaveLength(25);
    expect(data.steps[0]).toEqual({
      kind: 'measured',
      minutes_from_radar_time: -3840,
      rain_mm_per_h: 1.2,
      time: '2026-12-21T16:00:00+01:00',
    });
    expect(data.steps[24].time).toBe('2026-12-21T18:00:00+01:00');
  });

  it('20 minutes ago counts the forecast steps, too', async () => {
    const { data } = await periodOf('2026-12-24T07:44');
    const kinds = data.steps.map(({ kind }: { kind: string }) => kind);
    // 06:45 to 08:00 measured, 08:05 to 08:45 forecast.
    expect(kinds.lastIndexOf('measured')).toBe(15);
    expect(kinds.indexOf('forecast')).toBe(16);
    expect(data.summary).toEqual({ peak_mm_per_h: 1.2, total_mm: 2.5 });
  });

  it.each(['', '   '])('%j is not sent, so now is meant', async (past_time) => {
    const { data, period } = await periodOf(past_time);
    expect(period).toBe('2026-12-24T06:00:00Z/2026-12-24T09:05:00Z');
    expect(data.summary).toMatchObject({ raining_now: true });
  });

  it.each([
    ['2026-12-21T08:04', '2026-12-21T06:05:00Z/2026-12-21T08:05:00Z'],
    ['2026-12-24T08:04', '2026-12-24T06:05:00Z/2026-12-24T08:05:00Z'],
  ])('%s is just inside the last 72 hours', async (past_time, period) => {
    expect((await periodOf(past_time)).period).toBe(period);
  });

  const RANGE_HINT =
    'Choose a past_time within the last 72 hours. For older rain use dwd_get_observations with element precipitation and interval 10min or hour.';

  it.each([
    ['2026-12-21T08:03', 'is more than 72 hours ago'],
    ['2026-12-21T07:03:59Z', 'is more than 72 hours ago'],
    ['2026-12-24T08:05', 'is in the future'],
    ['2026-12-24T07:04:01Z', 'is in the future'],
  ])('%s is just outside of them, and costs no request', async (past_time, why) => {
    expect(await refusal({ ...newPoint(), past_time })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      hint: RANGE_HINT,
      message: `past_time ${past_time} ${why}.`,
      reason: 'past_time_out_of_range',
    });
    expect(dwd.sent).toEqual([]);
  });

  it('is out of range when the layer does not have it', async () => {
    dwd.answer(RADAR, timeRefusal());
    dwd.answer(MAPS, inUlm());
    expect(await refusal({ ...newPoint(), past_time: '2026-12-21T09:00' })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      hint: RANGE_HINT,
      message: "past_time 2026-12-21T09:00 is not among the times that DWD's radar layer has.",
      reason: 'past_time_out_of_range',
    });
  });

  const noTime = (text: string) => `past_time needs a time of day, and "${text}" has none.`;
  const unread = (text: string) =>
    `past_time is not a date in a form this server reads: "${text}".`;

  it.each([
    ['2026-12-23', noTime('2026-12-23')],
    ['23.12.2026', noTime('23.12.2026')],
    ['yesterday', noTime('yesterday')],
    ['2026-12', noTime('2026-12')],
    ['Monday at 5', unread('Monday at 5')],
    ['„2026-12-23T17:00“', unread('„2026-12-23T17:00“')],
    ['2026–12–23 17:00', unread('2026–12–23 17:00')],
    ['2026-12-23T25:00', unread('2026-12-23T25:00')],
    ['2026-11-31T12:00', 'past_time names a day that does not exist: "2026-11-31T12:00".'],
  ])('%j names no moment', async (past_time, message) => {
    expect(await refusal({ ...newPoint(), past_time })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      hint: 'Send past_time as a date and a time of day, such as 2026-07-01T17:00 for German time or 2026-07-01T15:00Z for UTC.',
      message,
      reason: 'invalid_date',
    });
    expect(dwd.sent).toEqual([]);
  });

  describe('where clocks change', () => {
    it('takes the hour that comes twice as the first one', async () => {
      vi.setSystemTime(new Date('2026-10-25T09:04:00Z'));
      const { data, period } = await periodOf('2026-10-25T02:30', '2026-10-25T09:00');
      expect(period).toBe('2026-10-24T23:30:00Z/2026-10-25T01:30:00Z');
      const times = data.steps.map(({ time }: { time: string }) => time);
      expect([times[0], times[17], times[18], times[24]]).toEqual([
        '2026-10-25T01:30:00+02:00',
        '2026-10-25T02:55:00+02:00',
        '2026-10-25T02:00:00+01:00',
        '2026-10-25T02:30:00+01:00',
      ]);
      const second = await periodOf('2026-10-25T02:30+01:00', '2026-10-25T09:00');
      expect(second.period).toBe('2026-10-25T00:30:00Z/2026-10-25T02:30:00Z');
    });

    it('refuses the hour that does not exist, and reads the one after it', async () => {
      vi.setSystemTime(new Date('2026-03-29T09:04:00Z'));
      expect(await refusal({ ...newPoint(), past_time: '2026-03-29T02:30' })).toMatchObject({
        message:
          'past_time names a time that does not exist in Germany, because clocks were put forward over it: "2026-03-29T02:30". Send a time one hour later, or give its offset, such as Z for UTC.',
        reason: 'invalid_date',
      });
      const { data, period } = await periodOf('2026-03-29T03:00', '2026-03-29T09:00');
      expect(period).toBe('2026-03-29T00:00:00Z/2026-03-29T02:00:00Z');
      expect(data.steps[11].time).toBe('2026-03-29T01:55:00+01:00');
      expect(data.steps[12].time).toBe('2026-03-29T03:00:00+02:00');
    });

    it('counts 72 hours that passed, not 3 days on the clock', async () => {
      // 08:00 in summer time; 72 hours before it was 07:00.
      vi.setSystemTime(new Date('2026-03-30T06:00:00Z'));
      const { period } = await periodOf('2026-03-27T07:00', '2026-03-30T05:55');
      expect(period).toBe('2026-03-27T05:00:00Z/2026-03-27T07:00:00Z');
      expect((await refusal({ ...newPoint(), past_time: '2026-03-27T06:59' })).reason).toBe(
        'past_time_out_of_range',
      );
    });
  });
});

describe('a call that fails', () => {
  it.each<[Input, string, JsonRpcErrorCode, string]>([
    [
      {},
      'location_missing',
      JsonRpcErrorCode.ValidationError,
      'Repeat the call with place (a German town or city quarter) or with both latitude and longitude.',
    ],
    [
      { place: ' ' },
      'location_missing',
      JsonRpcErrorCode.ValidationError,
      'Repeat the call with place (a German town or city quarter) or with both latitude and longitude.',
    ],
    [
      { latitude: 48.4, longitude: 9.99, place: 'Ulm' },
      'location_conflict',
      JsonRpcErrorCode.ValidationError,
      'Repeat the call with either place alone or latitude and longitude together.',
    ],
    [
      { latitude: 48.4 },
      'location_conflict',
      JsonRpcErrorCode.ValidationError,
      'Repeat the call with either place alone or latitude and longitude together.',
    ],
    [
      { place: 'Neustadt' },
      'place_ambiguous',
      JsonRpcErrorCode.ValidationError,
      'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
    ],
    [
      { place: 'Freiburg, Schweiz' },
      'place_not_found',
      JsonRpcErrorCode.NotFound,
      'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
    ],
    [
      { place: 'Bayern' },
      'place_too_broad',
      JsonRpcErrorCode.ValidationError,
      'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
    ],
  ])('for the place in %j does not ask the radar', async (input, reason, code, hint) => {
    dwd.answer(STATION_LIST, stationListAnswer());
    expect(await refusal(input)).toMatchObject({ code, hint, reason });
    expect(askedPeriods(dwd)).toEqual([]);
  });

  const UNAVAILABLE =
    "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.";

  it.each<[string, readonly Answer[], object]>([
    [
      'is exchanging its files for longer than the pause',
      [dataMissingRefusal(), dataMissingRefusal()],
      {
        code: JsonRpcErrorCode.ServiceUnavailable,
        details: { retryAfter: 8, retryable: true, source: 'radar' },
        hint: UNAVAILABLE,
        message: "Rain radar: DWD's map server could not read its data just now.",
        reason: 'upstream_unavailable',
      },
    ],
    [
      'gives up after its own limit',
      [htmlPage(504)],
      { hint: UNAVAILABLE, reason: 'upstream_unavailable' },
    ],
    [
      'has no measurement of the last hour',
      [timeRefusal()],
      { hint: UNAVAILABLE, reason: 'upstream_unavailable' },
    ],
    [
      'sends a value that cannot be',
      [radarAnswer(RADAR_TIME, () => null)],
      {
        code: JsonRpcErrorCode.SerializationError,
        details: { retryable: false, source: 'radar' },
        hint: "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
        reason: 'upstream_changed',
      },
    ],
  ])('says so when DWD %s', async (_, answers, expected) => {
    dwd.answer(RADAR, ...answers);
    dwd.answer(MAPS, inUlm());
    const call = start(newPoint());
    await pass(8000);
    expect(errorOf(call)).toMatchObject(expected);
  });

  it('after 40 s without an answer finds it when it is repeated', async () => {
    const point = newPoint();
    dwd.answer(RADAR, delayed(50_000, featuresAnswer()));
    dwd.answer(MAPS, inUlm());
    const first = start(point);
    await pass(39_999);
    expect(first.status).toBe('pending');
    await pass(1);
    expect(errorOf(first)).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      details: { retryable: true, source: 'radar' },
      hint: 'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
      reason: 'upstream_timeout',
    });
    const second = start(point);
    await pass(10_000);
    expect(second.value?.data).toMatchObject({
      resolved: { name: 'Ulm' },
      status: 'outside_radar_area',
    });
    expect(askedPeriods(dwd)).toHaveLength(1);
  });

  it('because too many calls wait for DWD says when to come back', async () => {
    dwd.answer(RADAR, never);
    dwd.answer(MAPS, never);
    // Two requests run and 30 wait: the radar and the municipality for each of 16 points.
    const waiting = Array.from({ length: 16 }, () => start(newPoint()));
    await pass(0);
    expect(waiting.every(({ status }) => status === 'pending')).toBe(true);
    expect(await refusal(newPoint())).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      details: { retryAfter: expect.any(Number), retryable: true },
      hint: 'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
      reason: 'server_busy',
    });
  });

  it('because it was cancelled ends its requests', async () => {
    dwd.answer(RADAR, never);
    dwd.answer(MAPS, never);
    const call = start(newPoint());
    await pass(1000);
    const signals = dwd.sent.map(({ request }) => request.signal);
    expect(signals.map(({ aborted }) => aborted)).toEqual([false, false]);
    call.cancel();
    await pass(0);
    expect(signals.map(({ aborted }) => aborted)).toEqual([true, true]);
    expect(errorOf(call).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

describe('the text of a result', () => {
  const words = (text: string | undefined) => (text === 'not available' ? undefined : text);
  const number = (text: string | undefined) => {
    const plain = words(text)?.replace(/ mm(?:\/h)?$/, '');
    return plain === undefined ? undefined : Number(plain);
  };
  const change = (text: string | undefined) =>
    text === 'none within the forecast' || text === 'not in the steps with a value'
      ? undefined
      : text;

  /** Everything a reader of the text can know, in the shape of the structured content. */
  function readBack(blocks: readonly ReadBlock[], trailer: readonly ReadBlock[]): unknown {
    const sections = new Map<string, ReadBlock[]>();
    for (const block of blocks) {
      if (block.kind === 'heading') sections.set(block.text, []);
      else [...sections.values()].at(-1)?.push(block);
    }
    const list = (heading: string) => {
      const found = sections.get(heading)?.find((block) => block.kind === 'list');
      return found?.kind === 'list' ? found.items : [];
    };
    const facts = (heading: string): Record<string, string> =>
      Object.fromEntries(list(heading).map(({ label = '', text }) => [label, text]));
    const place = facts('Place');
    const rain = facts('Rain');
    const table = sections.get('Every 5 minutes')?.find((block) => block.kind === 'table');
    const rows = table?.kind === 'table' ? table.rows : [];
    const [notice] = trailer;
    return JSON.parse(
      JSON.stringify({
        attribution: list('Credits').map(({ text }) => text),
        notice: notice?.kind === 'quote' ? notice.text : undefined,
        radar_time: words(rain['Radar time']),
        rain_threshold_mm_per_h: number(rain['Counts as rain from']),
        resolved: {
          also_matches:
            place['Also matches'] === 'nothing else' ? [] : place['Also matches']?.split('; '),
          district: words(place.District),
          input: place.Sent,
          kind: place.Kind,
          latitude: number(place.Latitude),
          longitude: number(place.Longitude),
          matched_by: place['Matched by'],
          name: place.Name,
          state: words(place.State),
        },
        status: rain.Status,
        steps: rows.map(([time, minutes, rate, kind]) => ({
          kind,
          minutes_from_radar_time: number(minutes),
          rain_mm_per_h: number(rate),
          time,
        })),
        steps_missing: number(facts('Every 5 minutes')['Steps missing']),
        summary: rain.Peak && {
          peak_mm_per_h: number(rain.Peak),
          raining_now: words(rain['Raining now']) && rain['Raining now'] === 'true',
          starts_at: change(rain['Next start']),
          stops_at: change(rain['Next stop']),
          total_mm: number(rain['Total of the steps']),
          total_next_2h_mm: number(rain['Total of the next 2 hours']),
        },
      }),
    );
  }

  it('says all that the structured content has', async () => {
    const shower: Rate = (at) => (at >= 30 && at < 60 ? 2.4 : NO_RAIN);
    const results = [
      await ask(radarAnswer(RADAR_TIME, shower), { place: 'Oberried' }),
      await ask(radarAnswer(RADAR_TIME, () => 0.25)),
      await ask(radarAnswer(RADAR_TIME, (at) => (at === 0 ? NO_COVERAGE : 1))),
      await ask(
        radarAnswer(RADAR_TIME, () => 12.345),
        { past_time: '2026-12-22T17:00' },
      ),
      await ask(featuresAnswer(), {}, cellsAnswer({})),
      await ask(radarAnswer(RADAR_TIME, () => NO_COVERAGE)),
    ];
    const texts = readMarkdown(results.flatMap(({ text, trailer }) => [text, trailer]));
    for (const [index, { data }] of results.entries()) {
      const [blocks = [], trailer = []] = texts.slice(2 * index, 2 * index + 2);
      expect(blocks[0]).toEqual({
        kind: 'heading',
        level: 2,
        text: `Rain radar for ${data.resolved.name}`,
      });
      expect(readBack(blocks, trailer)).toEqual(data);
    }
    expect(results.map(({ data }) => data.status)).toEqual([
      'rain',
      'rain',
      'rain',
      'rain',
      'outside_radar_area',
      'no_radar_coverage',
    ]);
  });
});
