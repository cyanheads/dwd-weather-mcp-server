/**
 * @fileoverview DWD's climate normals: which file has them, how its numbers are read, what each one is based on, and how
 * a month or year compares with them. Rows are those served on 24 December 2026.
 * @module tests/services/climate/normals.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ELEMENT_NAMES, type ElementName } from '@/services/climate/elements.js';
import { compareWithNormal, type StationNormals } from '@/services/climate/normals.js';
import { REFERENCE_PERIODS, type ReferencePeriod } from '@/services/climate/reference-periods.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  NORMALS,
  NORMALS_HEADER,
  type NormalsMeasure,
  normalsAnswer,
  normalsFile,
} from '../../helpers/normals-files.js';
import { startCall } from '../../helpers/test-deadline.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let getNormals: typeof import('@/services/climate/normals.js')['getNormals'];
beforeEach(async () => {
  vi.resetModules();
  ({ getNormals } = await import('@/services/climate/normals.js'));
});

const read = (
  element: ElementName,
  stationId = 'cdc:1443',
  referencePeriod: ReferencePeriod = '1991-2020',
) => getNormals({ element, referencePeriod, stationId }, startCall().deadline);
const serve = (...measures: readonly NormalsMeasure[]): void => {
  for (const measure of measures) {
    dwd.answer(normalsFile(measure, '1991-2020'), normalsAnswer(NORMALS[measure]));
  }
};
const failure = (reason: string) =>
  expect.objectContaining({ data: expect.objectContaining({ reason }) });

const FROM_25_YEARS = 'calculated from at least 25 years of values at the station';

describe('the normals of a station', () => {
  it('are its twelve months, the year and what they are based on', async () => {
    serve('Temperatur');
    expect(await read('temperature')).toEqual([
      {
        basis: 'calculated from homogenised values',
        basis_code: 51,
        measure: 'mean temperature',
        months: [2.5, 3.5, 7, 10.8, 14.9, 18.3, 20.1, 19.7, 15.4, 10.9, 6.1, 3.4],
        reference_period: '1991-2020',
        unit: '°C',
        year: 11,
      },
    ]);
  });

  it('count summer, hot and ice days for the daily maximum', async () => {
    serve('Sommertage', 'Heissetage', 'Eistage');
    const days = {
      basis: FROM_25_YEARS,
      basis_code: 44,
      reference_period: '1991-2020',
      unit: 'days',
    };
    expect(await read('temperature_max')).toEqual([
      {
        ...days,
        measure: 'summer days, with a maximum of 25 °C or more',
        months: [0, 0, 0, 1.5, 6.8, 13.8, 18.9, 18.4, 6.4, 0.9, 0, 0],
        year: 65.6,
      },
      {
        ...days,
        measure: 'hot days, with a maximum of 30 °C or more',
        months: [0, 0, 0, 0, 0.8, 4, 7.3, 7, 0.6, 0, 0, 0],
        year: 18.5,
      },
      {
        ...days,
        measure: 'ice days, with a maximum below 0 °C',
        months: [4.5, 2, 0.1, 0, 0, 0, 0, 0, 0, 0, 0.5, 2.3],
        year: 9,
      },
    ]);
  });

  it.each([
    ['temperature_min', 'Frosttage', 'days', 64],
    ['precipitation', 'Niederschlag', 'mm', 886.5],
    ['sunshine', 'Sonnenscheindauer', 'h', 1815.1],
  ] as const)('of %s come from %s', async (element, measure, unit, year) => {
    serve(measure);
    expect(await read(element)).toMatchObject([{ basis: FROM_25_YEARS, unit, year }]);
  });

  it('are none for every other element, and nothing is asked for', async () => {
    const withNormals = [
      'temperature',
      'temperature_max',
      'temperature_min',
      'precipitation',
      'sunshine',
    ];
    const others = ELEMENT_NAMES.filter((element) => !withNormals.includes(element));
    expect(await Promise.all(others.map((element) => read(element)))).toEqual(others.map(() => []));
    expect(dwd.sent).toEqual([]);
  });

  it('are none at a station without a row, even when its number begins like another one', async () => {
    serve('Temperatur');
    expect(await read('temperature', 'cdc:144')).toEqual([]);
    expect(await read('temperature', 'cdc:443')).toEqual([]);
  });

  it('are read once for all stations', async () => {
    serve('Temperatur');
    const [freiburg, garmisch] = await Promise.all([
      read('temperature'),
      read('temperature', 'cdc:1550'),
    ]);
    expect([freiburg?.[0]?.year, garmisch?.[0]?.year]).toEqual([11, 7.6]);
    expect((await read('temperature', 'cdc:4104'))[0]?.year).toBe(9.4);
    expect(dwd.sent).toHaveLength(1);
  });

  it('read .5 and -.5 as halves', async () => {
    serve('Temperatur');
    const [regensburg] = await read('temperature', 'cdc:4104');
    expect(regensburg?.months).toEqual([
      -0.5, 0.7, 5, 9.8, 14.3, 17.8, 19.4, 19.1, 14.1, 9, 3.9, 0.5,
    ]);
  });
});

describe('a reference period', () => {
  /** Freiburg's mean temperature of the year in each file. */
  const ROWS: Readonly<Record<ReferencePeriod, readonly [row: string, year: number]>> = {
    '1961-1990': ['1443;1961-1990;51;1;2.5;6;9.6;13.8;17;19.1;18.5;15.3;10.3;5;2;10;', 10],
    '1971-2000': [
      '1443;1971-2000;51;1.7;2.9;6.7;9.7;14.2;17.1;19.3;19.1;15.1;10.3;5.2;3;10.3;',
      10.3,
    ],
    '1981-2010': [
      '1443;1981-2010;51;1.8;2.9;6.8;10.3;14.7;17.8;19.9;19.3;15.2;10.8;5.6;3;10.7;',
      10.7,
    ],
    '1991-2020': ['1443;1991-2020;51;2.5;3.5;7;10.8;14.9;18.3;20.1;19.7;15.4;10.9;6.1;3.4;11;', 11],
  };

  it.each(REFERENCE_PERIODS)('of %s has a folder of its own', async (period) => {
    const [row, year] = ROWS[period];
    dwd.answer(normalsFile('Temperatur', period), normalsAnswer([row]));
    expect(await read('temperature', 'cdc:1443', period)).toMatchObject([
      { reference_period: period, year },
    ]);
  });

  it('is kept apart from the others', async () => {
    for (const period of REFERENCE_PERIODS) {
      dwd.answer(normalsFile('Temperatur', period), normalsAnswer([ROWS[period][0]]));
    }
    const years = await Promise.all(
      REFERENCE_PERIODS.map(async (period) => {
        const [normals] = await read('temperature', 'cdc:1443', period);
        return normals?.year;
      }),
    );
    expect(years).toEqual([11, 10.7, 10.3, 10]);
  });
});

