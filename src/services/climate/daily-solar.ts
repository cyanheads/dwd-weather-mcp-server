/**
 * @fileoverview Daily global radiation (`global_radiation`, interval `day`): reads DWD's flat
 * `daily/solar/` station list and ZIP archives (`tageswerte_ST_{00000}_row.zip`, `FG_STRAHL`), and
 * aggregates 144-slot UTC days (`00:00`–`23:50`) from WFS `CDC:OBS_DEU_PT10M_RAD-G` after a station's
 * last valid file day or for stations without a daily file.
 * @module services/climate/daily-solar
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { upstreamChanged, upstreamUnavailable } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { allOf, between, equals, fetchRows } from '@/services/dwd/wfs.js';
import { readZip } from '@/services/dwd/zip.js';
import type { Inventory, RecordSpan } from '@/services/stations/inventory.js';
import { fileNumber, stationCode } from '@/services/stations/station-ids.js';
import { DAILY_SOLAR_ROOT, getDailySolarStationList, parseSolarDate } from './daily-solar-index.js';
import { convertValue, getClimateLayer, getWfsClimateLayer } from './elements.js';
import { isDoubtful, parseQualityCode } from './quality.js';
import type { SeriesReading } from './read-series.js';
import { emptyRecord, RecordBuilder, type SeriesRecord, sliceRecord } from './series-record.js';
import { VALUE_COLUMNS } from './station-record.js';
import {
  countSteps,
  dateToStep,
  intersectSteps,
  type StepRange,
  stampToStep,
  stepInstant,
  stepText,
  toStep,
} from './time-steps.js';

export {
  DAILY_SOLAR_REPORTING_DAYS,
  DAILY_SOLAR_ROOT,
  DAILY_SOLAR_STATION_LIST_PATH,
  getDailySolarStationList,
  mergeDailySolarInventory,
  mergeDailySolarSpan,
  parseDailySolarStationList,
} from './daily-solar-index.js';

/** Maximum number of WFS 10-minute days aggregated per call, across all stations. */
export const MAX_WFS_SOLAR_DAYS = 31;

/** Complete UTC day of 10-minute values (`00:00` through `23:50`, DST days included). */
const TEN_MINUTES_PER_DAY = 144;

const SOURCE = 'daily_solar';

/**
 * Parses `tageswerte_ST_{00000}_row.zip`, converting valid `FG_STRAHL` rows (`J/cm²`) to `Wh/m²`
 * using exact `25/9` to 1 decimal and keeping `QN_592` as control level (no quality flag).
 */
export function parseDailySolarZip(archive: Uint8Array, station: string): SeriesRecord {
  const [product] = readZip(archive, 'hourly_zip', (name) => name.startsWith('produkt_st_tag_'));
  if (!product) throw upstreamChanged('the daily solar archive has no file of daily values.');
  const layer = getClimateLayer('global_radiation', 'day');
  const record = new RecordBuilder('day');
  const text = new TextDecoder('latin1').decode(product.bytes);
  for (const row of readDelimited(text, ';', [
    'STATIONS_ID',
    'MESS_DATUM',
    'QN_592',
    'FG_STRAHL',
  ])) {
    const isOfStation = Number(row.STATIONS_ID) === Number(station);
    const date = parseSolarDate(row.MESS_DATUM, 'a daily solar file');
    const level = parseQualityCode(row.QN_592);
    const raw = Number(row.FG_STRAHL);
    if (!isOfStation || !Number.isFinite(raw) || Number.isNaN(level)) {
      throw upstreamChanged(
        `the row of ${row.MESS_DATUM} in a daily solar archive has an unknown form.`,
      );
    }
    if (raw === -999) continue;
    record.add({
      step: dateToStep(date, 'day'),
      value: convertValue(raw, layer),
      ...(level !== undefined && { level }),
    });
  }
  return record.build();
}

const dailySolarFiles = new SharedLoad<SeriesRecord | undefined>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: (station, deadline) =>
    fetchDwdIfPresent(
      {
        limit: 'hourly_zip',
        parse: ({ bytes }) => parseDailySolarZip(bytes, station),
        path: `${DAILY_SOLAR_ROOT}/tageswerte_ST_${station}_row.zip`,
        source: SOURCE,
      },
      deadline,
    ),
  maxEntries: 60,
  refresh: 'wait',
  reportRefreshFailure: true,
  source: SOURCE,
});

/** Reads a station's daily solar ZIP (`undefined` when DWD has none for the station). */
export async function getDailySolarFile(
  stationId: string,
  deadline: Deadline,
): Promise<SeriesRecord | undefined> {
  const { value } = await dailySolarFiles.get(fileNumber(stationId), deadline);
  return value;
}

