/**
 * @fileoverview Hourly values from DWD's archive files, for periods too long for its climate map server. A station has one
 * file that ends with a past year and one for about the last 500 days, for each group of elements.
 * @module services/climate/hourly-archive
 */

import { setImmediate } from 'node:timers/promises';
import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwdDirectory, fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { elementNotInInterval, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { readZip } from '@/services/dwd/zip.js';
import { DAILY_LIST } from '@/services/stations/index-lifetimes.js';
import type { RecordSpan } from '@/services/stations/inventory.js';
import { stationCode } from '@/services/stations/station-ids.js';
import { convertValue, type ElementName, getClimateLayer } from './elements.js';
import { parseQualityCode } from './quality.js';
import { RecordBuilder, type RecordValue, type SeriesRecord } from './series-record.js';
import { type StepRange, toStep } from './time-steps.js';

/** Folder of a group, the letters in its file names, and the column of each element. */
interface ArchiveGroup {
  readonly code: string;
  readonly columns: Partial<Record<ElementName, string>>;
  readonly folder: string;
}

const GROUPS: readonly ArchiveGroup[] = [
  {
    folder: 'air_temperature',
    code: 'TU',
    columns: { temperature: 'TT_TU', humidity: 'RF_TU' },
  },
  { folder: 'dew_point', code: 'TD', columns: { dew_point: 'TD' } },
  { folder: 'precipitation', code: 'RR', columns: { precipitation: 'R1' } },
  { folder: 'sun', code: 'SD', columns: { sunshine: 'SD_SO' } },
  { folder: 'wind', code: 'FF', columns: { wind_speed: 'F', wind_direction: 'D' } },
  {
    folder: 'pressure',
    code: 'P0',
    columns: { pressure_sea_level: 'P', pressure_station: 'P0' },
  },
  { folder: 'cloudiness', code: 'N', columns: { cloud_cover: 'V_N' } },
  {
    folder: 'soil_temperature',
    code: 'EB',
    columns: {
      soil_temperature_5cm: 'V_TE005',
      soil_temperature_10cm: 'V_TE010',
      soil_temperature_20cm: 'V_TE020',
      soil_temperature_50cm: 'V_TE050',
      soil_temperature_100cm: 'V_TE100',
    },
  },
];

const ROOT = '/climate_environment/CDC/observations_germany/climate/hourly';
const HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = HOURS * HOUR_MS;

/** `stundenwerte_TU_03987_18930101_20251231_hist.zip`; the dates in the name change once a year. */
const PAST_FILE = /^stundenwerte_[A-Z0-9]+_(?<station>\d{5})_\d{8}_\d{8}_hist\.zip$/;

/** Names of the files up to a past year, by five-digit station number. A key is the folder of a group. */
const pastFiles = new SharedLoad<ReadonlyMap<string, string>>({
  ...DAILY_LIST,
  load: async (folder, deadline) => {
    const path = `${ROOT}/${folder}/historical/`;
    const names = await fetchDwdDirectory({ path, source: 'hourly_archive' }, deadline);
    const byStation = new Map(
      names.flatMap((name): [string, string][] => {
        const station = PAST_FILE.exec(name)?.groups?.station;
        return station === undefined ? [] : [[station, name]];
      }),
    );
    if (byStation.size === 0) throw upstreamChanged(`${path} has no archive file.`);
    return byStation;
  },
  maxEntries: GROUPS.length,
  source: 'hourly_archive',
});

/**
 * Archives as DWD packed them, by path; `undefined` where a station has none. They are 0.1 to 11 MB, and about nine times
 * that when expanded, so they are kept packed.
 */
const archives = new SharedLoad<Uint8Array | undefined>({
  freshUntil: (loadedAt, path) =>
    path.endsWith('_akt.zip') ? nextClimateUpdate(loadedAt) : freshFor(DAY_MS)(loadedAt),
  keepOldForMs: 0,
  load: (path, deadline) =>
    fetchDwdIfPresent(
      { limit: 'hourly_zip', parse: ({ bytes }) => bytes, path, source: 'hourly_archive' },
      deadline,
    ),
  maxEntries: 12,
  // DWD's file server took over a minute for 6 MB at times. A caller who asks again joins the same download.
  mostLoadMs: 3 * 60 * 1000,
  refresh: 'wait',
  source: 'hourly_archive',
});

export interface ArchivedSeries {
  /** Hours of the period that the files hold and the inventory does not list. DWD's files can keep withdrawn values. */
  readonly outsideRecord: number;
  /** Has levels but no flags: the files carry none. */
  readonly record: SeriesRecord;
}

/**
 * Hours of a period from the archive files. Where both files have an hour, the recent one counts.
 * @param span the station's series in the inventory; values outside it are counted and left out
 * @returns `undefined` when DWD keeps no file of the series, which says nothing about its values
 */
export async function readHourlyArchive(
  { element, stationId }: { element: ElementName; stationId: string },
  { period, span }: { period: StepRange; span: RecordSpan },
  deadline: Deadline,
): Promise<ArchivedSeries | undefined> {
  const { code, column, folder } = findColumn(element);
  const station = stationCode(stationId).padStart(5, '0');
  const readPast = async () => {
    const { value: names } = await pastFiles.get(folder, deadline);
    const name = names.get(station);
    return name === undefined
      ? undefined
      : archives.get(`${ROOT}/${folder}/historical/${name}`, deadline);
  };
  const recentPath = `${ROOT}/${folder}/recent/stundenwerte_${code}_${station}_akt.zip`;
  const [past, recent] = await Promise.all([readPast(), archives.get(recentPath, deadline)]);
  const files = [past?.value, recent.value].filter((file) => file !== undefined);
  if (files.length === 0) return;

  const life = { from: toStep(span.first, 'hour'), to: toStep(span.last, 'hour') };
  const layer = getClimateLayer(element, 'hour');
  const record = new RecordBuilder('hour');
  const outside = new Set<number>();
  for (const file of files) {
    const take = ({ level, step, value }: RecordValue) => {
      if (step < life.from || step > life.to) outside.add(step);
      else {
        record.add({
          step,
          value: convertValue(value, layer),
          ...(level !== undefined && { level }),
        });
      }
    };
    await readHours(file, { column, period, station, take }, deadline.signal);
  }
  return { outsideRecord: outside.size, record: record.build() };
}

function findColumn(element: ElementName): { code: string; column: string; folder: string } {
  for (const { code, columns, folder } of GROUPS) {
    const column = columns[element];
    if (column !== undefined) return { code, column, folder };
  }
  throw elementNotInInterval(`DWD has no hourly archive of ${element}.`, {
    element,
    interval: 'hour',
  });
}

const STAMP = /^(\d{4})(\d{2})(\d{2})(\d{2})$/;
const DATE = /^(\d{4})(\d{2})(\d{2})$/;

/** So many rows are read before other calls get a turn. A file has up to 1.2 million. */
const ROWS_PER_TURN = 50_000;

/** Hands over the values of one column in a period, in UTC and in DWD's unit. `-999` stands for a missing one. */
async function readHours(
  archive: Uint8Array,
  {
    column,
    period,
    station,
    take,
  }: {
    column: string;
    period: StepRange;
    station: string;
    take: (hour: RecordValue) => void;
  },
  signal: AbortSignal,
): Promise<void> {
  const files = new Map<'clock' | 'values', string>();
  for (const { bytes, name } of readZip(archive, 'hourly_zip', (name) => kindOf(name) !== null)) {
    const kind = kindOf(name);
    if (kind) files.set(kind, new TextDecoder().decode(bytes));
  }
  const text = files.get('values');
  if (text === undefined) throw upstreamChanged('an archive has no file of hourly values.');
  const clock = readClock(files.get('clock') ?? '', column);

  const header = text.slice(0, text.indexOf('\n')).split(';');
  // `QN_9`, `QN_3` and so on, by group.
  const levelColumn = header.map((name) => name.trim()).find((name) => name.startsWith('QN'));
  if (!levelColumn) throw upstreamChanged('the column with the quality level is missing.');

  let count = 0;
  for (const row of readDelimited(text, ';', ['STATIONS_ID', 'MESS_DATUM', levelColumn, column])) {
    if (++count % ROWS_PER_TURN === 0) {
      await setImmediate();
      signal.throwIfAborted();
    }
    const [, year, month, day, hour] = STAMP.exec(row.MESS_DATUM ?? '') ?? [];
    const stamped = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour)) / HOUR_MS;
    const step = clock.toUtc(stamped);
    const value = Number(row[column]);
    const level = parseQualityCode(row[levelColumn] ?? '');
    if (Number(row.STATIONS_ID) !== Number(station) || [step, value, level].some(Number.isNaN)) {
      throw upstreamChanged(`the row of ${row.MESS_DATUM} in an archive has an unknown form.`);
    }
    if (step < period.from || step > period.to || value === -999) continue;
    take({ step, value, ...(level !== undefined && { level }) });
  }
}

