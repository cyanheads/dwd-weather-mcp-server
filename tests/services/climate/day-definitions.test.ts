/**
 * @fileoverview What counts as a day at a station. The rows are those DWD serves for Freiburg, and the forms of the hours
 * those it uses for all its stations.
 * @module tests/services/climate/day-definitions.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DayDefinition } from '@/services/climate/day-definitions.js';
import type { ElementName } from '@/services/climate/elements.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { CLIMATE, climateAnswer, type DefinitionRow, times } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let days: typeof import('@/services/climate/day-definitions.js');
beforeEach(async () => {
  vi.resetModules();
  days = await import('@/services/climate/day-definitions.js');
});

const OLD_ROUTINE =
  'Niederschlagsdaten aus Niederschlagsroutine des DWD oder Vorgängerdienste bis Einrichtung Nst(A) oder Nst(k) (1 Termin ca 7 MOZ und Tagessummen)';
const DIGITISED = 'KLIDADIGI: Niederschlagsdaten nacherfasst (1 Termin: ca 07 MOZ und Tagessummen)';
const FROM_REPORTS =
  'Niederschlagsdaten aus Niederschlagsroutine nach 01.04.2001 Terminwert und Tagessummen generiert aus SYNOP-Meldung des 06 UTC Termins';
const LEGAL_TIME = 'NBL:07:00-07:00 FT. GZ (bis 1990)  sonst 07:30 - 07:30 FT. GZ';

/** In the order DWD sends them. */
const FREIBURG: readonly DefinitionRow[] = [
  ['1443', 'P1D_RR', '1949-05-01', '2001-03-31', OLD_ROUTINE, LEGAL_TIME],
  [
    '1443',
    'P1D_RR',
    '2001-04-01',
    '2026-12-22',
    FROM_REPORTS,
    '06:00 - 06 FT. UTC (05:51-05:50 FT.UTC)',
  ],
  ['1443', 'P1D_RR', '1874-01-01', '1934-12-31', DIGITISED, LEGAL_TIME],
  ['1443', 'P1D_SH', '1874-01-01', '1920-12-31', DIGITISED, '06:00 UTC'],
  ['3490', 'P1D_RR', '1931-01-01', '2004-08-31', OLD_ROUTINE, LEGAL_TIME],
];

const serve = (definitions: readonly DefinitionRow[] = FREIBURG): void =>
  dwd.answer(CLIMATE, ...times(3, climateAnswer({ definitions })));

const read = (first: string, last: string, element: ElementName = 'precipitation') =>
  days.getDayDefinitions({ element, stationId: 'cdc:1443' }, { first, last }, startCall().deadline);

const LEGAL_TIME_IN_ENGLISH =
  '07:30 to 07:30 on the day after, legal time; in East Germany until 1990 07:00 to 07:00 on the day after';

