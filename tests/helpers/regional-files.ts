/**
 * @fileoverview DWD's files of area averages: built from chosen values below the header line as served in December 2026,
 * or the complete file of the summer rain, which stands in `tests/fixtures/dwd/` with LF line ends.
 * @module tests/helpers/regional-files
 */

import { readFileSync } from 'node:fs';
import { crlf } from './dwd-answers.js';

/** The regions in the order of the header line, as DWD spells them there. */
export const REGIONS =
  'Brandenburg/Berlin;Brandenburg;Baden-Wuerttemberg;Bayern;Hessen;Mecklenburg-Vorpommern;Niedersachsen;Niedersachsen/Hamburg/Bremen;Nordrhein-Westfalen;Rheinland-Pfalz;Schleswig-Holstein;Saarland;Sachsen;Sachsen-Anhalt;Thueringen/Sachsen-Anhalt;Thueringen;Deutschland'.split(
    ';',
  );

/** Where a file lies, from the name of its folder on. */
export const regionalAddress = (file: string): string =>
  `opendata.dwd.de/climate_environment/CDC/regional_averages_DE/${file}`;

export const YEARLY_TEMPERATURE = regionalAddress(
  'annual/air_temperature_mean/regional_averages_tm_year.txt',
);
export const YEARLY_RAIN = regionalAddress('annual/precipitation/regional_averages_rr_year.txt');
export const SUMMER_RAIN = regionalAddress(
  'seasonal/precipitation/regional_averages_rr_summer.txt',
);

/** A value that no other region and year has: 10.01 for the first region in 1881, 170.00 and more for Germany. */
export const ownValue = (region: string, year: number): number =>
  Number(((REGIONS.indexOf(region) + 1) * 10 + (year - 1880) / 100).toFixed(2));

export interface RegionalFileInput {
  /** The regions from left to right. The two columns before them hold the year and the period. */
  readonly columns?: readonly string[];
  /** Digits after the decimal point. */
  readonly decimals?: number;
  readonly first?: number;
  readonly last?: number;
  /** The second column: `year`, a season or `01` to `12`. */
  readonly period?: string;
  readonly title?: string;
  /** A text stands in the file as it is. */
  readonly valueAt?: (region: string, year: number) => number | string;
  /** Whether the year and the period come after the regions. */
  readonly yearLast?: boolean;
}

export const TITLE =
  'Zeitreihen fuer Gebietsmittel fuer Bundeslaender und Kombinationen von Bundeslaender, erstellt am: 20261202';

/** The lines of a file without their ends, so that tests can damage them. */
export function regionalLines({
  columns = REGIONS,
  decimals = 2,
  first = 1881,
  last = 2025,
  period = 'year',
  title = TITLE,
  valueAt = ownValue,
  yearLast = false,
}: RegionalFileInput = {}): string[] {
  const line = (two: readonly string[], regions: readonly string[]) =>
    `${(yearLast ? [...regions, ...two] : [...two, ...regions]).join(';')};`;
  const heading = period === 'year' ? 'Jahr' : /^\d/.test(period) ? 'Monat' : period;
  const cell = (value: number | string) =>
    (typeof value === 'number' ? value.toFixed(decimals) : value).padStart(9);
  const rows = Array.from({ length: last - first + 1 }, (_, index) => {
    const year = first + index;
    return line(
      [String(year), period],
      columns.map((region) => cell(valueAt(region, year))),
    );
  });
  return [title, line(['Jahr', heading], columns), ...rows];
}

export const regionalFile = (input?: RegionalFileInput): string => crlf(...regionalLines(input));

/** The file as DWD's web server sends it. Pass an ETag to have it asked for again under that. */
export const regionalAnswer = (text: string, etag?: string): Response =>
  new Response(text, {
    headers: { 'Content-Type': 'text/plain', ...(etag !== undefined && { ETag: etag }) },
  });

export const notModified = (): Response => new Response(null, { status: 304 });

/** The complete file of the summer rain from 1881 to 2026 as served on 24 December 2026. */
export const summerRainFile = (): string =>
  crlf(
    ...readFileSync(
      new URL('../fixtures/dwd/regional_averages_rr_summer.txt', import.meta.url),
      'utf8',
    )
      .trimEnd()
      .split('\n'),
  );

const numbers = (text: string): number[] => text.trim().split(/\s+/).map(Number);