/**
 * Aggregates raw WFS `OBS_DEU_PT10M_RAD-G` rows (`J/cm²`) into UTC days (`00:00`–`23:50`).
 * Requires all 144 unique slots present and non-doubtful; sums raw unrounded `J/cm²` first and
 * converts once (`× 10000 / 3600`, 1 decimal). Any missing or doubtful (`5`/`7`) slot omits the day.
 */
export function aggregateDailySolarRows(
  rows: Iterable<Readonly<Record<(typeof VALUE_COLUMNS)[number], string>>>,
  period: StepRange,
): SeriesRecord {
  const dayLayer = getClimateLayer('global_radiation', 'day');
  const byDay = new Map<
    number,
    Map<number, { readonly doubtful: boolean; readonly raw: number }>
  >();
  for (const row of rows) {
    if (row.WERT === '') continue;
    const raw = Number(row.WERT);
    const flag = parseQualityCode(row.QUALITAET_BYTE);
    const level = parseQualityCode(row.QUALITAET_NIVEAU);
    if (!Number.isFinite(raw) || Number.isNaN(flag) || Number.isNaN(level)) {
      throw upstreamChanged(`the row of ${row.ZEITSTEMPEL} has text in place of a number.`);
    }
    const step10m = stampToStep(row.ZEITSTEMPEL, '10min');
    const dayStep = Math.floor(step10m / TEN_MINUTES_PER_DAY);
    if (dayStep < period.from || dayStep > period.to) continue;
    let slots = byDay.get(dayStep);
    if (!slots) {
      slots = new Map();
      byDay.set(dayStep, slots);
    }
    slots.set(step10m, { doubtful: isDoubtful(flag), raw });
  }
  const record = new RecordBuilder('day');
  for (let dayStep = period.from; dayStep <= period.to; dayStep++) {
    const slots = byDay.get(dayStep);
    if (!slots || slots.size !== TEN_MINUTES_PER_DAY) continue;
    let rawSum = 0;
    let hasDoubtful = false;
    for (const slot of slots.values()) {
      if (slot.doubtful) {
        hasDoubtful = true;
        break;
      }
      rawSum += slot.raw;
    }
    if (hasDoubtful) continue;
    record.add({ step: dayStep, value: convertValue(rawSum, dayLayer) });
  }
  return record.build();
}

const wfsDailyTails = new SharedLoad<SeriesRecord>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: (key, deadline) => {
    const [code = '', fromDate = '', toDate = ''] = key.split(' ');
    const period: StepRange = { from: dateToStep(fromDate, 'day'), to: dateToStep(toDate, 'day') };
    const layer = getWfsClimateLayer('global_radiation', '10min');
    const firstSlot = period.from * TEN_MINUTES_PER_DAY;
    const lastSlot = period.to * TEN_MINUTES_PER_DAY + (TEN_MINUTES_PER_DAY - 1);
    return fetchRows(
      {
        columns: VALUE_COLUMNS,
        filter: allOf(
          equals('SDO_CODE', code),
          between('ZEITSTEMPEL', stepInstant(firstSlot, '10min'), stepInstant(lastSlot, '10min')),
        ),
        layer: `CDC:${layer.property}`,
        source: 'measurements',
        unit: layer.sourceUnit,
      },
      (rows) => aggregateDailySolarRows(rows, period),
      deadline,
    );
  },
  maxEntries: 60,
  refresh: 'wait',
  source: 'measurements',
});

function dailySolarPeriodTooLong(tailRange: StepRange, days: number): McpError {
  const from = stepText(tailRange.from, 'day');
  const to = stepText(tailRange.to, 'day');
  return new McpError(
    JsonRpcErrorCode.ValidationError,
    `${from} to ${to} requires ${days} WFS-aggregated days of global_radiation, over the maximum of ${MAX_WFS_SOLAR_DAYS} days per call.`,
    {
      days,
      max_days: MAX_WFS_SOLAR_DAYS,
      reason: 'period_too_long',
      recovery: {
        hint: `Ask for at most ${MAX_WFS_SOLAR_DAYS} days of WFS-aggregated daily global_radiation per call, or query dates covered by a station's daily solar file.`,
      },
    },
  );
}

export interface DailySolarReadRequest {
  /** Loads WFS `OBS_DEU_PT10M_RAD-G` inventory lazily only when a WFS tail may be needed. */
  readonly getWfsInventory: () => Promise<Inventory | undefined>;
  readonly period: StepRange;
  readonly stationId: string;
}

