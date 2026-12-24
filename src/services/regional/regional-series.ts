/**
 * @fileoverview DWD's area averages for Germany and its states: one text file for each element and year, season or
 * month, with a column for each region and a row for each year. Also the names a region goes by, the rank of a year, and
 * the mean of a reference period.
 * @module services/regional/regional-series
 */

import { ELEMENT_SPELLINGS } from '@/services/climate/elements.js';
import { compareValues, type RankOrder } from '@/services/climate/ranking-parts.js';
import {
  REFERENCE_PERIODS,
  type ReferencePeriod,
  yearsOf,
} from '@/services/climate/reference-periods.js';
import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import {
  findState,
  GERMAN_STATES,
  GERMANY,
  isGermany,
  REGIONAL_COLUMNS,
  type RegionalColumn,
} from '@/services/places/regions.js';
import { spellingKey } from '@/services/text/spelling-key.js';

export const REGIONAL_ELEMENTS = [
  'temperature',
  'precipitation',
  'sunshine',
  'ice_days',
  'frost_days',
  'summer_days',
  'hot_days',
  'tropical_nights',
  'wet_days_10mm',
  'wet_days_20mm',
] as const;
export type RegionalElement = (typeof REGIONAL_ELEMENTS)[number];

/** As DWD names them in its file names. */
export const SEASONS = ['spring', 'summer', 'autumn', 'winter'] as const;
export type Season = (typeof SEASONS)[number];

/** The part of a year that is averaged or summed up. */
export type RegionalPeriod =
  | { readonly kind: 'month'; readonly month: number }
  | { readonly kind: 'season'; readonly season: Season }
  | { readonly kind: 'year' };

export interface ElementFacts {
  /** DWD's short name in the file names. */
  readonly code: string;
  /** Digits after the decimal point in the files. */
  readonly decimals: 1 | 2;
  readonly folder: string;
  /** Precipitation and sunshine are also given as a share of the usual amount. */
  readonly isAmount: boolean;
  readonly label: string;
  readonly labelDe: string;
  /** What one value stands for. */
  readonly meaning: string;
  readonly unit: string;
  /** DWD counts days by the year only. */
  readonly yearOnly: boolean;
}

function dayCount(
  facts: Pick<ElementFacts, 'code' | 'folder' | 'label' | 'labelDe'>,
  days: string,
): ElementFacts {
  const meaning = `${days}, averaged over the area`;
  return { ...facts, decimals: 2, isAmount: false, meaning, unit: 'days', yearOnly: true };
}

export const ELEMENT_FACTS: Record<RegionalElement, ElementFacts> = {
  temperature: {
    code: 'tm',
    decimals: 2,
    folder: 'air_temperature_mean',
    isAmount: false,
    label: 'Mean temperature',
    labelDe: 'Mitteltemperatur',
    meaning: 'Mean air temperature 2 m above ground, averaged over the area',
    unit: '°C',
    yearOnly: false,
  },
  precipitation: {
    code: 'rr',
    decimals: 1,
    folder: 'precipitation',
    isAmount: true,
    label: 'Precipitation',
    labelDe: 'Niederschlag',
    meaning: 'Precipitation of the whole period, averaged over the area',
    unit: 'mm',
    yearOnly: false,
  },
  sunshine: {
    code: 'sd',
    decimals: 1,
    folder: 'sunshine_duration',
    isAmount: true,
    label: 'Sunshine',
    labelDe: 'Sonnenscheindauer',
    meaning: 'Hours of sunshine in the whole period, averaged over the area',
    unit: 'h',
    yearOnly: false,
  },
  ice_days: dayCount(
    { code: 'txcs', folder: 'ice_days', label: 'Ice days', labelDe: 'Eistage' },
    'Days with a maximum below 0 °C',
  ),
  frost_days: dayCount(
    { code: 'tnas', folder: 'frost_days', label: 'Frost days', labelDe: 'Frosttage' },
    'Days with a minimum below 0 °C',
  ),
  summer_days: dayCount(
    { code: 'txas', folder: 'summer_days', label: 'Summer days', labelDe: 'Sommertage' },
    'Days with a maximum of 25 °C or more',
  ),
  hot_days: dayCount(
    { code: 'txbs', folder: 'hot_days', label: 'Hot days', labelDe: 'Heiße Tage' },
    'Days with a maximum of 30 °C or more',
  ),
  tropical_nights: dayCount(
    {
      code: 'tnes',
      folder: 'tropical_nights_tminGE20',
      label: 'Tropical nights',
      labelDe: 'Tropennächte',
    },
    'Days with a minimum of 20 °C or more',
  ),
  wet_days_10mm: dayCount(
    {
      code: 'rrsfs',
      folder: 'precipGE10mm_days',
      label: 'Days with 10 mm or more',
      labelDe: 'Tage mit mindestens 10 mm Niederschlag',
    },
    'Days with 10 mm of precipitation or more',
  ),
  wet_days_20mm: dayCount(
    {
      code: 'rrsgs',
      folder: 'precipGE20mm_days',
      label: 'Days with 20 mm or more',
      labelDe: 'Tage mit mindestens 20 mm Niederschlag',
    },
    'Days with 20 mm of precipitation or more',
  ),
};

