/**
 * @fileoverview The list of climate stations: which of a station's sites is the present one, all of them in order, and
 * the texts about their surroundings. The rows are some of those DWD served on 24 December 2026, in its order.
 * @module tests/services/stations/station-index.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { csvAnswer } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  CLIMATE,
  climateAnswer,
  SITES,
  type SiteRow,
  times,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let index: typeof import('@/services/stations/station-index.js');
beforeEach(async () => {
  vi.resetModules();
  index = await import('@/services/stations/station-index.js');
});

const readStations = async (sites?: readonly SiteRow[]) => {
  dwd.answer(CLIMATE, climateAnswer(sites && { sites }));
  return await index.getClimateStations(startCall().deadline);
};

/** The Brocken's sites as DWD has them: two temporary ones lie inside the period of the present one. */
const BROCKEN: readonly SiteRow[] = [
  ['722', 'Brocken', '1940-09-01', '2026-12-31', '10.6183', '51.7986', '1134.68'],
  ['722', 'Brocken', '1997-06-04', '1997-10-15', '10.6176', '51.7989', '1135.8'],
  ['722', 'Brocken', '1836-01-01', '1895-09-30', '10.6156', '51.7993', '1140'],
  ['722', 'Brocken', '1895-10-01', '1913-10-10', '10.6156', '51.7994', '1140'],
  ['722', 'Brocken', '1913-10-11', '1940-08-31', '10.6155', '51.7996', '1140'],
  ['722', 'Brocken', '1945-04-20', '1948-10-19', '10.6151', '51.8004', '1140'],
];

describe('the list of climate stations', () => {
  it('has each station once, by id', async () => {
    const stations = await readStations();
    expect([...stations.keys()].sort()).toEqual([
      'cdc:10510',
      'cdc:10803',
      'cdc:1346',
      'cdc:1443',
      'cdc:1447',
      'cdc:1550',
      'cdc:2039',
      'cdc:2115',
      'cdc:3426',
      'cdc:4104',
      'cdc:5792',
      'cdc:6288',
      'cdc:757',
      'cdc:954',
    ]);
  });

  it('keeps a name as DWD writes it, with position and height', async () => {
    const stations = await readStations();
    expect(stations.get('cdc:3426')).toEqual({
      elevationM: 127,
      id: 'cdc:3426',
      name: 'Muskau, Bad',
      point: { latitude: 51.566, longitude: 14.7008 },
      sites: [
        {
          elevationM: 127,
          from: '2003-12-01',
          point: { latitude: 51.566, longitude: 14.7008 },
          to: '2026-12-31',
        },
      ],
    });
  });

  it('puts a station where its site that ends last is, whatever the order of the rows', async () => {
    for (const sites of [SITES, SITES.toReversed()]) {
      vi.resetModules();
      index = await import('@/services/stations/station-index.js');
      const stations = await readStations(sites);
      expect(stations.get('cdc:1443')).toMatchObject({
        elevationM: 236.46,
        point: { latitude: 48.0232, longitude: 7.8343 },
      });
      expect(stations.get('cdc:1443')?.sites.map(({ from }) => from)).toEqual([
        '1868-01-01',
        '1939-10-11',
        '1946-10-08',
        '1949-05-01',
        '1958-08-18',
        '1967-11-17',
        '1988-11-23',
        '2006-11-23',
      ]);
    }
  });

  it('does not take a later temporary site for the present one', async () => {
    const brocken = (await readStations(BROCKEN)).get('cdc:722');
    expect(brocken).toMatchObject({
      elevationM: 1134.68,
      point: { latitude: 51.7986, longitude: 10.6183 },
    });
    expect(brocken?.sites.map(({ from }) => from.slice(0, 4))).toEqual([
      '1836',
      '1895',
      '1913',
      '1940',
      '1945',
      '1997',
    ]);
  });

  it('has all 18 sites of Regensburg', async () => {
    const { sites = [] } = (await readStations()).get('cdc:4104') ?? {};
    expect(sites).toHaveLength(18);
    expect([sites[0]?.from, sites[17]?.to]).toEqual(['1771-05-03', '2026-12-31']);
  });

  it('asks for German rows of stations only', async () => {
    await readStations();
    const { searchParams } = dwd.sent[0]?.url ?? new URL('about:blank');
    expect(searchParams.get('CQL_FILTER')).toBe(
      "(LANGUAGE='de') AND (OBSERVING_FACILITY_TYPE='STATION')",
    );
    expect(searchParams.get('typeNames')).toBe('CDC:WMDR_REPORT_FACILITY_LOCATION_I18N');
  });

  it('is kept until DWD has new data at 10:15 UTC', async () => {
    dwd.answer(CLIMATE, ...times(2, climateAnswer()));
    const read = () => index.getClimateStations(startCall().deadline);
    const first = await read();
    await pass(75 * 60 * 1000 - 1);
    expect(await read()).toBe(first);
    await pass(1);
    expect(await read()).not.toBe(first);
    expect(dwd.sent).toHaveLength(2);
  });
});

