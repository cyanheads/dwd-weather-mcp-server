/**
 * @fileoverview Why values are missing: every way in which a period can lie to a record, and the hours of sunshine that
 * count. Numbers are counted by hand, or by a slower way of counting that shares no code with the server.
 * @module tests/services/climate/coverage.test
 */

import { describe, expect, it } from 'vitest';
import { type CoverageRequest, describeCoverage } from '@/services/climate/coverage.js';
import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { RecordBuilder, type SeriesRecord } from '@/services/climate/series-record.js';
import { findGaps } from '@/services/climate/slots.js';
import { type StepRange, stepText, toStep } from '@/services/climate/time-steps.js';
import { seededRandom } from '../../helpers/measurement-server.js';

const NOW = new Date('2026-12-24T09:00:00Z');

const rangeOf = (from: string, to: string, interval: ClimateInterval): StepRange => ({
  from: toStep(from, interval),
  to: toStep(to, interval),
});

/** All steps of some ranges, without those a test leaves out. */
function recordOf(
  interval: ClimateInterval,
  ranges: readonly (readonly [from: string, to: string])[],
  isLeftOut: (time: string) => boolean = () => false,
): SeriesRecord {
  const builder = new RecordBuilder(interval);
  for (const [first, last] of ranges) {
    const { from, to } = rangeOf(first, last, interval);
    for (let step = from; step <= to; step++) {
      if (!isLeftOut(stepText(step, interval))) builder.add({ step, value: 1 });
    }
  }
  return builder.build();
}

interface Case {
  readonly element?: ElementName;
  readonly interval?: ClimateInterval;
  readonly period: readonly [from: string, to: string];
  readonly record: SeriesRecord;
  readonly span?: readonly [first: string, last: string];
}

function describePeriod({
  element = 'temperature',
  interval = 'day',
  period,
  record,
  span,
}: Case): ReturnType<typeof describeCoverage> {
  const request: CoverageRequest = {
    element,
    interval,
    now: NOW,
    period: rangeOf(...period, interval),
    record,
    span: span && { first: span[0], last: span[1] },
  };
  return describeCoverage(request);
}

/** January 2000 without the 10th to 12th and the 20th. */
const JANUARY = recordOf('day', [
  ['2000-01-01', '2000-01-09'],
  ['2000-01-13', '2000-01-19'],
  ['2000-01-21', '2000-01-31'],
]);
const january = (from: string, to: string) =>
  describePeriod({ period: [from, to], record: JANUARY, span: ['2000-01-01', '2000-01-31'] });

const ENDS = { first: '2000-01-01', last: '2000-01-31' };
const NOTHING = { ...ENDS, expected: 0, gap_count: 0, gaps: [], present: 0 };
const STARTS = 'The record starts on 2000-01-01.';
const ENDED = 'The record ended on 2000-01-31.';