/** Accepted spellings by {@link spellingKey}, for the `element` input: those of the station tools, and the names above. */
export const REGIONAL_SPELLINGS: ReadonlyMap<string, string> = new Map([
  ...ELEMENT_SPELLINGS,
  ...REGIONAL_ELEMENTS.flatMap((name) =>
    [ELEMENT_FACTS[name].label, ELEMENT_FACTS[name].labelDe].map((label): [string, string] => [
      spellingKey(label),
      name,
    ]),
  ),
  [spellingKey('Hitzetage'), 'hot_days'],
]);

/** One file. */
export interface RegionalSeries {
  /** The day DWD computed the file, `YYYY-MM-DD`. */
  readonly fileDate: string;
  readonly firstYear: number;
  /** The last complete one: DWD adds a year once its last month is in. */
  readonly lastYear: number;
  /** Values by the header of the region's column, one for each year from `firstYear` on. */
  readonly values: ReadonlyMap<string, readonly number[]>;
}

const ROOT = '/climate_environment/CDC/regional_averages_DE';
const DAY_MS = 24 * 60 * 60 * 1000;

/** Three elements by year, season and month, and seven by year: every file DWD has. */
const ALL_FILES = 3 * (1 + 4 + 12) + 7;

const files = new SharedLoad<{ readonly etag?: string; readonly series: RegionalSeries }>({
  freshUntil: freshFor(DAY_MS),
  keepOldForMs: 30 * DAY_MS,
  load: async (path, deadline, previous) => {
    const answer = await fetchDwdIfChanged(
      {
        limit: 'text_file',
        parse: (body) => parseSeries(body.utf8()),
        path,
        source: 'regional_averages',
      },
      previous?.value.etag,
      deadline,
    );
    if (!answer.changed) {
      if (previous) return previous.value;
      throw upstreamChanged('DWD reported a regional file as unchanged that was not read before.');
    }
    const { etag, value } = answer;
    return { series: value, ...(etag !== undefined && { etag }) };
  },
  maxEntries: ALL_FILES,
  refresh: 'wait',
  source: 'regional_averages',
});

/**
 * The averages of all regions. For a day count only the period `year` exists. `stale` says that the kept copy was due to
 * be read again and DWD did not answer.
 */
export async function getRegionalSeries(
  element: RegionalElement,
  period: RegionalPeriod,
  deadline: Deadline,
): Promise<{ readonly series: RegionalSeries; readonly stale: boolean }> {
  const { stale, value } = await files.get(filePath(element, period), deadline);
  return { series: value.series, stale };
}

const FOLDERS = { month: 'monthly', season: 'seasonal', year: 'annual' } as const;

function filePath(element: RegionalElement, period: RegionalPeriod): string {
  const { code, folder } = ELEMENT_FACTS[element];
  return `${ROOT}/${FOLDERS[period.kind]}/${folder}/regional_averages_${code}_${periodCode(period)}.txt`;
}

/** The period as DWD's file names have it: `year`, `summer`, or `06` for June. */
export function periodCode(period: RegionalPeriod): string {
  switch (period.kind) {
    case 'month':
      return String(period.month).padStart(2, '0');
    case 'season':
      return period.season;
    case 'year':
      return 'year';
  }
}

/** The years every file must have, so that each reference period can be averaged. */
const REFERENCE_YEARS = {
  first: Math.min(...REFERENCE_PERIODS.map((period) => yearsOf(period).from)),
  last: Math.max(...REFERENCE_PERIODS.map((period) => yearsOf(period).to)),
};

function parseSeries(text: string): RegionalSeries {
  const titleEnd = text.indexOf('\n');
  const [, year, month, day] =
    /erstellt am: *(\d{4})(\d\d)(\d\d)/.exec(text.slice(0, titleEnd)) ?? [];
  if (year === undefined) throw upstreamChanged('the title line has no date.');

  const years: number[] = [];
  const values = new Map(REGIONAL_COLUMNS.map(({ header }): [string, number[]] => [header, []]));
  const table = readDelimited(text.slice(titleEnd + 1), ';', ['Jahr', ...values.keys()]);
  for (const row of table) {
    const rowYear = toNumber(row.Jahr);
    const before = years.at(-1);
    if (before !== undefined && rowYear !== before + 1) {
      throw upstreamChanged(`the year ${row.Jahr} follows ${before}.`);
    }
    years.push(rowYear);
    for (const [header, column] of values) column.push(toNumber(row[header]));
  }

  const [firstYear] = years;
  const lastYear = years.at(-1);
  if (
    firstYear === undefined ||
    lastYear === undefined ||
    firstYear > REFERENCE_YEARS.first ||
    lastYear < REFERENCE_YEARS.last
  ) {
    throw upstreamChanged(`the table runs from ${firstYear} to ${lastYear}.`);
  }
  return { fileDate: `${year}-${month}-${day}`, firstYear, lastYear, values };
}

