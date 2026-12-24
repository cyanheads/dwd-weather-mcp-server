/**
 * @fileoverview Hourly values from DWD's archive files, for periods too long for its climate map server. A station has one
 * file that ends with a past year and one for about the last 500 days, for each group of elements.
 * @module services/climate/hourly-archive
 */

import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited, readWholeLines, TableReader } from '@/services/dwd/delimited-text.js';
import { fetchDwdDirectory, fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { elementNotInInterval, hasReason, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { recordFailure } from '@/services/dwd/source-status.js';
import { nextTurn } from '@/services/dwd/turns.js';
import { openZip, type PackedFile } from '@/services/dwd/zip.js';
import { DAILY_LIST } from '@/services/stations/index-lifetimes.js';
import type { RecordSpan } from '@/services/stations/inventory.js';
import { fileNumber } from '@/services/stations/station-ids.js';
import { convertValue, type ElementName, getClimateLayer } from './elements.js';
import { parseQualityCode } from './quality.js';
import { bytesOf, RecordBuilder, type SeriesRecord, sliceRecord } from './series-record.js';
import { intersectSteps, type StepRange, toStep } from './time-steps.js';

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
const MB = 1_000_000;
/** DWD's file server took over a minute for 6 MB at times. A caller who asks again joins the same download. */
const MOST_LOAD_MS = 3 * 60 * 1000;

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
 * Archives as DWD packed them, by path; `undefined` where a station has none. They are 0.1 to 11 MB, and all files of one
 * station together about 20 MB.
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
  maxEntries: 100,
  maxSize: { bytes: 48 * MB, sizeOf: (archive) => archive?.byteLength ?? 0 },
  mostLoadMs: MOST_LOAD_MS,
  refresh: 'wait',
  source: 'hourly_archive',
});

type ArchivedElements = ReadonlyMap<ElementName, SeriesRecord>;

/**
 * Every hour of some elements of one group at one station; `undefined` where DWD keeps no file. The longest series there is,
 * from 1893 on, takes 18 MB, so the six elements of a call have room.
 */
const series = new SharedLoad<ArchivedElements | undefined>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: (key, deadline) => loadSeries(JSON.parse(key) as SeriesKey, deadline),
  maxEntries: 500,
  maxSize: {
    bytes: 120 * MB,
    sizeOf: (elements) => elements?.values().reduce((sum, record) => sum + bytesOf(record), 0) ?? 0,
  },
  mostLoadMs: MOST_LOAD_MS,
  refresh: 'wait',
  source: 'hourly_archive',
});

/** One station's archives are read at a time in the whole process, which bounds the memory that reading takes. */
const oneAtATime = createPacer({ maxConcurrent: 1, name: 'hourly-archive' });

export interface ArchivedSeries {
  /** Hours of the period that the files hold and the inventory does not list. DWD's files can keep withdrawn values. */
  readonly outsideRecord: number;
  /** Has levels but no flags: the files carry none. */
  readonly record: SeriesRecord;
}

/**
 * Hours of a period from the archive files. Where both files have an hour, the recent one counts.
 * @param together elements read in the same call. Those in the same file are read with this one.
 * @param span the station's series in the inventory; values outside it are counted and left out
 * @returns `undefined` when DWD keeps no file of the series, which says nothing about its values
 */
export async function readHourlyArchive(
  {
    element,
    stationId,
    together = [],
  }: { element: ElementName; stationId: string; together?: readonly ElementName[] },
  { period, span }: { period: StepRange; span: RecordSpan },
  deadline: Deadline,
): Promise<ArchivedSeries | undefined> {
  const { columns, folder } = findGroup(element);
  const station = fileNumber(stationId);
  const load = async (elements: readonly ElementName[]) => {
    const key: SeriesKey = { elements, folder, station };
    const { value } = await series.get(JSON.stringify(key), deadline);
    return value;
  };
  const wanted = (Object.keys(columns) as ElementName[]).filter(
    (name) => name === element || together.includes(name),
  );
  const found = await load(wanted).catch((error: unknown) => {
    // A fault in one column does not concern the others.
    if (wanted.length > 1 && hasReason(error, 'upstream_changed')) return load([element]);
    throw error;
  });
  const all = found?.get(element);
  if (!all) return;

  const life = { from: toStep(span.first, 'hour'), to: toStep(span.last, 'hour') };
  const record = sliceRecord(all, intersectSteps(period, life));
  const { steps } = sliceRecord(all, period);
  return { outsideRecord: steps.length - record.steps.length, record };
}

interface SeriesKey {
  readonly elements: readonly ElementName[];
  readonly folder: string;
  readonly station: string;
}

function findGroup(element: ElementName): ArchiveGroup {
  const group = GROUPS.find(({ columns }) => columns[element] !== undefined);
  if (group) return group;
  throw elementNotInInterval(`DWD has no hourly archive of ${element}.`, {
    element,
    interval: 'hour',
  });
}

