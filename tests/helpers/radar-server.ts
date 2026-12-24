/**
 * @fileoverview DWD's rain radar for tests: a stand-in that serves the steps it is asked for, as the map server does,
 * and one real answer.
 * @module tests/helpers/radar-server
 */

import { type FeatureInput, featuresAnswer } from './dwd-answers.js';
import type { Answer, FakeDwd } from './fake-dwd.js';

export const RADAR = 'maps.dwd.de/geoserver/dwd/wms';

const MINUTE_MS = 60_000;

/** An instant as DWD writes it, from one such as `2026-12-24T07:00`. */
const stamp = (at: string): string => `${at}:00Z`;

/** One row of an answer. Both times are written as `2026-12-24T07:00`. */
export const radarRow = (radarTime: string, time: string, value: unknown): FeatureInput => ({
  properties: { RV_ANALYSIS: value, TIME: stamp(time), REFERENCE_TIME: stamp(radarTime) },
});

/** Where no radar reaches. */
export const NO_COVERAGE = -999;
/** What DWD sends for a place without rain. */
export const NO_RAIN = -0.0009999999310821295;

/**
 * Gives a step by its minutes from the last measurement: a rain rate in mm per hour, or anything else as it stands in the
 * answer. `undefined` leaves the row out.
 */
export type Rate = (minutes: number) => unknown;

/** DWD sends the rain of the 5 minutes in mm, a twelfth of the rate. */
const asSent = (value: unknown): unknown =>
  typeof value === 'number' && value >= 0 ? value / 12 : value;

/** The rows for each step of the period in the request, up to two hours after `radarTime`, where DWD's forecast ends. */
export function rowsFor(request: Request, radarTime: string, rate: Rate): FeatureInput[] {
  const time = new URL(request.url).searchParams.get('time') ?? '';
  const [from = Number.NaN, to = Number.NaN] = time.split('/').map(Date.parse);
  const radarMs = Date.parse(stamp(radarTime));
  const rows: FeatureInput[] = [];
  for (let at = from; at <= Math.min(to, radarMs + 120 * MINUTE_MS); at += 5 * MINUTE_MS) {
    const value = rate((at - radarMs) / MINUTE_MS);
    if (value === undefined) continue;
    rows.push(radarRow(radarTime, new Date(at).toISOString().slice(0, 16), asSent(value)));
  }
  return rows;
}

export const radarAnswer =
  (radarTime: string, rate: Rate): Answer =>
  (request) =>
    featuresAnswer(...rowsFor(request, radarTime, rate));

/** The period of each request to the radar, as DWD gets it. */
export const askedPeriods = (dwd: FakeDwd): (string | null)[] =>
  dwd.sent
    .filter(({ url }) => `${url.host}${url.pathname}` === RADAR)
    .map(({ url }) => url.searchParams.get('time'));

/** What DWD sent for Meißen (51.16, 13.47) on 24 December 2026, five minutes to a row, with the last measurement at 07:45 UTC. */
const MEISSEN_VALUES = [
  0.06999999284744263, 0.07799999415874481, 0.07999999076128006, 0.12399999052286148,
  0.421999990940094, 0.4619999825954437, 0.7669999599456787, 0.7619999647140503, 0.6369999647140503,
  0.7679999470710754, 0.4569999873638153, 0.2619999945163727, 0.4139999747276306,
  // From here on the forecast.
  0.4139999747276306, 0.3659999966621399, 0.2319999784231186, 0.29499998688697815,
  0.3669999837875366, 0.19199998676776886, 0.0059999991208314896, 0.006999999284744263,
  0.008999999612569809, 0.0009999999310821295, 0.004999999888241291, -0.0009999999310821295,
  -0.0009999999310821295, -0.0009999999310821295, 0.03700000047683716, 0.12699998915195465,
  0.11099998652935028, 0.003999999724328518, -0.0009999999310821295, -0.0009999999310821295,
  -0.0009999999310821295, -0.0009999999310821295, -0.0009999999310821295, -0.0009999999310821295,
];

/** That answer, row by row. The period is 06:45 to 09:45 UTC. */
export const MEISSEN_ROWS: readonly FeatureInput[] = MEISSEN_VALUES.map((value, index) => {
  const at = new Date(Date.parse('2026-12-24T06:45:00Z') + index * 5 * MINUTE_MS);
  return radarRow('2026-12-24T07:45', at.toISOString().slice(0, 16), value);
});