describe('what normals are based on', () => {
  const AT_CURRENT_SITE = /^adjusted to the current site of the station/;
  it.each([
    [42, AT_CURRENT_SITE],
    [43, AT_CURRENT_SITE],
    [44, /^calculated from at least 25 years of values/],
    [45, /^calculated from at least 25 years of values/],
    [46, /gridded data$/],
    [51, /homogenised/],
    // In the files of 1961-1990, and in no description of DWD.
    [47, /^not explained by DWD$/],
    [48, /^not explained by DWD$/],
    [99, /^not explained by DWD$/],
  ])('is told for the code %i', async (code, basis) => {
    const row = `482;1961-1990;${code};34.6;68.4;103.9;152.6;190.8;185.7;201.5;189;137.1;90.6;40.3;30.4;1424.7;`;
    dwd.answer(normalsFile('Sonnenscheindauer', '1961-1990'), normalsAnswer([row]));
    expect(await read('sunshine', 'cdc:482', '1961-1990')).toMatchObject([
      { basis: expect.stringMatching(basis), basis_code: code },
    ]);
  });
});

describe('a file that is not what it should be', () => {
  const FREIBURG = '1443;1991-2020;51;2.5;3.5;7;10.8;14.9;18.3;20.1;19.7;15.4;10.9;6.1;3.4;11;';
  it.each<[string, readonly string[], header?: string]>([
    ['has an empty month', [FREIBURG.replace(';18.3;', ';;')]],
    ['has an empty year', [FREIBURG.replace(';11;', ';;')]],
    ['has an empty source', [FREIBURG.replace(';51;', ';;')]],
    ['has text for a number', [FREIBURG.replace(';18.3;', ';k.A.;')]],
    ['has the rows of another period', [FREIBURG.replace('1991-2020', '1981-2010')]],
    ['has a row with a month too few', [FREIBURG.replace(';18.3;', ';')]],
    ['lacks a month', [FREIBURG], NORMALS_HEADER.replace('März', 'Mrz.')],
    [
      'has a broken row of another station',
      [FREIBURG, FREIBURG.replace('1443', '1').replace(';7;', ';;')],
    ],
  ])('%s', async (_, rows, header) => {
    dwd.answer(normalsFile('Temperatur', '1991-2020'), normalsAnswer(rows, header));
    await expect(read('temperature')).rejects.toEqual(failure('upstream_changed'));
  });

  it.each([404, 504])('did not come, with status %i', async (status) => {
    dwd.answer(normalsFile('Temperatur', '1991-2020'), htmlPage(status));
    await expect(read('temperature')).rejects.toEqual(failure('upstream_unavailable'));
  });
});