describe('a row that cannot be read', () => {
  const HEADER =
    'FID,LANGUAGE,OBSERVING_FACILITY_TYPE,OBSERVING_FACILITY_CODE,OBSERVING_FACILITY_NAME,VALID_PERIOD_BEGIN,VALID_PERIOD_END,LONGITUDE,LATITUDE,ALTITUDE';
  const failWith = async (...lines: string[]) => {
    dwd.answer(CLIMATE, csvAnswer(...lines));
    return await index.getClimateStations(startCall().deadline).catch((error: unknown) => error);
  };

  it.each([
    ['no height', '7.8343,48.0232,', 'elevation'],
    ['a height with a comma', '7.8343,48.0232,"236,46"', 'elevation'],
    ['no longitude', ',48.0232,236.46', 'position'],
    ['a latitude off the globe', '7.8343,480.232,236.46', 'position'],
    ['no first day', '7.8343,48.0232,236.46', 'first day of a site', ',2026-12-31'],
    [
      'a last day that does not exist',
      '7.8343,48.0232,236.46',
      'last day of a site',
      '2006-11-23,2026-02-30',
    ],
    [
      'a date in German form',
      '7.8343,48.0232,236.46',
      'last day of a site',
      '2006-11-23,31.12.2026',
    ],
  ])(
    'fails as a changed layout and names the station: %s',
    async (_, values, what, dates = '2006-11-23,2026-12-31') => {
      const row = `x,de,STATION,1443,Freiburg,${dates},${values}`;
      expect(await failWith(HEADER, row)).toMatchObject({
        data: { reason: 'upstream_changed', station: 'cdc:1443' },
        message: expect.stringContaining(`the ${what} of cdc:1443 cannot be read.`),
      });
    },
  );

  it('fails as a changed layout when a column is gone', async () => {
    const error = await failWith(HEADER.replace(',ALTITUDE', ''));
    expect(error).toMatchObject({ data: { column: 'ALTITUDE', reason: 'upstream_changed' } });
  });
});

describe('the texts about the surroundings', () => {
  const readTexts = (...ids: string[]) => index.fetchSiteDescriptions(ids, startCall().deadline);

  it('are given by the first day of each site that has one', async () => {
    dwd.answer(CLIMATE, climateAnswer());
    const texts = await readTexts('cdc:1443', 'cdc:757');
    expect(Object.fromEntries(texts.get('cdc:1443') ?? [])).toEqual({
      '1939-10-11': 'Südrand des alten Flugplatzes',
      '1946-10-08': 'Im Südwesten, außerhalb , am Rande des alten Flugplatzgeländes',
      '2006-11-23': 'Auf dem Flugplatzgelände',
    });
    expect(texts.get('cdc:757')?.size).toBe(0);
    expect(dwd.sent[0]?.url.searchParams.get('CQL_FILTER')).toBe(
      "((LANGUAGE='de') AND (OBSERVING_FACILITY_TYPE='STATION')) AND (OBSERVING_FACILITY_CODE IN ('1443','757'))",
    );
  });
});