describe('a period and a record that ended', () => {
  it('never measured: no numbers, since there is no record', () => {
    expect(
      describePeriod({ period: ['2000-01-01', '2000-01-31'], record: recordOf('day', []) }),
    ).toEqual({ notices: [], status: 'not_measured' });
  });

  it('all before it', () => {
    expect(january('1999-12-01', '1999-12-31')).toEqual({
      coverage: NOTHING,
      notices: [STARTS],
      status: 'before_record_start',
    });
  });

  it('all after it', () => {
    expect(january('2000-02-01', '2000-02-29')).toEqual({
      coverage: NOTHING,
      notices: [ENDED],
      status: 'record_ended',
    });
  });

  it('across its start, down to a single day of it', () => {
    expect(january('1999-12-25', '2000-01-02')).toEqual({
      coverage: { ...ENDS, expected: 2, gap_count: 0, gaps: [], present: 2 },
      notices: [STARTS],
      status: 'complete',
    });
    expect(january('1999-12-25', '2000-01-01')).toMatchObject({
      coverage: { expected: 1, present: 1 },
      notices: [STARTS],
      status: 'complete',
    });
  });

  it('across its end, down to a single day of it', () => {
    expect(january('2000-01-31', '2000-03-01')).toEqual({
      coverage: { ...ENDS, expected: 1, gap_count: 0, gaps: [], present: 1 },
      notices: [ENDED],
      status: 'complete',
    });
  });

  it('across both ends, with its gaps', () => {
    expect(january('1999-01-01', '2001-01-01')).toEqual({
      coverage: {
        ...ENDS,
        expected: 31,
        gap_count: 2,
        gaps: [
          { from: '2000-01-10', missing: 3, to: '2000-01-12' },
          { from: '2000-01-20', missing: 1, to: '2000-01-20' },
        ],
        present: 27,
      },
      notices: [STARTS, ENDED],
      status: 'has_gaps',
    });
  });

  it('exactly it, without a word on its ends', () => {
    expect(january('2000-01-01', '2000-01-31')).toMatchObject({
      coverage: { expected: 31, present: 27 },
      notices: [],
      status: 'has_gaps',
    });
  });

  it('inside it without a gap', () => {
    expect(january('2000-01-13', '2000-01-19')).toEqual({
      coverage: { ...ENDS, expected: 7, gap_count: 0, gaps: [], present: 7 },
      notices: [],
      status: 'complete',
    });
  });

  it('inside a gap: the numbers are those of the period, the sentence names the whole gap', () => {
    expect(january('2000-01-11', '2000-01-11')).toEqual({
      coverage: {
        ...ENDS,
        expected: 1,
        gap_count: 1,
        gaps: [{ from: '2000-01-11', missing: 1, to: '2000-01-11' }],
        present: 0,
      },
      notices: ['The record has no values from 2000-01-10 to 2000-01-12.'],
      status: 'gap',
    });
    expect(january('2000-01-10', '2000-01-12')).toMatchObject({
      notices: ['The record has no values from 2000-01-10 to 2000-01-12.'],
      status: 'gap',
    });
  });

  it('that begins or ends in a gap', () => {
    expect(january('2000-01-11', '2000-01-14')).toMatchObject({
      coverage: {
        expected: 4,
        gap_count: 1,
        gaps: [{ from: '2000-01-11', missing: 2, to: '2000-01-12' }],
        present: 2,
      },
      notices: [],
      status: 'has_gaps',
    });
    expect(january('2000-01-09', '2000-01-11')).toMatchObject({
      coverage: {
        expected: 3,
        gaps: [{ from: '2000-01-10', missing: 2, to: '2000-01-11' }],
        present: 1,
      },
      status: 'has_gaps',
    });
  });

  it('names a gap at Freiburg as long as it was', () => {
    const record = recordOf('day', [
      ['1921-12-01', '1921-12-31'],
      ['1949-05-01', '1949-05-31'],
    ]);
    expect(
      describePeriod({
        element: 'temperature_max',
        period: ['1930-07-01', '1930-07-01'],
        record,
        span: ['1881-01-01', '2026-12-23'],
      }),
    ).toMatchObject({
      notices: ['The record has no values from 1922-01-01 to 1949-04-30.'],
      status: 'gap',
    });
  });

  it('that meets a gap at the start of the record gets both sentences', () => {
    const result = describePeriod({
      period: ['1999-12-30', '2000-01-02'],
      record: recordOf('day', [['2000-01-05', '2000-01-31']]),
      span: ['2000-01-01', '2000-01-31'],
    });
    expect(result).toMatchObject({
      coverage: { expected: 2, present: 0 },
      notices: [STARTS, 'The record has no values from 2000-01-01 to 2000-01-04.'],
      status: 'gap',
    });
  });
});

describe('gaps beyond the number listed', () => {
  /** Gap number `n` begins on day 100 × n and is as long as `lengths` says. */
  const withGaps = (lengths: readonly number[]) => {
    const start = toStep('1950-01-01', 'day');
    const builder = new RecordBuilder('day');
    for (let day = 0; day < 100 * (lengths.length + 1); day++) {
      const gap = Math.floor(day / 100) - 1;
      if (day % 100 >= (lengths[gap] ?? 0)) builder.add({ step: start + day, value: 1 });
    }
    const last = start + 100 * (lengths.length + 1) - 1;
    return describeCoverage({
      element: 'temperature',
      interval: 'day',
      now: NOW,
      period: { from: start, to: last },
      record: builder.build(),
      span: { first: '1950-01-01', last: stepText(last, 'day') },
    }).coverage;
  };

  it('are counted, and the 20 longest listed in time order', () => {
    // 1 to 25 days, mixed, so that neither the first nor the last twenty are the longest.
    const lengths = Array.from({ length: 25 }, (_, at) => ((at * 7) % 25) + 1);
    expect(lengths.toSorted((a, b) => a - b)).toEqual(
      Array.from({ length: 25 }, (_, at) => at + 1),
    );

    const coverage = withGaps(lengths);
    expect(coverage).toMatchObject({ expected: 2600, gap_count: 25, present: 2600 - 325 });
    expect(coverage?.gaps.map(({ missing }) => missing)).toEqual(lengths.filter((n) => n > 5));
    const starts = coverage?.gaps.map(({ from }) => from) ?? [];
    expect(starts.toSorted()).toEqual(starts);
  });

  it('are all listed when there are 20', () => {
    expect(withGaps(Array(20).fill(2))).toMatchObject({
      gap_count: 20,
      gaps: Array(20).fill(expect.objectContaining({ missing: 2 })),
    });
  });
});

