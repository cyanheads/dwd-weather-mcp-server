/**
 * @fileoverview `dwd_get_rain_return_periods` through its whole contract, with DWD's servers as
 * the only fake. Covers reference cells, all 4 assessment states, zero-HTTP rejections, border and
 * island cells, notices, caching, failure modes, and independent Markdown round-trip parity.
 * @module tests/tools/get-rain-return-periods.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { getRainReturnPeriods as GetRainReturnPeriodsTool } from '@/mcp-server/tools/definitions/get-rain-return-periods.tool.js';
import * as dwdErrors from '@/services/dwd/dwd-errors.js';
import { KOSTRA_DURATIONS, type KostraDuration } from '@/services/kostra/kostra-grid.js';
import { KOSTRA_ASC_ROOT } from '@/services/kostra/return-periods.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { BACKUP_MAPS, cellsAnswer, MAPS, mapFailure } from '../helpers/fake-map.js';
import { publishedInput, publishedOutput, undescribedFields } from '../helpers/published-schema.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';
import { buildKostraZip, type CellFixture } from '../services/kostra/kostra-fixture.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

let getRainReturnPeriods: typeof GetRainReturnPeriodsTool;
let abortSharedLoads: () => Promise<void>;

beforeEach(async () => {
  vi.resetModules();
  const [{ getPlaceIndex }, shared, toolMod] = await Promise.all([
    import('@/services/places/place-index.js'),
    import('@/services/dwd/shared-load.js'),
    import('@/mcp-server/tools/definitions/get-rain-return-periods.tool.js'),
  ]);
  await getPlaceIndex();
  abortSharedLoads = shared.abortSharedLoads;
  getRainReturnPeriods = toolMod.getRainReturnPeriods;
});

type Input = Parameters<typeof runToolContract<typeof GetRainReturnPeriodsTool>>[1];

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACE_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';
const RAIN_DAY_NOTICE =
  'A DWD rain day is a fixed 06:00–06:00 UTC window, whereas KOSTRA 24-hour (1440 min) return periods cover any 24 hours.';
const centreOf = (name: string) =>
  `Read at the centre of ${name}; send latitude and longitude for an exact spot.`;

/** Reference cells matching live KOSTRA-DWD-2020 captures. */
const D60_CELLS: readonly CellFixture[] = [
  {
    cell: { col: 101, indexRc: '150101', row: 150 }, // Ahrbrück
    hn: [14.7, 18.6, 20.8, 23.6, 26.9, 30.8, 33.4, 37.1, 42.3],
    uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
  },
  {
    cell: { col: 97, indexRc: '152097', row: 152 }, // Blankenheim-Ahrhütte
    hn: [15.0, 19.0, 21.4, 24.3, 27.8, 31.8, 34.5, 38.4, 43.8],
    uc: [14, 15, 16, 17, 18, 19, 20, 21, 22],
  },
  {
    cell: { col: 116, indexRc: '069116', row: 69 }, // Helgoland
    hn: [13.8, 17.5, 19.7, 22.3, 25.4, 29.1, 31.6, 35.1, 39.9],
    uc: [14, 15, 16, 17, 18, 19, 20, 21, 22],
  },
  {
    cell: { col: 124, indexRc: '050124', row: 50 }, // List auf Sylt
    hn: [13.4, 16.8, 18.8, 21.3, 24.3, 27.8, 30.1, 33.4, 38.0],
    uc: [15, 16, 17, 18, 19, 20, 21, 22, 23],
  },
  {
    cell: { col: 107, indexRc: '216107', row: 216 }, // Basel (CH border)
    hn: [18.5, 23.0, 25.6, 28.9, 32.6, 37.1, 40.1, 44.3, 50.2],
    uc: [13, 14, 15, 16, 17, 18, 19, 20, 21],
  },
  {
    cell: { col: 189, indexRc: '210189', row: 210 }, // Salzburg (AT border)
    hn: [20.1, 25.8, 29.1, 33.3, 38.5, 44.5, 48.5, 54.1, 61.5],
    uc: [14, 15, 16, 17, 18, 19, 20, 22, 24],
  },
  {
    cell: { col: 159, indexRc: '219159', row: 219 }, // Zugspitze
    hn: [19.9, 24.4, 27.0, 30.2, 33.8, 38.2, 41.2, 45.3, 51.2],
    uc: [12, 13, 14, 14, 15, 16, 16, 17, 17],
  },
  {
    cell: { col: 171, indexRc: '129171', row: 129 }, // Halle (Saale)
    hn: [14.5, 18.5, 20.8, 23.6, 27.0, 30.9, 33.5, 37.3, 42.5],
    uc: [14, 15, 16, 17, 18, 19, 20, 21, 22],
  },
];

