/**
 * @fileoverview Values of one element at one station from DWD's climate map server: whole records of days, months and
 * years, and periods of hours and 10 minutes.
 * @module services/climate/station-record
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { allOf, between, equals, fetchRows } from '@/services/dwd/wfs.js';
import { stationCode } from '@/services/stations/station-ids.js';
import {
  type ClimateInterval,
  type ClimateLayer,
  convertValue,
  type ElementName,
  getClimateLayer,
  SERIES_BY_PROPERTY,
} from './elements.js';
import { parseQualityCode } from './quality.js';
import { RecordBuilder, type RecordValue, type SeriesRecord } from './series-record.js';
import { type StepRange, stampToStep, stepText } from './time-steps.js';

/** One series of one station. */
export interface StationSeries<Interval extends ClimateInterval = ClimateInterval> {
  readonly element: ElementName;
  readonly interval: Interval;
  /** With its prefix, such as `cdc:1443`. */
  readonly stationId: string;
}

/** Columns of a value in the layers of measurements. */
export const VALUE_COLUMNS = ['ZEITSTEMPEL', 'WERT', 'QUALITAET_BYTE', 'QUALITAET_NIVEAU'] as const;

/**
 * The value of a row, `undefined` for a row without one.
 * @throws McpError `upstream_changed` when a number is not one
 */
export function toRecordValue(
  row: Readonly<Record<(typeof VALUE_COLUMNS)[number], string>>,
  layer: ClimateLayer,
  interval: ClimateInterval,
): RecordValue | undefined {
  if (row.WERT === '') return;
  const value = Number(row.WERT);
  const flag = parseQualityCode(row.QUALITAET_BYTE);
  const level = parseQualityCode(row.QUALITAET_NIVEAU);
  if ([value, flag, level].some(Number.isNaN)) {
    throw upstreamChanged(`the row of ${row.ZEITSTEMPEL} has text in place of a number.`);
  }
  return {
    step: stampToStep(row.ZEITSTEMPEL, interval),
    value: convertValue(value, layer),
    ...(flag !== undefined && { flag }),
    ...(level !== undefined && { level }),
  };
}

/** Only the longest records, of 145 years of days, reach 1 MB. */
const MOST_RECORDS = 60;

/**
 * An old record is not served when DWD fails: beside a newer inventory its last days would look like a gap.
 * A key is the station's number, the series name and, for a period, its two ends, with spaces between them.
 */
const records = new SharedLoad<SeriesRecord>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: (key, deadline) => {
    const [code = '', property = '', from, to] = key.split(' ');
    const series = SERIES_BY_PROPERTY.get(property);
    if (!series) throw new Error(`${property} is not a series of the element table.`);
    const { element, interval } = series;
    const layer = getClimateLayer(element, interval);
    const ofStation = equals('SDO_CODE', code);
    return fetchRows(
      {
        columns: VALUE_COLUMNS,
        filter:
          from === undefined || to === undefined
            ? ofStation
            : allOf(ofStation, between('ZEITSTEMPEL', new Date(from), new Date(to))),
        layer: `CDC:${layer.property}` as `CDC:OBS_DEU_${string}`,
        source: 'measurements',
        unit: layer.sourceUnit,
      },
      (rows) => {
        const record = new RecordBuilder(interval);
        for (const row of rows) {
          const value = toRecordValue(row, layer, interval);
          if (value) record.add(value);
        }
        return record.build();
      },
      deadline,
    );
  },
  maxEntries: MOST_RECORDS,
  refresh: 'wait',
  source: 'measurements',
});

/**
 * Every day, month or year a station has of an element. A record without values says nothing about the reason: ask
 * `coverage.ts`.
 * @throws McpError `element_not_in_interval` when DWD has no such series
 */
export async function getStationRecord(
  { element, interval, stationId }: StationSeries<'day' | 'month' | 'year'>,
  deadline: Deadline,
): Promise<SeriesRecord> {
  const { property } = getClimateLayer(element, interval);
  const { value } = await records.get(`${stationCode(stationId)} ${property}`, deadline);
  return value;
}

/**
 * The hours or 10 minutes of a period. More than a year of hours comes from `hourly-archive.ts`.
 * @throws McpError `element_not_in_interval` when DWD has no such series
 */
export async function getStationPeriod(
  { element, interval, stationId }: StationSeries<'10min' | 'hour'>,
  period: StepRange,
  deadline: Deadline,
): Promise<SeriesRecord> {
  const { property } = getClimateLayer(element, interval);
  const from = stepText(period.from, interval);
  const to = stepText(period.to, interval);
  const key = `${stationCode(stationId)} ${property} ${from} ${to}`;
  const { value } = await records.get(key, deadline);
  return value;
}
