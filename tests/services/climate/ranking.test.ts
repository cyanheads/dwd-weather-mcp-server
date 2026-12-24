/**
 * @fileoverview Ranks within one station's record, the pages of a ranking with the doubtful values that belong to each,
 * and the years a record lacks. The values are invented, and every rank is counted by hand.
 * @module tests/services/climate/ranking.test
 */

import { describe, expect, it, vi } from 'vitest';
import {
  findMissingYears,
  pageOf,
  type RecordRanking,
  rankInMonth,
  rankOf,
  rankRecord,
} from '@/services/climate/ranking.js';
import {
  emptyRecord,
  RecordBuilder,
  type RecordValue,
  type SeriesRecord,
} from '@/services/climate/series-record.js';
import { stepText, toStep } from '@/services/climate/time-steps.js';

type Layer = 'day' | 'month' | 'year';
/** Date, value and quality flag. */
type Entry = readonly [date: string, value: number, flag?: number | undefined];

function recordOf(interval: Layer, entries: Iterable<Entry>): SeriesRecord {
  const record = new RecordBuilder(interval);
  for (const [date, value, flag] of entries) {
    record.add({ step: toStep(date, interval), value, ...(flag !== undefined && { flag }) });
  }
  return record.build();
}

const datesOf = (values: readonly RecordValue[], interval: Layer = 'day') =>
  values.map(({ step }) => stepText(step, interval));

/** Pages of a ranking from the first to the one that says it is the last. */
function pagesOf(ranking: RecordRanking, limit: number) {
  const pages: ReturnType<typeof pageOf>[] = [];
  for (let offset = 0; ; offset += limit) {
    const page = pageOf(ranking, { limit, offset });
    pages.push(page);
    if (!page.hasMore) return pages;
  }
}

/** 35 three times, 33 twice, 31 and 30. */
const WARM: readonly Entry[] = [
  ['1947-07-01', 33],
  ['1952-06-30', 35],
  ['1969-12-31', 30],
  ['1970-01-01', 35],
  ['1983-07-27', 31],
  ['2003-08-13', 35],
  ['2019-07-25', 33],
];

describe('the ranks of a record', () => {
  it.each([
    [
      'highest',
      [
        ['1952-06-30', 35, 1],
        ['1970-01-01', 35, 1],
        ['2003-08-13', 35, 1],
        ['1947-07-01', 33, 4],
        ['2019-07-25', 33, 4],
        ['1983-07-27', 31, 6],
        ['1969-12-31', 30, 7],
      ],
    ],
    [
      'lowest',
      [
        ['1969-12-31', 30, 1],
        ['1983-07-27', 31, 2],
        ['1947-07-01', 33, 3],
        ['2019-07-25', 33, 3],
        ['1952-06-30', 35, 5],
        ['1970-01-01', 35, 5],
        ['2003-08-13', 35, 5],
      ],
    ],
  ] as const)('are shared by equal values, %s first', (order, expected) => {
    // The source has no order of its own, so neither way round may show.
    for (const entries of [WARM, WARM.toReversed()]) {
      const ranking = rankRecord(recordOf('day', entries), { order });
      const { hasMore, rows } = pageOf(ranking, { limit: 7, offset: 0 });
      expect(rows.map(({ rank, step, value }) => [stepText(step, 'day'), value, rank])).toEqual(
        expected,
      );
      expect(hasMore).toBe(false);
    }
  });

  it('stay the same when equal values lie on two pages', () => {
    const pages = pagesOf(rankRecord(recordOf('day', WARM), { order: 'highest' }), 2);
    expect(pages.map(({ rows }) => rows.map(({ rank }) => rank))).toEqual([
      [1, 1],
      [1, 4],
      [4, 6],
      [7],
    ]);
  });

  it('put values below zero in their order', () => {
    const frost = recordOf('day', [
      ['2001-01-01', -0.1],
      ['2001-01-02', 0],
      ['2001-01-03', -12.5],
      ['2001-01-04', -2],
    ]);
    const ranked = (order: 'highest' | 'lowest') =>
      rankRecord(frost, { order }).ranked.map(({ value }) => value);
    expect(ranked('highest')).toEqual([0, -0.1, -2, -12.5]);
    expect(ranked('lowest')).toEqual([-12.5, -2, -0.1, 0]);
  });

  it('are those of one calendar month when it is asked for', () => {
    const july = rankRecord(recordOf('day', WARM), { month: 7, order: 'highest' });
    expect(datesOf(july.ranked)).toEqual(['1947-07-01', '2019-07-25', '1983-07-27']);
    const months = recordOf('month', [
      ['1969-12', 1],
      ['1970-01', 2],
      ['1970-12', 3],
      ['1971-01', 4],
    ]);
    const december = rankRecord(months, { month: 12, order: 'highest' });
    expect(datesOf(december.ranked, 'month')).toEqual(['1970-12', '1969-12']);
  });

  it('are none in an empty record', () => {
    const ranking = rankRecord(emptyRecord('day'), { order: 'highest' });
    expect(pageOf(ranking, { limit: 10, offset: 0 })).toEqual({
      doubtful: [],
      hasMore: false,
      rows: [],
    });
    expect(rankOf(ranking, 20)).toBe(1);
  });
});