describe('a series that still reports', () => {
  const TODAY_IN_10_MINUTES =
    ', and dwd_get_observations with interval 10min already covers today.';

  it.each([
    [
      'day',
      'temperature',
      '2026-12-23',
      '2026-12-24',
      `The newest value is 2026-12-23; DWD adds daily values between about 08:45 and 10:00 UTC${TODAY_IN_10_MINUTES}`,
    ],
    [
      'day',
      'snow_depth',
      '2026-12-23',
      '2026-12-24',
      'The newest value is 2026-12-23; DWD adds daily values between about 08:45 and 10:00 UTC.',
    ],
    [
      'hour',
      'temperature',
      '2026-12-23T23:00:00Z',
      '2026-12-24T05:00:00Z',
      `The newest value is 2026-12-23T23:00:00Z; DWD adds hourly values between about 08:45 and 10:00 UTC${TODAY_IN_10_MINUTES}`,
    ],
    [
      'day',
      'temperature',
      '2026-12-23',
      '2027-05-01',
      'The newest value is 2026-12-23; DWD adds daily values between about 08:45 and 10:00 UTC.',
    ],
  ] as const)('says when interval %s of %s is published', (...given) => {
    const [interval, element, last, asked, notice] = given;
    const result = describePeriod({
      element,
      interval,
      period: [asked, asked],
      record: recordOf(interval, [[last, last]]),
      span: [last, last],
    });
    expect(result).toMatchObject({
      coverage: { expected: 0, last },
      notices: [notice],
      status: 'not_published_yet',
    });
  });

  it.each([
    ['month', '2026-11', '2026-12'],
    ['year', '2025', '2026'],
    ['10min', '2026-12-24T08:10:00Z', '2026-12-24T09:00:00Z'],
  ] as const)('has not published the newest %s either', (interval, last, asked) => {
    const { notices, status } = describePeriod({
      interval,
      period: [asked, asked],
      record: recordOf(interval, [[last, last]]),
      span: [last, last],
    });
    expect(status).toBe('not_published_yet');
    expect(notices).toEqual([expect.stringContaining(`The newest value is ${last};`)]);
  });

  // Reporting ends 10 days, 2 months or 2 years after the last value.
  it.each([
    ['day', '2026-12-14', '2026-12-13'],
    ['hour', '2026-12-14T23:00:00Z', '2026-12-13T23:00:00Z'],
    ['month', '2026-10', '2026-09'],
    ['year', '2024', '2023'],
  ] as const)('does so at interval %s up to %s, and has ended with %s', (interval, still, over) => {
    const statusAfter = (last: string) => {
      const next = stepText(toStep(last, interval) + 1, interval);
      return describePeriod({
        interval,
        period: [next, next],
        record: recordOf(interval, [[last, last]]),
        span: [last, last],
      }).status;
    };
    expect(statusAfter(still)).toBe('not_published_yet');
    expect(statusAfter(over)).toBe('record_ended');
  });

  it('is served up to its newest value when a period goes beyond it', () => {
    expect(
      describePeriod({
        period: ['2026-12-20', '2026-12-31'],
        record: recordOf('day', [['2026-12-01', '2026-12-23']]),
        span: ['2026-12-01', '2026-12-23'],
      }),
    ).toMatchObject({
      coverage: { expected: 4, last: '2026-12-23', present: 4 },
      notices: [expect.stringMatching(/^The newest value is 2026-12-23; /)],
      status: 'complete',
    });
  });

  it('goes on to a value newer than the inventory', () => {
    expect(
      describePeriod({
        interval: '10min',
        period: ['2026-12-24T07:50:00Z', '2026-12-24T08:10:00Z'],
        record: recordOf('10min', [['2026-12-24T07:50:00Z', '2026-12-24T08:10:00Z']]),
        span: ['2001-11-01T00:00:00Z', '2026-12-23T09:00:00Z'],
      }),
    ).toEqual({
      coverage: {
        expected: 3,
        first: '2001-11-01T00:00:00Z',
        gap_count: 0,
        gaps: [],
        last: '2026-12-24T08:10:00Z',
        present: 3,
      },
      notices: [],
      status: 'complete',
    });
  });

  it.each([
    ['within 10 days of monthly release', '2026-12-05T09:00:00Z', 'not_published_yet'],
    ['35 days after monthly release', '2027-01-04T09:00:00Z', 'not_published_yet'],
    ['past 62-day monthly window', '2027-02-05T09:00:00Z', 'record_ended'],
  ] as const)(
    'uses monthly daily-solar notice for reportingDays span (%s)',
    (_label, nowIso, expectedStatus) => {
      const result = describeCoverage({
        element: 'global_radiation',
        interval: 'day',
        now: new Date(nowIso),
        period: rangeOf('2026-12-01', '2026-12-04', 'day'),
        record: recordOf('day', [['2026-11-01', '2026-11-30']]),
        span: { first: '2026-11-01', last: '2026-11-30', reportingDays: 62 },
      });
      expect(result.status).toBe(expectedStatus);
      if (expectedStatus === 'not_published_yet') {
        expect(result.notices).toEqual([
          'The newest value is 2026-11-30; DWD updates daily global radiation files once a month.',
        ]);
      } else {
        expect(result.notices).toEqual(['The record ended on 2026-11-30.']);
      }
    },
  );
});

