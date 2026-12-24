/**
 * @fileoverview When a station was closed between two of its sites. Zülpich-Enzen's sites are those of DWD's list.
 * @module tests/services/stations/closures.test
 */

import { describe, expect, it } from 'vitest';
import { findClosure } from '@/services/stations/closures.js';

const ENZEN = {
  sites: [
    { from: '1931-01-01', to: '1944-10-31' },
    { from: '1947-07-01', to: '2002-03-31' },
    { from: '2022-03-10', to: '2026-12-31' },
  ],
};

describe('a station with years between two sites', () => {
  it.each([
    ['2021-07-14', { from: '2002-04-01', to: '2022-03-09' }],
    ['2002-04-01', { from: '2002-04-01', to: '2022-03-09' }],
    ['2022-03-09', { from: '2002-04-01', to: '2022-03-09' }],
    ['1945-05-08', { from: '1944-11-01', to: '1947-06-30' }],
  ])('was closed on %s', (date, closure) => {
    expect(findClosure(ENZEN, date)).toEqual(closure);
  });

  it.each(['1944-10-31', '1947-07-01', '2002-03-31', '2022-03-10', '2026-12-24'])(
    'was open on %s',
    (date) => {
      expect(findClosure(ENZEN, date)).toBeUndefined();
    },
  );

  it.each(['1930-12-31', '2027-01-01'])(
    'says nothing about %s, outside all of its sites',
    (date) => {
      expect(findClosure(ENZEN, date)).toBeUndefined();
    },
  );

  it('counts the site that ends last, also when a later one began and ended before it', () => {
    const sites = [
      { from: '1950-01-01', to: '1990-12-31' },
      { from: '1960-01-01', to: '1970-12-31' },
      { from: '2000-01-01', to: '2026-12-31' },
    ];
    expect(findClosure({ sites }, '1980-01-01')).toBeUndefined();
    expect(findClosure({ sites }, '1995-01-01')).toEqual({ from: '1991-01-01', to: '1999-12-31' });
  });
});