function toNumber(text: string | undefined): number {
  if (text === undefined || !/^-?\d+(?:\.\d+)?$/.test(text)) {
    throw upstreamChanged(`"${text}" is not a number.`);
  }
  const value = Number(text);
  // DWD's mark for a missing value everywhere else. These series have no gaps so far.
  if (value === -999) throw upstreamChanged('a value is missing.');
  return value;
}

/** An area DWD has averages for, under the name asked for. */
export interface Region {
  readonly column: RegionalColumn;
  /** Differs from the name of the column for Berlin, Hamburg and Bremen. */
  readonly name: string;
}

/** Germany, then the 16 states by name. Berlin, Hamburg and Bremen have the column of a combination. */
const ALL_REGIONS: readonly Region[] = [GERMANY, ...GERMAN_STATES].map(toRegion);

const COMBINATIONS = new Map(
  REGIONAL_COLUMNS.filter(({ combined }) => combined).map((column) => [
    combinationKey(column.header),
    column,
  ]),
);

/** What people send for {@link ALL_REGIONS}. */
const ALL_KEYS = new Set(
  ['all', 'all regions', 'all states', 'alle', 'alle Länder', 'alle Bundesländer'].map(spellingKey),
);

/** The hyphen joins them only here: elsewhere it is part of the name of a state. */
const BERLIN_BRANDENBURG = spellingKey('Berlin-Brandenburg');

/**
 * The regions a text stands for. `all` gives Germany and then the 16 states by name. Anything else gives one region, by
 * the name or code of a state, a name of Germany, or the states of one of DWD's combinations, such as
 * `Thüringen/Sachsen-Anhalt` or `Berlin und Brandenburg`, in any order and spelling.
 */
export function findRegions(text: string): readonly Region[] | undefined {
  const key = spellingKey(text);
  if (ALL_KEYS.has(key)) return ALL_REGIONS;
  if (isGermany(text)) return [toRegion(GERMANY)];
  const state = findState(text);
  if (state) return [toRegion(state)];
  const joined = key === BERLIN_BRANDENBURG ? 'Berlin/Brandenburg' : text;
  const column = COMBINATIONS.get(combinationKey(joined));
  return column && [{ column, name: column.name }];
}

/** The codes of states with `/`, a comma, `&`, `+` or "and" between them, in alphabetical order. A part that is no state has none. */
function combinationKey(text: string): string {
  return text
    .split(/[/,&+]| und | and /i)
    .map((part) => findState(part)?.code ?? '?')
    .sort()
    .join('/');
}

function toRegion({ name, regionalColumn }: { name: string; regionalColumn: string }): Region {
  const column = REGIONAL_COLUMNS.find(({ header }) => header === regionalColumn);
  if (!column) throw new Error(`No regional column is called ${regionalColumn}.`);
  return { column, name };
}

export interface RankedYear {
  /** Equal values share a rank, and the next one counts all before it: 1, 2, 2, 4. */
  rank: number;
  value: number;
  year: number;
}

/** The values of a region, one for each year from `firstYear` on. */
export function valuesOf(
  { values }: RegionalSeries,
  { header }: RegionalColumn,
): readonly number[] {
  const ofRegion = values.get(header);
  if (!ofRegion) throw new Error(`The series has no column ${header}.`);
  return ofRegion;
}

/** Every year of a region, best first. Years with the same value are in order of time. */
export function rankYears(
  series: RegionalSeries,
  column: RegionalColumn,
  order: RankOrder,
): RankedYear[] {
  const compare = compareValues[order];
  const years = valuesOf(series, column)
    .map((value, index) => ({ rank: 0, value, year: series.firstYear + index }))
    .sort((a, b) => compare(a.value, b.value) || a.year - b.year);
  for (const [index, year] of years.entries()) {
    const before = years[index - 1];
    year.rank = before?.value === year.value ? before.rank : index + 1;
  }
  return years;
}

/**
 * How far a value is from the plain average of the region's values over a reference period, all with the decimals of the
 * file. The decimals are added up as whole numbers and rounded once: sums of binary fractions end just below or above a
 * half by chance, which showed a mean of 239.75 as 239.7. A half is rounded away from 0.
 */
export function compareWithReference(
  value: number,
  series: RegionalSeries,
  {
    column,
    element,
    period,
  }: { column: RegionalColumn; element: RegionalElement; period: ReferencePeriod },
): { readonly difference: number; readonly mean: number; readonly percent: number } {
  const { firstYear } = series;
  const { from, to } = yearsOf(period);
  const inPeriod = valuesOf(series, column).slice(from - firstYear, to - firstYear + 1);
  const count = inPeriod.length;

  const scale = 10 ** ELEMENT_FACTS[element].decimals;
  const toSteps = (each: number) => Math.round(each * scale);
  const fromSteps = (steps: number) => (Math.sign(steps) * Math.round(Math.abs(steps))) / scale + 0;
  const sum = inPeriod.reduce((total, each) => total + toSteps(each), 0);
  return {
    difference: fromSteps((toSteps(value) * count - sum) / count),
    mean: fromSteps(sum / count),
    percent: Math.round((toSteps(value) * count * 100) / sum),
  };
}