const hourOf = (time: string) => Number(time.slice(11, 13));
/** The hours that end at 03 to 20 UTC, which are those DWD stores. */
const isNight = (time: string) => hourOf(time) < 3 || hourOf(time) > 20;

describe('hours of sunshine', () => {
  const SPAN = ['1951-01-01T03:00:00Z', '2026-12-23T23:00:00Z'] as const;
  const sun = (period: readonly [string, string], record: SeriesRecord) =>
    describePeriod({ element: 'sunshine', interval: 'hour', period, record, span: SPAN });
  /** The German day 25 July 2019. */
  const JULY_DAY = ['2019-07-24T23:00:00Z', '2019-07-25T22:00:00Z'] as const;

  it('are 18 a day, and a night without values is no gap', () => {
    expect(sun(JULY_DAY, recordOf('hour', [JULY_DAY], isNight))).toMatchObject({
      coverage: { expected: 18, gap_count: 0, gaps: [], present: 18 },
      status: 'complete',
    });
  });

  it('are counted one by one when a day has 11 of its 18', () => {
    const isMissing = (time: string) => isNight(time) || hourOf(time) > 13;
    expect(sun(JULY_DAY, recordOf('hour', [JULY_DAY], isMissing))).toMatchObject({
      coverage: {
        expected: 18,
        gap_count: 1,
        gaps: [{ from: '2019-07-25T14:00:00Z', missing: 7, to: '2019-07-25T20:00:00Z' }],
        present: 11,
      },
      status: 'has_gaps',
    });
  });

  it('have one gap over two nights, without the night in its count', () => {
    const period = ['2019-07-24T03:00:00Z', '2019-07-26T20:00:00Z'] as const;
    const isMissing = (time: string) =>
      isNight(time) || (time >= '2019-07-24T15:00:00Z' && time <= '2019-07-26T05:00:00Z');
    expect(sun(period, recordOf('hour', [period], isMissing))).toMatchObject({
      coverage: {
        expected: 54,
        gap_count: 1,
        // 6 hours of the 24th, all 18 of the 25th and 3 of the 26th.
        gaps: [{ from: '2019-07-24T15:00:00Z', missing: 27, to: '2019-07-26T05:00:00Z' }],
        present: 27,
      },
      status: 'has_gaps',
    });
  });

  it('count the same 18 since October 2026, when DWD stores the night too', () => {
    const period = ['2026-10-02T00:00:00Z', '2026-10-03T23:00:00Z'] as const;
    expect(sun(period, recordOf('hour', [period]))).toMatchObject({
      coverage: { expected: 36, gap_count: 0, present: 36 },
      status: 'complete',
    });
    const withoutOneNightHour = recordOf('hour', [period], (time) => hourOf(time) === 22);
    expect(sun(period, withoutOneNightHour)).toMatchObject({
      coverage: { expected: 36, gap_count: 0, present: 36 },
      status: 'complete',
    });
    const withoutNoon = recordOf('hour', [period], (time) => time === '2026-10-02T12:00:00Z');
    expect(sun(period, withoutNoon)).toMatchObject({
      coverage: {
        expected: 36,
        gaps: [{ from: '2026-10-02T12:00:00Z', missing: 1, to: '2026-10-02T12:00:00Z' }],
        present: 35,
      },
      status: 'has_gaps',
    });
  });

  it('expect nothing of a night', () => {
    const night = ['2019-07-24T21:00:00Z', '2019-07-25T02:00:00Z'] as const;
    expect(sun(night, recordOf('hour', []))).toMatchObject({
      coverage: { expected: 0, gap_count: 0, gaps: [], present: 0 },
      notices: [],
    });
  });

  it('name a whole gap from its first to its last hour that counts', () => {
    const known = [
      ['2020-06-08T03:00:00Z', '2020-06-09T20:00:00Z'],
      ['2020-06-12T08:00:00Z', '2020-06-13T20:00:00Z'],
    ] as const;
    expect(
      sun(['2020-06-10T10:00:00Z', '2020-06-10T12:00:00Z'], recordOf('hour', known, isNight)),
    ).toMatchObject({
      coverage: { expected: 3, present: 0 },
      notices: ['The record has no values from 2020-06-10T03:00:00Z to 2020-06-12T07:00:00Z.'],
      status: 'gap',
    });
  });

  it('leave the night of every other element in the count', () => {
    const period = ['2019-07-25T00:00:00Z', '2019-07-25T23:00:00Z'] as const;
    expect(
      describePeriod({
        element: 'temperature',
        interval: 'hour',
        period,
        record: recordOf('hour', [period], isNight),
        span: SPAN,
      }),
    ).toMatchObject({ coverage: { expected: 24, gap_count: 2, present: 18 }, status: 'has_gaps' });
  });
});

