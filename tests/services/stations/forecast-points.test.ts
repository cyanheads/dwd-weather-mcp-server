/**
 * @fileoverview The forecast catalogue, whose coordinates are degrees and minutes that look like decimals, the folder of
 * current reports, and the synoptic list that corrects and pairs the points. The rows are those DWD served on 24
 * December 2026.
 * @module tests/services/stations/forecast-points.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForecastPoint } from '@/services/stations/forecast-points.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { STATION_LIST, stationListAnswer } from '../../helpers/station-list.js';
import {
  CATALOGUE,
  CATALOGUE_ROWS,
  catalogueAnswer,
  PAIRS,
  REPORT_FOLDER,
  reportsAnswer,
} from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let lists: typeof import('@/services/stations/forecast-points.js');
let synoptic: typeof import('@/services/stations/synoptic-stations.js');
beforeEach(async () => {
  vi.resetModules();
  lists = await import('@/services/stations/forecast-points.js');
  synoptic = await import('@/services/stations/synoptic-stations.js');
});

const HOUR_MS = 60 * 60 * 1000;

/** The catalogue alone, as when the synoptic list cannot be read. */
async function readCatalogue(rows: readonly string[] = CATALOGUE_ROWS) {
  dwd.answer(CATALOGUE, catalogueAnswer(rows));
  dwd.answer(STATION_LIST, htmlPage(504));
  const points = await lists.getForecastPoints(startCall().deadline);
  return new Map(points.map((point) => [point.id, point]));
}

/** To the metre, so that a rounding in the last binary digit does not count. */
const positionOf = (point: ForecastPoint | undefined) =>
  point && [Number(point.point.latitude.toFixed(5)), Number(point.point.longitude.toFixed(5))];

describe('a position in the catalogue', () => {
  it.each([
    ['mosmix:10803', '48.01, 7.50', 48.01667, 7.83333],
    ['mosmix:10961', '47.25, 10.59', 47.41667, 10.98333],
    ['mosmix:K2360', '47.55, 7.55', 47.91667, 7.91667],
    ['mosmix:01001', '70.56, -8.40', 70.93333, -8.66667],
    ['mosmix:82244', '-2.25, -54.48', -2.41667, -54.8],
    ['mosmix:03779', '51.31, -0.06', 51.51667, -0.1],
    ['mosmix:37531', '41.60, 44.07', 42, 44.11667],
  ])('of %s, %s, is degrees and minutes', async (id, _, latitude, longitude) => {
    expect(positionOf((await readCatalogue()).get(id))).toEqual([latitude, longitude]);
  });
});

describe('the catalogue', () => {
  it('gives each point its id, name and height', async () => {
    const points = await readCatalogue();
    expect(points.size).toBe(CATALOGUE_ROWS.length);
    const inShort = (id: string) => {
      const { elevationM, name } = points.get(id) ?? {};
      return [name, elevationM];
    };
    expect(inShort('mosmix:Q811')).toEqual(['BUCHENBACH', 445]);
    expect(inShort('mosmix:10007')).toEqual(['UFS DEUTSCHE BUCHT', 0]);
    expect(inShort('mosmix:82244')).toEqual(['SANTARÉM', 72]);
    expect(inShort('mosmix:03779')).toEqual(['LONDON WEATHER CENT.', 43]);
  });

  it('reads a height below the sea', async () => {
    const dead = '40266 ---- SEDOM                 31.02   35.23  -388';
    expect((await readCatalogue([dead])).get('mosmix:40266')?.elevationM).toBe(-388);
  });

  it.each([
    [
      'another header',
      catalogueAnswer(CATALOGUE_ROWS, ['ID    ICAO NAME                 LON    LAT     ELEV', '']),
      'the columns of the catalogue differ.',
    ],
    [
      'minutes above 60',
      catalogueAnswer(['10803 ---- FREIBURG              48.61    7.50   236']),
      'the position of mosmix:10803 cannot be read.',
    ],
    [
      'no height',
      catalogueAnswer(['10803 ---- FREIBURG              48.01    7.50      ']),
      'the elevation of mosmix:10803 cannot be read.',
    ],
  ])('fails as a changed layout with %s', async (_, answer, sentence) => {
    dwd.answer(CATALOGUE, answer);
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    await expect(lists.getForecastPoints(startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining(sentence),
    });
  });

  it('fails as a changed layout when the end is missing', async () => {
    const whole = await catalogueAnswer().text();
    dwd.answer(CATALOGUE, new Response(whole.slice(0, -10)));
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    await expect(lists.getForecastPoints(startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining('the catalogue is cut off.'),
    });
  });
});

