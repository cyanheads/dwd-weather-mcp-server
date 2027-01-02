/**
 * @fileoverview Streaming 10-minute provisional aggregation and compact SharedLoad caching: day windows, hundredths rain
 * rounding, duplicate-timestamp last-wins semantics (including doubtful overwrites), validation of out-of-window stamps,
 * TTL / stale fallback, and memory bounds on full nationwide payloads.
 * @module tests/services/climate/provisional-ranking.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { provisionalDayPeriod } from '@/services/climate/provisional.js';
import {
  aggregateProvisionalRows,
  type ProvisionalRowInput,
} from '@/services/climate/provisional-ranking.js';
import { stepText } from '@/services/climate/time-steps.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  measurementQueries,
  valuesAnswer,
} from '../../helpers/measurement-server.js';
import { CLIMATE } from '../../helpers/station-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-30T12:00:00Z');
const dwd = useFakeDwd();

let provisionalRanking: typeof import('@/services/climate/provisional-ranking.js');
beforeEach(async () => {
  vi.resetModules();
  provisionalRanking = await import('@/services/climate/provisional-ranking.js');
});

const rawRow = (
  code: string,
  stamp: string,
  value: number | string,
  { flag = '1', name = `Station ${code}` }: { flag?: string; name?: string } = {},
): ProvisionalRowInput => ({
  QUALITAET_BYTE: flag,
  SDO_CODE: code,
  SDO_NAME: name,
  WERT: String(value),
  ZEITSTEMPEL: stamp,
});

const measured = (
  code: number | string,
  stamp: string,
  value: number | string,
  flag: number | string = 1,
): MeasuredRow => ({ code: String(code), flag, level: 1, stamp, value });

describe('aggregateProvisionalRows', () => {
  it('aggregates all four provisional elements with exact windows and rain rounding', () => {
    const tempPeriod = provisionalDayPeriod('temperature_max', '2026-12-30');
    const maxDay = aggregateProvisionalRows(
      [
        rawRow('1443', '2026-12-30T00:00:00', 5.2, { name: 'Freiburg' }),
        rawRow('1443', '2026-12-30T23:50:00', 11.4, { name: 'Freiburg' }),
        rawRow('5792', '2026-12-30T12:00:00', -4.5, { name: 'Zugspitze' }),
      ],
      'temperature_max',
      '2026-12-30',
      tempPeriod,
    );
    expect(maxDay.stations).toEqual([
      {
        lastStep: tempPeriod.to,
        stationId: 'cdc:1443',
        stationName: 'Freiburg',
        usableCount: 2,
        value: 11.4,
      },
      {
        lastStep: tempPeriod.from + 72,
        stationId: 'cdc:5792',
        stationName: 'Zugspitze',
        usableCount: 1,
        value: -4.5,
      },
    ]);

    const minDay = aggregateProvisionalRows(
      [rawRow('5792', '2026-12-30T03:00:00', -15.6), rawRow('5792', '2026-12-30T03:10:00', -14.2)],
      'temperature_min',
      '2026-12-30',
      provisionalDayPeriod('temperature_min', '2026-12-30'),
    );
    expect(minDay.stations[0]?.value).toBe(-15.6);

    // Gusts remain in raw m/s for ranking-parts compatibility; rank-stations converts to km/h.
    const gustDay = aggregateProvisionalRows(
      [rawRow('5792', '2026-12-30T14:00:00', 18.2), rawRow('5792', '2026-12-30T14:10:00', 21.3)],
      'wind_gust_max',
      '2026-12-30',
      provisionalDayPeriod('wind_gust_max', '2026-12-30'),
    );
    expect(gustDay.stations[0]?.value).toBe(21.3);

    const rainPeriod = provisionalDayPeriod('precipitation', '2026-12-30');
    const rainDay = aggregateProvisionalRows(
      [
        rawRow('1443', '2026-12-30T06:00:00', 0.07),
        rawRow('1443', '2026-12-30T06:10:00', 0.08),
        rawRow('1443', '2026-12-31T05:50:00', 1),
        rawRow('205', '2026-12-30T10:00:00', 0.02),
        rawRow('205', '2026-12-30T10:10:00', 0.02),
      ],
      'precipitation',
      '2026-12-30',
      rainPeriod,
    );
    expect(
      rainDay.stations.map(({ stationId, usableCount, value }) => [stationId, usableCount, value]),
    ).toEqual([
      ['cdc:1443', 3, 1.2],
      ['cdc:205', 2, 0],
    ]);
    expect(stepText(rainDay.stations[0]!.lastStep, '10min')).toBe('2026-12-31T05:50:00Z');
  });

  it('deduplicates repeated timestamps per station (last wins) including doubtful overwrites', () => {
    const period = provisionalDayPeriod('precipitation', '2026-12-30');
    const result = aggregateProvisionalRows(
      [
        // Sound -> sound: second value replaces first, not summed twice, counted once.
        rawRow('1443', '2026-12-30T06:00:00', 5.0),
        rawRow('1443', '2026-12-30T06:00:00', 1.2),
        // Sound -> doubtful (flag 5): later doubtful row clears the earlier sound slot.
        rawRow('1443', '2026-12-30T06:10:00', 9.0, { flag: '1' }),
        rawRow('1443', '2026-12-30T06:10:00', 9.0, { flag: '5' }),
        // Doubtful (flag 7) -> sound: later sound row restores the slot.
        rawRow('1443', '2026-12-30T06:20:00', 99.0, { flag: '7' }),
        rawRow('1443', '2026-12-30T06:20:00', 0.3, { flag: '11' }),
        // Station whose only sound slot is overwritten by flag 7 is omitted altogether.
        rawRow('205', '2026-12-30T06:00:00', 4.0, { flag: '1' }),
        rawRow('205', '2026-12-30T06:00:00', 4.0, { flag: '7' }),
      ],
      'precipitation',
      '2026-12-30',
      period,
    );
    expect(result.stations).toEqual([
      {
        lastStep: period.from + 2,
        stationId: 'cdc:1443',
        stationName: 'Station 1443',
        usableCount: 2,
        value: 1.5,
      },
    ]);
  });

  it('keeps unexplained 10-minute flags and empty/-999 flags, excludes 5 and 7, and skips empty WERT', () => {
    const period = provisionalDayPeriod('temperature_max', '2026-12-30');
    const result = aggregateProvisionalRows(
      [
        rawRow('1443', '2026-12-30T00:00:00', 10, { flag: '11' }),
        rawRow('1443', '2026-12-30T00:10:00', 11, { flag: '111' }),
        rawRow('1443', '2026-12-30T00:20:00', 12, { flag: '' }),
        rawRow('1443', '2026-12-30T00:30:00', 13, { flag: '-999' }),
        rawRow('1443', '2026-12-30T00:40:00', 99, { flag: '5' }),
        rawRow('1443', '2026-12-30T00:50:00', 98, { flag: '7' }),
        rawRow('1443', '2026-12-30T01:00:00', '', { flag: '1' }),
        rawRow('205', '2026-12-30T01:00:00', '', { flag: '1' }),
      ],
      'temperature_max',
      '2026-12-30',
      period,
    );
    expect(result.stations).toEqual([
      {
        lastStep: period.from + 3,
        stationId: 'cdc:1443',
        stationName: 'Station 1443',
        usableCount: 4,
        value: 13,
      },
    ]);
  });

  it.each([
    ['before temperature day', 'temperature_max', '2026-12-29T23:50:00'],
    ['after temperature day', 'temperature_max', '2026-12-31T00:00:00'],
    ['before rain day', 'precipitation', '2026-12-30T05:50:00'],
    ['after rain day', 'precipitation', '2026-12-31T06:00:00'],
    ['off 10-minute grid', 'temperature_max', '2026-12-30T12:05:00'],
  ] as const)('rejects stamp %s as upstream_changed', (_, element, stamp) => {
    const period = provisionalDayPeriod(element, '2026-12-30');
    expect(() =>
      aggregateProvisionalRows([rawRow('1443', stamp, 5)], element, '2026-12-30', period),
    ).toThrow(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'upstream_changed' }) }),
    );
  });

  it.each([
    ['non-numeric value', rawRow('1443', '2026-12-30T10:00:00', 'abc')],
    ['infinite value', rawRow('1443', '2026-12-30T10:00:00', 'Infinity')],
    ['non-numeric flag', rawRow('1443', '2026-12-30T10:00:00', 5, { flag: 'bad' })],
    ['non-numeric station code', rawRow('abc', '2026-12-30T10:00:00', 5)],
    ['empty station code', rawRow('', '2026-12-30T10:00:00', 5)],
  ])('rejects %s as upstream_changed', (_, bad) => {
    const period = provisionalDayPeriod('temperature_max', '2026-12-30');
    expect(() => aggregateProvisionalRows([bad], 'temperature_max', '2026-12-30', period)).toThrow(
      expect.objectContaining({ data: expect.objectContaining({ reason: 'upstream_changed' }) }),
    );
  });

  it('retains only compact station aggregates even for a full 1,350-station 144-step rain day', () => {
    const period = provisionalDayPeriod('precipitation', '2026-12-30');
    const stamps = Array.from({ length: 144 }, (_, slot) =>
      stepText(period.from + slot, '10min').slice(0, 19),
    );
    function* fullRainDay(): Generator<ProvisionalRowInput> {
      for (let s = 1; s <= 1350; s++) {
        const code = String(s);
        const name = `Station ${code}`;
        for (let slot = 0; slot < 144; slot++) {
          yield {
            QUALITAET_BYTE: '1',
            SDO_CODE: code,
            SDO_NAME: name,
            WERT: slot === 0 ? '0.15' : '0.01',
            ZEITSTEMPEL: stamps[slot]!,
          };
        }
      }
    }
    const day = aggregateProvisionalRows(fullRainDay(), 'precipitation', '2026-12-30', period);
    expect(day.stations).toHaveLength(1350);
    // 0.15 + 143 * 0.01 = 1.58 -> 1.6 mm.
    expect(day.stations[0]).toMatchObject({ usableCount: 144, value: 1.6 });
    // Serialized payload stays compact (~150 KB, never ~22 MB).
    expect(Buffer.byteLength(JSON.stringify(day))).toBeLessThan(300_000);
  });
});

describe('getProvisionalDay SharedLoad caching', () => {
  it('filters by ZEITSTEMPEL BETWEEN without sortBy/count, caches for 10 min, and serves stale on refresh failure', async () => {
    const firstRows = [measured(1443, '2026-12-30T08:00:00', 8.1)];
    const refreshedRows = [
      measured(1443, '2026-12-30T08:00:00', 8.1),
      measured(1443, '2026-12-30T08:10:00', 9.5),
    ];
    dwd.answer(
      CLIMATE,
      measurementAnswer({ PT10M_T2M_X: firstRows }),
      measurementAnswer({ PT10M_T2M_X: refreshedRows }),
      htmlPage(504),
      htmlPage(504),
    );

    // Concurrent callers coalesce into one WFS request.
    const [a, b] = await Promise.all([
      provisionalRanking.getProvisionalDay('temperature_max', '2026-12-30', startCall().deadline),
      provisionalRanking.getProvisionalDay('temperature_max', '2026-12-30', startCall().deadline),
    ]);
    expect(a.value.stations[0]?.value).toBe(8.1);
    expect(b.value.stations[0]?.value).toBe(8.1);
    expect(await measurementQueries(dwd.sent)).toEqual([
      {
        count: null,
        filter: 'ZEITSTEMPEL BETWEEN 2026-12-30T00:00:00Z AND 2026-12-30T23:50:00Z',
        layer: 'PT10M_T2M_X',
        method: 'GET',
        sortBy: null,
      },
    ]);

    // Still fresh at +9m59s: 0 extra requests.
    vi.advanceTimersByTime(9 * 60_000 + 59_000);
    const cached = await provisionalRanking.getProvisionalDay(
      'temperature_max',
      '2026-12-30',
      startCall().deadline,
    );
    expect(cached.stale).toBe(false);
    expect(dwd.sent).toHaveLength(1);

    // Past 10 min TTL: refreshes with 1 new request.
    vi.advanceTimersByTime(1000);
    const refreshed = await provisionalRanking.getProvisionalDay(
      'temperature_max',
      '2026-12-30',
      startCall().deadline,
    );
    expect(refreshed.value.stations[0]?.value).toBe(9.5);
    expect(dwd.sent).toHaveLength(2);

    // Past 10 min again with DWD failing: serves stale copy and records fallback on deadline.
    vi.advanceTimersByTime(10 * 60_000);
    const staleCall = startCall();
    const stale = await provisionalRanking.getProvisionalDay(
      'temperature_max',
      '2026-12-30',
      staleCall.deadline,
    );
    expect(stale.stale).toBe(true);
    expect(stale.refreshFailed).toBe(true);
    expect(stale.value.stations[0]?.value).toBe(9.5);
    expect(staleCall.deadline.fallbacks.has('measurements')).toBe(true);

    // Past 2 h keepOldForMs with DWD still failing: throws upstream_unavailable.
    vi.advanceTimersByTime(2 * 60 * 60_000);
    await expect(
      provisionalRanking.getProvisionalDay('temperature_max', '2026-12-30', startCall().deadline),
    ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });

  it('requests 06:00Z..05:50Z next day for precipitation and rejects wrong unit', async () => {
    dwd.answer(
      CLIMATE,
      measurementAnswer({ PT10M_RR: [] }),
      valuesAnswer('PT10M_T2M_X', [measured(1443, '2026-12-30T10:00:00', 280)], 'K'),
    );
    const rain = await provisionalRanking.getProvisionalDay(
      'precipitation',
      '2026-12-30',
      startCall().deadline,
    );
    expect(rain.value.stations).toEqual([]);
    expect(await measurementQueries(dwd.sent)).toMatchObject([
      {
        filter: 'ZEITSTEMPEL BETWEEN 2026-12-30T06:00:00Z AND 2026-12-31T05:50:00Z',
        layer: 'PT10M_RR',
      },
    ]);
    await expect(
      provisionalRanking.getProvisionalDay('temperature_max', '2026-12-30', startCall().deadline),
    ).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });

  it('aborts the WFS request when the caller cancels', async () => {
    dwd.answer(CLIMATE, never);
    const call = startCall();
    const loading = track(
      provisionalRanking.getProvisionalDay('temperature_max', '2026-12-30', call.deadline),
    );
    await pass(0);
    expect(dwd.sent).toHaveLength(1);
    call.cancel();
    await pass(0);
    expect(loading.status).toBe('rejected');
    expect(dwd.sent[0]?.request.signal.aborted).toBe(true);
  });
});