describe('gaps found in any record', () => {
  /** Counts one step after the other. */
  function countSlowly(steps: ReadonlySet<number>, { from, to }: StepRange, counts: boolean[]) {
    const gaps: [from: number, to: number][] = [];
    let isOpen = false;
    for (let step = from; step <= to; step++) {
      if (!counts[((step % 24) + 24) % 24]) continue;
      const open = gaps.at(-1);
      if (steps.has(step)) isOpen = false;
      else if (isOpen && open) open[1] = step;
      else {
        gaps.push([step, step]);
        isOpen = true;
      }
    }
    return gaps;
  }

  it.each([
    ['sunshine', Array.from({ length: 24 }, (_, hour) => hour >= 3 && hour <= 20)],
    ['temperature', Array(24).fill(true)],
  ] as const)('are those that counting every hour finds, for %s', (element, counts) => {
    const random = seededRandom(element.length);
    const series = { element, interval: 'hour' } as const;
    for (let round = 0; round < 300; round++) {
      const from = Math.floor(random() * 200) - 100;
      const period = { from, to: from + Math.floor(random() * 90) - 2 };
      const share = random();
      const builder = new RecordBuilder('hour');
      for (let step = -130; step < 230; step++) {
        if (random() < share) builder.add({ step, value: 1 });
      }
      const record = builder.build();
      const found = findGaps(record, period, series);
      const ends = describeCoverage({
        ...series,
        now: NOW,
        period,
        record,
        span: { first: stepText(-130, 'hour'), last: stepText(229, 'hour') },
      }).coverage;
      const expected = countSlowly(new Set(record.steps), period, [...counts]);
      expect(found).toHaveLength(expected.length);
      if (period.to < period.from) continue;
      expect(ends?.gap_count).toBe(expected.length);
      if (expected.length > 20) continue;
      expect(ends?.gaps.map((gap) => [gap.from, gap.to])).toEqual(
        expected.map((gap) => gap.map((step) => stepText(step, 'hour'))),
      );
    }
  });
});
