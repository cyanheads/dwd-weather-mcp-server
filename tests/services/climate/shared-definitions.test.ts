/**
 * @fileoverview What a day covers at several stations: each definition once, with the stations and the days it holds
 * for. The texts are those DWD serves for rain in 2001 and 2021 and for the hours of sunshine on the Zugspitze.
 * @module tests/services/climate/shared-definitions.test
 */

import { describe, expect, it } from 'vitest';
import {
  findSolarTimeStations,
  getSharedDayDefinitions,
} from '@/services/climate/shared-definitions.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { measurementAnswer } from '../../helpers/measurement-server.js';
import { CLIMATE, type DefinitionRow } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

const REPORTS =
  'Niederschlagsdaten aus Niederschlagsroutine nach 01.04.2001 Terminwert und Tagessummen generiert aus SYNOP-Meldung des 06 UTC Termins';
const GAUGES =
  'Niederschlagsdaten aus Niederschlagsroutine des DWD mit Nst(k)  und ANKONDA-Stationen (1 Termin 06 UTC und Tagessummen)';
const OLD_ROUTINE =
  'Niederschlagsdaten aus Niederschlagsroutine des DWD oder Vorgängerdienste bis Einrichtung Nst(A) oder Nst(k) (1 Termin ca 7 MOZ und Tagessummen)';
const FROM_SIX = '06:00 - 06 FT. UTC (05:51-05:50 FT.UTC)';
const LEGAL_TIME = 'NBL:07:00-07:00 FT. GZ (bis 1990)  sonst 07:30 - 07:30 FT. GZ';
const FAULTY =
  'Im Zeitraum 1.3.2021 - 30.9.2021 fehlerbehaftete einzelne Messwerte durch Geraeteproblem. Daten sind nur eingeschraenkt verwendbar.';

const FROM_SIX_IN_ENGLISH = '06:00 UTC to 06:00 UTC on the day after (exactly 05:51 to 05:50)';

const serve = (...definitions: readonly DefinitionRow[]): void =>
  dwd.answer(CLIMATE, measurementAnswer({}, { definitions }));

const read = (first: string, last: string, ...ids: readonly string[]) =>
  getSharedDayDefinitions('precipitation', ids, { first, last }, startCall().deadline);

