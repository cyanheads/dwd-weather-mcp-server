/**
 * @fileoverview How a failed refresh reaches the caller on both surfaces.
 * @module tests/tools/refresh-notices.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compareStations } from '@/mcp-server/tools/definitions/compare-stations.tool.js';
import { findStations } from '@/mcp-server/tools/definitions/find-stations.tool.js';
import { getHealthForecast } from '@/mcp-server/tools/definitions/get-health-forecast.tool.js';
import { getObservations } from '@/mcp-server/tools/definitions/get-observations.tool.js';
import { getStationClimate } from '@/mcp-server/tools/definitions/get-station-climate.tool.js';
import { getWeather } from '@/mcp-server/tools/definitions/get-weather.tool.js';
import { rankStations } from '@/mcp-server/tools/definitions/rank-stations.tool.js';
import { nowArchive, nowFile, zipAnswer } from '../helpers/climate-files.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../helpers/fake-dwd.js';
import { cellsAnswer, MAPS } from '../helpers/fake-map.js';
import { forecastAddress, forecastAnswer, hourly } from '../helpers/forecast-file.js';
import {
  bioweatherFile,
  fileAnswer,
  HEALTH_FILES,
  healthMapAnswer,
  pollenFile,
  stressFile,
  uvFile,
} from '../helpers/health-server.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import { measurementAnswer } from '../helpers/measurement-server.js';
import { NORMALS, normalsAnswer, normalsFile } from '../helpers/normals-files.js';
import { readMarkdown } from '../helpers/read-markdown.js';
import { reportAddress, reportAnswer } from '../helpers/report-file.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import {
  CATALOGUE,
  CLIMATE,
  catalogueAnswer,
  climateAnswer,
  listAsked,
  PAIRS,
  REPORT_FOLDER,
  reportsAnswer,
  SERIES,
  times,
} from '../helpers/station-server.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';
import { WARNINGS, warningsAnswer } from '../helpers/warning-file.js';

useFakeClock();
const dwd = useFakeDwd();

await keepPlaceIndex();

const resultSchema = z.looseObject({ notice: z.string().optional() });
const withNotice = resultSchema.required();

// Parse the Markdown quotes in one process, leaving the pagination lines to the paging tests.
const quotes: { line: string; notice: string }[] = [];
afterEach(() => {
  const batch = quotes.splice(0);
  expect(readMarkdown(batch.map(({ line }) => line))).toEqual(
    batch.map(({ notice }) => [{ kind: 'quote', text: notice }]),
  );
});

function checkNotices(result: Awaited<ReturnType<typeof runToolContract>>, ...sources: string[]) {
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  const { notice } = withNotice.parse(result.structuredContent);
  const trailer = result.content.at(-1);
  const line = trailer?.type === 'text' && trailer.text.split('\n').find((s) => s.startsWith('>'));
  if (!line) throw new Error('The response has no notice in its text.');
  quotes.push({ line, notice });
  for (const source of sources) expect(notice.split(source)).toHaveLength(2);
  expect(notice.split('copy read at 2026-12-24T09:00:00Z')).toHaveLength(sources.length + 1);
}

it('keeps product validity separate from when the last successful read began', async () => {
  dwd.answer(MAPS, ...times(4, healthMapAnswer({})));
  dwd.answer(STATION_LIST, stationListAnswer());
  dwd.answer(HEALTH_FILES.pollen, fileAnswer(pollenFile()), htmlPage(500));
  dwd.answer(HEALTH_FILES.thermal_stress, fileAnswer(stressFile()), htmlPage(500));
  dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile()), htmlPage(500));
  dwd.answer(HEALTH_FILES.bioweather, fileAnswer(bioweatherFile()), htmlPage(500));
  const products = ['pollen', 'uv', 'thermal_stress', 'bioweather'];
  const ask = () =>
    runToolContract(getHealthForecast, {
      place: 'Freiburg im Breisgau',
      products,
    });
  const initial = await ask();
  expect(initial.isError).not.toBe(true);
  expect(initial.structuredContent).toMatchObject({
    pollen: expect.any(Object),
    thermal_stress: expect.any(Object),
    uv: expect.any(Object),
    bioweather: expect.any(Object),
  });
  const original = resultSchema.parse(initial.structuredContent);
  expect(original.notice).not.toContain('refresh');
  const reads = dwd.sent.length;
  await ask();
  expect(dwd.sent).toHaveLength(reads);
  await pass(31 * 60_000);
  const failed = await ask();
  expect(failed.isError).not.toBe(true);
  expect(dwd.sent).toHaveLength(reads + 4);
  const returned = resultSchema.parse(failed.structuredContent);
  for (const product of products) {
    expect(returned[product]).toEqual(original[product]);
  }
  checkNotices(
    failed,
    'UV index forecast',
    'Pollen forecast',
    'Heat stress forecast',
    'Bioweather forecast',
  );
});

it('reports only the chosen forecast and current report while they remain usable', async () => {
  dwd.answer(CATALOGUE, catalogueAnswer());
  dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
  dwd.answer(REPORT_FOLDER, reportsAnswer(['10803-BEOB.csv']));
  dwd.answer(CLIMATE, ...times(4, climateAnswer()));
  dwd.answer(MAPS, cellsAnswer({}));
  dwd.answer(
    WARNINGS,
    warningsAnswer('2026-12-24T08:55:00Z', []),
    warningsAnswer('2026-12-24T09:30:00Z', []),
  );
  const steps = hourly('2026-12-24T04', '2026-12-25T10', () => ({ TTT: 280.15 }));
  dwd.answer(
    forecastAddress('10803'),
    forecastAnswer({ steps }),
    htmlPage(500),
    forecastAnswer({ steps }),
  );
  dwd.answer(
    reportAddress('10803'),
    reportAnswer('10803', { at: '2026-12-24T08:20', temperature: '7,4', weather: '8' }),
    htmlPage(500),
    htmlPage(500),
  );
  const ask = () => runToolContract(getWeather, { place: 'Freiburg im Breisgau' });
  expect((await ask()).isError).not.toBe(true);
  await pass(31 * 60_000);
  checkNotices(await ask(), 'Point forecasts (MOSMIX)', 'Current weather reports');
  await pass(50 * 60_000);
  dwd.answer(WARNINGS, warningsAnswer('2026-12-24T10:20:00Z', []));
  const later = await ask();
  expect(later.structuredContent).toMatchObject({ current: null });
  expect(later.structuredContent).not.toMatchObject({ notice: expect.stringContaining('refresh') });
});

it('reports only failed sources used by each climate tool, including an empty page', async () => {
  const date = '2026-12-23';
  const station = { station_id: 'cdc:1443' };
  const day = { start: date, end: date };
  const answer = measurementAnswer(
    {
      P1D_T2M: [{ code: '1443', stamp: date, value: 6 }],
      PT10M_T2M: [],
    },
    { series: [...SERIES, ['1443', 'PT10M_T2M', '2001-11-01T00:00:00', '2026-12-24T05:50:00']] },
  );
  let down = false;
  let failRanking = false;
  dwd.answer(
    CLIMATE,
    ...times(60, (request) => {
      const url = new URL(request.url);
      return failRanking || (down && listAsked(url) === 'series') ? htmlPage(500) : answer(request);
    }),
  );
  dwd.answer(normalsFile('Temperatur', '1991-2020'), normalsAnswer(NORMALS.Temperatur));
  dwd.answer(CATALOGUE, catalogueAnswer());
  dwd.answer(REPORT_FOLDER, reportsAnswer());
  dwd.answer(STATION_LIST, ...times(2, () => stationListAnswer(PAIRS)));
  const file = nowArchive({
    group: 'TU',
    station: '1443',
    rows: [['202612240810', 1001.4, 7.5, 4.5, 92, 4.1]],
  });
  dwd.answer(nowFile('TU', '1443'), zipAnswer(file), ...times(4, () => htmlPage(500)));
  const observations = () =>
    runToolContract(getObservations, {
      ...station,
      interval: '10min',
      elements: ['temperature'],
      start: '2026-12-24T08:00Z',
      end: '2026-12-24T08:10Z',
    });
  const rank = () => runToolContract(rankStations, { element: 'temperature', date, offset: 2 });
  const find = () =>
    runToolContract(findStations, { query: 'Freiburg', element: 'temperature', limit: 1 });
  for (const ask of [observations, find, rank]) {
    const first = await ask();
    expect(first.isError, JSON.stringify(first.content)).not.toBe(true);
    expect(first.structuredContent).not.toMatchObject({
      notice: expect.stringContaining('refresh'),
    });
  }
  down = true;
  await pass(11 * 60_000);
  checkNotices(await observations(), '10-minute measurements of today');
  vi.setSystemTime(new Date('2026-12-24T10:16:00Z'));
  const inventory = 'What each climate station measured, and when';
  checkNotices(await find(), inventory);
  checkNotices(
    await runToolContract(compareStations, {
      ...day,
      station_ids: ['cdc:1443'],
      element: 'temperature',
    }),
    inventory,
  );
  checkNotices(
    await runToolContract(getStationClimate, { ...station, element: 'temperature', period: 'day' }),
    inventory,
  );
  checkNotices(
    await runToolContract(getObservations, { ...station, ...day, elements: ['temperature'] }),
    inventory,
  );
  failRanking = true;
  const beyond = await rank();
  expect(beyond.structuredContent).toMatchObject({ ranking: [] });
  checkNotices(beyond, 'Station measurements', inventory);
});

describe('hanging refreshes', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(async () => {
    const { abortSharedLoads } = await import('@/services/dwd/shared-load.js');
    await abortSharedLoads();
    await pass(0);
  });

  it('reports hanging refreshes on dwd_get_health_forecast on the first timed-out call', async () => {
    const { getHealthForecast: freshHealth } = await import(
      '@/mcp-server/tools/definitions/get-health-forecast.tool.js'
    );
    dwd.answer(MAPS, ...times(4, healthMapAnswer({})));
    dwd.answer(STATION_LIST, stationListAnswer());
    dwd.answer(HEALTH_FILES.pollen, fileAnswer(pollenFile()), never, never);
    dwd.answer(HEALTH_FILES.thermal_stress, fileAnswer(stressFile()), never, never);
    dwd.answer(HEALTH_FILES.uv, fileAnswer(uvFile()), never, never);
    dwd.answer(HEALTH_FILES.bioweather, fileAnswer(bioweatherFile()), never, never);
    const input = {
      place: 'Freiburg im Breisgau',
      products: ['pollen', 'uv', 'thermal_stress', 'bioweather'],
    };
    const initial = await runToolContract(freshHealth, input);
    expect(initial.isError).not.toBe(true);

    await pass(31 * 60_000);
    const hanging = track(runToolContract(freshHealth, input));
    await pass(20_000);
    expect(hanging.status).toBe('resolved');
    if (!hanging.value) throw new Error('Expected hanging health call to resolve with stale data.');
    checkNotices(
      hanging.value,
      'UV index forecast',
      'Pollen forecast',
      'Heat stress forecast',
      'Bioweather forecast',
    );
  });

  it('reports hanging refreshes on dwd_get_weather on every timed-out call before the shared load fails', async () => {
    const { getWeather: freshWeather } = await import(
      '@/mcp-server/tools/definitions/get-weather.tool.js'
    );
    dwd.answer(CATALOGUE, catalogueAnswer());
    dwd.answer(STATION_LIST, stationListAnswer(PAIRS));
    dwd.answer(REPORT_FOLDER, reportsAnswer(['10803-BEOB.csv']));
    dwd.answer(CLIMATE, ...times(4, climateAnswer()));
    dwd.answer(MAPS, cellsAnswer({}));
    dwd.answer(
      WARNINGS,
      warningsAnswer('2026-12-24T08:55:00Z', []),
      warningsAnswer('2026-12-24T09:30:00Z', []),
      warningsAnswer('2026-12-24T09:30:00Z', []),
    );
    const steps = hourly('2026-12-24T04', '2026-12-25T10', () => ({ TTT: 280.15 }));
    dwd.answer(forecastAddress('10803'), forecastAnswer({ steps }), never, never);
    dwd.answer(
      reportAddress('10803'),
      reportAnswer('10803', { at: '2026-12-24T08:20', temperature: '7,4', weather: '8' }),
      never,
      never,
    );

    const ask = () => runToolContract(freshWeather, { place: 'Freiburg im Breisgau' });
    expect((await ask()).isError).not.toBe(true);

    await pass(31 * 60_000);
    const first = track(ask());
    await pass(15_000);
    expect(first.status).toBe('resolved');
    if (!first.value) throw new Error('Expected first hanging weather call to resolve.');
    checkNotices(first.value, 'Point forecasts (MOSMIX)', 'Current weather reports');

    const second = track(ask());
    await pass(15_000);
    expect(second.status).toBe('resolved');
    if (!second.value) throw new Error('Expected second hanging weather call to resolve.');
    checkNotices(second.value, 'Point forecasts (MOSMIX)', 'Current weather reports');
  });
});