describe('the rank a value would have', () => {
  it.each([
    ['beats all', 35.1, 1],
    ['equals the best', 35, 1],
    ['lies between two', 34, 4],
    ['equals two others', 33, 4],
    ['equals the worst', 30, 7],
    ['is worse than all', 29.9, 8],
  ])('among the highest when it %s', (_, value, rank) => {
    expect(rankOf(rankRecord(recordOf('day', WARM), { order: 'highest' }), value)).toBe(rank);
  });

  it.each([
    ['beats all', 29.9, 1],
    ['equals the best', 30, 1],
    ['lies between two', 32, 3],
    ['equals two others', 33, 3],
    ['equals the worst', 35, 5],
    ['is worse than all', 35.1, 8],
  ])('among the lowest when it %s', (_, value, rank) => {
    expect(rankOf(rankRecord(recordOf('day', WARM), { order: 'lowest' }), value)).toBe(rank);
  });
});

describe('pages', () => {
  const ten = Array.from({ length: 10 }, (_, day): Entry => [`2001-01-${11 + day}`, day]);
  const ranking = rankRecord(recordOf('day', ten), { order: 'highest' });

  it.each([
    ['is full and has more after it', { limit: 5, offset: 0 }, 5, true],
    ['is exactly full and the last one', { limit: 5, offset: 5 }, 5, false],
    ['ends one row before the last', { limit: 9, offset: 0 }, 9, true],
    ['has room for one more row than there is', { limit: 11, offset: 0 }, 10, false],
    ['has the last row alone', { limit: 5, offset: 9 }, 1, false],
    ['begins past the end', { limit: 5, offset: 10 }, 0, false],
    ['begins far past the end', { limit: 5, offset: 1000 }, 0, false],
  ])('one %s', (_, page, count, hasMore) => {
    const { hasMore: more, rows } = pageOf(ranking, page);
    expect([rows.length, more]).toEqual([count, hasMore]);
  });
});

