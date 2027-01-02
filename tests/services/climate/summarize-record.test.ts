/**
 * @fileoverview The figures of a period, against sums and counts worked out by hand.
 * @module tests/services/climate/summarize-record.test
 */

import { describe, expect, it } from 'vitest';
import type { ClimateInterval, ElementName } from '@/services/climate/elements.js';
import { RecordBuilder } from '@/services/climate/series-record.js';
import { describeCodes, summarizeRecord } from '@/services/climate/summarize-record.js';
import { toStep } from '@/services/climate/time-steps.js';

type Row = readonly [time: string, value: number, flag?: number];

function recordOf(rows: readonly Row[], interval: ClimateInterval) {
  const builder = new RecordBuilder(interval);
  for (const [time, value, flag] of rows) {
    builder.add({ step: toStep(time, interval), value, ...(flag !== undefined && { flag }) });
  }
  return builder.build();
}

function summarize(
  element: ElementName,
  rows: readonly Row[],
  [from, to]: readonly [string, string],
  interval: ClimateInterval = 'day',
) {
  const period = { from: toStep(from, interval), to: toStep(to, interval) };
  return summarizeRecord(recordOf(rows, interval), { element, interval }, period);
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
    expect(
      summarize(
        'global_radiation',
        [
          ['2026-06-20', 4430.6],
          ['2026-06-21', 4802.8],
        ],
        ['2026-06-20', '2026-06-21'],
      ),
    ).toMatchObject({ mean: 4616.7, total: 9233.4 });
    expect(
      summarize(
        'potential_evapotranspiration',
        [
          ['2026-08-01', 4.1],
          ['2026-08-02', 3.9],
        ],
        ['2026-08-01', '2026-08-02'],
      ),
    ).toMatchObject({ mean: 4, total: 8 });
    for (const element of ['soil_moisture', 'soil_moisture_sand', 'frost_depth'] as const) {
      const soil = summarize(
        element,
        [
          ['2026-08-01', 59],
          ['2026-08-02', 61],
        ],
        ['2026-08-01', '2026-08-02'],
      );
      expect(soil).toMatchObject({ mean: 60 });
      expect(soil).not.toHaveProperty('total');
      expect(soil).not.toHaveProperty('day_counts');
    }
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

  it('leave out the hours of cloud cover with the code -1, flagged or not, and count them', () => {
    const rows: Row[] = [
      ['2005-01-01T00:00:00Z', -1],
      ['2005-01-01T01:00:00Z', -1, 5],
      ['2005-01-01T02:00:00Z', 8],
      ['2005-01-01T03:00:00Z', 0],
      ['2005-01-01T04:00:00Z', 7, 5],
      ['2005-01-01T05:00:00Z', 3],
    ];
    const hours = ['2005-01-01T00:00:00Z', '2005-01-01T06:00:00Z'] as const;
    expect(summarize('cloud_cover', rows, hours, 'hour')).toEqual({
      highest: { time: '2005-01-01T02:00:00Z', value: 8 },
      lowest: { time: '2005-01-01T03:00:00Z', value: 0 },
      // 8, 0 and 3.
      mean: 3.67,
      values_coded: 2,
      values_doubtful: 1,
      values_expected: 7,
      values_used: 3,
    });
    expect(summarize('cloud_cover', rows.slice(2), hours, 'hour')).not.toHaveProperty(
      'values_coded',
    );
    expect(summarize('cloud_cover', rows.slice(0, 2), hours, 'hour')).toBeUndefined();
  });

  it('leave out a cloud cover of 9 eighths, which is a code as well', () => {
    const rows = [9, 8, 4].map((value, hour) => [`2011-10-21T0${hour}:00:00Z`, value] as const);
    const hours = ['2011-10-21T00:00:00Z', '2011-10-21T02:00:00Z'] as const;
    expect(summarize('cloud_cover', rows, hours, 'hour')).toMatchObject({
      highest: { value: 8 },
      mean: 6,
      values_coded: 1,
      values_used: 2,
    });
  });

  it('keep values below 0 of every other series', () => {
    const hour = '2005-01-01T00:00:00Z';
    const cold = summarize('temperature', [[hour, -1]], [hour, hour], 'hour');
    expect(cold).toMatchObject({ mean: -1, values_used: 1 });
    expect(cold).not.toHaveProperty('values_coded');
    expect(summarize('temperature_min', [['2026-07-01', -1]], WEEK)).toMatchObject({ mean: -1 });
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

describe('the sentence on codes', () => {
  const HOURLY = { element: 'cloud_cover', interval: 'hour' } as const;
  const hours = (...values: readonly number[]) =>
    recordOf(
      values.map((value, hour) => [`2005-01-01T0${hour}:00:00Z`, value]),
      'hour',
    );

  it('tells how many hours there are, and what is left of the summary', () => {
    expect(describeCodes(hours(-1, 8, -1), HOURLY)).toBe(
      'cloud_cover is -1 in 2 hours of this period. That is a code and no amount of cloud, mostly for fog, though automatic stations often give it without fog. summary leaves these hours out, and its mean is that of the others. Interval day has the cloud cover of whole days, at most stations.',
    );
    expect(describeCodes(hours(-1, 8), HOURLY)).toContain('in 1 hour of this period.');
    expect(describeCodes(hours(-1, 8), HOURLY)).toContain('summary leaves this hour out, and its');
  });

  it('names the rare 9 too', () => {
    expect(describeCodes(hours(9, 8, -1, 4), HOURLY)).toContain(
      'cloud_cover is -1 or 9 in 2 hours of this',
    );
    expect(describeCodes(hours(9, 8), HOURLY)).toContain('cloud_cover is 9 in 1 hour of this');
  });

  it('says that there is no summary when no other value is left for one', () => {
    // The period can have more hours than these, so they are counted and not called all of it.
    expect(describeCodes(hours(-1, -1), HOURLY)).toBe(
      'cloud_cover is -1 in 2 hours of this period. That is a code and no amount of cloud, mostly for fog, though automatic stations often give it without fog. No usable value is left for a summary. Interval day has the cloud cover of whole days, at most stations.',
    );
    const doubtful = recordOf(
      [
        ['2005-01-01T00:00:00Z', -1],
        ['2005-01-01T01:00:00Z', 7, 5],
      ],
      'hour',
    );
    expect(describeCodes(doubtful, HOURLY)).toContain('No usable value is left for a summary.');
  });

  it('is there only for hourly cloud cover that has any', () => {
    expect(describeCodes(hours(0, 8), HOURLY)).toBeUndefined();
    expect(describeCodes(hours(), HOURLY)).toBeUndefined();
    expect(describeCodes(hours(-1), { element: 'temperature', interval: 'hour' })).toBeUndefined();
  });
});
