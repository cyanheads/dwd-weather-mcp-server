/**
 * @fileoverview Where a station stood over a period. The sites are rows of DWD's location list of December 2026: Freiburg,
 * which moved seven times, Mannheim, whose list also has two sites at one spot, and the Brocken, whose temporary sites
 * lie inside the period of the main one.
 * @module tests/services/stations/relocations.test
 */

import { describe, expect, it } from 'vitest';
import {
  findRelocations,
  overlapNotice,
  summarizeRelocations,
} from '@/services/stations/relocations.js';
import type { ClimateStation, StationSite } from '@/services/stations/station-index.js';

/** From, to, latitude, longitude, height. */
type SiteRow = readonly [string, string, number, number, number];

const toSite = ([from, to, latitude, longitude, elevationM]: SiteRow): StationSite => ({
  elevationM,
  from,
  point: { latitude, longitude },
  to,
});

/** `rows` are oldest first, as the index has them. Name and position play no part. */
const stationWith = (...rows: readonly SiteRow[]): ClimateStation => ({
  elevationM: 0,
  id: 'cdc:0',
  name: '',
  point: { latitude: 0, longitude: 0 },
  sites: rows.map(toSite),
});

const FREIBURG = stationWith(
  ['1868-01-01', '1939-10-10', 48.007, 7.857, 260],
  ['1939-10-11', '1946-10-07', 48.0143, 7.8318, 247],
  ['1946-10-08', '1949-04-30', 48.0175, 7.8256, 239],
  ['1949-05-01', '1958-08-17', 48.0026, 7.8563, 267],
  ['1958-08-18', '1967-11-16', 48.0108, 7.8324, 252],
  ['1967-11-17', '1988-11-22', 48.0006, 7.8451, 269],
  ['1988-11-23', '2006-11-22', 48.0007, 7.8451, 269],
  ['2006-11-23', '2026-12-31', 48.0232, 7.8343, 236.46],
);
const MANNHEIM = stationWith(
  ['1758-01-01', '1792-12-31', 49.4875, 8.4661, 97],
  ['1778-10-05', '1780-12-31', 49.4875, 8.4661, 97],
  ['1821-06-01', '1827-06-24', 49.4865, 8.4596, 98],
  ['1975-08-14', '2006-05-30', 49.509, 8.554, 96],
  ['2006-05-31', '2006-06-06', 49.509, 8.5541, 96.1],
  ['2006-06-07', '2018-04-02', 49.509, 8.5541, 96.1],
  ['2018-04-03', '2026-12-31', 49.5063, 8.5584, 97.95],
);
const BROCKEN = stationWith(
  ['1913-10-11', '1940-08-31', 51.7996, 10.6155, 1140],
  ['1940-09-01', '2026-12-31', 51.7986, 10.6183, 1134.68],
  ['1945-04-20', '1948-10-19', 51.8004, 10.6151, 1140],
  ['1997-06-04', '1997-10-15', 51.7989, 10.6176, 1135.8],
);

const datesOf = (station: ClimateStation, first: string, last: string) =>
  findRelocations(station, { first, last }).map(({ from, to }) => [from, to]);

describe('the locations of a station in a period', () => {
  it('has every location that reaches into it, whole and oldest first', () => {
    expect(findRelocations(FREIBURG, { first: '1990-01-01', last: '2010-12-31' })).toEqual([
      {
        elevation_m: 269,
        from: '1988-11-23',
        latitude: 48.0007,
        longitude: 7.8451,
        to: '2006-11-22',
      },
      {
        elevation_m: 236.46,
        from: '2006-11-23',
        latitude: 48.0232,
        longitude: 7.8343,
        to: '2026-12-31',
      },
    ]);
  });

  it('has all eight of Freiburg over its whole record', () => {
    expect(findRelocations(FREIBURG, { first: '1869-01-01', last: '2026-12-22' })).toHaveLength(8);
  });

  it('is empty when the station did not move in it', () => {
    expect(datesOf(FREIBURG, '2010-01-01', '2020-12-31')).toEqual([]);
  });

  it('is empty before the first site and after the last', () => {
    expect(datesOf(FREIBURG, '1850-01-01', '1860-12-31')).toEqual([]);
    expect(datesOf(FREIBURG, '2027-01-01', '2027-12-31')).toEqual([]);
  });

  it('counts the first and the last day of a site', () => {
    const old = ['1988-11-23', '2006-11-22'];
    const current = ['2006-11-23', '2026-12-31'];
    expect(datesOf(FREIBURG, '2006-11-22', '2006-11-23')).toEqual([old, current]);
    expect(datesOf(FREIBURG, '2006-11-22', '2006-11-22')).toEqual([]);
    expect(datesOf(FREIBURG, '2006-11-23', '2006-11-23')).toEqual([]);
  });

  it('counts a change of a hundredth of a metre and one of 0.0001° as a move', () => {
    const moves = stationWith(
      ['2000-01-01', '2000-12-31', 50, 8, 100],
      ['2001-01-01', '2001-12-31', 50, 8, 100.01],
      ['2002-01-01', '2002-12-31', 50.0001, 8, 100.01],
      ['2003-01-01', '2003-12-31', 50.0001, 8.0001, 100.01],
    );
    expect(datesOf(moves, '2000-01-01', '2003-12-31')).toHaveLength(4);
  });
});

