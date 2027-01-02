/**
 * @fileoverview KOSTRA-DWD-2020 archive paths, process-lifetime caching, two-at-a-time loading,
 * concurrent deduplication, cancellation, and non-extrapolating rain return-period bracketing.
 * @module tests/services/kostra/return-periods.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KostraCell } from '@/services/kostra/epsg3035.js';
import {
  KOSTRA_DURATIONS,
  KOSTRA_RETURN_PERIODS,
  type KostraDuration,
  type ReturnPeriodValue,
} from '@/services/kostra/kostra-grid.js';
import { delayed, never, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';
import { buildKostraZip, type CellFixture } from './kostra-fixture.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

let kostra: typeof import('@/services/kostra/return-periods.js');
beforeEach(async () => {
  vi.resetModules();
  kostra = await import('@/services/kostra/return-periods.js');
});

const AHRBRUECK: KostraCell = { col: 101, indexRc: '150101', row: 150 };
const ZURICH: KostraCell = { col: 122, indexRc: '220122', row: 220 };
const LIMITS = { requestMs: 20_000, totalMs: 45_000 };

const BASE_FIXTURE: CellFixture = {
  cell: AHRBRUECK,
  hn: [14.7, 18.6, 20.8, 23.6, 26.9, 30.8, 33.4, 37.1, 42.3],
  uc: [15, 16, 17, 19, 21, 22, 23, 23, 24],
};

const BASE_ZIPS: ReadonlyMap<KostraDuration, Uint8Array<ArrayBuffer>> = new Map(
  ([5, 10, 15, 20, 30, 45, 60, 1440] as const).map((duration) => [
    duration,
    buildKostraZip(duration, [BASE_FIXTURE]),
  ]),
);

function zipAnswer(duration: KostraDuration): Response {
  const bytes = BASE_ZIPS.get(duration) ?? buildKostraZip(duration, [BASE_FIXTURE]);
  return new Response(bytes, {
    headers: { 'Content-Type': 'application/zip' },
  });
}

const addressOf = (duration: KostraDuration): string =>
  `opendata.dwd.de${kostra.kostraArchivePath(duration)}`;

describe('kostraArchivePath', () => {
  it('builds 5-digit padded paths for all 22 KOSTRA durations', () => {
    expect(kostra.kostraArchivePath(5)).toBe(
      '/climate_environment/CDC/grids_germany/return_periods/precipitation/KOSTRA/KOSTRA_DWD_2020/asc/StatRR_KOSTRA-DWD-2020_D00005_ASC.zip',
    );
    expect(kostra.kostraArchivePath(60)).toBe(
      '/climate_environment/CDC/grids_germany/return_periods/precipitation/KOSTRA/KOSTRA_DWD_2020/asc/StatRR_KOSTRA-DWD-2020_D00060_ASC.zip',
    );
    expect(kostra.kostraArchivePath(1440)).toBe(
      '/climate_environment/CDC/grids_germany/return_periods/precipitation/KOSTRA/KOSTRA_DWD_2020/asc/StatRR_KOSTRA-DWD-2020_D01440_ASC.zip',
    );
    expect(kostra.kostraArchivePath(10080)).toBe(
      '/climate_environment/CDC/grids_germany/return_periods/precipitation/KOSTRA/KOSTRA_DWD_2020/asc/StatRR_KOSTRA-DWD-2020_D10080_ASC.zip',
    );
    expect(new Set(KOSTRA_DURATIONS.map((d) => kostra.kostraArchivePath(d))).size).toBe(22);
  });
});

describe('assessRain', () => {
  // Blankenheim-Ahrhütte (152097), 1440 min (24 h)
  const PERIODS: readonly ReturnPeriodValue[] = [
    { amountMm: 34.7, returnPeriodYears: 1, tolerancePct: 9 },
    { amountMm: 44.3, returnPeriodYears: 2, tolerancePct: 10 },
    { amountMm: 49.7, returnPeriodYears: 3, tolerancePct: 11 },
    { amountMm: 56.4, returnPeriodYears: 5, tolerancePct: 12 },
    { amountMm: 64.3, returnPeriodYears: 10, tolerancePct: 13 },
    { amountMm: 73.8, returnPeriodYears: 20, tolerancePct: 14 },
    { amountMm: 80.1, returnPeriodYears: 30, tolerancePct: 15 },
    { amountMm: 89.0, returnPeriodYears: 50, tolerancePct: 15 },
    { amountMm: 101.4, returnPeriodYears: 100, tolerancePct: 16 },
  ];

  it('classifies amounts below T=1 without extrapolating', () => {
    expect(kostra.assessRain(20, 1440, PERIODS)).toEqual({
      durationMinutes: 1440,
      rainMm: 20,
      status: 'below_1_year',
      summary: 'more often than once a year',
      upperAmountMm: 34.7,
      upperReturnPeriodYears: 1,
      upperTolerancePct: 9,
    });
    expect(kostra.assessRain(34.69, 1440, PERIODS).status).toBe('below_1_year');
  });

  it('classifies exact equality at every return period 1a..100a', () => {
    for (const period of PERIODS) {
      expect(kostra.assessRain(period.amountMm, 1440, PERIODS)).toEqual({
        amountMm: period.amountMm,
        durationMinutes: 1440,
        rainMm: period.amountMm,
        returnPeriodYears: period.returnPeriodYears,
        status: 'exact',
        summary:
          period.returnPeriodYears === 1
            ? 'once a year'
            : `once in ${period.returnPeriodYears} years`,
        tolerancePct: period.tolerancePct,
      });
    }
  });

  it('classifies amounts strictly between every adjacent pair of return periods', () => {
    for (let index = 0; index < PERIODS.length - 1; index++) {
      const lower = PERIODS[index]!;
      const upper = PERIODS[index + 1]!;
      const mid = Number(((lower.amountMm + upper.amountMm) / 2).toFixed(2));
      expect(kostra.assessRain(mid, 1440, PERIODS)).toEqual({
        durationMinutes: 1440,
        lowerAmountMm: lower.amountMm,
        lowerReturnPeriodYears: lower.returnPeriodYears,
        lowerTolerancePct: lower.tolerancePct,
        rainMm: mid,
        status: 'between',
        summary:
          lower.returnPeriodYears === 1
            ? `between once a year and once in ${upper.returnPeriodYears} years`
            : `between once in ${lower.returnPeriodYears} years and once in ${upper.returnPeriodYears} years`,
        upperAmountMm: upper.amountMm,
        upperReturnPeriodYears: upper.returnPeriodYears,
        upperTolerancePct: upper.tolerancePct,
      });
    }
  });

  it('classifies Blankenheim-Ahrhütte 111.2 mm (> 101.4 mm) as above_100_years without extrapolating', () => {
    expect(kostra.assessRain(111.2, 1440, PERIODS)).toEqual({
      durationMinutes: 1440,
      lowerAmountMm: 101.4,
      lowerReturnPeriodYears: 100,
      lowerTolerancePct: 16,
      rainMm: 111.2,
      status: 'above_100_years',
      summary: 'rarer than once in 100 years',
    });
  });
});

describe('caching, concurrency, and cancellation', () => {
  it('caches durations for the lifetime of the process (0 HTTP calls on repeat even a year later)', async () => {
    dwd.answer(addressOf(60), zipAnswer(60));
    const first = await kostra.getKostraReturnPeriods(AHRBRUECK, [60], startCall(LIMITS).deadline);
    expect(first).toHaveLength(1);
    expect(dwd.sent).toHaveLength(1);

    await pass(365 * 24 * 60 * 60 * 1000);
    const second = await kostra.getKostraReturnPeriods(AHRBRUECK, [60], startCall(LIMITS).deadline);
    expect(second).toEqual(first);
    expect(dwd.sent).toHaveLength(1);
  });

  it('deduplicates concurrent loads for the same duration and shares the Int16Array slot map across durations', async () => {
    dwd.answer(addressOf(60), delayed(500, zipAnswer(60)));
    dwd.answer(addressOf(1440), zipAnswer(1440));

    const calls = [
      track(kostra.getKostraDurationGrid(60, startCall(LIMITS).deadline)),
      track(kostra.getKostraDurationGrid(60, startCall(LIMITS).deadline)),
      track(kostra.getKostraDurationGrid(60, startCall(LIMITS).deadline)),
    ];
    await pass(500);
    const grids60 = calls.map((c) => c.value!);
    expect(dwd.sent).toHaveLength(1);
    expect(grids60[0]).toBe(grids60[1]);
    expect(grids60[1]).toBe(grids60[2]);

    const grid1440 = await kostra.getKostraDurationGrid(1440, startCall(LIMITS).deadline);
    expect(grid1440.slots).toBe(grids60[0]!.slots);
  });

  it('loads uncached durations two at a time so multi-duration requests never flood opendata.dwd.de', async () => {
    const requested: readonly KostraDuration[] = [5, 10, 15, 20, 30, 45];
    let inFlight = 0;
    let maxInFlight = 0;

    for (const duration of requested) {
      dwd.answer(addressOf(duration), (request) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        return new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => {
            inFlight--;
            resolve(zipAnswer(duration));
          }, 100);
          request.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              inFlight--;
              reject(request.signal.reason);
            },
            { once: true },
          );
        });
      });
    }

    const call = track(
      kostra.getKostraReturnPeriods(AHRBRUECK, requested, startCall(LIMITS).deadline),
    );
    await pass(99);
    expect(dwd.sent).toHaveLength(2);
    await pass(1);
    expect(dwd.sent).toHaveLength(4);
    await pass(100);
    expect(dwd.sent).toHaveLength(6);
    await pass(100);
    expect(maxInFlight).toBe(2);
    expect(call.value?.map(({ durationMinutes }) => durationMinutes)).toEqual(requested);
  }, 30_000);

  it('stops after the first pair when a cell is nodata across a multi-duration request', async () => {
    for (const duration of [5, 10, 15, 20] as const) {
      dwd.answer(addressOf(duration), zipAnswer(duration));
    }
    const result = await kostra.getKostraReturnPeriods(
      ZURICH,
      [5, 10, 15, 20],
      startCall(LIMITS).deadline,
    );
    expect(result).toBeUndefined();
    expect(dwd.sent).toHaveLength(2);
  });

  it('aborts an unshared load on cancellation and keeps a shared load alive when one waiter cancels', async () => {
    dwd.answer(addressOf(60), never);
    const unshared = startCall(LIMITS);
    const first = track(kostra.getKostraDurationGrid(60, unshared.deadline));
    await pass(100);
    const unsharedSignal = dwd.sent[0]!.request.signal;
    expect(unsharedSignal.aborted).toBe(false);
    unshared.cancel();
    await pass(0);
    expect(unsharedSignal.aborted).toBe(true);
    expect(first.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });

    dwd.answer(addressOf(1440), delayed(1_000, zipAnswer(1440)));
    const waiterA = startCall(LIMITS);
    const waiterB = startCall(LIMITS);
    const callA = track(kostra.getKostraDurationGrid(1440, waiterA.deadline));
    const callB = track(kostra.getKostraDurationGrid(1440, waiterB.deadline));
    await pass(100);
    waiterA.cancel();
    await pass(0);
    expect(callA.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    await pass(900);
    expect(callB.value?.duration).toBe(1440);
    expect(callB.value?.cellCount).toBe(1);
    expect(KOSTRA_RETURN_PERIODS).toHaveLength(9);
  });

  it('does not cache a damaged archive so a subsequent retry succeeds', async () => {
    dwd.answer(
      addressOf(60),
      new Response(new Uint8Array([1, 2, 3, 4]), {
        headers: { 'Content-Type': 'application/zip' },
      }),
      zipAnswer(60),
    );
    await expect(
      kostra.getKostraDurationGrid(60, startCall(LIMITS).deadline),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed', source: 'rain_return_periods' },
    });
    const grid = await kostra.getKostraDurationGrid(60, startCall(LIMITS).deadline);
    expect(grid.cellCount).toBe(1);
  });
});