/**
 * Reads daily `global_radiation` for one station over `period`: uses `tageswerte_ST_*_row.zip` up
 * to its last valid `FG_STRAHL` day, then aggregates UTC 144-slot WFS `OBS_DEU_PT10M_RAD-G` tails
 * (capped at {@link MAX_WFS_SOLAR_DAYS} days per call). Never pulls `10_minutes/solar/now/` rows.
 * @throws McpError `period_too_long` when more than 31 WFS-aggregated days are required
 */
export async function readDailySolar(
  { getWfsInventory, period, stationId }: DailySolarReadRequest,
  deadline: Deadline,
): Promise<SeriesReading> {
  const fileStations = await ifReadable(getDailySolarStationList(deadline));
  const fileSpan = fileStations?.get(stationId);
  const shouldReadFile =
    fileStations === undefined ||
    (fileSpan !== undefined && period.from <= toStep(fileSpan.last, 'day'));

  const fileRecord = shouldReadFile ? await getDailySolarFile(stationId, deadline) : undefined;
  if (fileSpan !== undefined && shouldReadFile && fileRecord === undefined) {
    dailySolarFiles.drop(fileNumber(stationId));
    throw upstreamUnavailable(
      `DWD's daily solar archive for station ${stationId} could not be read.`,
      { source: SOURCE, status: 404 },
    );
  }
  const lastValidFileDay =
    fileRecord !== undefined
      ? fileRecord.steps.at(-1)
      : fileSpan !== undefined
        ? toStep(fileSpan.last, 'day')
        : undefined;
  const rawTailStart =
    lastValidFileDay !== undefined ? Math.max(period.from, lastValidFileDay + 1) : period.from;

  let wfsInventory: Inventory | undefined;
  let wfsSpan: RecordSpan | undefined;
  let wfsRecord: SeriesRecord | undefined;
  if (rawTailStart <= period.to) {
    wfsInventory = await getWfsInventory();
    let tailRange: StepRange;
    if (wfsInventory !== undefined) {
      wfsSpan = wfsInventory.get(stationId);
      tailRange = wfsSpan
        ? intersectSteps(
            { from: rawTailStart, to: period.to },
            {
              from: toStep(wfsSpan.first.slice(0, 10), 'day'),
              to: toStep(wfsSpan.last.slice(0, 10), 'day'),
            },
          )
        : { from: 1, to: 0 };
    } else {
      tailRange = { from: rawTailStart, to: period.to };
    }
    const tailDays = countSteps(tailRange);
    if (tailDays > MAX_WFS_SOLAR_DAYS) {
      throw dailySolarPeriodTooLong(tailRange, tailDays);
    }
    if (tailDays > 0) {
      const key = `${stationCode(stationId)} ${stepText(tailRange.from, 'day')} ${stepText(tailRange.to, 'day')}`;
      const { value } = await wfsDailyTails.get(key, deadline);
      wfsRecord = value;
    }
  }

  const fileInPeriod = fileRecord ? sliceRecord(fileRecord, period).steps.length : 0;
  const wfsInPeriod = wfsRecord ? sliceRecord(wfsRecord, period).steps.length : 0;
  const fileCoversPeriod =
    fileRecord !== undefined &&
    (fileInPeriod > 0 || lastValidFileDay === undefined || period.from <= lastValidFileDay);
  const hasFile = fileInPeriod > 0 || (wfsInPeriod === 0 && fileCoversPeriod);
  const hasWfs = wfsInPeriod > 0 || (fileInPeriod === 0 && wfsRecord !== undefined);
  const source =
    hasFile && hasWfs
      ? 'wfs_and_files'
      : hasWfs
        ? 'wfs'
        : fileRecord !== undefined
          ? 'files'
          : 'wfs';

  // When a daily ZIP has trailing `-999` rows and WFS has (or may have) values between the ZIP's
  // last valid day and `period.from`, omit pre-gap file steps so coverage does not walk across
  // unqueried WFS months and claim they are empty.
  const hasUnqueriedWfsBeforePeriod =
    lastValidFileDay !== undefined &&
    period.from > lastValidFileDay + 1 &&
    (wfsInventory === undefined ||
      (wfsSpan !== undefined &&
        toStep(wfsSpan.last.slice(0, 10), 'day') > lastValidFileDay &&
        toStep(wfsSpan.first.slice(0, 10), 'day') < period.from));
  const usableFileRecord =
    fileInPeriod === 0 && hasUnqueriedWfsBeforePeriod ? undefined : fileRecord;

  if (usableFileRecord && wfsRecord) {
    const builder = new RecordBuilder('day');
    builder.addAll(usableFileRecord);
    builder.addAll(wfsRecord);
    return { record: builder.build(), source };
  }
  return { record: usableFileRecord ?? wfsRecord ?? emptyRecord('day'), source };
}
