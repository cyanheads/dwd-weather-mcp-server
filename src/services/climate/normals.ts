/**
 * @fileoverview DWD's climate normals of its stations: means over 30 years by month and for the year, and what each one is
 * based on. Every measure and reference period is a text file with one row for each station.
 * @module services/climate/normals
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwd } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { stationCode } from '@/services/stations/station-ids.js';
import { monthName } from '@/services/time/calendar-date.js';
import type { ElementName } from './elements.js';
import { UNEXPLAINED_CODE } from './quality.js';
import { REFERENCE_PERIODS, type ReferencePeriod } from './reference-periods.js';

/** One measure of one station, in the field names of results. */
export interface StationNormals {
  /** The meaning of `basis_code`. */
  basis: string;
  basis_code: number;
  measure: string;
  /** January to December. */
  months: number[];
  reference_period: ReferencePeriod;
  unit: string;
  year: number;
}

interface Measure {
  /** Start of the file name. */
  readonly file: string;
  readonly measure: string;
  readonly unit: string;
}

/** What DWD publishes normals of, by the element whose values they are made from. */
const MEASURES: ReadonlyMap<ElementName, readonly Measure[]> = new Map([
  ['temperature', [{ file: 'Temperatur', measure: 'mean temperature', unit: '°C' }]],
  ['precipitation', [{ file: 'Niederschlag', measure: 'total precipitation', unit: 'mm' }]],
  ['sunshine', [{ file: 'Sonnenscheindauer', measure: 'total sunshine', unit: 'h' }]],
  [
    'temperature_max',
    [
      {
        file: 'Sommertage',
        measure: 'summer days, with a maximum of 25 °C or more',
        unit: 'days',
      },
      { file: 'Heissetage', measure: 'hot days, with a maximum of 30 °C or more', unit: 'days' },
      { file: 'Eistage', measure: 'ice days, with a maximum below 0 °C', unit: 'days' },
    ],
  ],
  [
    'temperature_min',
    [{ file: 'Frosttage', measure: 'frost days, with a minimum below 0 °C', unit: 'days' }],
  ],
]);

const AT_CURRENT_SITE =
  'adjusted to the current site of the station; where it has under 25 years of values there, from gridded data or another method';
const FROM_25_YEARS = 'calculated from at least 25 years of values at the station';

/**
 * DWD's `Beschreibung_Datenquelle.txt` in English. The files of 1961-1990 also have the codes 47 and 48, which it leaves
 * out.
 */
const BASES: ReadonlyMap<number, string> = new Map([
  [42, AT_CURRENT_SITE],
  [43, AT_CURRENT_SITE],
  [44, FROM_25_YEARS],
  [45, FROM_25_YEARS],
  [46, 'calculated from monthly values, filled up to 30 years with gridded data'],
  [51, 'calculated from homogenised values'],
]);

const ROOT = '/climate_environment/CDC/observations_germany/climate/multi_annual';
const MONTH_COLUMNS = [
  'Jan.',
  'Feb.',
  'März',
  'Apr.',
  'Mai',
  'Jun.',
  'Jul.',
  'Aug.',
  'Sept.',
  'Okt.',
  'Nov.',
  'Dez.',
] as const;

type NormalsRow = Pick<StationNormals, 'basis_code' | 'months' | 'year'>;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The rows of a file by the number of the station. A key is the reference period and the start of the file name. */
const files = new SharedLoad<ReadonlyMap<string, NormalsRow>>({
  freshUntil: freshFor(30 * DAY_MS),
  keepOldForMs: 60 * DAY_MS,
  load: (key, deadline) => {
    const [period = '', file = ''] = key.split(' ');
    // The folder of 1991-2020 is `mean_91-20`.
    const folder = `mean_${period.slice(2, 4)}-${period.slice(7)}`;
    return fetchDwd(
      {
        limit: 'text_file',
        parse: ({ latin1 }) => readNormalsFile(latin1(), period),
        path: `${ROOT}/${folder}/${file}_${period}.txt`,
        source: 'normals',
      },
      deadline,
    );
  },
  maxEntries: REFERENCE_PERIODS.length * [...MEASURES.values()].flat().length,
  refresh: 'background',
  source: 'normals',
});

