/**
 * @fileoverview The figures of a period, against sums and counts worked out by hand.
 * @module tests/services/climate/summarize-record.test
 */

import { describe, expect, it } from 'vitest';
import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { RecordBuilder } from '@/services/climate/series-record.js';
import { summarizeRecord } from '@/services/climate/summarize-record.js';
import { toStep } from '@/services/climate/time-steps.js';

type Row = readonly [time: string, value: number, flag?: number];

function summarize(
  element: ElementName,
  rows: readonly Row[],
  [from, to]: readonly [string, string],
  interval: ClimateInterval = 'day',
) {
  const builder = new RecordBuilder(interval);
  for (const [time, value, flag] of rows) {
    builder.add({ step: toStep(time, interval), value, ...(flag !== undefined && { flag }) });
  }
  const period = { from: toStep(from, interval), to: toStep(to, interval) };
  return summarizeRecord(builder.build(), { element, interval }, period);
}

const WEEK = ['2026-07-01', '2026-07-07'] as const;

describe('the figures of a period', () => {
  it('leave out what is missing or doubtful, and say how much that is', () => {
    const rows: Row[] = [
      ['2026-07-01', 0.1, 1],
      ['2026-07-02', 20, 3],
      // DWD objected to these two. The first would be the highest.
      ['2026-07-03', 99.9, 5],
      ['2026-07-04', 7, 7],
      ['2026-07-05', 0.2],
      ['2026-07-07', 0, 0],
    ];
    expect(summarize('precipitation', rows, WEEK)).toEqual({
      day_counts: [
        { days: 3, measure: 'days with 0.1 mm or more' },
        { days: 1, measure: 'days with 10 mm or more' },
        { days: 1, measure: 'days with 20 mm or more' },
      ],
      highest: { time: '2026-07-02', value: 20 },
      lowest: { time: '2026-07-07', value: 0 },
      // 20.3 by 4 days is 5.075.
      mean: 5.08,
      total: 20.3,
      values_doubtful: 2,
      values_expected: 7,
      values_used: 4,
    });
  });

  it('add tenths up exactly, and give the first of equal values', () => {
    const rows: Row[] = [
      ['2026-07-01', 0.1],
      ['2026-07-02', 0.2],
      ['2026-07-03', 0.2],
      ['2026-07-04', 0.1],
    ];
    expect(summarize('sunshine', rows, WEEK)).toMatchObject({
      highest: { time: '2026-07-02' },
      lowest: { time: '2026-07-01' },
      total: 0.6,
    });
  });

  it('count days at the edge of a threshold as DWD does', () => {
    const maxima: Row[] = [
      ['2026-07-01', 30],
      ['2026-07-02', 29.9],
      ['2026-07-03', 25],
      ['2026-07-04', 24.9],
      ['2026-07-05', 0],
      ['2026-07-06', -0.1],
    ];
    expect(summarize('temperature_max', maxima, WEEK)?.day_counts).toEqual([
      { days: 3, measure: 'summer days, with a maximum of 25 °C or more' },
      { days: 1, measure: 'hot days, with a maximum of 30 °C or more' },
      { days: 1, measure: 'ice days, with a maximum below 0 °C' },
    ]);
    const minima: Row[] = [
      ['2026-07-01', 20],
      ['2026-07-02', 19.9],
      ['2026-07-03', 0],
      ['2026-07-04', -0.1],
    ];
    expect(summarize('temperature_min', minima, WEEK)?.day_counts).toEqual([
      { days: 1, measure: 'frost days, with a minimum below 0 °C' },
      { days: 1, measure: 'tropical nights, with a minimum of 20 °C or more' },
    ]);
  });

  it('have a total and counts of days only where these mean something', () => {
    const month: Row[] = [['2026-07', 31.5]];
    const monthly = summarize('temperature_max', month, ['2026-07', '2026-07'], 'month');
    expect(monthly).not.toHaveProperty('day_counts');
    expect(monthly).not.toHaveProperty('total');
    expect(summarize('precipitation', month, ['2026-07', '2026-07'], 'month')).toMatchObject({
      total: 31.5,
    });
    expect(summarize('humidity', [['2026-07-01', 80]], WEEK)).not.toHaveProperty('day_counts');
  });

  it('count hours of sunshine by day alone, as coverage does', () => {
    const rows: Row[] = [
      ['2026-12-01T02:00:00Z', 0],
      ['2026-12-01T10:00:00Z', 0.5],
      ['2026-12-01T11:00:00Z', 1],
      ['2026-12-01T22:00:00Z', 0],
    ];
    const day = ['2026-12-01T01:00:00Z', '2026-12-02T00:00:00Z'] as const;
    expect(summarize('sunshine', rows, day, 'hour')).toEqual({
      highest: { time: '2026-12-01T11:00:00Z', value: 1 },
      lowest: { time: '2026-12-01T10:00:00Z', value: 0.5 },
      mean: 0.75,
      total: 1.5,
      values_doubtful: 0,
      // The hours that end at 03 to 20 UTC.
      values_expected: 18,
      values_used: 2,
    });
  });

  it('are absent without a usable value, and for a direction', () => {
    expect(summarize('precipitation', [], WEEK)).toBeUndefined();
    expect(summarize('precipitation', [['2026-07-01', 5, 5]], WEEK)).toBeUndefined();
    const hour = '2026-12-01T10:00:00Z';
    expect(summarize('wind_direction', [[hour, 350]], [hour, hour], 'hour')).toBeUndefined();
  });

  it('hold for a record of a million hours', () => {
    const builder = new RecordBuilder('hour');
    for (let step = 0; step < 1_000_000; step++) builder.add({ step, value: step % 10 });
    const summary = summarizeRecord(
      builder.build(),
      { element: 'temperature', interval: 'hour' },
      { from: 0, to: 999_999 },
    );
    expect(summary).toMatchObject({
      mean: 4.5,
      values_expected: 1_000_000,
      values_used: 1_000_000,
    });
  });
});
