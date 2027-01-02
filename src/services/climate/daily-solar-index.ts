/**
 * @fileoverview Daily global radiation station list (`ST_Tageswerte_Beschreibung_Stationen.txt`)
 * and span merging with WFS `OBS_DEU_PT10M_RAD-G`, shared between daily-solar reading and station
 * inventories.
 * @module services/climate/daily-solar-index
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwd } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import { CLIMATE_INDEX } from '@/services/stations/index-lifetimes.js';
import type { Inventory, RecordSpan } from '@/services/stations/inventory.js';
import { climateStationId } from '@/services/stations/station-ids.js';
import { isCalendarDate } from '@/services/time/calendar-date.js';

export const DAILY_SOLAR_ROOT = '/climate_environment/CDC/observations_germany/climate/daily/solar';
export const DAILY_SOLAR_STATION_LIST_PATH = `${DAILY_SOLAR_ROOT}/ST_Tageswerte_Beschreibung_Stationen.txt`;

/**
 * Daily-solar-only stations without 10-minute WFS `RAD-G` (e.g. Bochum `cdc:7365`) update monthly
 * and lag 31–35+ days behind wall clock; give them the same 62-day reporting window as monthly data.
 */
export const DAILY_SOLAR_REPORTING_DAYS = 62;

const SOURCE = 'daily_solar';

/** Fixed-width row of `ST_Tageswerte_Beschreibung_Stationen.txt` (no `Abgabe` column). Linear-time regex. */
const DAILY_SOLAR_ROW =
  /^(\d{5})\s+(\d{8})\s+(\d{8})\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\S/;
const RULE_LINE = /^-[-\s]+$/;
const DATE_STAMP = /^(\d{4})(\d{2})(\d{2})$/;

/** Parses a `YYYYMMDD` date stamp from DWD daily solar files into `YYYY-MM-DD`. */
export function parseSolarDate(raw: string, context: string): string {
  const match = DATE_STAMP.exec(raw);
  const date = match ? `${match[1]}-${match[2]}-${match[3]}` : '';
  if (!match || !isCalendarDate(date)) {
    throw upstreamChanged(`${context} has the unknown date "${raw}".`);
  }
  return date;
}

/**
 * Parses `ST_Tageswerte_Beschreibung_Stationen.txt` (decoded as Latin-1). Unlike hourly archive
 * station lists, this table has no `Abgabe` column and matches the directory's ZIPs 1:1.
 */
export function parseDailySolarStationList(
  text: string,
  path = DAILY_SOLAR_STATION_LIST_PATH,
): Inventory {
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const [header = '', rule = '', ...body] = lines;
  if (
    !header.includes('Stations_id') ||
    !header.includes('von_datum') ||
    !header.includes('bis_datum') ||
    !RULE_LINE.test(rule.trimEnd())
  ) {
    throw upstreamChanged(`${path} has an unexpected header.`);
  }
  const spans = new Map<string, RecordSpan>();
  for (const line of body) {
    const trimmed = line.trimEnd();
    if (trimmed === '') continue;
    const match = DAILY_SOLAR_ROW.exec(trimmed);
    if (!match) {
      throw upstreamChanged(`${path} has a station row in an unknown form.`);
    }
    const [, station = '', fromRaw = '', toRaw = ''] = match;
    const first = parseSolarDate(fromRaw, 'the daily solar station list');
    const last = parseSolarDate(toRaw, 'the daily solar station list');
    if (first > last) {
      throw upstreamChanged(`${path} has a station row whose start ${fromRaw} is after ${toRaw}.`);
    }
    spans.set(climateStationId(station), { first, last });
  }
  if (spans.size === 0) throw upstreamChanged(`${path} has no usable station.`);
  return spans;
}

const dailySolarStations = new SharedLoad<Inventory>({
  ...CLIMATE_INDEX,
  load: async (_key, deadline) => {
    const text = await fetchDwd(
      {
        limit: 'text_file',
        parse: (body) => body.latin1(),
        path: DAILY_SOLAR_STATION_LIST_PATH,
        source: SOURCE,
      },
      deadline,
    );
    return parseDailySolarStationList(text, DAILY_SOLAR_STATION_LIST_PATH);
  },
  maxEntries: 1,
  reportRefreshFailure: true,
  source: SOURCE,
});

/** Stations listed in `ST_Tageswerte_Beschreibung_Stationen.txt`, by `cdc:` id. */
export async function getDailySolarStationList(deadline: Deadline): Promise<Inventory> {
  const { value } = await dailySolarStations.get('list', deadline);
  return value;
}

/**
 * Merges a station's daily-solar file span with its WFS `OBS_DEU_PT10M_RAD-G` span into a single
 * daily `RecordSpan`. File-only stations carry {@link DAILY_SOLAR_REPORTING_DAYS}; WFS-backed
 * stations use the standard daily reporting window.
 */
export function mergeDailySolarSpan(
  fileSpan: RecordSpan | undefined,
  wfsSpan: RecordSpan | undefined,
): RecordSpan | undefined {
  if (!wfsSpan) {
    return fileSpan ? { ...fileSpan, reportingDays: DAILY_SOLAR_REPORTING_DAYS } : undefined;
  }
  const wfsFirst = wfsSpan.first.slice(0, 10);
  const wfsLast = wfsSpan.last.slice(0, 10);
  if (!fileSpan) return { first: wfsFirst, last: wfsLast };
  let first = fileSpan.first;
  if (wfsFirst < first) first = wfsFirst;
  let last = fileSpan.last;
  if (wfsLast > last) last = wfsLast;
  return { first, last };
}

/** Deduplicates `ST_Tageswerte_Beschreibung_Stationen.txt` and WFS `OBS_DEU_PT10M_RAD-G` into one daily inventory. */
export function mergeDailySolarInventory(fileSpans: Inventory, wfsSpans: Inventory): Inventory {
  const merged = new Map<string, RecordSpan>();
  for (const [id, fileSpan] of fileSpans) {
    const combined = mergeDailySolarSpan(fileSpan, wfsSpans.get(id));
    if (combined) merged.set(id, combined);
  }
  for (const [id, wfsSpan] of wfsSpans) {
    if (merged.has(id)) continue;
    const combined = mergeDailySolarSpan(undefined, wfsSpan);
    if (combined) merged.set(id, combined);
  }
  return merged;
}