describe('the definitions of a day', () => {
  it('are those of the station and element, oldest first, in German and English', async () => {
    serve();
    expect(await read('1874-01-01', '2026-12-31')).toEqual([
      {
        covers: LEGAL_TIME_IN_ENGLISH,
        from: '1874-01-01',
        text: `${DIGITISED}\n${LEGAL_TIME.replace('  ', ' ')}`,
        to: '1934-12-31',
      },
      {
        covers: LEGAL_TIME_IN_ENGLISH,
        from: '1949-05-01',
        text: `${OLD_ROUTINE}\n${LEGAL_TIME.replace('  ', ' ')}`,
        to: '2001-03-31',
      },
      {
        covers: '06:00 UTC to 06:00 UTC on the day after (exactly 05:51 to 05:50)',
        from: '2001-04-01',
        text: `${FROM_REPORTS}\n06:00 - 06 FT. UTC (05:51-05:50 FT.UTC)`,
        to: '2026-12-22',
      },
    ] satisfies DayDefinition[]);
  });

  it.each([
    ['1934-12-31', '1934-12-31', ['1874-01-01']],
    ['1935-01-01', '1949-04-30', []],
    ['2001-03-31', '2001-04-01', ['1949-05-01', '2001-04-01']],
    ['2001-04-01', '2001-04-30', ['2001-04-01']],
    ['2026-12-23', '2026-12-24', []],
  ])('are those that hold from %s to %s, first and last day included', async (from, to, begin) => {
    serve();
    expect((await read(from, to)).map((definition) => definition.from)).toEqual(begin);
  });

  it('are asked for once for all periods', async () => {
    serve();
    await Promise.all([read('1900-01-01', '1900-12-31'), read('2020-01-01', '2020-12-31')]);
    await read('1950-01-01', '1950-12-31');
    expect(dwd.sent).toHaveLength(1);
    await read('1900-01-01', '1900-12-31', 'snow_depth');
    expect(dwd.sent).toHaveLength(2);
  });

  it('fail with DWD, since an empty list would mean that DWD gives none', async () => {
    dwd.answer(CLIMATE, htmlPage(504));
    await expect(read('1900-01-01', '1900-12-31')).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('one definition', () => {
  const define = (hours: string, processing = 'Klimadaten') =>
    days.toDefinition({
      ADDITIONAL_INFO: hours,
      DATA_PROCESSING: processing,
      VALID_PERIOD_BEGIN: '1951-01-01',
      VALID_PERIOD_END: '2026-12-22',
    });

  // The word DWD uses, what it stands for, and the sentence that has to say so.
  it.each([
    ['05:51 - 05:50 FT. UTC', '05:51 UTC to 05:50 UTC on the day after'],
    ['18:00 VT. - 18:00 UTC', '18:00 UTC on the day before to 18:00 UTC'],
    ['23:51 - 23:50 UTC', '23:51 UTC on the day before to 23:50 UTC'],
    ['00:00 - 24:00 UTC gemessen', '00:00 to 24:00 UTC'],
    ['06:00 UTC', 'one reading at 06:00 UTC'],
    ['00:00-24:00  MOZ', '00:00 to 24:00 local mean time'],
    [
      '21:30 VT. - 21:30 MEZ (bis 1986 MOZ)',
      '21:30 on the day before to 21:30, Central European Time, until 1986 local mean time',
    ],
    ['arithm.Mittel aus mind. 21 Stundenwerten', 'mean of at least 21 hourly values'],
  ])('says %s in English', (hours, covers) => {
    expect(define(`Additional Info: ${hours}\rConsiderations: \rReferences:`).covers).toBe(covers);
  });

  it('keeps the German text alone when its form is unknown', () => {
    const info = 'Additional Info: 09:00 - 09:00 FT. UTC\rConsiderations: \rReferences:';
    expect(define(info)).toEqual({
      from: '1951-01-01',
      text: 'Klimadaten\n09:00 - 09:00 FT. UTC',
      to: '2026-12-22',
    });
  });

  it('keeps remarks and references, each on a line of its own', () => {
    const { covers, text } = define(
      'Additional Info: 06:00 UTC\rConsiderations: Winter 2016/2017: Schneehöhen von Stationen mit Schneehöhensensor wurden erst ab 2 cm\r\nSchneehöhe verbreitet.\rReferences: BAK',
    );
    expect(covers).toBe('one reading at 06:00 UTC');
    expect(text).toBe(
      'Klimadaten\n06:00 UTC\nConsiderations: Winter 2016/2017: Schneehöhen von Stationen mit Schneehöhensensor wurden erst ab 2 cm Schneehöhe verbreitet.\nReferences: BAK',
    );
  });

  it('writes a link as its text and address', () => {
    const { text } = define(
      'Additional Info: 06:00 UTC\rConsiderations: Korrektur nicht moeglich.<a href="https://opendata.dwd.de/help/Hinweis_2021.txt">Weitere Erläuterungen:Hinweis</a>\rReferences:',
    );
    expect(text).toBe(
      'Klimadaten\n06:00 UTC\nConsiderations: Korrektur nicht moeglich. Weitere Erläuterungen:Hinweis (https://opendata.dwd.de/help/Hinweis_2021.txt)',
    );
  });

  it('keeps a text without the three headings', () => {
    expect(define('Werte von Hand gemessen')).toEqual({
      from: '1951-01-01',
      text: 'Klimadaten\nWerte von Hand gemessen',
      to: '2026-12-22',
    });
    expect(define('', '')).toMatchObject({ text: '' });
  });

  it('is refused with a date in another form', () => {
    for (const date of ['01.04.2001', '2001-04-01T00:00:00', '2001-02-29', '']) {
      expect(() =>
        days.toDefinition({
          ADDITIONAL_INFO: '',
          DATA_PROCESSING: '',
          VALID_PERIOD_BEGIN: '1951-01-01',
          VALID_PERIOD_END: date,
        }),
      ).toThrow(
        expect.objectContaining({ data: expect.objectContaining({ reason: 'upstream_changed' }) }),
      );
    }
  });
});

describe('a change of the day', () => {
  const definition = (text: string, covers?: string): DayDefinition => ({
    from: '1951-01-01',
    text,
    to: '2026-12-22',
    ...(covers !== undefined && { covers }),
  });

  it('is one when the hours differ, not when only the origin of the values does', () => {
    const [old, digitised, reports] = [
      definition(OLD_ROUTINE, LEGAL_TIME_IN_ENGLISH),
      definition(DIGITISED, LEGAL_TIME_IN_ENGLISH),
      definition(FROM_REPORTS, '05:51 UTC to 05:50 UTC on the day after'),
    ] as const;
    expect(days.hasDayChanged([old, digitised])).toBe(false);
    expect(days.hasDayChanged([old, digitised, reports])).toBe(true);
    expect(days.hasDayChanged([old])).toBe(false);
    expect(days.hasDayChanged([])).toBe(false);
  });

  it('is one when a text of unknown form stands beside another', () => {
    expect(days.hasDayChanged([definition('A'), definition('B')])).toBe(true);
    expect(days.hasDayChanged([definition('A'), definition('A')])).toBe(false);
  });
});

describe('hours of sunshine in true solar time', () => {
  const ANALOGUE =
    'Daten der Sonnenscheindauer (Stundensummen) aus analogen Registrierungen (Campbell-Stokes)';
  const SYNOP =
    'Daten der Sonnenscheindauer (Stundensummen) generiert aus stündlichen SYNOP-Meldungen (nach 01.04.2001)';
  // The clock went back and forth in 2001 and 2002.
  const SUNSHINE: readonly DefinitionRow[] = [
    ['1443', 'PT1H_SD', '2002-07-01', '2026-12-22', SYNOP, 'Stundenwerte in UTC'],
    ['1443', 'PT1H_SD', '1951-01-01', '2001-06-30', ANALOGUE, 'Stundenwerte in WOZ'],
    ['1443', 'PT1H_SD', '2001-07-01', '2001-07-31', SYNOP, 'Stundenwerte in UTC'],
    ['1443', 'PT1H_SD', '2001-08-01', '2002-06-30', ANALOGUE, 'Stundenwerte in WOZ'],
  ];

  it.each([
    ['1951-01-01', '2026-12-22', '2002-06-30'],
    ['2001-07-10', '2001-07-20', null],
    ['2001-06-30', '2001-07-20', '2001-06-30'],
    ['2002-06-30', '2002-06-30', '2002-06-30'],
    ['2002-07-01', '2026-12-22', null],
    ['1995-01-01', '1995-01-31', '1995-01-31'],
  ])('from %s to %s end on %s', async (first, last, expected) => {
    serve(SUNSHINE);
    const { deadline } = startCall();
    expect(await days.findSolarTimeEnd('cdc:1443', { first, last }, deadline)).toBe(expected);
  });
});