describe('values DWD objected to', () => {
  const flagged = (flag: number | undefined): RecordRanking =>
    rankRecord(recordOf('day', [['2001-07-01', 40, flag], ...WARM]), { order: 'highest' });

  it.each([5, 7])('are set apart with flag %i, and nothing counts them as better', (flag) => {
    const ranking = flagged(flag);
    expect(ranking.doubtful).toEqual([{ flag, step: toStep('2001-07-01', 'day'), value: 40 }]);
    expect(ranking.ranked).toHaveLength(7);
    expect(rankOf(ranking, 35)).toBe(1);
  });

  it.each([undefined, 0, 1, 2, 3, 4, 6, 9, 111])('are not those with flag %s', (flag) => {
    const ranking = flagged(flag);
    expect(ranking.doubtful).toEqual([]);
    expect(rankOf(ranking, 35)).toBe(2);
  });

  /** Ranks 1 to 4 are 35, 33, 31 and 30. */
  const FOUR: readonly Entry[] = [
    ['2001-07-01', 30],
    ['2001-07-02', 31],
    ['2001-07-03', 33],
    ['2001-07-04', 35],
  ];

  it('are each on the one page where they would rank', () => {
    const record = recordOf('day', [
      ...FOUR,
      ['2002-07-01', 20, 5],
      ['2002-07-02', 40, 7],
      // As good as rank 2, which is the end of the first page.
      ['2002-07-03', 33, 5],
      // Worse than rank 2 and better than rank 3, so it would be the third.
      ['2002-07-04', 32, 5],
    ]);
    const doubtfulPages = (order: 'highest' | 'lowest') =>
      pagesOf(rankRecord(record, { order }), 2).map(({ doubtful }) =>
        doubtful.map(({ value }) => value),
      );
    expect(doubtfulPages('highest')).toEqual([
      [40, 33],
      [32, 20],
    ]);
    expect(doubtfulPages('lowest')).toEqual([[20], [32, 33, 40]]);
  });

  it('are on the last page when they are worse than every ranked value, also when it is full', () => {
    const record = recordOf('day', [...FOUR, ['2002-07-01', 20, 5], ['2002-07-02', 19, 5]]);
    const ranking = rankRecord(record, { order: 'highest' });
    const doubtfulAt = (limit: number, offset: number) =>
      pageOf(ranking, { limit, offset }).doubtful.map(({ value }) => value);
    expect(doubtfulAt(4, 0)).toEqual([20, 19]);
    expect(doubtfulAt(10, 0)).toEqual([20, 19]);
    expect(doubtfulAt(3, 0)).toEqual([]);
    expect(doubtfulAt(3, 3)).toEqual([20, 19]);
    // Past the end, where nothing ranks.
    expect(doubtfulAt(4, 4)).toEqual([]);
    expect(doubtfulAt(4, 5)).toEqual([]);
  });

  it('are all on the first page of a record that has nothing else', () => {
    const record = recordOf('day', [
      ['2001-07-01', 40, 5],
      ['2001-07-02', 41, 7],
    ]);
    const page = pageOf(rankRecord(record, { order: 'highest' }), { limit: 1, offset: 0 });
    expect(page).toMatchObject({ hasMore: false, rows: [] });
    expect(page.doubtful.map(({ value }) => value)).toEqual([41, 40]);
  });

  it('are equal ones in order of date, and of one month when it is asked for', () => {
    const record = recordOf('day', [
      ['2003-07-01', 40, 5],
      ['2001-08-01', 40, 5],
      ['2002-07-01', 40, 7],
    ]);
    expect(datesOf(rankRecord(record, { order: 'highest' }).doubtful)).toEqual([
      '2001-08-01',
      '2002-07-01',
      '2003-07-01',
    ]);
    expect(datesOf(rankRecord(record, { month: 7, order: 'lowest' }).doubtful)).toEqual([
      '2002-07-01',
      '2003-07-01',
    ]);
  });
});

const DAY_MS = 86_400_000;
/** The value 1 on every day but those that `isMissing` picks. */
function* days(from: string, to: string, isMissing = (_date: string) => false): Generator<Entry> {
  for (let ms = Date.parse(from); ms <= Date.parse(to); ms += DAY_MS) {
    const date = new Date(ms).toISOString().slice(0, 10);
    if (!isMissing(date)) yield [date, 1];
  }
}
function* months(from: number, to: number, missing: readonly string[] = []): Generator<Entry> {
  for (let year = from; year <= to; year++) {
    for (let month = 1; month <= 12; month++) {
      const date = `${year}-${String(month).padStart(2, '0')}`;
      if (!missing.includes(date)) yield [date, 1];
    }
  }
}
const lifeOf = (from: string, to: string, interval: Layer = 'day') => ({
  from: toStep(from, interval),
  to: toStep(to, interval),
});

