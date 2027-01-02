/**
 * @fileoverview Nationwide provisional daily aggregates built while streaming 10-minute WFS rows. Only compact
 * per-station aggregates are cached (~10 min TTL), shared across all state, order, limit, and offset queries for the
 * same element and day without retaining raw CSV text or individual 10-minute rows.
 * @module services/climate/provisional-ranking
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad, type SharedValue } from '@/services/dwd/shared-load.js';
import { between, fetchRows } from '@/services/dwd/wfs.js';
import { climateStationId } from '@/services/stations/station-ids.js';
import { getWfsClimateLayer } from './elements.js';
import {
  hasProvisional,
  type ProvisionalElement,
  provisionalDayPeriod,
  STEPS_PER_DAY,
  summarizeProvisional,
} from './provisional.js';
import { isDoubtful, parseQualityCode } from './quality.js';
import { type StepRange, stampToStep, stepInstant } from './time-steps.js';

const TEN_MINUTE_COLUMNS = [
  'SDO_CODE',
  'SDO_NAME',
  'ZEITSTEMPEL',
  'WERT',
  'QUALITAET_BYTE',
] as const;

export type ProvisionalRowInput = Readonly<Record<(typeof TEN_MINUTE_COLUMNS)[number], string>>;

/** Compact daily summary for one station, kept in cache. */
export interface ProvisionalStationAggregate {
  /** Newest usable 10-minute step reported by this station within the day window. */
  readonly lastStep: number;
  readonly stationId: string;
  readonly stationName: string;
  /** Distinct usable 10-minute steps (1..144) contributing to `value`. */
  readonly usableCount: number;
  /** Aggregate in DWD's storage unit (°C, mm rounded to 0.1 mm, or m/s). */
  readonly value: number;
}

/** Compact cached payload for one `(element, date)` pair. */
export interface ProvisionalDay {
  readonly date: string;
  readonly element: ProvisionalElement;
  /** 144 ten-minute steps covering `date`, both ends included. */
  readonly period: StepRange;
  /** Stations with at least one usable 10-minute value, sorted by `stationId`. */
  readonly stations: readonly ProvisionalStationAggregate[];
}

interface Accumulator {
  name: string;
  /** 144 slots indexed by `step - period.from`; `NaN` marks absent or doubtful-overwritten slots. */
  readonly slots: Float64Array;
}

const STATION_CODE = /^\d+$/;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const MB = 1_000_000;
/** Conservative upper bound per cached station aggregate object in memory. */
const BYTES_PER_STATION = 250;

const provisionalDays = new SharedLoad<ProvisionalDay>({
  freshUntil: freshFor(10 * MINUTE_MS),
  keepOldForMs: 2 * HOUR_MS,
  load: (key, deadline) => {
    const [element = '', date = ''] = key.split(' ');
    if (!hasProvisional(element) || !date) {
      throw new Error(`Invalid provisional ranking key: ${key}`);
    }
    return loadProvisionalDay(element, date, deadline);
  },
  maxEntries: 20,
  maxSize: {
    bytes: 10 * MB,
    sizeOf: ({ stations }) => stations.length * BYTES_PER_STATION,
  },
  refresh: 'wait',
  reportRefreshFailure: true,
  source: 'measurements',
});

/** Loads or returns the cached compact per-station aggregates for `(element, date)`. */
export function getProvisionalDay(
  element: ProvisionalElement,
  date: string,
  deadline: Deadline,
): Promise<SharedValue<ProvisionalDay>> {
  return provisionalDays.get(`${element} ${date}`, deadline);
}

function loadProvisionalDay(
  element: ProvisionalElement,
  date: string,
  deadline: Deadline,
): Promise<ProvisionalDay> {
  const { property, sourceUnit } = getWfsClimateLayer(element, '10min');
  const period = provisionalDayPeriod(element, date);
  return fetchRows(
    {
      columns: TEN_MINUTE_COLUMNS,
      filter: between(
        'ZEITSTEMPEL',
        stepInstant(period.from, '10min'),
        stepInstant(period.to, '10min'),
      ),
      layer: `CDC:${property}`,
      source: 'measurements',
      unit: sourceUnit,
    },
    (rows) => aggregateProvisionalRows(rows, element, date, period),
    deadline,
  );
}

/**
 * Aggregates streamed 10-minute WFS rows into compact per-station daily summaries. Deduplicates repeated timestamps per
 * station (last row wins, including a doubtful row clearing an earlier sound value at the same step), verifies every
 * timestamp lies inside `period`, skips empty `WERT` rows, and excludes quality flags 5 and 7.
 * @throws McpError `upstream_changed` on out-of-window stamps or unreadable numbers/codes
 */
export function aggregateProvisionalRows(
  rows: Iterable<ProvisionalRowInput>,
  element: ProvisionalElement,
  date: string,
  period: StepRange,
): ProvisionalDay {
  const byStation = new Map<string, Accumulator>();
  for (const row of rows) {
    const step = stampToStep(row.ZEITSTEMPEL, '10min');
    const slot = step - period.from;
    if (slot < 0 || slot >= STEPS_PER_DAY) {
      throw upstreamChanged(
        `a value is stamped ${row.ZEITSTEMPEL}, which is outside the day ${date}.`,
      );
    }
    if (row.WERT === '') continue;
    const value = Number(row.WERT);
    const flag = parseQualityCode(row.QUALITAET_BYTE);
    if (!STATION_CODE.test(row.SDO_CODE) || !Number.isFinite(value) || Number.isNaN(flag)) {
      throw upstreamChanged(`a value of station ${row.SDO_CODE} cannot be read.`);
    }
    let entry = byStation.get(row.SDO_CODE);
    if (!entry) {
      const slots = new Float64Array(STEPS_PER_DAY);
      slots.fill(Number.NaN);
      entry = { name: row.SDO_NAME, slots };
      byStation.set(row.SDO_CODE, entry);
    } else {
      entry.name = row.SDO_NAME;
    }
    entry.slots[slot] = isDoubtful(flag) ? Number.NaN : value;
  }

  const stations: ProvisionalStationAggregate[] = [];
  for (const [code, { name, slots }] of byStation) {
    const usable: number[] = [];
    let lastSlot = -1;
    for (let slot = 0; slot < STEPS_PER_DAY; slot++) {
      const reading = slots[slot];
      if (reading !== undefined && !Number.isNaN(reading)) {
        usable.push(reading);
        lastSlot = slot;
      }
    }
    if (usable.length === 0) continue;
    stations.push({
      lastStep: period.from + lastSlot,
      stationId: climateStationId(code),
      stationName: name,
      usableCount: usable.length,
      value: summarizeProvisional(element, usable),
    });
  }
  stations.sort((a, b) => a.stationId.localeCompare(b.stationId));
  return { date, element, period, stations };
}