function kindOf(name: string): 'clock' | 'values' | null {
  if (name.startsWith('produkt_')) return 'values';
  return name.startsWith('Metadaten_Parameter_') && name.endsWith('.txt') ? 'clock' : null;
}

/**
 * The clock behind the stamps of a column. The files keep the one each value was recorded in: mostly Central European Time
 * until some year between 1991 and 2004, which differs by station and element, and UTC after. DWD's map server gives the
 * same values in UTC. Sunshine in true solar time stays as it is in both.
 *
 * The archive says so itself, in rows by element and date. The latest one that has begun holds, also where an older one
 * runs on beside it: read like this, the soil temperatures of 2001 to 2004 follow an even daily course.
 * @returns `toUtc`, which turns the hour as stamped into the hour in UTC
 */
function readClock(text: string, column: string): { toUtc: (stamped: number) => number } {
  const rows = text.split('\n').filter((line) => line.trimEnd().endsWith('eor;'));
  const changes: { firstHour: number; isCentralEuropean: boolean }[] = [];
  const columns = ['Von_Datum', 'Parameter', SOURCE, 'Zusatz-Info'] as const;
  for (const row of readDelimited(`${rows.join('\n')}\n`, ';', columns)) {
    if (row.Parameter !== column) continue;
    const [, year, month, day] = DATE.exec(row.Von_Datum) ?? [];
    const firstDay = Date.UTC(Number(year), Number(month) - 1, Number(day)) / DAY_MS;
    // Soil temperature names its clock in the description of the readings.
    const clock = /UTC|MEZ|WOZ/.test(row['Zusatz-Info']) ? row['Zusatz-Info'] : row[SOURCE];
    changes.push({
      // The value stamped 00:00 belongs to the day before.
      firstHour: firstDay * HOURS + 1,
      // Weather reports (SYNOP) are made in UTC. For the East German ones of wind the archive says otherwise, but their
      // values agree hour by hour with the reports themselves, which DWD publishes as a series of their own.
      isCentralEuropean: clock.includes('MEZ') && !row[SOURCE].includes('SYNOP'),
    });
  }
  changes.sort((a, b) => b.firstHour - a.firstHour);
  const oldest = changes.at(-1);
  if (!oldest || changes.some(({ firstHour }) => Number.isNaN(firstHour))) {
    throw upstreamChanged(`an archive does not say which clock ${column} was recorded in.`);
  }
  return {
    toUtc: (stamped) => {
      const { isCentralEuropean } = changes.find((c) => c.firstHour <= stamped) ?? oldest;
      return isCentralEuropean ? stamped - 1 : stamped;
    },
  };
}

const SOURCE = 'Datenquelle (Strukturversion=SV)';