async function loadSeries(
  { elements, folder, station }: SeriesKey,
  deadline: Deadline,
): Promise<ArchivedElements | undefined> {
  const [first] = elements;
  if (!first) throw new Error('No element was asked for.');
  const { code, columns } = findGroup(first);
  const findPast = async () => {
    const { value: names } = await pastFiles.get(folder, deadline);
    const name = names.get(station);
    return name === undefined
      ? undefined
      : fetchArchive(`${ROOT}/${folder}/historical/${name}`, deadline);
  };
  const [past, recent] = await Promise.all([
    findPast(),
    fetchArchive(`${ROOT}/${folder}/recent/stundenwerte_${code}_${station}_akt.zip`, deadline),
  ]);
  if (!past && !recent) return;

  const readFile = async (file: ArchiveFile | undefined): Promise<ArchiveColumn[]> => {
    const wanted = elements.flatMap((element) => {
      const name = columns[element];
      return name === undefined ? [] : [{ element, name, record: new RecordBuilder('hour') }];
    });
    if (!file) return wanted;
    try {
      await readHours(file.archive, { columns: wanted, station }, deadline);
    } catch (error) {
      if (hasReason(error, 'upstream_changed') && elements.length === 1) {
        // Such a file is no use to the next caller either, who gets a new one.
        archives.drop(file.path);
        recordFailure('hourly_archive', 'upstream_changed');
      }
      throw error;
    }
    return wanted;
  };
  return oneAtATime.run(
    async () => {
      // The small file comes first, so that its hours can be put among the many others without a second copy of those.
      const newest = await readFile(recent);
      const records = new Map<ElementName, SeriesRecord>();
      for (const [index, { element, record }] of (await readFile(past)).entries()) {
        await nextTurn(deadline);
        const later = newest[index]?.record.build();
        if (later) record.addAll(later);
        records.set(element, record.build());
      }
      return records;
    },
    { signal: deadline.signal },
  );
}

interface ArchiveFile {
  readonly archive: Uint8Array;
  readonly path: string;
}

async function fetchArchive(path: string, deadline: Deadline): Promise<ArchiveFile | undefined> {
  const { value: archive } = await archives.get(path, deadline);
  return archive && { archive, path };
}

interface ArchiveColumn {
  readonly element: ElementName;
  readonly name: string;
  /** Takes the values in UTC and in the unit the server returns. */
  readonly record: RecordBuilder;
}

const STAMP = /^(\d{4})(\d{2})(\d{2})(\d{2})$/;
const DATE = /^(\d{4})(\d{2})(\d{2})$/;

/** Reads some columns of a file, 64 KB a turn. `-999` stands for a missing value. */
async function readHours(
  archive: Uint8Array,
  { columns, station }: { columns: readonly ArchiveColumn[]; station: string },
  deadline: Deadline,
): Promise<void> {
  const files = openZip(archive, 'hourly_zip', (name) => kindOf(name) !== null);
  const values = files.findLast(({ name }) => kindOf(name) === 'values');
  if (!values) throw upstreamChanged('an archive has no file of hourly values.');
  const clocks = await readText(files.findLast(({ name }) => kindOf(name) === 'clock'));
  const wanted = columns.map(({ element, name, record }) => ({
    clock: readClock(clocks, name),
    layer: getClimateLayer(element, 'hour'),
    name,
    record,
  }));

  let levelColumn: string | undefined;
  let table: TableReader<string> | undefined;
  for await (const text of readWholeLines(values.pieces())) {
    await nextTurn(deadline);
    if (!table || levelColumn === undefined) {
      const header = text.slice(0, text.indexOf('\n')).split(';');
      // `QN_9`, `QN_3` and so on, by group.
      levelColumn = header.map((name) => name.trim()).find((name) => name.startsWith('QN'));
      if (!levelColumn) break;
      const names = wanted.map(({ name }) => name);
      table = new TableReader(';', ['STATIONS_ID', 'MESS_DATUM', levelColumn, ...names]);
    }
    for (const row of table.read(text)) {
      const [, year, month, day, hour] = STAMP.exec(row.MESS_DATUM ?? '') ?? [];
      const stamped =
        Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour)) / HOUR_MS;
      const level = parseQualityCode(row[levelColumn] ?? '');
      const isOfStation = Number(row.STATIONS_ID) === Number(station);
      for (const { clock, layer, name, record } of wanted) {
        const step = clock.toUtc(stamped);
        const value = Number(row[name]);
        if (!isOfStation || [step, value, level].some(Number.isNaN)) {
          throw upstreamChanged(`the row of ${row.MESS_DATUM} in an archive has an unknown form.`);
        }
        if (value === -999) continue;
        record.add({
          step,
          value: convertValue(value, layer),
          ...(level !== undefined && { level }),
        });
      }
    }
  }
  if (!levelColumn) throw upstreamChanged('the column with the quality level is missing.');
}

/** The whole text of a small file, and nothing for one that is not there. */
async function readText(file: PackedFile | undefined): Promise<string> {
  let text = '';
  if (file) for await (const lines of readWholeLines(file.pieces())) text += lines;
  return text;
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