describe('the years a record lacks', () => {
  it('are none when only the time before its first and after its last value is empty', () => {
    const record = recordOf('day', days('1968-03-15', '1971-02-10'));
    expect(findMissingYears(record, lifeOf('1968-03-15', '1971-02-10'))).toEqual({
      incompleteCount: 0,
      withoutData: [],
    });
  });

  it('are those without a value, and those that lack some are counted', () => {
    const record = recordOf(
      'day',
      days(
        '1967-07-01',
        '1974-06-30',
        (date) =>
          (date >= '1969-01-01' && date <= '1970-12-31') ||
          // One day of a leap year, one day of the last year, and all but one of 1973.
          ['1968-02-29', '1974-01-01'].includes(date) ||
          (date.startsWith('1973') && date !== '1973-12-31'),
      ),
    );
    expect(findMissingYears(record, lifeOf('1967-07-01', '1974-06-30'))).toEqual({
      incompleteCount: 3,
      withoutData: [1969, 1970],
    });
  });

  it('are counted from the dates of the inventory when these reach further than the values', () => {
    const record = recordOf('month', months(2003, 2004));
    expect(findMissingYears(record, lifeOf('2001-07', '2005-02', 'month'))).toEqual({
      incompleteCount: 0,
      withoutData: [2001, 2002, 2005],
    });
  });

  it('look at one calendar month alone when it is asked for', () => {
    const record = recordOf('month', months(2001, 2005, ['2002-07', '2003-06', '2005-07']));
    const life = lifeOf('2001-01', '2005-12', 'month');
    expect(findMissingYears(record, life)).toEqual({ incompleteCount: 3, withoutData: [] });
    expect(findMissingYears(record, life, 7)).toEqual({
      incompleteCount: 0,
      withoutData: [2002, 2005],
    });
    expect(findMissingYears(record, life, 8)).toEqual({ incompleteCount: 0, withoutData: [] });
  });

  it('look at the days of one calendar month alone when it is asked for', () => {
    const isMissing = (date: string) =>
      date.startsWith('2002-07') || date === '2003-07-31' || date.startsWith('2004-06');
    const record = recordOf('day', days('2001-08-01', '2005-06-30', isMissing));
    // The record has begun after July 2001 and ended before July 2005.
    expect(findMissingYears(record, lifeOf('2001-08-01', '2005-06-30'), 7)).toEqual({
      incompleteCount: 1,
      withoutData: [2002],
    });
  });

  it('are never incomplete among yearly values', () => {
    const record = recordOf('year', [
      ['1921', 10],
      ['1949', 11],
      ['1951', 10],
    ]);
    const life = lifeOf('1921', '1951', 'year');
    const { incompleteCount, withoutData } = findMissingYears(record, life);
    expect(incompleteCount).toBe(0);
    expect([withoutData.length, withoutData[0], withoutData.at(-1)]).toEqual([28, 1922, 1950]);
    expect(withoutData).not.toContain(1949);
  });

  it('are not those whose only value is doubtful', () => {
    const record = recordOf('year', [
      ['2001', 10],
      ['2002', 40, 5],
      ['2003', 10],
    ]);
    expect(findMissingYears(record, lifeOf('2001', '2003', 'year')).withoutData).toEqual([]);
  });
});

describe('a long record', () => {
  const record = recordOf('day', days('1801-01-01', '2000-12-31'));

  it('has its years found without a date text for each of its days', () => {
    const texts = vi.spyOn(Date.prototype, 'toISOString');
    const years = findMissingYears(record, lifeOf('1801-01-01', '2000-12-31'), 2);
    rankRecord(record, { month: 2, order: 'highest' });
    const { length } = texts.mock.calls;
    texts.mockRestore();
    expect(years).toEqual({ incompleteCount: 0, withoutData: [] });
    // It has 200 years and 73,049 days.
    expect(length).toBeLessThan(1000);
  });
});

describe('the rank in one calendar month', () => {
  it('counts the better values of that month, without the doubtful ones', () => {
    const record = recordOf('day', [
      ['2001-07-01', 30],
      ['2002-07-31', 33],
      ['2002-08-01', 40],
      ['2003-07-01', 38, 5],
      ['2004-07-15', 30],
    ]);
    const rank = (value: number, order: 'highest' | 'lowest') =>
      rankInMonth(record, { month: 7, order, value });
    // Three July days are ranked: the one of 2003 is doubtful, and the 40 was in August.
    expect([rank(33, 'highest'), rank(30, 'highest'), rank(29, 'highest')]).toEqual([
      { of: 3, rank: 1 },
      { of: 3, rank: 2 },
      { of: 3, rank: 4 },
    ]);
    expect([rank(30, 'lowest'), rank(33, 'lowest')]).toEqual([
      { of: 3, rank: 1 },
      { of: 3, rank: 3 },
    ]);
  });
});