describe('the synoptic list', () => {
  const readPoints = async (pairs: readonly string[] = PAIRS) => {
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer(pairs));
    const points = await lists.getForecastPoints(startCall().deadline);
    return new Map(points.map((point) => [point.id, point]));
  };

  it('gives a point its full name and decimal position, but not its height', async () => {
    const points = await readPoints();
    expect(points.get('mosmix:10961')).toEqual({
      elevationM: 2960,
      id: 'mosmix:10961',
      name: 'Zugspitze',
      point: { latitude: 47.421037, longitude: 10.984761 },
    });
    expect(points.get('mosmix:E897')?.name).toBe('Harzburg, Bad');
    expect(points.get('mosmix:10510')?.name).toBe('NUERBURG');
  });

  it('changes nothing for a point that stands at another site', async () => {
    // The catalogue has Freiburg at 48.01667. 2.4 km north of it is the same site, 2.6 km is not.
    const freiburg = (latitude: number) =>
      `1443;0-20000-0-10803;10803;Freiburg;AMDA II;15,16,320;01.01.1868;${latitude};7.83333;236.46;237.45;;237.45;0.99;2;0.05;2;;1;2.5;2;12;;6;0;1.55`;
    const same = await readPoints([freiburg(48.01667 + 2.4 / 111.195)]);
    expect(same.get('mosmix:10803')?.name).toBe('Freiburg');
    vi.resetModules();
    lists = await import('@/services/stations/forecast-points.js');
    const other = await readPoints([freiburg(48.01667 + 2.6 / 111.195)]);
    expect(other.get('mosmix:10803')?.name).toBe('FREIBURG');
    expect(positionOf(other.get('mosmix:10803'))).toEqual([48.01667, 7.83333]);
  });

  it('has a station with two sets of instruments once, with its climate station', async () => {
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    const stations = await synoptic.getSynopticStations(startCall().deadline);
    expect(stations.filter(({ name }) => name === 'Zugspitze')).toEqual([
      {
        climateId: 'cdc:5792',
        elevationM: 2956,
        forecastId: 'mosmix:10961',
        name: 'Zugspitze',
        point: { latitude: 47.421037, longitude: 10.984761 },
      },
    ]);
    expect(stations).toHaveLength(PAIRS.length - 1);
  });

  it('may give no climate station', async () => {
    const [vessel = ''] = PAIRS;
    dwd.answer(STATION_LIST, stationListAnswer([vessel.replace(/^954;/, ';')]));
    const [station] = await synoptic.getSynopticStations(startCall().deadline);
    expect(station).toMatchObject({ forecastId: 'mosmix:10007', name: 'UFS Deutsche Bucht' });
    expect(station).not.toHaveProperty('climateId');
  });
});

describe('the folder of current reports', () => {
  it('names the points that send some, those with four characters too', async () => {
    dwd.answer(
      REPORT_FOLDER,
      reportsAnswer(['10803-BEOB.csv', 'E897_-BEOB.csv', '01008-BEOB.csv', 'readme.txt', 'old/']),
    );
    const ids = await lists.getReportPointIds(startCall().deadline);
    expect([...ids]).toEqual(['mosmix:10803', 'mosmix:E897', 'mosmix:01008']);
  });

  it('fails as a changed layout when it has no such file', async () => {
    dwd.answer(REPORT_FOLDER, reportsAnswer(['10803.csv']));
    await expect(lists.getReportPointIds(startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: expect.stringContaining('the folder of current reports lists none.'),
    });
  });

  it('has the file of a point under its code, filled up to five characters', () => {
    expect(lists.reportFilePath('mosmix:10803')).toBe(
      '/weather/weather_reports/poi/10803-BEOB.csv',
    );
    expect(lists.reportFilePath('mosmix:E897')).toBe('/weather/weather_reports/poi/E897_-BEOB.csv');
  });
});

describe('a list that is a day old', () => {
  it('is served at once while the new one loads', async () => {
    dwd.answer(REPORT_FOLDER, reportsAnswer(['10803-BEOB.csv']), reportsAnswer(['E897_-BEOB.csv']));
    const read = async () => [...(await lists.getReportPointIds(startCall().deadline))];
    expect(await read()).toEqual(['mosmix:10803']);
    await pass(24 * HOUR_MS - 1);
    await read();
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(await read()).toEqual(['mosmix:10803']);
    await vi.waitFor(async () => expect(await read()).toEqual(['mosmix:E897']));
    expect(dwd.sent).toHaveLength(2);
  });
});

describe('a cancelled call', () => {
  it('is no missing list: it fails, though the catalogue was read before', async () => {
    await readCatalogue();
    const { cancel, deadline } = startCall();
    dwd.answer(STATION_LIST, never);
    const call = track(lists.getForecastPoints(deadline));
    await vi.waitFor(() => expect(dwd.sent).toHaveLength(3));
    cancel();
    await vi.waitFor(() => expect(call.status).not.toBe('pending'));
    expect(call.error).toMatchObject({ message: 'The call was cancelled.' });
    expect(dwd.sent[2]?.request.signal.aborted).toBe(true);
  });
});
