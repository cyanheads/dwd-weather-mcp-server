/**
 * @fileoverview When a station fell silent and when it was back, also where that lies outside the period: what the
 * inventory tells, what DWD has to be asked, and what is said when DWD does not answer.
 * @module tests/services/climate/station-gaps.test
 */

import { describe, expect, it } from 'vitest';
import { slotUpTo } from '@/services/climate/slots.js';
import { describeGaps, type GapOptions, type StationGap } from '@/services/climate/station-gaps.js';
import type { SetSeries } from '@/services/climate/station-set.js';
import { stepText, toStep } from '@/services/climate/time-steps.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  measurementQueries,
  readCondition,
  seededRandom,
} from '../../helpers/measurement-server.js';
import { CLIMATE, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

const RAIN = { element: 'precipitation', interval: 'day' } as const;
const RAIN_TEN_MIN = { element: 'precipitation', interval: '10min' } as const;
const RAIN_HOURS = { element: 'precipitation', interval: 'hour' } as const;
const SUNSHINE = { element: 'sunshine', interval: 'hour' } as const;

/** A time of the period, or an hour in UTC written as `2021-07-14T05`, or a 10-min instant as `2021-07-14T05:20`. */
const full = (time: string): string =>
  time.length === 13 ? `${time}:00:00Z` : time.length === 16 ? `${time}:00Z` : time;
const short = (time: string, interval: SetSeries['interval'] = 'hour'): string =>
  interval === '10min' ? time.replace(':00Z', '') : time.replace(':00:00Z', '');

interface Silent {
  /** First and last missing time inside the period, for each gap. */
  readonly gaps: readonly (readonly [from: string, to: string])[];
  /** First and last value of the record. All years when left out. */
  readonly span?: readonly [first: string, last: string];
}

/** The gaps of some stations as `from to missing`, and `open` at the end of one that nothing follows. */
async function describeAll(
  series: SetSeries,
  [from, to]: readonly [string, string],
  stations: Readonly<Record<string, Silent>>,
  options?: GapOptions,
): Promise<{ failed: boolean; gaps: Record<string, string[]> }> {
  const { interval } = series;
  const step = (time: string) => toStep(full(time), interval);
  const slot = (time: string) => slotUpTo(step(time), series);
  const always =
    interval === '10min'
      ? ['2001-11-01T00:00', '2026-12-23T23:50']
      : interval === 'hour'
        ? ['1995-09-01T00', '2026-12-23T23']
        : ['1941', '2026'];
  const { gapsOf, isSearchFailed } = await describeGaps(
    Object.entries(stations).map(([id, { gaps, span = always }]) => ({
      gaps: gaps.map(([first, last]) => ({ from: slot(first), to: slot(last) })),
      id,
      span: { first: full(span[0] ?? ''), last: full(span[1] ?? '') },
    })),
    { from: step(from), to: step(to) },
    series,
    startCall().deadline,
    options,
  );
  const toText = ({ from: first, missing, open, to: last }: StationGap) =>
    [first && short(first, interval), last && short(last, interval), missing, open && 'open']
      .map((part) => (part === undefined ? '?' : part))
      .filter((part) => part !== false)
      .join(' ');
  return {
    failed: isSearchFailed,
    gaps: Object.fromEntries(Array.from(gapsOf, ([id, gaps]) => [id, gaps.map(toText)])),
  };
}

/** Rows of a station with a value at these times. */
const rowsAt = (code: string, stamps: readonly string[]): MeasuredRow[] =>
  stamps.map((stamp) => ({ code, stamp: full(stamp).replace('Z', ''), value: 1 }));

/** Every hour from one to another. */
function hoursFrom(first: string, last: string): string[] {
  const start = toStep(full(first), 'hour');
  const count = toStep(full(last), 'hour') - start + 1;
  return Array.from({ length: count }, (_, at) => short(stepText(start + at, 'hour')));
}

/** Every 10-minute step from one to another, as `YYYY-MM-DDTHH:MM:00Z`. */
function tenMinutesFrom(first: string, last: string): string[] {
  const start = toStep(full(first), '10min');
  const count = toStep(full(last), '10min') - start + 1;
  return Array.from({ length: count }, (_, at) => stepText(start + at, '10min'));
}

const serve = (layer: string, rows: readonly MeasuredRow[], count: number): void => {
  const answer = measurementAnswer({ [layer]: rows }, { random: seededRandom(5) });
  dwd.answer(CLIMATE, ...times(count, answer));
};

/** The rain of the flood on the Ahr. */
const FLOOD = ['2021-07-12', '2021-07-17'] as const;
const DAYS = ['1941-01-01', '2026-12-23'] as const;

describe('a gap of days', () => {
  const describeOne = async (silent: Silent) =>
    (await describeAll(RAIN, FLOOD, { 'cdc:1': { span: DAYS, ...silent } })).gaps['cdc:1'];

  it.each<[string, Silent, string[]]>([
    [
      'inside the period has both ends in it',
      {
        gaps: [
          ['2021-07-13', '2021-07-13'],
          ['2021-07-15', '2021-07-16'],
        ],
      },
      ['2021-07-13 2021-07-13 1', '2021-07-15 2021-07-16 2'],
    ],
    [
      'before the first value of the record has no start',
      { gaps: [['2021-07-12', '2021-07-13']], span: ['2021-07-14', '2026-12-23'] },
      ['? 2021-07-13 2'],
    ],
    [
      'to the end of a closed record stays open',
      { gaps: [['2021-07-15', '2021-07-17']], span: ['1941-01-01', '2021-07-14'] },
      ['2021-07-15 ? 3 open'],
    ],
    [
      'of a record that ended just before the period starts after its last value',
      { gaps: [['2021-07-12', '2021-07-17']], span: ['1941-01-01', '2021-07-08'] },
      ['2021-07-09 ? 6 open'],
    ],
    [
      'of a record that ended on the eve of the period starts with it',
      { gaps: [['2021-07-12', '2021-07-17']], span: ['1941-01-01', '2021-07-11'] },
      ['2021-07-12 ? 6 open'],
    ],
    ['is none for a station that has every value', { gaps: [] }, []],
  ])('%s, and DWD is not asked', async (_, silent, expected) => {
    expect(await describeOne(silent)).toEqual(expected);
    expect(dwd.sent).toEqual([]);
  });

  it('at the start of the period began after the last value before it', async () => {
    serve('P1D_RR', rowsAt('1', ['2021-06-30', '2021-07-05', '2021-07-14', '2021-07-20']), 1);
    const silent: Silent = { gaps: [['2021-07-12', '2021-07-13']] };
    expect(await describeOne(silent)).toEqual(['2021-07-06 2021-07-13 2']);
  });

  it('at the end of the period lasted to the first value after it', async () => {
    serve('P1D_RR', rowsAt('1', ['2021-07-05', '2021-07-13', '2021-11-30', '2021-12-01']), 1);
    const silent: Silent = { gaps: [['2021-07-14', '2021-07-17']] };
    expect(await describeOne(silent)).toEqual(['2021-07-14 2021-11-29 4']);
  });

  it('over all of the period is followed both ways', async () => {
    serve('P1D_RR', rowsAt('1', ['2021-07-09', '2021-07-10', '2021-07-19', '2021-07-20']), 2);
    const silent: Silent = { gaps: [['2021-07-12', '2021-07-17']] };
    expect(await describeOne(silent)).toEqual(['2021-07-11 2021-07-18 6']);
  });

  it('that touches the period alone has its own ends', async () => {
    serve('P1D_RR', rowsAt('1', ['2021-07-11', '2021-07-18']), 2);
    const silent: Silent = {
      gaps: [
        ['2021-07-12', '2021-07-12'],
        ['2021-07-14', '2021-07-14'],
        ['2021-07-17', '2021-07-17'],
      ],
    };
    expect(await describeOne(silent)).toEqual([
      '2021-07-12 2021-07-12 1',
      '2021-07-14 2021-07-14 1',
      '2021-07-17 2021-07-17 1',
    ]);
  });

  // 7 June 2020 is 400 days before the 12th of July 2021, and 21 August 2022 is 400 days after the 17th.
  it.each([
    ['is found', '2020-06-07', '2022-08-21', '2020-06-08 2022-08-20 6'],
    ['is not found a day farther', '2020-06-06', '2022-08-22', '? ? 6 open'],
  ])('whose nearest value lies 400 days away %s', async (_, before, after, expected) => {
    serve('P1D_RR', rowsAt('1', [before, after]), 2);
    expect(await describeOne({ gaps: [['2021-07-12', '2021-07-17']] })).toEqual([expected]);
  });

  it('is searched for all stations that need it at once, and for no other', async () => {
    serve(
      'P1D_RR',
      [
        ...rowsAt('1', ['2021-07-03', '2021-07-25']),
        ...rowsAt('2', ['2021-07-01', '2021-07-28']),
        ...rowsAt('3', ['2021-07-09', '2021-07-21']),
        ...rowsAt('4', ['2021-07-09', '2021-07-21']),
      ],
      2,
    );
    const { failed, gaps } = await describeAll(RAIN, FLOOD, {
      'cdc:4': { gaps: [['2021-07-14', '2021-07-14']], span: DAYS },
      'cdc:1': { gaps: [['2021-07-12', '2021-07-17']], span: DAYS },
      'cdc:3': { gaps: [['2021-07-16', '2021-07-17']], span: DAYS },
      'cdc:2': { gaps: [['2021-07-12', '2021-07-12']], span: DAYS },
    });
    expect(failed).toBe(false);
    expect(gaps).toEqual({
      'cdc:1': ['2021-07-04 2021-07-24 6'],
      'cdc:2': ['2021-07-02 2021-07-12 1'],
      'cdc:3': ['2021-07-16 2021-07-20 2'],
      'cdc:4': ['2021-07-14 2021-07-14 1'],
    });
    const filters = (await measurementQueries(dwd.sent)).map(({ filter }) => filter);
    expect(filters).toHaveLength(2);
    expect(filters.find((filter) => filter.includes('2020-06-07T'))).toContain("IN ('1','2')");
    expect(filters.find((filter) => filter.includes('2022-08-21T'))).toContain("IN ('1','3')");
  });
});

describe('a gap of months or years', () => {
  it('is followed over the turn of the year', async () => {
    serve('P1M_RR', rowsAt('1', ['2019-12-01', '2020-04-01', '2022-02-01']), 2);
    const { gaps } = await describeAll(
      { element: 'precipitation', interval: 'month' },
      ['2021-01', '2021-12'],
      { 'cdc:1': { gaps: [['2021-01', '2021-12']], span: ['1941-01', '2026-11'] } },
    );
    expect(gaps).toEqual({ 'cdc:1': ['2020-05 2022-01 12'] });
  });

  it('is followed to the year next to the period', async () => {
    serve('P1Y_RR', rowsAt('1', ['1944-01-01', '1948-01-01']), 2);
    const { gaps } = await describeAll(
      { element: 'precipitation', interval: 'year' },
      ['1945', '1947'],
      { 'cdc:1': { gaps: [['1945', '1947']], span: ['1941', '2025'] } },
    );
    expect(gaps).toEqual({ 'cdc:1': ['1945 1947 3'] });
  });
});

describe('a gap of hours', () => {
  /** The German day of 14 July 2021 in hours of UTC. */
  const DAY = ['2021-07-13T23', '2021-07-14T22'] as const;
  const endOf = async (rows: readonly MeasuredRow[], requests = 2) => {
    serve('PT1H_RR', rows, requests);
    const gaps = [['2021-07-14T18', '2021-07-14T22']] as const;
    return (await describeAll(RAIN_HOURS, DAY, { 'cdc:1': { gaps } })).gaps['cdc:1'];
  };

  it.each([
    ['with the next hour', '2021-07-14T23', '2021-07-14T22'],
    ['at an hour that is asked for', '2021-07-15T12', '2021-07-15T11'],
    ['between two such hours', '2021-07-15T09', '2021-07-15T08'],
    ['just after one of them', '2021-07-15T07', '2021-07-15T06'],
    ['on the tenth day', '2021-07-24T17', '2021-07-24T16'],
    ['between the last near hour and the first noon', '2021-07-25T07', '2021-07-25T06'],
    ['after a noon', '2021-10-01T15', '2021-10-01T14'],
    ['a year later', '2022-07-14T09', '2022-07-14T08'],
  ])('ends %s', async (_, back, last) => {
    const rows = rowsAt('1', hoursFrom(back, '2022-08-01T00'));
    expect(await endOf(rows)).toEqual([`2021-07-14T18 ${last} 5`]);
  });

  it('ends at a station that reports three times a day', async () => {
    const reports = ['2021-07-16T06', '2021-07-16T12', '2021-07-16T18', '2021-07-17T06'];
    expect(await endOf(rowsAt('1', reports))).toEqual(['2021-07-14T18 2021-07-16T05 5']);
  });

  it('stays open when no value follows within 400 days', async () => {
    // The last hour asked for is noon of 18 August 2022, less than 400 days after the period.
    expect(await endOf(rowsAt('1', ['2022-08-19T12']), 1)).toEqual(['2021-07-14T18 ? 5 open']);
  });

  it('ends at a gauge that is back since yesterday afternoon, with no noon among its values', async () => {
    serve('PT1H_RR', rowsAt('1', hoursFrom('2026-12-23T14', '2026-12-23T23')), 2);
    const gaps = [['2026-12-01T18', '2026-12-01T22']] as const;
    const day = ['2026-11-30T23', '2026-12-01T22'] as const;
    const found = await describeAll(RAIN_HOURS, day, { 'cdc:1': { gaps } });
    expect(found.gaps).toEqual({ 'cdc:1': ['2026-12-01T18 2026-12-23T13 5'] });
  });

  it.each([
    ['the hour before', '2021-07-13T22', '2021-07-13T23'],
    ['between two hours asked for', '2021-07-12T09', '2021-07-12T10'],
    ['at one of them', '2021-07-12T06', '2021-07-12T07'],
    ['more than ten days before', '2021-06-20T21', '2021-06-20T22'],
  ])('began after the last value: %s', async (_, last, first) => {
    serve('PT1H_RR', rowsAt('1', hoursFrom('2021-05-01T00', last)), 2);
    const gaps = [['2021-07-13T23', '2021-07-14T05']] as const;
    const found = await describeAll(RAIN_HOURS, DAY, { 'cdc:1': { gaps } });
    expect(found.gaps).toEqual({ 'cdc:1': [`${first} 2021-07-14T05 7`] });
  });

  it('began after the only hours of a record before it, with no noon among them', async () => {
    serve('PT1H_RR', rowsAt('1', hoursFrom('2021-06-01T14', '2021-06-01T19')), 2);
    const gaps = [['2021-07-13T23', '2021-07-14T05']] as const;
    const span = ['2021-06-01T14', '2026-12-23T23'] as const;
    const found = await describeAll(RAIN_HOURS, DAY, { 'cdc:1': { gaps, span } });
    expect(found.gaps).toEqual({ 'cdc:1': ['2021-06-01T20 2021-07-14T05 7'] });
  });

  it('is searched in two rounds: sixth hours and noons, then the hours before a value', async () => {
    const rows = [
      ...rowsAt('1', hoursFrom('2021-07-15T09', '2021-07-20T00')),
      ...rowsAt('2', hoursFrom('2021-08-03T02', '2021-08-20T00')),
    ];
    serve('PT1H_RR', rows, 2);
    const gaps = [['2021-07-14T18', '2021-07-14T22']] as const;
    const found = await describeAll(RAIN_HOURS, DAY, { 'cdc:1': { gaps }, 'cdc:2': { gaps } });
    expect(found.gaps).toEqual({
      'cdc:1': ['2021-07-14T18 2021-07-15T08 5'],
      'cdc:2': ['2021-07-14T18 2021-08-03T01 5'],
    });

    const [first, second, ...more] = await measurementQueries(dwd.sent);
    expect(more).toEqual([]);
    const asked = (filter = '') => {
      const fits = readCondition(filter);
      return hoursFrom('2021-07-14T23', '2022-08-31T00').filter((time) =>
        fits({ SDO_CODE: '1', WERT: '1', ZEITSTEMPEL: `${time}:00:00` }),
      );
    };
    const sparse = asked(first?.filter);
    expect(sparse.slice(0, 5)).toEqual([
      '2021-07-15T00',
      '2021-07-15T06',
      '2021-07-15T12',
      '2021-07-15T18',
      '2021-07-16T00',
    ]);
    // Forty in ten days, and one on each of the 390 days after.
    expect(sparse).toHaveLength(430);
    expect(sparse.slice(39, 42)).toEqual(['2021-07-24T18', '2021-07-25T12', '2021-07-26T12']);
    expect(asked(second?.filter)).toEqual([
      ...hoursFrom('2021-07-15T07', '2021-07-15T11'),
      ...hoursFrom('2021-08-02T13', '2021-08-03T11'),
    ]);
  });
});

describe('a gap of hours of sunshine', () => {
  const DAY = ['2021-07-13T23', '2021-07-14T22'] as const;

  it.each([
    ['the next morning', ['2021-07-15T03', '2021-07-15T06'], '2021-07-14T20', '2021-07-14T20'],
    ['later that morning', ['2021-07-15T10', '2021-07-15T12'], '2021-07-14T20', '2021-07-15T09'],
    ['days later', ['2021-07-17T03', '2021-07-17T06'], '2021-07-14T19', '2021-07-16T20'],
  ])('ends %s without the night', async (_, back, first, last) => {
    serve('PT1H_SD', rowsAt('1', back), 2);
    const gaps = [[first, '2021-07-14T20']] as const;
    const found = await describeAll(SUNSHINE, DAY, { 'cdc:1': { gaps } });
    const missing = first === '2021-07-14T20' ? 1 : 2;
    expect(found.gaps).toEqual({ 'cdc:1': [`${first} ${last} ${missing}`] });
  });

  it.each([
    ['20 UTC of the evening before', '2021-07-13T20', '2021-07-14T03'],
    ['an hour of the afternoon before', '2021-07-13T16', '2021-07-13T17'],
  ])('begins after %s', async (_, last, first) => {
    serve('PT1H_SD', rowsAt('1', hoursFrom('2021-07-13T05', last)), 2);
    const gaps = [['2021-07-14T03', '2021-07-14T04']] as const;
    const found = await describeAll(SUNSHINE, DAY, { 'cdc:1': { gaps } });
    expect(found.gaps).toEqual({ 'cdc:1': [`${first} 2021-07-14T04 2`] });
  });

  it('does not end with a value of the night', async () => {
    serve(
      'PT1H_SD',
      rowsAt('1', [...hoursFrom('2026-12-14T21', '2026-12-15T02'), '2026-12-15T06']),
      2,
    );
    const day = ['2026-12-13T23', '2026-12-14T22'] as const;
    const gaps = [['2026-12-14T19', '2026-12-14T20']] as const;
    const found = await describeAll(SUNSHINE, day, { 'cdc:1': { gaps } });
    expect(found.gaps).toEqual({ 'cdc:1': ['2026-12-14T19 2026-12-15T05 2'] });
  });
});

describe('a search that DWD does not answer', () => {
  const rows = rowsAt('1', ['2021-07-05', '2021-07-25']);
  const values = measurementAnswer({ P1D_RR: rows });
  /** Searches fail when the filter holds one of these dates: 400 days before the period, and after it. */
  const failFor = (...dates: readonly string[]): Answer[] =>
    times(2, async (request) => {
      const filter = new URL(request.url).searchParams.get('CQL_FILTER') ?? '';
      return dates.some((date) => filter.includes(date)) ? htmlPage(504) : values(request);
    });
  const BEFORE = '2020-06-07T';
  const AFTER = '2022-08-21T';
  const STATIONS = {
    'cdc:1': { gaps: [['2021-07-12', '2021-07-17']], span: DAYS },
    'cdc:2': { gaps: [['2021-07-14', '2021-07-14']], span: DAYS },
    'cdc:3': { gaps: [['2021-07-16', '2021-07-17']], span: ['1941-01-01', '2021-07-15'] },
  } as const satisfies Record<string, Silent>;

  it.each([
    ['before the period leaves the start out', [BEFORE], '? 2021-07-24 6'],
    ['after it leaves the end out, which does not make the gap open', [AFTER], '2021-07-06 ? 6'],
    ['on both sides leaves both out', [BEFORE, AFTER], '? ? 6'],
  ])('%s', async (_, dates, expected) => {
    dwd.answer(CLIMATE, ...failFor(...dates));
    expect(await describeAll(RAIN, FLOOD, STATIONS)).toEqual({
      failed: true,
      gaps: {
        'cdc:1': [expected],
        'cdc:2': ['2021-07-14 2021-07-14 1'],
        'cdc:3': ['2021-07-16 ? 2 open'],
      },
    });
  });

  it('in the second round for hours leaves the end out', async () => {
    const answer = measurementAnswer({ PT1H_RR: rowsAt('1', ['2021-07-15T09', '2021-07-15T12']) });
    dwd.answer(CLIMATE, answer, htmlPage(504));
    const day = ['2021-07-13T23', '2021-07-14T22'] as const;
    const gaps = [['2021-07-14T18', '2021-07-14T22']] as const;
    expect(await describeAll(RAIN_HOURS, day, { 'cdc:1': { gaps } })).toEqual({
      failed: true,
      gaps: { 'cdc:1': ['2021-07-14T18 ? 5'] },
    });
  });

  it('ends with the call when the caller gives up', async () => {
    dwd.answer(CLIMATE, never, never);
    const { cancel, deadline } = startCall();
    const period = { from: toStep('2021-07-12', 'day'), to: toStep('2021-07-17', 'day') };
    const span = { first: '1941-01-01', last: '2026-12-23' };
    const call = track(
      describeGaps([{ gaps: [period], id: 'cdc:1', span }], period, RAIN, deadline),
    );
    await pass(10);
    expect(dwd.sent).toHaveLength(2);
    cancel();
    await pass(10);
    expect(call.status).toBe('rejected');
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
  });
});

describe('a gap of 10-minute values', () => {
  const WINDOW = ['2021-07-14T06:00', '2021-07-14T12:00'] as const;

  it.each([
    ['the very next 10-minute step (1 round)', '2021-07-14T12:10', '2021-07-14T12:00', 1],
    ['40 minutes later (1 round)', '2021-07-14T12:40', '2021-07-14T12:30', 1],
    ['5 hours 20 minutes later (2 rounds)', '2021-07-14T17:20', '2021-07-14T17:10', 2],
    ['4 days 3 hours 20 minutes later (3 rounds)', '2021-07-18T15:20', '2021-07-18T15:10', 3],
    ['45 days 5 hours 20 minutes later (3 rounds)', '2021-08-28T17:20', '2021-08-28T17:10', 3],
  ])('ends %s', async (_, back, last, rounds) => {
    const end = back.startsWith('2021-08') ? '2021-08-29T12:00' : '2021-07-19T12:00';
    serve('PT10M_RR', rowsAt('1', tenMinutesFrom(back, end)), rounds);
    const gaps = [['2021-07-14T11:30', '2021-07-14T12:00']] as const;
    const found = await describeAll(RAIN_TEN_MIN, WINDOW, { 'cdc:1': { gaps } });
    expect(found).toEqual({
      failed: false,
      gaps: { 'cdc:1': [`2021-07-14T11:30 ${last} 4`] },
    });
    expect(dwd.sent).toHaveLength(rounds);
  });

  it.each([
    ['20 minutes before (1 round)', '2021-07-14T05:40', '2021-07-14T05:50', 1],
    ['20 hours 40 minutes before (2 rounds)', '2021-07-13T09:20', '2021-07-13T09:30', 2],
    ['6 days 7 hours 40 minutes before (3 rounds)', '2021-07-07T22:20', '2021-07-07T22:30', 3],
    ['40 days before (3 rounds)', '2021-06-04T09:30', '2021-06-04T09:40', 3],
  ])('began after the last value: %s', async (_, prev, first, rounds) => {
    const start = prev.startsWith('2021-06') ? '2021-06-03T00:00' : '2021-07-07T00:00';
    serve('PT10M_RR', rowsAt('1', tenMinutesFrom(start, prev)), rounds);
    const gaps = [['2021-07-14T06:00', '2021-07-14T06:30']] as const;
    const found = await describeAll(RAIN_TEN_MIN, WINDOW, { 'cdc:1': { gaps } });
    expect(found).toEqual({
      failed: false,
      gaps: { 'cdc:1': [`${first} 2021-07-14T06:30 4`] },
    });
    expect(dwd.sent).toHaveLength(rounds);
  });

  it('uses sparse IN probes (never BETWEEN) and narrows mixed stations per round', async () => {
    const rows = [
      ...rowsAt('1', tenMinutesFrom('2021-07-14T12:30', '2021-07-14T13:00')), // Zone 1 (solved Round 1)
      ...rowsAt('2', tenMinutesFrom('2021-07-14T16:40', '2021-07-14T19:00')), // Zone 2 (solved Round 2)
      ...rowsAt('3', tenMinutesFrom('2021-08-03T02:20', '2021-08-04T12:00')), // Zone 4 (solved Round 3)
    ];
    serve('PT10M_RR', rows, 3);
    const gaps = [['2021-07-14T11:30', '2021-07-14T12:00']] as const;
    const found = await describeAll(RAIN_TEN_MIN, WINDOW, {
      'cdc:1': { gaps },
      'cdc:2': { gaps },
      'cdc:3': { gaps },
    });
    expect(found.gaps).toEqual({
      'cdc:1': ['2021-07-14T11:30 2021-07-14T12:20 4'],
      'cdc:2': ['2021-07-14T11:30 2021-07-14T16:30 4'],
      'cdc:3': ['2021-07-14T11:30 2021-08-03T02:10 4'],
    });
    const queries = await measurementQueries(dwd.sent);
    expect(queries).toHaveLength(3);
    for (const { filter } of queries) {
      expect(filter).toContain('ZEITSTEMPEL IN (');
      expect(filter).not.toContain('BETWEEN');
    }
    // Round 2 only asks for stations 2 & 3 (station 1 was solved in Round 1).
    expect(queries[1]?.filter).toContain("IN ('2','3')");
    // Round 3 only asks for station 3 (station 2 was solved in Round 2).
    expect(queries[2]?.filter).toContain("IN ('3')");
  });

  it('stays open when no value follows within 400 days (1 sparse request)', async () => {
    serve('PT10M_RR', rowsAt('1', ['2022-08-19T12:00']), 1);
    const gaps = [['2021-07-14T11:30', '2021-07-14T12:00']] as const;
    const found = await describeAll(RAIN_TEN_MIN, WINDOW, { 'cdc:1': { gaps } });
    expect(found).toEqual({
      failed: false,
      gaps: { 'cdc:1': ['2021-07-14T11:30 ? 4 open'] },
    });
    expect(dwd.sent).toHaveLength(1);
  });

  it('finds non-noon record endpoints on both sides', async () => {
    // Back since afternoon of 2026-12-23 (no noon among values).
    serve('PT10M_RR', rowsAt('1', tenMinutesFrom('2026-12-23T14:20', '2026-12-23T23:50')), 3);
    const dec = ['2026-12-01T00:00', '2026-12-01T06:00'] as const;
    const after = await describeAll(RAIN_TEN_MIN, dec, {
      'cdc:1': {
        gaps: [['2026-12-01T05:30', '2026-12-01T06:00']],
        span: ['2001-11-01T00:00', '2026-12-23T23:50'],
      },
    });
    expect(after.gaps).toEqual({ 'cdc:1': ['2026-12-01T05:30 2026-12-23T14:10 4'] });

    // Record whose only values before the period were 14:20..19:40 (no noon).
    serve('PT10M_RR', rowsAt('1', tenMinutesFrom('2021-06-01T14:20', '2021-06-01T19:40')), 3);
    const before = await describeAll(RAIN_TEN_MIN, WINDOW, {
      'cdc:1': {
        gaps: [['2021-07-14T06:00', '2021-07-14T06:30']],
        span: ['2021-06-01T14:20', '2026-12-23T23:50'],
      },
    });
    expect(before.gaps).toEqual({ 'cdc:1': ['2021-06-01T19:50 2021-07-14T06:30 4'] });
  });

  it('ignores stale inventory span.last for reporting 10-minute stations (searches both sides)', async () => {
    // Fake clock is 2026-12-24T09:00:00Z. Inventory lags >28h at 2026-12-22T23:50:00Z (still reporting!).
    const recent = ['2026-12-23T06:00', '2026-12-23T12:00'] as const;
    const staleSpan = ['2001-11-01T00:00', '2026-12-22T23:50'] as const;
    const rows = [
      ...rowsAt('1', tenMinutesFrom('2026-12-23T00:00', '2026-12-23T05:30')),
      ...rowsAt('1', tenMinutesFrom('2026-12-23T14:20', '2026-12-23T20:00')),
    ];
    serve('PT10M_RR', rows, 4);
    const found = await describeAll(RAIN_TEN_MIN, recent, {
      'cdc:1': { gaps: [['2026-12-23T06:00', '2026-12-23T12:00']], span: staleSpan },
    });
    // Must find true 05:40..14:10 gap, NOT fake 2026-12-23T00:00 open gap from stale span.last!
    expect(found).toEqual({
      failed: false,
      gaps: { 'cdc:1': ['2026-12-23T05:40 2026-12-23T14:10 37'] },
    });
  });

  it('never falls back to stale span.last on a reporting 10-minute station when DWD fails', async () => {
    const recent = ['2026-12-23T06:00', '2026-12-23T12:00'] as const;
    const staleSpan = ['2001-11-01T00:00', '2026-12-22T23:50'] as const;
    dwd.answer(CLIMATE, htmlPage(504), htmlPage(504));
    const found = await describeAll(RAIN_TEN_MIN, recent, {
      'cdc:1': { gaps: [['2026-12-23T06:00', '2026-12-23T12:00']], span: staleSpan },
    });
    expect(found).toEqual({
      failed: true,
      gaps: { 'cdc:1': ['? ? 37'] },
    });
  });

  it('skips after-period probes when options.latest already reached period.to', async () => {
    const recent = ['2026-12-24T04:00', '2026-12-24T07:00'] as const;
    const staleSpan = ['2001-11-01T00:00', '2026-12-22T23:50'] as const;
    const found = await describeAll(
      RAIN_TEN_MIN,
      recent,
      { 'cdc:1': { gaps: [['2026-12-24T06:30', '2026-12-24T07:00']], span: staleSpan } },
      { latest: toStep('2026-12-24T07:00:00Z', '10min') },
    );
    expect(found).toEqual({
      failed: false,
      gaps: { 'cdc:1': ['2026-12-24T06:30 ? 4 open'] },
    });
    expect(dwd.sent).toEqual([]);
  });

  it('preserves span.last shortcut for genuinely ended historical 10-minute stations', async () => {
    // Ended in 2021 — not reporting in Dec 2026 -> 0 upstream queries!
    const found = await describeAll(RAIN_TEN_MIN, WINDOW, {
      'cdc:1': {
        gaps: [['2021-07-14T06:00', '2021-07-14T12:00']],
        span: ['2001-11-01T00:00', '2021-07-10T23:50'],
      },
      'cdc:2': {
        gaps: [['2021-07-14T09:10', '2021-07-14T12:00']],
        span: ['2001-11-01T00:00', '2021-07-14T09:00'],
      },
    });
    expect(found).toEqual({
      failed: false,
      gaps: {
        'cdc:1': ['2021-07-11T00:00 ? 37 open'],
        'cdc:2': ['2021-07-14T09:10 ? 18 open'],
      },
    });
    expect(dwd.sent).toEqual([]);
  });

  it('leaves the end out without marking open when Round 2 or Round 3 fails', async () => {
    const answer = measurementAnswer({
      PT10M_RR: rowsAt('1', tenMinutesFrom('2021-07-18T15:20', '2021-07-19T12:00')),
    });
    dwd.answer(CLIMATE, answer, answer, htmlPage(504));
    const gaps = [['2021-07-14T11:30', '2021-07-14T12:00']] as const;
    expect(await describeAll(RAIN_TEN_MIN, WINDOW, { 'cdc:1': { gaps } })).toEqual({
      failed: true,
      gaps: { 'cdc:1': ['2021-07-14T11:30 ? 4'] },
    });
  });
});