describe('the definitions of a day at several stations', () => {
  it('are given once each, with the stations they hold for in the order asked for', async () => {
    serve(
      ['6327', 'P1D_RR', '2009-09-01', '2026-12-22', REPORTS, FROM_SIX],
      ['105', 'P1D_RR', '2005-01-01', '2026-12-18', GAUGES, '05:51 - 05:50 FT. UTC'],
      ['3490', 'P1D_RR', '2004-09-01', '2026-12-22', REPORTS, FROM_SIX],
      ['3660', 'P1D_RR', '1995-03-06', '2026-12-22', REPORTS, FROM_SIX],
    );
    const ids = ['cdc:105', 'cdc:3660', 'cdc:3490', 'cdc:6327'];
    const period = { from: '2021-07-12', to: '2021-07-17' };
    // They began in different years, but hold on the same days of the period.
    expect(await read('2021-07-12', '2021-07-17', ...ids)).toEqual([
      {
        ...period,
        covers: FROM_SIX_IN_ENGLISH,
        station_ids: ['cdc:3660', 'cdc:3490', 'cdc:6327'],
        text: `${REPORTS}\n${FROM_SIX}`,
      },
      {
        ...period,
        covers: '05:51 UTC to 05:50 UTC on the day after',
        station_ids: ['cdc:105'],
        text: `${GAUGES}\n05:51 - 05:50 FT. UTC`,
      },
    ]);
  });

  it('keep a remark apart that concerns some of them', async () => {
    serve(
      ['105', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX],
      ['1357', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX, FAULTY],
      ['3490', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX],
      ['5014', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX, FAULTY],
      ['6327', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX],
    );
    const ids = ['cdc:1357', 'cdc:105', 'cdc:3490', 'cdc:5014', 'cdc:6327'];
    const found = await read('2021-07-12', '2021-07-17', ...ids);
    expect(found.map(({ station_ids, text }) => [station_ids, text])).toEqual([
      [['cdc:105', 'cdc:3490', 'cdc:6327'], `${REPORTS}\n${FROM_SIX}`],
      [['cdc:1357', 'cdc:5014'], `${REPORTS}\n${FROM_SIX}\nConsiderations: ${FAULTY}`],
    ]);
  });

  it('are cut to the period where one follows another, oldest first', async () => {
    serve(
      ['105', 'P1D_RR', '2001-04-01', '2004-12-31', REPORTS, FROM_SIX],
      ['161', 'P1D_RR', '2001-04-01', '2004-12-31', REPORTS, FROM_SIX],
      ['3490', 'P1D_RR', '1931-01-01', '2004-08-31', OLD_ROUTINE, LEGAL_TIME],
      ['105', 'P1D_RR', '1941-01-01', '2001-03-31', OLD_ROUTINE, LEGAL_TIME],
      ['161', 'P1D_RR', '1897-05-08', '2001-03-31', OLD_ROUTINE, LEGAL_TIME],
    );
    const found = await read('2001-03-30', '2001-04-02', 'cdc:105', 'cdc:161', 'cdc:3490');
    const legalTime =
      '07:30 to 07:30 on the day after, legal time; in East Germany until 1990 07:00 to 07:00 on the day after';
    expect(
      found.map(({ covers, from, station_ids, to }) => [from, to, station_ids, covers]),
    ).toEqual([
      ['2001-03-30', '2001-03-31', ['cdc:105', 'cdc:161'], legalTime],
      ['2001-03-30', '2001-04-02', ['cdc:3490'], legalTime],
      ['2001-04-01', '2001-04-02', ['cdc:105', 'cdc:161'], FROM_SIX_IN_ENGLISH],
    ]);
  });

  it.each([
    ['its last day is the first of the period', '2004-12-31', '2005-01-02', 1],
    ['it ended the day before', '2005-01-01', '2005-01-02', 0],
    ['its first day is the last of the period', '2001-03-30', '2001-04-01', 1],
    ['it began the day after', '2001-03-30', '2001-03-31', 0],
  ])('hold when %s: from %s to %s', async (_, first, last, count) => {
    serve(['105', 'P1D_RR', '2001-04-01', '2004-12-31', REPORTS, FROM_SIX]);
    expect(await read(first, last, 'cdc:105')).toHaveLength(count);
  });

  it('are those of the element and the stations asked for', async () => {
    serve(
      ['105', 'P1D_SH', '2005-01-01', '2026-12-22', 'Schneehöhe', '06:00 UTC'],
      ['161', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX],
    );
    expect(await read('2021-07-12', '2021-07-17', 'cdc:105')).toEqual([]);
  });

  it('have no English where the form is not known', async () => {
    serve(['105', 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, 'Tagessumme']);
    const [only] = await read('2021-07-12', '2021-07-17', 'cdc:105');
    expect(only).not.toHaveProperty('covers');
    expect(only?.text).toBe(`${REPORTS}\nTagessumme`);
  });

  it('are asked for in one request, however many stations there are', async () => {
    const ids = Array.from({ length: 100 }, (_, index) => `cdc:${10_000 + index}`);
    const toRow = (id: string): DefinitionRow => {
      const code = id.slice(4);
      return [code, 'P1D_RR', '2005-01-01', '2026-12-22', REPORTS, FROM_SIX];
    };
    serve(...ids.map(toRow));
    const found = await read('2021-07-12', '2021-07-17', ...ids);
    expect(found.map(({ station_ids }) => station_ids)).toEqual([ids]);
    expect(dwd.sent).toHaveLength(1);
  });

  it('fail when DWD does', async () => {
    dwd.answer(CLIMATE, htmlPage(504));
    await expect(read('2021-07-12', '2021-07-17', 'cdc:105')).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('hours of sunshine in true solar time', () => {
  const ANALOGUE =
    'Daten der Sonnenscheindauer (Stundensummen) aus analogen Registrierungen (Campbell-Stokes)';
  const SYNOP =
    'Daten der Sonnenscheindauer (Stundensummen) generiert aus stündlichen SYNOP-Meldungen (nach 01.04.2001)';
  const SOLAR = 'Stundenwerte in WOZ';
  const UTC = 'Stundenwerte in UTC';
  const ROWS: readonly DefinitionRow[] = [
    ['5792', 'PT1H_SD', '2002-08-01', '2002-08-31', ANALOGUE, SOLAR],
    ['5792', 'PT1H_SD', '2002-04-01', '2002-07-31', SYNOP, UTC],
    ['5792', 'PT1H_SD', '2002-09-01', '2002-10-31', SYNOP, UTC],
    ['1443', 'PT1H_SD', '2001-08-01', '2002-06-30', ANALOGUE, SOLAR],
    ['1443', 'PT1H_SD', '2002-07-01', '2026-12-23', SYNOP, UTC],
    ['1346', 'PT1H_SD', '2001-04-01', '2026-12-23', SYNOP, UTC],
  ];
  const IDS = ['cdc:1346', 'cdc:1443', 'cdc:5792'];

  it.each([
    ['none of the stations', '2002-07-01', '2002-07-07', null],
    ['one, to the end of the period', '2002-07-29', '2002-08-02', ['2002-08-02', 'cdc:5792']],
    ['one, to a day in it', '2002-08-30', '2002-09-02', ['2002-08-31', 'cdc:5792']],
    ['another, on the first day alone', '2002-06-30', '2002-07-06', ['2002-06-30', 'cdc:1443']],
    [
      'two, to the later of their days',
      '2002-06-25',
      '2002-08-10',
      ['2002-08-10', 'cdc:1443', 'cdc:5792'],
    ],
  ])('are those of %s', async (_, first, last, expected) => {
    serve(...ROWS);
    const found = await findSolarTimeStations(IDS, { first, last }, startCall().deadline);
    expect(found && [found.last, ...found.stationIds.toSorted()]).toEqual(expected);
  });

  it('count a station once that has several such stretches', async () => {
    serve(
      ['1443', 'PT1H_SD', '1998-01-01', '1998-02-28', ANALOGUE, SOLAR],
      ['1443', 'PT1H_SD', '1998-03-01', '1998-03-31', 'ESAU-Daten', SOLAR],
    );
    const period = { first: '1998-02-26', last: '1998-03-04' };
    const found = await findSolarTimeStations(IDS, period, startCall().deadline);
    expect(found).toEqual({ last: '1998-03-04', stationIds: ['cdc:1443'] });
  });
});
