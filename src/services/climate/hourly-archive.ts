/**
 * @fileoverview Hourly values from DWD's archive files, for periods too long for its climate map server. A station has one
 * file that ends with a past year and one for about the last 500 days, for each group of elements.
 * @module services/climate/hourly-archive
 */

import { createPacer } from '@cyanheads/mcp-ts-core/utils';
import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited, readWholeLines, TableReader } from '@/services/dwd/delimited-text.js';
import { fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { elementNotInInterval, hasReason, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, nextClimateUpdate, SharedLoad } from '@/services/dwd/shared-load.js';
import { recordFailure } from '@/services/dwd/source-status.js';
import { nextTurn } from '@/services/dwd/turns.js';
import { openZip, type PackedFile } from '@/services/dwd/zip.js';
import type { RecordSpan } from '@/services/stations/inventory.js';
import { fileNumber } from '@/services/stations/station-ids.js';
import { convertValue, type ElementName, getClimateLayer } from './elements.js';
import {
  type ArchiveGroup,
  getHourlyArchiveGroup,
  HOURLY_ARCHIVE_ROOT,
  knownRecentStations,
  pastFiles,
} from './hourly-archive-index.js';
import { parseQualityCode } from './quality.js';
import { bytesOf, RecordBuilder, type SeriesRecord, sliceRecord } from './series-record.js';
import { intersectSteps, type StepRange, toStep } from './time-steps.js';

const HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = HOURS * HOUR_MS;
/** DWD's `_akt.zip` files cover roughly the last 500–550 days; older starts need `hist.zip` too. */
const RECENT_WINDOW_HOURS = 560 * HOURS;
const MB = 1_000_000;
/** DWD's file server can need over a minute for 6 MB. A caller who asks again joins the same download. */
const MOST_LOAD_MS = 3 * 60 * 1000;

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

const elementsSizeOf = (elements: ArchivedElements | undefined): number =>
  elements?.values().reduce((sum, record) => sum + bytesOf(record), 0) ?? 0;

/** Recent-only (`_akt.zip`) series, kept apart from full series so short windows skip downloading `hist.zip`. */
const recentSeries = new SharedLoad<ArchivedElements | undefined>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: loadRecentSeries,
  maxEntries: 500,
  maxSize: { bytes: 40 * MB, sizeOf: elementsSizeOf },
  mostLoadMs: MOST_LOAD_MS,
  refresh: 'wait',
  source: 'hourly_archive',
});

/**
 * Every hour of some elements of one group at one station; `undefined` where DWD keeps no file. The longest series there is,
 * from 1893 on, takes 18 MB, so the six elements of a call have room.
 */
const fullSeries = new SharedLoad<ArchivedElements | undefined>({
  freshUntil: nextClimateUpdate,
  keepOldForMs: 0,
  load: loadFullSeries,
  maxEntries: 500,
  maxSize: { bytes: 120 * MB, sizeOf: elementsSizeOf },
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
  const load = async (elements: readonly ElementName[]): Promise<SeriesRecord | undefined> => {
    const key = JSON.stringify({ elements, folder, station } satisfies SeriesKey);
    const maybeInRecentOnly = Math.floor(Date.now() / HOUR_MS) - period.from <= RECENT_WINDOW_HOURS;
    if (maybeInRecentOnly) {
      const { value: recent } = await recentSeries.get(key, deadline);
      const recentRecord = recent?.get(element);
      const recentFirst = recentRecord?.steps[0];
      if (recentRecord && recentFirst !== undefined && recentFirst <= period.from) {
        return recentRecord;
      }
    }
    const { value: full } = await fullSeries.get(key, deadline);
    return full?.get(element);
  };
  const wanted = (Object.keys(columns) as ElementName[]).filter(
    (name) => name === element || together.includes(name),
  );
  const all = await load(wanted).catch((error: unknown) => {
    // A fault in one column does not concern the others.
    if (wanted.length > 1 && hasReason(error, 'upstream_changed')) return load([element]);
    throw error;
  });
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
  const group = getHourlyArchiveGroup(element);
  if (group) return group;
  throw elementNotInInterval(`DWD has no hourly archive of ${element}.`, {
    element,
    interval: 'hour',
  });
}

function fetchRecentArchive(
  group: ArchiveGroup,
  station: string,
  deadline: Deadline,
): Promise<ArchiveFile | undefined> {
  const known = knownRecentStations.get(group.folder);
  if (known && Date.now() < known.freshUntil && !known.stations.has(station)) {
    return Promise.resolve(undefined);
  }
  return fetchArchive(
    `${HOURLY_ARCHIVE_ROOT}/${group.folder}/recent/stundenwerte_${group.code}_${station}_akt.zip`,
    deadline,
  );
}

async function fetchPastArchive(
  folder: string,
  station: string,
  deadline: Deadline,
): Promise<ArchiveFile | undefined> {
  const { value: names } = await pastFiles.get(folder, deadline);
  const name = names.get(station);
  return name === undefined
    ? undefined
    : fetchArchive(`${HOURLY_ARCHIVE_ROOT}/${folder}/historical/${name}`, deadline);
}

async function readArchiveColumns(
  file: ArchiveFile,
  group: ArchiveGroup,
  elements: readonly ElementName[],
  station: string,
  deadline: Deadline,
): Promise<ArchiveColumn[]> {
  const wanted = elements.flatMap((element) => {
    const name = group.columns[element];
    return name === undefined
      ? []
      : [
          {
            element,
            missingValues: group.missingValues?.[element] ?? [],
            name,
            record: new RecordBuilder('hour'),
          },
        ];
  });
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
}

async function loadRecentSeries(
  key: string,
  deadline: Deadline,
): Promise<ArchivedElements | undefined> {
  const { elements, station } = JSON.parse(key) as SeriesKey;
  const [first] = elements;
  if (!first) throw new Error('No element was asked for.');
  const group = findGroup(first);
  const recent = await fetchRecentArchive(group, station, deadline);
  if (!recent) return;
  return oneAtATime.run(
    async () => {
      const columns = await readArchiveColumns(recent, group, elements, station, deadline);
      return new Map(columns.map(({ element, record }) => [element, record.build()]));
    },
    { signal: deadline.signal },
  );
}

async function loadFullSeries(
  key: string,
  deadline: Deadline,
): Promise<ArchivedElements | undefined> {
  const { elements, folder, station } = JSON.parse(key) as SeriesKey;
  const [first] = elements;
  if (!first) throw new Error('No element was asked for.');
  const group = findGroup(first);
  const [past, recent] = await Promise.all([
    fetchPastArchive(folder, station, deadline),
    recentSeries.get(key, deadline).then(({ value }) => value),
  ]);
  if (!past && !recent) return;
  if (!past) return recent;

  return oneAtATime.run(
    async () => {
      const records = new Map<ElementName, SeriesRecord>();
      for (const { element, record } of await readArchiveColumns(
        past,
        group,
        elements,
        station,
        deadline,
      )) {
        await nextTurn(deadline);
        const later = recent?.get(element);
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
  readonly missingValues: readonly number[];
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
  const wanted = columns.map(({ element, missingValues, name, record }) => ({
    clock: readClock(clocks, name),
    layer: getClimateLayer(element, 'hour'),
    missingValues,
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
      for (const { clock, layer, missingValues, name, record } of wanted) {
        const step = clock.toUtc(stamped);
        const value = Number(row[name]);
        if (!isOfStation || [step, value, level].some(Number.isNaN)) {
          throw upstreamChanged(`the row of ${row.MESS_DATUM} in an archive has an unknown form.`);
        }
        if (value === -999 || missingValues.includes(value)) continue;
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