describe('sites at the same spot', () => {
  it('are one location from the first day of the one to the last of the other', () => {
    expect(datesOf(MANNHEIM, '2000-01-01', '2026-12-22')).toEqual([
      ['1975-08-14', '2006-05-30'],
      ['2006-05-31', '2018-04-02'],
      ['2018-04-03', '2026-12-31'],
    ]);
  });

  it('are no move on their own', () => {
    expect(datesOf(MANNHEIM, '2006-06-01', '2010-12-31')).toEqual([]);
  });

  it('are two locations when the station stood elsewhere in between', () => {
    const back = stationWith(
      ['2000-01-01', '2000-12-31', 50, 8, 100],
      ['2001-01-01', '2001-12-31', 51, 9, 200],
      ['2002-01-01', '2002-12-31', 50, 8, 100],
    );
    expect(datesOf(back, '2000-01-01', '2002-12-31')).toEqual([
      ['2000-01-01', '2000-12-31'],
      ['2001-01-01', '2001-12-31'],
      ['2002-01-01', '2002-12-31'],
    ]);
  });

  it('last as long as the longer one when one lies inside the other', () => {
    expect(datesOf(MANNHEIM, '1758-01-01', '1827-12-31')).toEqual([
      ['1758-01-01', '1792-12-31'],
      ['1821-06-01', '1827-06-24'],
    ]);
  });
});

describe('a temporary site beside the main one', () => {
  it('is a location of its own in its period', () => {
    expect(datesOf(BROCKEN, '1997-01-01', '1997-12-31')).toEqual([
      ['1940-09-01', '2026-12-31'],
      ['1997-06-04', '1997-10-15'],
    ]);
  });

  it('does not count outside its period', () => {
    expect(datesOf(BROCKEN, '2000-01-01', '2026-12-22')).toEqual([]);
  });
});

