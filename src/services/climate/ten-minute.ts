/**
 * @fileoverview The newest 10-minute values. DWD's climate map server gets them once or twice a day; until then they are
 * in small files that reach to about 50 minutes ago. The larger archive files beside them are not read, because they
 * still hold values that DWD has withdrawn.
 * @module services/climate/ten-minute
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { elementNotInInterval, upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { readZip } from '@/services/dwd/zip.js';
import { fileNumber } from '@/services/stations/station-ids.js';
import { convertValue, type ElementName, getClimateLayer } from './elements.js';
import { emptyRecord, RecordBuilder, type SeriesRecord } from './series-record.js';
import { stampToStep } from './time-steps.js';

/** Folder of a group, the letters in its file names, and the column of each element. */
interface NowGroup {
  readonly code: string;
  readonly columns: ReadonlyMap<ElementName, string>;
  readonly folder: string;
}

const GROUPS: readonly NowGroup[] = [
  {
    folder: 'air_temperature',
    code: 'TU',
    columns: new Map([
      ['temperature', 'TT_10'],
      ['humidity', 'RF_10'],
      ['dew_point', 'TD_10'],
      ['pressure_station', 'PP_10'],
    ]),
  },
  {
    folder: 'extreme_temperature',
    code: 'extrema_temp',
    columns: new Map([
      ['temperature_max', 'TX_10'],
      ['temperature_min', 'TN_10'],
      ['ground_temperature_min', 'TN5_10'],
    ]),
  },
  {
    folder: 'wind',
    code: 'wind',
    columns: new Map([
      ['wind_speed', 'FF_10'],
      ['wind_direction', 'DD_10'],
    ]),
  },
  {
    folder: 'extreme_wind',
    code: 'extrema_wind',
    columns: new Map([['wind_gust_max', 'FX_10']]),
  },
  { folder: 'precipitation', code: 'nieder', columns: new Map([['precipitation', 'RWS_10']]) },
  {
    folder: 'solar',
    code: 'SOLAR',
    columns: new Map([
      ['sunshine', 'SD_10'],
      ['global_radiation', 'GS_10'],
    ]),
  },
];

const ROOT = '/climate_environment/CDC/observations_germany/climate/10_minutes';
const TEN_MINUTES_MS = 10 * 60 * 1000;

const SOURCE = 'recent_measurements';

/**
 * The values of one file by element, by path; `undefined` where a station has none. They begin at 00:00 UTC of today, in
 * the first hours of a day of yesterday.
 */
const nowFiles = new SharedLoad<ReadonlyMap<ElementName, SeriesRecord> | undefined>({
  freshUntil: freshFor(TEN_MINUTES_MS),
  keepOldForMs: 3 * TEN_MINUTES_MS,
  load: (path, deadline) => {
    const group = GROUPS.find(({ folder }) => path.startsWith(`${ROOT}/${folder}/`));
    if (!group) throw new Error(`${path} belongs to no group of 10-minute values.`);
    return fetchDwdIfPresent(
      {
        limit: 'hourly_zip',
        parse: ({ bytes }) => readNowFile(bytes, group, STATION_IN_PATH.exec(path)?.[1]),
        path,
        source: SOURCE,
      },
      deadline,
    );
  },
  maxEntries: 300,
  refresh: 'wait',
  source: SOURCE,
});

const STATION_IN_PATH = /_(\d{5})_now\.zip$/;
const STAMP = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})$/;

/** DWD writes `-999` for a missing value. */
function readNowFile(
  archive: Uint8Array,
  { columns }: NowGroup,
  station: string | undefined,
): ReadonlyMap<ElementName, SeriesRecord> {
  const [product] = readZip(archive, 'hourly_zip', (name) => name.startsWith('produkt_'));
  if (!product) throw upstreamChanged('an archive has no file of 10-minute values.');
  const series = Array.from(columns, ([element, column]) => ({
    column,
    element,
    layer: getClimateLayer(element, '10min'),
    record: new RecordBuilder('10min'),
  }));
  const text = new TextDecoder().decode(product.bytes);
  for (const row of readDelimited(text, ';', ['STATIONS_ID', 'MESS_DATUM', ...columns.values()])) {
    const stamp = row.MESS_DATUM ?? '';
    const step = stampToStep(stamp.replace(STAMP, '$1-$2-$3T$4:$5:00'), '10min');
    const isOfStation = Number(row.STATIONS_ID) === Number(station);
    for (const { column, layer, record } of series) {
      const value = Number(row[column]);
      if (!isOfStation || Number.isNaN(value)) {
        throw upstreamChanged(`the row of ${stamp} in an archive has an unknown form.`);
      }
      if (value !== -999) record.add({ step, value: convertValue(value, layer) });
    }
  }
  return new Map(series.map(({ element, record }) => [element, record.build()]));
}

/**
 * The values of the last hours, not yet checked by DWD and without quality codes. Empty when the station has no file.
 * Ask only for a station that still reports: a file says nothing about values that were withdrawn.
 */
export async function getNewestTenMinutes(
  { element, stationId }: { element: ElementName; stationId: string },
  deadline: Deadline,
): Promise<SeriesRecord & { readonly fallbackReadAt?: Date }> {
  const group = GROUPS.find(({ columns }) => columns.has(element));
  if (!group) {
    throw elementNotInInterval(`DWD has no 10-minute values of ${element}.`, {
      element,
      interval: '10min',
    });
  }
  const { code, folder } = group;
  const path = `${ROOT}/${folder}/now/10minutenwerte_${code}_${fileNumber(stationId)}_now.zip`;
  const { loadedAt, refreshFailed, value } = await nowFiles.get(path, deadline);
  const record = value?.get(element) ?? emptyRecord('10min');
  return refreshFailed ? { ...record, fallbackReadAt: loadedAt } : record;
}