const D1440_CELLS: readonly CellFixture[] = [
  {
    cell: { col: 101, indexRc: '150101', row: 150 }, // Ahrbrück
    hn: [32.3, 41.0, 45.9, 52.0, 59.2, 67.8, 73.5, 81.6, 92.9],
    uc: [11, 12, 13, 14, 16, 17, 17, 18, 18],
  },
  {
    cell: { col: 97, indexRc: '152097', row: 152 }, // Blankenheim-Ahrhütte
    hn: [34.7, 44.3, 49.7, 56.4, 64.3, 73.8, 80.1, 89.0, 101.4],
    uc: [9, 10, 11, 12, 13, 14, 15, 15, 16],
  },
  {
    cell: { col: 116, indexRc: '069116', row: 69 }, // Helgoland
    hn: [32.1, 40.8, 45.7, 51.7, 58.9, 67.4, 73.1, 81.2, 92.6],
    uc: [10, 11, 12, 13, 14, 15, 16, 17, 18],
  },
  {
    cell: { col: 124, indexRc: '050124', row: 50 }, // List auf Sylt
    hn: [31.9, 40.1, 44.9, 50.8, 57.7, 65.9, 71.4, 79.3, 90.2],
    uc: [12, 13, 14, 15, 16, 17, 18, 19, 20],
  },
  {
    cell: { col: 107, indexRc: '216107', row: 216 }, // Basel
    hn: [42.3, 52.7, 58.6, 65.9, 74.4, 84.5, 91.3, 101.0, 114.6],
    uc: [10, 11, 12, 13, 14, 15, 16, 18, 19],
  },
  {
    cell: { col: 189, indexRc: '210189', row: 210 }, // Salzburg
    hn: [56.4, 72.1, 81.2, 92.7, 107.8, 124.7, 136.0, 151.6, 172.3],
    uc: [14, 15, 16, 18, 19, 20, 21, 22, 24],
  },
  {
    cell: { col: 159, indexRc: '219159', row: 219 }, // Zugspitze
    hn: [56.5, 69.5, 76.8, 85.8, 96.1, 108.6, 117.1, 129.0, 145.8],
    uc: [9, 10, 11, 11, 12, 13, 14, 14, 15],
  },
  {
    cell: { col: 171, indexRc: '129171', row: 129 }, // Halle (Saale)
    hn: [31.5, 40.5, 45.5, 51.9, 59.4, 68.3, 74.3, 82.8, 94.5],
    uc: [11, 12, 13, 14, 15, 16, 17, 18, 19],
  },
];

const D5_CELLS: readonly CellFixture[] = D60_CELLS.map((entry) => ({
  ...entry,
  hn: [4.8, 6.2, 7.0, 8.0, 9.2, 10.6, 11.6, 13.0, 15.0],
}));

const FIXTURE_ZIPS: ReadonlyMap<KostraDuration, Uint8Array<ArrayBuffer>> = new Map([
  [5, buildKostraZip(5, D5_CELLS)],
  [60, buildKostraZip(60, D60_CELLS)],
  [1440, buildKostraZip(1440, D1440_CELLS)],
]);

function kostraAddress(duration: KostraDuration): string {
  return `opendata.dwd.de${KOSTRA_ASC_ROOT}/StatRR_KOSTRA-DWD-2020_D${String(duration).padStart(5, '0')}_ASC.zip`;
}

