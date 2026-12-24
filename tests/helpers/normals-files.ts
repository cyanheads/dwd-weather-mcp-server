/**
 * @fileoverview DWD's files of climate normals, in the layout served on 24 December 2026: Latin-1, fields filled up with
 * spaces, a semicolon at the end of each line, and `.5` for a half.
 * @module tests/helpers/normals-files
 */

import type { ReferencePeriod } from '@/services/climate/reference-periods.js';
import { crlf } from './dwd-answers.js';

/** The start of a file's name. */
export type NormalsMeasure =
  | 'Eistage'
  | 'Frosttage'
  | 'Heissetage'
  | 'Niederschlag'
  | 'Sommertage'
  | 'Sonnenscheindauer'
  | 'Temperatur';

const ROOT =
  'opendata.dwd.de/climate_environment/CDC/observations_germany/climate/multi_annual' as const;
const FOLDERS: Readonly<Record<ReferencePeriod, string>> = {
  '1961-1990': 'mean_61-90',
  '1971-2000': 'mean_71-00',
  '1981-2010': 'mean_81-10',
  '1991-2020': 'mean_91-20',
};

/** Host and path of a file. */
export const normalsFile = (measure: NormalsMeasure, period: ReferencePeriod): string =>
  `${ROOT}/${FOLDERS[period]}/${measure}_${period}.txt`;

export const NORMALS_HEADER =
  'Stations_id;Bezugszeitraum;Datenquelle;Jan.;Feb.;März;Apr.;Mai;Jun.;Jul.;Aug.;Sept.;Okt.;Nov.;Dez.;Jahr;';

/** Rows of Freiburg, the Feldberg, Garmisch-Partenkirchen and Regensburg for 1991-2020, without the spaces. */
export const NORMALS: Readonly<Record<NormalsMeasure, readonly string[]>> = {
  Eistage: ['1443;1991-2020;44;4.5;2;.1;0;0;0;0;0;0;0;.5;2.3;9;'],
  Frosttage: ['1443;1991-2020;44;15.7;13.7;8.9;2.2;.1;0;0;0;0;1.7;6.5;13.8;64;'],
  Heissetage: ['1443;1991-2020;44;0;0;0;0;.8;4;7.3;7;.6;0;0;0;18.5;'],
  Niederschlag: [
    '1346;1991-2020;45;119.3;88.7;102.4;101.7;165.2;150;155.4;141.8;131.4;153.6;134;150.1;1589.4;',
    '1443;1991-2020;45;48.6;49.1;54.3;63.8;103.4;89.8;92.2;83.3;77.4;78.5;66.2;66.9;886.5;',
  ],
  Sommertage: ['1443;1991-2020;44;0;0;0;1.5;6.8;13.8;18.9;18.4;6.4;.9;0;0;65.6;'],
  Sonnenscheindauer: [
    '1443;1991-2020;44;64.7;91.8;146.8;182.2;206.8;232.7;252.2;234.4;176.2;116.2;66.6;56.3;1815.1;',
  ],
  Temperatur: [
    '1443;1991-2020;51;2.5;3.5;7;10.8;14.9;18.3;20.1;19.7;15.4;10.9;6.1;3.4;11;',
    '1550;1991-2020;51;-2.1;-.5;3.5;7.8;12.1;15.5;17.1;16.6;12.5;8.2;2.7;-1.4;7.6;',
    '4104;1991-2020;51;-.5;.7;5;9.8;14.3;17.8;19.4;19.1;14.1;9;3.9;.5;9.4;',
  ],
};

/** A file with these rows, each field as wide as DWD makes it. */
export const normalsAnswer = (rows: readonly string[], header = NORMALS_HEADER): Response =>
  new Response(
    Buffer.from(
      crlf(
        header,
        ...rows.map((row) =>
          row
            .split(';')
            .map((field, at, { length }) => (at === length - 1 ? field : field.padStart(10)))
            .join(';'),
        ),
      ),
      'latin1',
    ),
    { headers: { 'Content-Type': 'text/plain' } },
  );