describe('summarising moves and overlaps in a period', () => {
  const HERSFELD = stationWith(
    ['1884-05-01', '1932-12-31', 50.8666, 9.7092, 215],
    ['1933-01-01', '1961-06-22', 50.8616, 9.7007, 203],
    ['1952-09-01', '1953-07-31', 50.8683, 9.7077, 215.81],
    ['1961-06-23', '1994-12-20', 50.8716, 9.7159, 212],
    ['1994-12-21', '2006-05-16', 50.8519, 9.7376, 272.2],
    ['2006-05-17', '2027-12-31', 50.852, 9.7377, 272.2],
  );
  const WESTERHEVER = stationWith(
    ['1920-01-01', '1956-04-30', 54.375, 8.64, 5],
    ['1952-02-22', '1970-12-30', 54.377, 8.642, 6],
  );

  const summarize = (station: ClimateStation, first: string, last: string) =>
    summarizeRelocations(findRelocations(station, { first, last }), { first, last });

  it('counts real moves when there are no overlaps', () => {
    expect(summarize(FREIBURG, '1868-01-01', '2026-12-31')).toEqual({ moves: 7, overlaps: [] });
    expect(summarize(FREIBURG, '2010-01-01', '2020-12-31')).toEqual({ moves: 0, overlaps: [] });
    expect(summarize(HERSFELD, '1960-01-01', '2025-12-31')).toEqual({ moves: 3, overlaps: [] });
  });

  it('separates contained temporary overlaps from real moves and clips overlaps to the period', () => {
    expect(summarize(HERSFELD, '1950-01-01', '2025-12-31')).toEqual({
      moves: 3,
      overlaps: [{ from: '1952-09-01', to: '1953-07-31' }],
    });
    expect(summarize(HERSFELD, '1950-01-01', '1955-12-31')).toEqual({
      moves: 0,
      overlaps: [{ from: '1952-09-01', to: '1953-07-31' }],
    });
    expect(summarize(HERSFELD, '1953-01-01', '2025-12-31')).toEqual({
      moves: 3,
      overlaps: [{ from: '1953-01-01', to: '1953-07-31' }],
    });
    expect(summarize(HERSFELD, '1952-10-01', '1952-10-01')).toEqual({
      moves: 0,
      overlaps: [{ from: '1952-10-01', to: '1952-10-01' }],
    });
  });

  it('finds multiple separate overlaps inside one longer site in chronological order', () => {
    expect(summarize(BROCKEN, '1913-10-11', '2026-12-31')).toEqual({
      moves: 1,
      overlaps: [
        { from: '1945-04-20', to: '1948-10-19' },
        { from: '1997-06-04', to: '1997-10-15' },
      ],
    });
    expect(summarize(BROCKEN, '1941-01-01', '2026-12-31')).toEqual({
      moves: 0,
      overlaps: [
        { from: '1945-04-20', to: '1948-10-19' },
        { from: '1997-06-04', to: '1997-10-15' },
      ],
    });
  });

  it('handles staggered partial overlaps, adjacent overlaps, gaps, and returns to an earlier spot', () => {
    expect(summarize(WESTERHEVER, '1920-01-01', '1970-12-31')).toEqual({
      moves: 1,
      overlaps: [{ from: '1952-02-22', to: '1956-04-30' }],
    });
    expect(summarize(WESTERHEVER, '1953-01-01', '1960-12-31')).toEqual({
      moves: 0,
      overlaps: [{ from: '1953-01-01', to: '1956-04-30' }],
    });

    // Adjacent overlapping temporary sites merge into one continuous overlap range.
    const touching = stationWith(
      ['2000-01-01', '2000-12-31', 50, 8, 100],
      ['2000-03-01', '2000-04-30', 50.1, 8, 100],
      ['2000-05-01', '2000-06-30', 50.2, 8, 100],
    );
    expect(summarize(touching, '2000-01-01', '2000-12-31')).toEqual({
      moves: 0,
      overlaps: [{ from: '2000-03-01', to: '2000-06-30' }],
    });

    // Return to the first spot via a second spot counts 2 moves; a closure gap counts 1 move.
    const backAndGap = stationWith(
      ['2000-01-01', '2000-12-31', 50, 8, 100],
      ['2002-01-01', '2002-12-31', 51, 9, 200],
      ['2003-01-01', '2003-12-31', 50, 8, 100],
    );
    expect(summarize(backAndGap, '2000-01-01', '2003-12-31')).toEqual({ moves: 2, overlaps: [] });

    // Non-adjacent duplicate coordinates overlapping the same base site do not fabricate an overlap.
    const duplicateOverlap = stationWith(
      ['2000-01-01', '2000-12-31', 50, 8, 100],
      ['2000-03-01', '2000-04-30', 51, 9, 200],
      ['2000-04-01', '2000-06-30', 50, 8, 100],
    );
    expect(summarize(duplicateOverlap, '2000-01-01', '2000-12-31')).toEqual({
      moves: 0,
      overlaps: [{ from: '2000-03-01', to: '2000-04-30' }],
    });
  });

  it('formats single-day, single-range, and multi-range overlap notices', () => {
    expect(overlapNotice([], 'Freiburg')).toBeUndefined();
    expect(overlapNotice([{ from: '2026-12-21', to: '2026-12-21' }], 'Freiburg')).toBe(
      'DWD lists overlapping locations for Freiburg: 2026-12-21. The site of a reading during the overlap is uncertain.',
    );
    expect(overlapNotice([{ from: '1952-09-01', to: '1953-07-31' }], 'Hersfeld, Bad')).toBe(
      'DWD lists overlapping locations for Hersfeld, Bad: 1952-09-01 to 1953-07-31. The site of a reading during the overlap is uncertain.',
    );
    expect(
      overlapNotice(
        [
          { from: '1945-04-20', to: '1948-10-19' },
          { from: '1997-06-04', to: '1997-10-15' },
        ],
        'Brocken',
      ),
    ).toBe(
      'DWD lists overlapping locations for Brocken: 1945-04-20 to 1948-10-19 and 1997-06-04 to 1997-10-15. The site of a reading during these overlaps is uncertain.',
    );
  });
});