function answerKostra(duration: KostraDuration, ...answers: readonly Answer[]): void {
  const bytes = FIXTURE_ZIPS.get(duration);
  dwd.answer(
    kostraAddress(duration),
    ...(answers.length > 0
      ? answers
      : [new Response(bytes, { headers: { 'Content-Type': 'application/zip' } })]),
  );
}

const controllers: AbortController[] = [];
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.abort();
  await abortSharedLoads?.();
  await pass(0);
});

function start(input: Input) {
  const controller = new AbortController();
  controllers.push(controller);
  const { signal } = controller;
  const call = runToolContract(getRainReturnPeriods, input, { context: { signal } }).then(
    (result) => {
      const [text = '', trailer = ''] = result.content.map((block) =>
        block.type === 'text' ? block.text : '',
      );
      return { data: result.structuredContent as Record<string, any>, result, text, trailer };
    },
  );
  return Object.assign(track(call), { cancel: () => controller.abort() });
}

async function askOk(input: Input) {
  const call = start(input);
  await pass(0);
  if (!call.value) throw new Error(`The call is ${call.status}: ${call.error}`);
  expect(call.value.result.isError, call.value.text).toBeFalsy();
  return call.value;
}

function errorOf({ value }: ReturnType<typeof start>) {
  if (!value) throw new Error('The call has not ended.');
  const { data, result, text } = value;
  expect(result.isError, JSON.stringify(data).slice(0, 300)).toBe(true);
  const { code, data: details, message } = data.error;
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)|`/g, '');
  expect(plain).toContain(message);
  if (details?.recovery) expect(plain).toContain(details.recovery.hint);
  return { code, details, hint: details?.recovery?.hint, message, reason: details?.reason };
}

async function refusal(input: Input) {
  const call = start(input);
  await pass(0);
  return errorOf(call);
}

describe('definition contract self-checks', () => {
  it('describes every input, output, and enrichment field and matches service error contracts', () => {
    expect(getRainReturnPeriods.annotations).toEqual({
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: true,
    });
    expect(getRainReturnPeriods.description).toMatch(/^[A-Z].*\.$/);

    const input = publishedInput(getRainReturnPeriods.input as z.ZodObject);
    const output = publishedOutput(getRainReturnPeriods.output as z.ZodObject);
    const enrichment = publishedOutput(
      z.object((getRainReturnPeriods.enrichment ?? {}) as z.ZodRawShape),
    );
    expect({
      enrichment: undescribedFields(enrichment),
      input: undescribedFields({ ...input }),
      output: undescribedFields(output),
    }).toEqual({ enrichment: [], input: [], output: [] });

    const serviceErrors: readonly McpError[] = [
      dwdErrors.locationMissing(),
      dwdErrors.locationConflict('text'),
      dwdErrors.placeAmbiguous('Halle', []),
      dwdErrors.placeNotFound('text'),
      dwdErrors.placeTooBroad('Bayern', []),
      dwdErrors.upstreamUnavailable('text'),
      dwdErrors.upstreamTimeout('text'),
      dwdErrors.upstreamChanged('text'),
      dwdErrors.serverBusy(1),
    ];
    const byReason = new Map(
      serviceErrors.map(({ code, data }) => [
        String(data?.reason),
        {
          code,
          reason: data?.reason,
          recovery: (data as { recovery: { hint: string } }).recovery.hint,
          retryable: data?.retryable as boolean | undefined,
        },
      ]),
    );
    const declared: readonly {
      readonly code: JsonRpcErrorCode;
      readonly reason: string;
      readonly recovery: string;
      readonly retryable?: boolean;
      readonly thrownBy?: string;
    }[] = getRainReturnPeriods.errors ?? [];
    const serviceRows = declared.filter(({ thrownBy }) => thrownBy === 'service');
    expect(serviceRows).toHaveLength(serviceErrors.length);
    for (const row of serviceRows) {
      expect({
        code: row.code,
        reason: row.reason,
        recovery: row.recovery,
        retryable: row.retryable,
      }).toEqual(byReason.get(row.reason));
    }
  });
});

describe('reference cells and locations', () => {
  it('returns Ahrbrück (150101) default [60, 1440] with exact depths, tolerances, and both notices', async () => {
    answerKostra(60);
    answerKostra(1440);
    const { data, trailer } = await askOk({ place: 'Ahrbrück' });
    expect(data).toMatchObject({
      attribution: [DATA_CREDIT, PLACE_CREDIT],
      cell: { col: 101, index_rc: '150101', row: 150 },
      notice: `${centreOf('Ahrbrück')} ${RAIN_DAY_NOTICE}`,
      resolved: { kind: 'municipality', matched_by: 'name', name: 'Ahrbrück' },
    });
    expect(data).not.toHaveProperty('assessment');
    expect(data.durations).toHaveLength(2);
    expect(data.durations[0]).toMatchObject({ duration_label: '1 h', duration_minutes: 60 });
    expect(data.durations[0].return_periods[0]).toEqual({
      amount_mm: 14.7,
      return_period_years: 1,
      tolerance_pct: 15,
    });
    expect(data.durations[0].return_periods[4]).toEqual({
      amount_mm: 26.9,
      return_period_years: 10,
      tolerance_pct: 21,
    });
    expect(data.durations[0].return_periods[8]).toEqual({
      amount_mm: 42.3,
      return_period_years: 100,
      tolerance_pct: 24,
    });
    expect(data.durations[1]).toMatchObject({ duration_label: '24 h', duration_minutes: 1440 });
    expect(data.durations[1].return_periods[0]).toEqual({
      amount_mm: 32.3,
      return_period_years: 1,
      tolerance_pct: 11,
    });
    expect(data.durations[1].return_periods[4]).toEqual({
      amount_mm: 59.2,
      return_period_years: 10,
      tolerance_pct: 16,
    });
    expect(data.durations[1].return_periods[8]).toEqual({
      amount_mm: 92.9,
      return_period_years: 100,
      tolerance_pct: 18,
    });
    expect(trailer).toContain(centreOf('Ahrbrück'));
    expect(trailer).toContain(RAIN_DAY_NOTICE);

    // Cached second call for a named place makes 0 HTTP requests.
    const sentBefore = dwd.sent.length;
    const second = await askOk({ place: 'Ahrbrück' });
    expect(second.data).toEqual(data);
    expect(dwd.sent).toHaveLength(sentBefore);
  });

  it('assesses Blankenheim-Ahrhütte (152097) rain_mm=111.2 for 1440 min as above_100_years without centre notice', async () => {
    answerKostra(1440);
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['805366008,Gemeinde Blankenheim'] }));
    const { data } = await askOk({
      duration_minutes: [1440],
      latitude: 50.3917,
      longitude: 6.7278,
      rain_mm: 111.2,
    });
    expect(data).toMatchObject({
      assessment: {
        duration_minutes: 1440,
        lower_amount_mm: 101.4,
        lower_return_period_years: 100,
        lower_tolerance_pct: 16,
        rain_mm: 111.2,
        status: 'above_100_years',
        summary: 'rarer than once in 100 years',
      },
      attribution: [DATA_CREDIT, PLACE_CREDIT],
      cell: { col: 97, index_rc: '152097', row: 152 },
      notice: RAIN_DAY_NOTICE,
      resolved: { kind: 'municipality', matched_by: 'coordinates', name: 'Blankenheim' },
    });

    // Cached second call for the same coordinates also makes 0 HTTP requests.
    const sentBefore = dwd.sent.length;
    await askOk({
      duration_minutes: [1440],
      latitude: 50.3917,
      longitude: 6.7278,
      rain_mm: 111.2,
    });
    expect(dwd.sent).toHaveLength(sentBefore);
  });

  it('omits both centre and rain-day notices for coordinates without 1440 min', async () => {
    answerKostra(60);
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['805366008,Gemeinde Blankenheim'] }));
    const { data, trailer } = await askOk({
      duration_minutes: [60],
      latitude: 50.3917,
      longitude: 6.7278,
    });
    expect(data).not.toHaveProperty('notice');
    expect(trailer).toBe('');
  });

  it('serves islands (Helgoland, Sylt), populated border cells (Basel, Salzburg), and stations (Zugspitze)', async () => {
    answerKostra(60);
    const helgoland = await askOk({ duration_minutes: [60], place: 'Helgoland' });
    expect(helgoland.data.cell.index_rc).toBe('069116');
    expect(helgoland.data.notice).toBe(centreOf('Helgoland'));

    const sylt = await askOk({ duration_minutes: [60], place: 'List auf Sylt' });
    expect(sylt.data.cell.index_rc).toBe('050124');

    // Basel & Salzburg: outside German municipalities, but populated in KOSTRA.
    dwd.answer(MAPS, cellsAnswer({}));
    const basel = await askOk({ duration_minutes: [60], latitude: 47.5596, longitude: 7.5886 });
    expect(basel.data).toMatchObject({
      attribution: [DATA_CREDIT],
      cell: { index_rc: '216107' },
      resolved: { kind: 'point', matched_by: 'coordinates' },
    });
    expect(basel.data).not.toHaveProperty('notice');

    dwd.answer(MAPS, cellsAnswer({}));
    const salzburg = await askOk({ duration_minutes: [60], latitude: 47.8095, longitude: 13.055 });
    expect(salzburg.data.cell.index_rc).toBe('210189');

    // Station is an exact spot (no centre notice).
    dwd.answer(STATION_LIST, stationListAnswer());
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] }));
    const zugspitze = await askOk({ duration_minutes: [60], place: 'Zugspitze' });
    expect(zugspitze.data.cell.index_rc).toBe('219159');
    expect(zugspitze.data.resolved.kind).toBe('station');
    expect(zugspitze.data).not.toHaveProperty('notice');
  });

  it('degrades cleanly when maps.dwd.de fails for bare coordinates', async () => {
    answerKostra(60);
    dwd.answer(MAPS, mapFailure());
    const { data } = await askOk({
      duration_minutes: [60],
      latitude: 50.3917,
      longitude: 6.7278,
    });
    expect(data).toMatchObject({
      attribution: [DATA_CREDIT],
      cell: { index_rc: '152097' },
      notice: "DWD's map server did not say which municipality this point is in.",
      resolved: { kind: 'point', matched_by: 'coordinates' },
    });
  });

  it('deduplicates duration_minutes preserving caller order and allows duplicates with rain_mm', async () => {
    answerKostra(1440);
    answerKostra(60);
    answerKostra(5);
    const multi = await askOk({
      duration_minutes: [1440, 60, 1440, 5, 60],
      place: 'Ahrbrück',
    });
    expect(
      multi.data.durations.map(
        ({ duration_minutes }: { duration_minutes: number }) => duration_minutes,
      ),
    ).toEqual([1440, 60, 5]);

    // Duplicates collapsing to 1 distinct duration satisfy rain_mm's single-duration rule.
    const dupWithRain = await askOk({
      duration_minutes: [60, 60],
      place: 'Ahrbrück',
      rain_mm: 26.9,
    });
    expect(dupWithRain.data.durations).toHaveLength(1);
    expect(dupWithRain.data.assessment).toEqual({
      amount_mm: 26.9,
      duration_minutes: 60,
      rain_mm: 26.9,
      return_period_years: 10,
      status: 'exact',
      summary: 'once in 10 years',
      tolerance_pct: 21,
    });
  });
});

describe('rain_mm assessment branches', () => {
  it.each<[string, number, object]>([
    [
      'below 1a',
      10,
      {
        duration_minutes: 60,
        rain_mm: 10,
        status: 'below_1_year',
        summary: 'more often than once a year',
        upper_amount_mm: 14.7,
        upper_return_period_years: 1,
        upper_tolerance_pct: 15,
      },
    ],
    [
      'exact 1a',
      14.7,
      {
        amount_mm: 14.7,
        duration_minutes: 60,
        rain_mm: 14.7,
        return_period_years: 1,
        status: 'exact',
        summary: 'once a year',
        tolerance_pct: 15,
      },
    ],
    [
      'exact 100a',
      42.3,
      {
        amount_mm: 42.3,
        duration_minutes: 60,
        rain_mm: 42.3,
        return_period_years: 100,
        status: 'exact',
        summary: 'once in 100 years',
        tolerance_pct: 24,
      },
    ],
    [
      'between 5a and 10a',
      25,
      {
        duration_minutes: 60,
        lower_amount_mm: 23.6,
        lower_return_period_years: 5,
        lower_tolerance_pct: 19,
        rain_mm: 25,
        status: 'between',
        summary: 'between once in 5 years and once in 10 years',
        upper_amount_mm: 26.9,
        upper_return_period_years: 10,
        upper_tolerance_pct: 21,
      },
    ],
    [
      'above 100a',
      55,
      {
        duration_minutes: 60,
        lower_amount_mm: 42.3,
        lower_return_period_years: 100,
        lower_tolerance_pct: 24,
        rain_mm: 55,
        status: 'above_100_years',
        summary: 'rarer than once in 100 years',
      },
    ],
  ])('classifies %s (%d mm)', async (_label, rainMm, expected) => {
    answerKostra(60);
    const { data } = await askOk({ duration_minutes: [60], place: 'Ahrbrück', rain_mm: rainMm });
    expect(data.assessment).toEqual(expected);
  });
});

describe('refusals and upstream failures', () => {
  it('rejects unknown durations before any HTTP call and lists all 22 valid durations', async () => {
    const err = await refusal({ duration_minutes: [60, 75, 999], place: 'Ahrbrück' });
    expect(err.code).toBe(JsonRpcErrorCode.ValidationError);
    expect(err.reason).toBe('invalid_duration');
    for (const valid of KOSTRA_DURATIONS) {
      expect(err.message).toContain(String(valid));
      expect(err.hint).toContain(String(valid));
    }
    expect(dwd.sent).toEqual([]);
  });

  it.each<[string, Input]>([
    ['omitted default [60, 1440]', { place: 'Ahrbrück', rain_mm: 50 }],
    [
      'explicit multiple durations',
      { duration_minutes: [60, 1440], place: 'Ahrbrück', rain_mm: 50 },
    ],
  ])('rejects rain_mm with %s before any HTTP call', async (_label, input) => {
    const err = await refusal(input);
    expect(err).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'rain_mm_requires_single_duration',
    });
    expect(dwd.sent).toEqual([]);
  });

  it.each<[string, Input]>([
    ['rain_mm = 0', { duration_minutes: [60], place: 'Ahrbrück', rain_mm: 0 }],
    ['rain_mm < 0', { duration_minutes: [60], place: 'Ahrbrück', rain_mm: -12 }],
    ['empty duration_minutes', { duration_minutes: [], place: 'Ahrbrück' }],
    ['non-integer duration', { duration_minutes: [60.5], place: 'Ahrbrück' }],
  ])('rejects schema-invalid %s before any HTTP call', async (_label, input) => {
    const err = await refusal(input);
    expect(err.code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(dwd.sent).toEqual([]);
  });

  it.each<[string, number, number]>([
    ['New York', 40.7128, -74.006],
    ['Null Island', 0, 0],
    ['Antipode', -52, -170],
  ])(
    'rejects off-grid %s with no_return_periods and 0 HTTP calls',
    async (_label, latitude, longitude) => {
      const err = await refusal({ duration_minutes: [60], latitude, longitude });
      expect(err).toMatchObject({
        code: JsonRpcErrorCode.NotFound,
        reason: 'no_return_periods',
      });
      expect(dwd.sent).toEqual([]);
    },
  );

  it('rejects sea and foreign nodata cells with no_return_periods, never leaking -99.9/-99 or stalling on maps', async () => {
    answerKostra(60);
    // Hang maps.dwd.de forever to prove nodata aborts municipality lookup immediately.
    dwd.answer(MAPS, never);
    dwd.answer(BACKUP_MAPS, never);

    const zurich = await refusal({ duration_minutes: [60], latitude: 47.3769, longitude: 8.5417 });
    expect(zurich).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      details: { col: 122, index_rc: '220122', row: 220 },
      reason: 'no_return_periods',
    });
    expect(zurich.message).not.toContain('-99');

    // North Sea on cached duration also fails cleanly with 0 extra KOSTRA requests.
    dwd.answer(MAPS, cellsAnswer({}));
    const northSea = await refusal({ duration_minutes: [60], latitude: 55.0, longitude: 6.0 });
    expect(northSea).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      details: { col: 93, index_rc: '049093', row: 49 },
      reason: 'no_return_periods',
    });
  });

  it.each<[Input, string, JsonRpcErrorCode]>([
    [{}, 'location_missing', JsonRpcErrorCode.ValidationError],
    [{ latitude: 50.4 }, 'location_conflict', JsonRpcErrorCode.ValidationError],
    [
      { latitude: 50.4, longitude: 7.0, place: 'Ahrbrück' },
      'location_conflict',
      JsonRpcErrorCode.ValidationError,
    ],
    [{ place: 'Neustadt' }, 'place_ambiguous', JsonRpcErrorCode.ValidationError],
    [{ place: 'Freiburg, Schweiz' }, 'place_not_found', JsonRpcErrorCode.NotFound],
    [{ place: 'Bayern' }, 'place_too_broad', JsonRpcErrorCode.ValidationError],
  ])('rejects bad location %j before asking KOSTRA', async (input, reason, code) => {
    dwd.answer(STATION_LIST, stationListAnswer());
    expect(await refusal(input)).toMatchObject({ code, reason });
    expect(dwd.sent.filter(({ url }) => url.pathname.includes('KOSTRA'))).toEqual([]);
  });

  it('surfaces upstream_unavailable, upstream_changed, upstream_timeout (with background completion), and cancellation', async () => {
    answerKostra(60, htmlPage(504));
    expect(await refusal({ duration_minutes: [60], place: 'Ahrbrück' })).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      details: { retryable: true, source: 'rain_return_periods' },
      reason: 'upstream_unavailable',
    });

    answerKostra(60, new Response(new Uint8Array([0, 1, 2])));
    expect(await refusal({ duration_minutes: [60], place: 'Ahrbrück' })).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      details: { retryable: false, source: 'rain_return_periods' },
      reason: 'upstream_changed',
    });

    // Timeout at 20 s (requestMs) while the load completes at 25 s (with 8 s hedged retry); retry picks up kept copy.
    answerKostra(
      60,
      delayed(
        25_000,
        new Response(FIXTURE_ZIPS.get(60), { headers: { 'Content-Type': 'application/zip' } }),
      ),
      never,
    );
    const timed = start({ duration_minutes: [60], place: 'Ahrbrück' });
    await pass(19_999);
    expect(timed.status).toBe('pending');
    await pass(1);
    expect(errorOf(timed)).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      details: { retryable: true, source: 'rain_return_periods' },
      reason: 'upstream_timeout',
    });
    const retry = start({ duration_minutes: [60], place: 'Ahrbrück' });
    await pass(5_000);
    expect(retry.value?.data.cell.index_rc).toBe('150101');

    // Caller cancellation aborts an unshared load.
    answerKostra(1440, never);
    const cancelled = start({ duration_minutes: [1440], place: 'Ahrbrück' });
    await pass(100);
    cancelled.cancel();
    await pass(0);
    expect(errorOf(cancelled).code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

describe('format() Markdown round-trip parity', () => {
  const words = (text: string | undefined) => (text === 'not available' ? undefined : text);
  const stripNumber = (text: string | undefined) => {
    const plain = words(text)
      ?.replace(/^±/, '')
      .replace(/ (?:mm|min|years)$|%$/, '');
    return plain === undefined ? undefined : Number(plain);
  };

  function readBack(blocks: readonly ReadBlock[], trailer: readonly ReadBlock[]): unknown {
    const sections = new Map<string, ReadBlock[]>();
    for (const block of blocks) {
      if (block.kind === 'heading' && block.level === 3) sections.set(block.text, []);
      else if (block.kind !== 'heading' || block.level > 3) {
        [...sections.values()].at(-1)?.push(block);
      }
    }
    const list = (heading: string) => {
      const found = sections.get(heading)?.find((block) => block.kind === 'list');
      return found?.kind === 'list' ? found.items : [];
    };
    const facts = (heading: string): Record<string, string> =>
      Object.fromEntries(list(heading).map(({ label = '', text }) => [label, text]));

    const place = facts('Place');
    const cell = facts('Grid cell');
    const assess = sections.has('Rain assessment') ? facts('Rain assessment') : undefined;

    const rpBlocks = sections.get('Return periods') ?? [];
    const durations: unknown[] = [];
    for (let index = 0; index < rpBlocks.length; index++) {
      const block = rpBlocks[index];
      const next = rpBlocks[index + 1];
      if (block?.kind === 'heading' && block.level === 4 && next?.kind === 'table') {
        const [durationLabel = '', minutesPart = ''] = block.text.split(' · ');
        durations.push({
          duration_label: durationLabel,
          duration_minutes: stripNumber(minutesPart),
          return_periods: next.rows.map(([years, amount, tol]) => ({
            amount_mm: Number(amount),
            return_period_years: Number(years),
            tolerance_pct: Number(tol),
          })),
        });
      }
    }

    const [notice] = trailer;
    return JSON.parse(
      JSON.stringify({
        assessment: assess && {
          amount_mm: stripNumber(assess['Matched amount']),
          duration_minutes: stripNumber(assess.Duration),
          lower_amount_mm: stripNumber(assess['Lower amount']),
          lower_return_period_years: stripNumber(assess['Lower return period']),
          lower_tolerance_pct: stripNumber(assess['Lower tolerance']),
          rain_mm: stripNumber(assess['Rain assessed']),
          return_period_years: stripNumber(assess['Matched return period']),
          status: assess.Status,
          summary: assess.Summary,
          tolerance_pct: stripNumber(assess['Matched tolerance']),
          upper_amount_mm: stripNumber(assess['Upper amount']),
          upper_return_period_years: stripNumber(assess['Upper return period']),
          upper_tolerance_pct: stripNumber(assess['Upper tolerance']),
        },
        attribution: list('Credits').map(({ text }) => text),
        cell: {
          col: Number(cell.Column),
          index_rc: cell['Index RC'],
          row: Number(cell.Row),
        },
        durations,
        notice: notice?.kind === 'quote' ? notice.text : undefined,
        resolved: {
          also_matches:
            place['Also matches'] === 'nothing else' ? [] : place['Also matches']?.split('; '),
          district: words(place.District),
          input: place.Sent,
          kind: place.Kind,
          latitude: stripNumber(place.Latitude),
          longitude: stripNumber(place.Longitude),
          matched_by: place['Matched by'],
          merged_into: words(place['Merged into']),
          name: place.Name,
          state: words(place.State),
        },
      }),
    );
  }

  it('round-trips every structured field identically across all assessment states and notices', async () => {
    answerKostra(60);
    answerKostra(1440);
    dwd.answer(
      MAPS,
      cellsAnswer({ Gemeinden: ['805366008,Gemeinde Blankenheim'] }),
      cellsAnswer({}),
    );

    const results = [
      await askOk({ place: 'Ahrbrück' }),
      await askOk({ place: 'Halle', duration_minutes: [60], rain_mm: 10 }),
      await askOk({ place: 'Ahrbrück', duration_minutes: [60], rain_mm: 26.9 }),
      await askOk({ place: 'Ahrbrück', duration_minutes: [60], rain_mm: 25 }),
      await askOk({
        duration_minutes: [1440],
        latitude: 50.3917,
        longitude: 6.7278,
        rain_mm: 111.2,
      }),
      await askOk({ duration_minutes: [60], latitude: 47.5596, longitude: 7.5886 }),
    ];

    const parsed = readMarkdown(results.flatMap(({ text, trailer }) => [text, trailer]));
    for (const [index, { data }] of results.entries()) {
      const [blocks = [], trailer = []] = parsed.slice(2 * index, 2 * index + 2);
      expect(blocks[0]).toEqual({
        kind: 'heading',
        level: 2,
        text: `Heavy rain return periods for ${data.resolved.name}`,
      });
      expect(readBack(blocks, trailer)).toEqual(data);
    }
  });
});