function readNormalsFile(text: string, period: string): ReadonlyMap<string, NormalsRow> {
  const columns = [
    'Stations_id',
    'Bezugszeitraum',
    'Datenquelle',
    ...MONTH_COLUMNS,
    'Jahr',
  ] as const;
  const rows = new Map<string, NormalsRow>();
  for (const row of readDelimited(text, ';', columns)) {
    const station = row.Stations_id;
    if (row.Bezugszeitraum !== period) {
      throw upstreamChanged(`the normals of station ${station} are for ${row.Bezugszeitraum}.`);
    }
    const read = (column: (typeof columns)[number]) => {
      // DWD writes 0.5 as `.5` and -0.5 as `-.5`, which `Number` reads. It reads an empty field as 0, too.
      const value = row[column] === '' ? Number.NaN : Number(row[column]);
      if (Number.isNaN(value)) {
        throw upstreamChanged(`the normals of station ${station} have no number in ${column}.`);
      }
      return value;
    };
    rows.set(station, {
      basis_code: read('Datenquelle'),
      months: MONTH_COLUMNS.map(read),
      year: read('Jahr'),
    });
  }
  return rows;
}

/** The normals of a station that go with an element. Empty when DWD publishes none. */
export async function getNormals(
  {
    element,
    referencePeriod,
    stationId,
  }: { element: ElementName; referencePeriod: ReferencePeriod; stationId: string },
  deadline: Deadline,
): Promise<StationNormals[]> {
  const measures = MEASURES.get(element) ?? [];
  const found = await Promise.all(
    measures.map(async ({ file, measure, unit }): Promise<StationNormals[]> => {
      const { value } = await files.get(`${referencePeriod} ${file}`, deadline);
      const row = value.get(stationCode(stationId));
      if (!row) return [];
      const basis = BASES.get(row.basis_code) ?? UNEXPLAINED_CODE;
      return [{ measure, reference_period: referencePeriod, unit, ...row, basis }];
    }),
  );
  return found.flat();
}

/** How a month or year differs from its normal, in the field names of results. */
export interface Anomaly {
  /** The normal it is compared with, with its value. */
  against: string;
  /** The value less the normal. */
  difference: number;
  /** 100 is the normal amount. For totals only, and absent where the normal is 0. */
  percent_of_normal?: number;
  unit: string;
}

/**
 * Compares a monthly or yearly value with its normal. `undefined` for the elements whose normals count days, which are
 * no normals of the value itself.
 * @param month 1 to 12, absent for a yearly value
 */
export function compareWithNormal(
  { element, month, value }: { element: ElementName; month: number | undefined; value: number },
  normals: readonly StationNormals[],
): Anomaly | undefined {
  const [normal] = normals;
  const isTotal = element === 'precipitation' || element === 'sunshine';
  if (!normal || !(isTotal || element === 'temperature')) return;

  const usual = month === undefined ? normal.year : normal.months[month - 1];
  if (usual === undefined) return;
  const name = month === undefined ? 'year' : monthName(month);
  return {
    difference: differenceOf(value, usual),
    unit: isTotal ? normal.unit : 'K',
    ...(isTotal && usual > 0 && { percent_of_normal: percentOf(value, usual) }),
    against: `${name} ${normal.reference_period}: ${usual} ${normal.unit}`,
  };
}

/** To 0.1, the precision of the normals, with a half away from 0. Monthly values have hundredths, subtracted as such. */
function differenceOf(value: number, usual: number): number {
  const hundredths = Math.round(value * 100) - Math.round(usual * 100);
  return (Math.sign(hundredths) * Math.round(Math.abs(hundredths) / 10)) / 10 + 0;
}

/** In whole tenths, because 2.9 of 20.0 is 14.5 % and comes out below that in binary fractions. */
function percentOf(value: number, usual: number): number {
  return Math.round((Math.round(value * 10) * 100) / Math.round(usual * 10));
}