/** Yearly means of Germany from 1881 to 2025, `regional_averages_tm_year.txt` of 2 December 2026. */
export const GERMANY_YEARS = numbers(`
  7.31 8.34 7.88 8.57 7.74 8.02 6.95 6.85 7.38 7.31 7.43 7.50 7.91 8.13 7.31 7.58 7.95 8.50 8.09 8.35
  7.64 7.17 8.35 8.36 7.95 8.29 7.80 7.47 7.35 8.41 9.05 7.86 8.53 8.52 7.91 8.45 7.54 8.53 7.32 8.63
  9.00 7.19 7.99 7.53 8.32 8.74 8.04 8.35 7.36 8.76 7.55 8.33 7.62 9.54 8.42 8.38 8.59 8.60 8.30 6.63
  7.16 7.28 8.88 8.29 8.98 8.38 8.51 9.05 9.14 8.60 8.72 7.94 8.94 7.70 7.54 6.84 8.58 8.21 9.03 8.41
  8.94 7.15 7.10 8.13 7.48 8.51 8.89 8.15 7.75 7.71 8.43 7.82 8.21 8.82 8.93 8.47 8.67 7.79 7.72 7.63
  8.19 8.90 9.04 7.97 7.42 7.93 7.44 9.06 9.47 9.49 8.35 9.37 8.47 9.70 8.90 7.20 8.89 9.06 9.49 9.87
  9.02 9.56 9.38 8.94 8.99 9.54 9.85 9.48 9.18 7.85 9.64 9.09 8.71 10.33 9.94 9.55 9.58 10.45 10.28 10.43
  9.16 10.52 10.63 10.89 10.03`);

/** The column `Brandenburg/Berlin` of the same file. */
export const BRANDENBURG_BERLIN_YEARS = numbers(`
  7.55 8.99 8.42 9.11 8.40 8.51 7.76 7.40 8.14 8.13 8.22 7.95 8.26 8.71 8.03 8.33 8.29 9.05 8.59 8.83
  8.33 7.26 8.98 8.84 8.57 9.08 8.21 8.04 7.85 9.03 9.66 8.19 9.24 9.26 8.27 8.99 8.17 9.15 7.67 8.99
  9.44 7.38 8.18 7.97 9.02 9.25 8.35 8.58 7.60 9.17 8.11 8.95 7.93 10.38 8.93 8.92 8.94 9.34 8.93 6.68
  7.33 7.56 9.33 9.05 9.54 8.85 8.38 9.60 9.60 8.98 9.25 8.16 9.64 7.99 7.90 7.17 8.99 8.55 9.31 8.73
  9.28 7.67 7.68 8.43 7.85 8.82 9.58 8.72 7.81 7.91 9.05 8.30 8.69 9.32 9.58 8.63 9.08 8.41 8.03 7.74
  8.66 9.46 9.68 8.41 7.91 8.26 7.55 9.50 10.15 10.12 8.94 9.91 8.83 9.90 9.21 7.36 9.24 9.49 10.05 10.41
  9.22 9.76 9.50 9.30 9.33 9.98 10.35 10.12 9.48 8.09 9.94 9.36 9.19 10.67 10.36 10.00 9.92 10.84 11.07 10.95
  9.67 10.76 10.89 11.54 10.31`);

/** Means of Germany for June from 1881 to 2026, `regional_averages_tm_06.txt` of 2 December 2026. */
export const GERMANY_JUNES = numbers(`
  15.08 14.34 16.23 13.09 16.67 14.27 15.45 15.79 18.62 13.87 14.73 15.10 15.80 14.22 15.72 16.68 16.97 14.81
  14.72 15.95 15.61 15.30 14.84 15.23 17.01 14.71 14.60 17.01 14.06 16.50 14.91 15.57 14.75 14.55 17.51 12.79
  18.76 12.98 14.99 14.90 14.40 15.65 11.19 15.12 14.96 13.81 14.08 14.09 14.48 18.21 16.06 14.61 14.32 16.35
  17.22 16.16 16.30 15.97 16.30 16.67 16.30 14.39 14.36 14.16 16.62 14.75 17.85 15.59 14.09 17.56 15.29 15.22
  16.09 15.98 14.55 13.21 16.72 14.51 16.12 16.23 16.00 14.20 15.83 16.92 15.52 16.86 14.70 16.00 14.82 17.16
  13.90 14.45 16.14 14.08 14.74 17.37 15.47 14.76 16.53 14.69 15.28 16.27 16.26 13.74 13.52 15.89 13.89 15.02
  15.32 15.18 13.50 17.29 15.65 15.93 14.34 15.65 15.85 16.45 15.23 16.99 14.34 17.39 19.35 15.27 16.38 16.82
  17.38 16.94 14.81 16.33 16.54 15.47 15.66 16.09 15.82 16.99 17.76 17.73 19.78 16.89 18.98 18.33 18.56 16.76
  18.38 19.39`);
