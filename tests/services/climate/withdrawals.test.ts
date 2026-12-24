/**
 * @fileoverview The table of withdrawn values against § Withdrawn values of the design, and which requests it touches.
 * @module tests/services/climate/withdrawals.test
 */

import { describe, expect, it } from 'vitest';
import {
  findRankingWithdrawals,
  findStationWithdrawals,
  WITHDRAWALS,
} from '@/services/climate/withdrawals.js';

const ANNOUNCEMENT =
  'https://www.dwd.de/DE/presse/pressemitteilungen/DE/2020/20201217_annulierung_lingen_news.html';

describe('the withdrawal at Lingen', () => {
  it('has the facts of DWD’s announcement', () => {
    expect(WITHDRAWALS).toHaveLength(1);
    expect(WITHDRAWALS[0]).toMatchObject({
      announced: '2020-12-17',
      element: 'temperature_max',
      removedFrom: '2017-01-01',
      stationId: 'cdc:3023',
      stationName: 'Lingen',
      unit: '°C',
      url: ANNOUNCEMENT,
      value: 42.6,
      valueDate: '2019-07-25',
    });
  });

  it('has the texts of the design', () => {
    expect(WITHDRAWALS[0]).toMatchObject({
      notice: `DWD withdrew the 42.6 °C reported at Lingen (cdc:3023) on 2019-07-25 and that station's data from 2017 on, because plants east of the site had made it read too high, so it is not in this record. dwd_list_reference with topic quality has the details. DWD's announcement: ${ANNOUNCEMENT}`,
      reason:
        'Parallel measurements showed that the site read too high in some weather, because vegetation east of it had grown and blocked the air flow.',
      replacedBy: '41.2 °C at Duisburg-Baerl and Tönisvorst on the same day',
    });
    expect(WITHDRAWALS[0]?.stillFoundIn).toBe(
      'DWD’s 10-minute archive: 10minutenwerte_extrema_temp_03023_20100101_20191231_hist.zip (42.6 °C at 15:00 UTC) and 10minutenwerte_TU_03023_20100101_20191231_hist.zip (42.0 °C at 14:50 UTC)',
    );
  });
});

describe('findStationWithdrawals', () => {
  it.each([
    ['the last day the record keeps', '2016-12-31', 0],
    ['the first day that was removed', '2017-01-01', 1],
    ['the day of the withdrawn value', '2019-07-25', 1],
    ['a day long after it', '2026-12-22', 1],
    ['a day before the station reported', '1950-01-01', 0],
  ])('for a request that ends on %s', (_, last, count) => {
    expect(findStationWithdrawals('cdc:3023', last)).toHaveLength(count);
  });

  it('is empty for another station', () => {
    expect(findStationWithdrawals('cdc:1443', '2026-12-22')).toEqual([]);
    expect(findStationWithdrawals('mosmix:3023', '2026-12-22')).toEqual([]);
  });
});

describe('findRankingWithdrawals', () => {
  it.each([
    ['the day itself', '2019-07-25', '2019-07-25', 1],
    ['all time', '1719-01-01', '2026-12-22', 1],
    ['a period that ends the day before', '2019-07-01', '2019-07-24', 0],
    ['a period that starts the day after', '2019-07-26', '2019-08-31', 0],
    ['the year', '2019-01-01', '2019-12-31', 1],
  ])('for %s', (_, first, last, count) => {
    expect(findRankingWithdrawals('temperature_max', { first, last })).toHaveLength(count);
  });

  it('is empty for another element', () => {
    const allTime = { first: '1719-01-01', last: '2026-12-22' };
    expect(findRankingWithdrawals('temperature', allTime)).toEqual([]);
    expect(findRankingWithdrawals('temperature_min', allTime)).toEqual([]);
  });
});