describe('the difference from the normal', () => {
  const normals = (year: number, months: readonly number[], unit: string): StationNormals[] => [
    {
      basis: FROM_25_YEARS,
      basis_code: 44,
      measure: 'one of DWD’s measures',
      months: [...months],
      reference_period: '1991-2020',
      unit,
      year,
    },
  ];
  const WARMTH = normals(
    11,
    [2.5, 3.5, 7, 10.8, 14.9, 18.3, 20.1, 19.7, 15.4, 10.9, 6.1, 3.4],
    '°C',
  );
  const RAIN = normals(
    886.5,
    [48.6, 49.1, 54.3, 63.8, 103.4, 89.8, 92.2, 83.3, 77.4, 78.5, 66.2, 66.9],
    'mm',
  );

  it.each([
    ['January', 1, 4, 1.5, 'January 1991-2020: 2.5 °C'],
    ['June', 6, 22.41, 4.1, 'June 1991-2020: 18.3 °C'],
    ['December', 12, -1.2, -4.6, 'December 1991-2020: 3.4 °C'],
    ['a year', undefined, 12.62, 1.6, 'year 1991-2020: 11 °C'],
    // 1.05 and -1.05, whose binary fractions lie to either side of the half.
    ['April, half a tenth above', 4, 11.85, 1.1, 'April 1991-2020: 10.8 °C'],
    ['August, half a tenth below', 8, 18.65, -1.1, 'August 1991-2020: 19.7 °C'],
    ['October, the same', 10, 10.9, 0, 'October 1991-2020: 10.9 °C'],
  ])('of a temperature is in K, for %s', (_, month, value, difference, against) => {
    // 100 times a ratio of temperatures in °C would mean nothing.
    expect(compareWithNormal({ element: 'temperature', month, value }, WARMTH)).toEqual({
      against,
      difference,
      unit: 'K',
    });
  });

  it.each([
    ['a dry month', 6, 33.2, [-56.6, 37], 'June 1991-2020: 89.8 mm'],
    ['a month without rain', 4, 0, [-63.8, 0], 'April 1991-2020: 63.8 mm'],
    ['a normal month', 1, 48.6, [0, 100], 'January 1991-2020: 48.6 mm'],
    ['a wet year', undefined, 1200, [313.5, 135], 'year 1991-2020: 886.5 mm'],
  ])('of a total has its share too, for %s', (_, month, value, [difference, percent], against) => {
    expect(compareWithNormal({ element: 'precipitation', month, value }, RAIN)).toEqual({
      against,
      difference,
      percent_of_normal: percent,
      unit: 'mm',
    });
  });

  it('of sunshine is in hours, without a share where the normal is 0', () => {
    const shade = normals(1200, [0, 20, 90, 150, 180, 190, 200, 170, 120, 60, 20, 0], 'h');
    expect(compareWithNormal({ element: 'sunshine', month: 1, value: 3.5 }, shade)).toEqual({
      against: 'January 1991-2020: 0 h',
      difference: 3.5,
      unit: 'h',
    });
    expect(compareWithNormal({ element: 'sunshine', month: 2, value: 30 }, shade)).toMatchObject({
      difference: 10,
      percent_of_normal: 150,
    });
  });

  it('does not exist for elements whose normals count days, and without normals', () => {
    const count = normals(65.6, Array(12).fill(5), 'days');
    for (const element of ['temperature_max', 'temperature_min'] as const) {
      expect(compareWithNormal({ element, month: 6, value: 27 }, count)).toBeUndefined();
      expect(compareWithNormal({ element, month: undefined, value: 16 }, count)).toBeUndefined();
    }
    expect(compareWithNormal({ element: 'temperature', month: 6, value: 20 }, [])).toBeUndefined();
  });
});
