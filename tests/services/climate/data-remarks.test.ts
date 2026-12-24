/**
 * @fileoverview Which of DWD's remarks concern a period. The remarks are those DWD serves, some of them shortened.
 * @module tests/services/climate/data-remarks.test
 */

import { describe, expect, it } from 'vitest';
import { hasRemarkOn } from '@/services/climate/data-remarks.js';

const definition = (remark: string) => ({
  text: `Niederschlagsdaten\n05:51 - 05:50 FT. UTC\nConsiderations: ${remark}\nReferences: BAK 1998`,
});
const FAULTY =
  'Im Zeitraum 1.3.2021 - 30.9.2021 fehlerbehaftete einzelne Messwerte durch Geraeteproblem. Hinweis (https://opendata.dwd.de/climate_environment/CDC/help/Hinweis_Raine_Firmwareproblem_2021.txt)';
const SNOW = 'Winter 2016/2017: Schneehöhen wurden erst ab 2 cm Schneehöhe verbreitet.';
const SENSOR =
  'Im Zeitraum 12.09.2013 12:00 Uhr - 22.10.2014 07:00 Uhr mussten die Werte um 0,2 K erhöht werden.';
const NOON =
  'In den Zeiträumen 01.02.1942-29.04.1942 und 29.12.1942-31.05.1943 wurde nur um 14 Uhr gemessen.';

describe('a remark that names dates', () => {
  it.each([
    [FAULTY, '2021-07-14', '2021-07-14', true],
    [FAULTY, '2021-09-30', '2021-12-31', true],
    [FAULTY, '2020-01-01', '2021-03-01', true],
    [FAULTY, '2021-10-01', '2026-12-23', false],
    [FAULTY, '1941-01-01', '2021-02-28', false],
    [SNOW, '2017-01-15', '2017-01-15', true],
    [SNOW, '2018-01-15', '2018-01-15', false],
    [SENSOR, '2014-07-01', '2014-07-31', true],
    [SENSOR, '2015-07-01', '2015-07-31', false],
    [NOON, '1943-01-01', '1943-01-31', true],
    [NOON, '1942-07-01', '1942-07-31', false],
  ])('%s from %s to %s: %s', (remark, first, last, concerns) => {
    expect(hasRemarkOn(definition(remark), { first, last })).toBe(concerns);
  });
});

describe('a remark whose dates are not all known', () => {
  it.each([
    'Im Mai 2021 wurde auf dem Brocken ein neuer Niederschlagsmesser installiert. Seitdem sind die Messwerte geringer.',
    'Fuer das Jahr 2003 sind unrealistisch viele Windstillen pro Jahr registriert.',
    '01.01.1951 - 31.10.1975: Werte aus Registrierstreifen. Seit 2004 automatisch.',
    'Die Station steht im Tal.',
  ])('may concern any period: %s', (remark) => {
    expect(hasRemarkOn(definition(remark), { first: '2024-01-01', last: '2024-01-31' })).toBe(true);
  });
});

it('is not found in a definition without one', () => {
  const text = 'Niederschlagsdaten\n05:51 - 05:50 FT. UTC\nReferences: BAK 2021';
  expect(hasRemarkOn({ text }, { first: '2021-07-14', last: '2021-07-14' })).toBe(false);
});
