/**
 * @fileoverview Values that DWD published and later withdrew. They are gone from its climate layers but remain in some
 * archive files and in press reports, so results that would have held them carry a notice.
 * @module services/climate/withdrawals
 */

import type { ElementName } from './elements.js';

export interface Withdrawal {
  /** Date of DWD's announcement. */
  announced: string;
  element: ElementName;
  /** The sentence added to results. */
  notice: string;
  reason: string;
  /** The station's data of every element is gone from this date on. */
  removedFrom: string;
  /** What holds instead of the withdrawn value. */
  replacedBy: string;
  stationId: string;
  stationName: string;
  /** Where DWD's servers still hold the value. */
  stillFoundIn: string;
  unit: string;
  url: string;
  value: number;
  valueDate: string;
}

export const WITHDRAWALS: readonly Withdrawal[] = [
  {
    stationId: 'cdc:3023',
    stationName: 'Lingen',
    element: 'temperature_max',
    value: 42.6,
    unit: '°C',
    valueDate: '2019-07-25',
    announced: '2020-12-17',
    removedFrom: '2017-01-01',
    reason:
      'Parallel measurements showed that the site read too high in some weather, because vegetation east of it had grown and blocked the air flow.',
    replacedBy: '41.2 °C at Duisburg-Baerl and Tönisvorst on the same day',
    stillFoundIn:
      '10minutenwerte_extrema_temp_03023_20100101_20191231_hist.zip in DWD’s 10-minute archive, at 15:00 UTC',
    url: 'https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html',
    notice:
      "DWD withdrew the 42.6 °C reported at Lingen on 2019-07-25 and that station's data from 2017 on, so it is not in this record: https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html",
  },
];

/**
 * Withdrawals that touch a station's values up to a date, whatever the element.
 * @param stationId with its prefix, such as `cdc:3023`
 * @param last last date of the request, `YYYY-MM-DD`
 */
export function findStationWithdrawals(stationId: string, last: string): Withdrawal[] {
  return WITHDRAWALS.filter((row) => row.stationId === stationId && row.removedFrom <= last);
}

/** Withdrawals of a value that a ranking of an element over a period would have held. Dates are `YYYY-MM-DD`. */
export function findRankingWithdrawals(
  element: ElementName,
  { first, last }: { first: string; last: string },
): Withdrawal[] {
  return WITHDRAWALS.filter(
    (row) => row.element === element && row.valueDate >= first && row.valueDate <= last,
  );
}
