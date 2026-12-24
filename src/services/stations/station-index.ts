/**
 * @fileoverview Every climate station with its name and all its sites, from DWD's dated list of station locations.
 * @module services/stations/station-index
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import { allOf, equals, fetchRows, oneOf } from '@/services/dwd/wfs.js';
import { type GeoPoint, parseDecimalPoint } from '@/services/places/geo-point.js';
import { CLIMATE_INDEX } from './index-lifetimes.js';
import { readElevation, readPosition, readSiteDate } from './site-values.js';
import { climateStationId, stationCode } from './station-ids.js';

/** Where a station stood in one period. Dates are `YYYY-MM-DD`, both included. */
export interface StationSite {
  readonly elevationM: number;
  readonly from: string;
  readonly point: GeoPoint;
  /** For the site in use this is the last day of the current year. */
  readonly to: string;
}

export interface ClimateStation {
  /** Height of the latest site, in metres. */
  readonly elevationM: number;
  /** `cdc:` id. */
  readonly id: string;
  /** As DWD writes it, such as `Muskau, Bad`. The same for all sites. */
  readonly name: string;
  /** Position of the latest site. */
  readonly point: GeoPoint;
  /** At least one, oldest first. The latest is the one that ends last. */
  readonly sites: readonly StationSite[];
}

/** The order of station names, as German sorts them. */
export const compareNames = new Intl.Collator('de').compare;

const LAYER = 'CDC:WMDR_REPORT_FACILITY_LOCATION_I18N';

/** Rows come by language, and not every station has them in English. */
const GERMAN_STATIONS = allOf(
  equals('LANGUAGE', 'de'),
  equals('OBSERVING_FACILITY_TYPE', 'STATION'),
);

const COLUMNS = [
  'OBSERVING_FACILITY_CODE',
  'OBSERVING_FACILITY_NAME',
  'VALID_PERIOD_BEGIN',
  'VALID_PERIOD_END',
  'LONGITUDE',
  'LATITUDE',
  'ALTITUDE',
] as const;

type LocationRow = Record<(typeof COLUMNS)[number], string>;

function toStations(rows: Iterable<LocationRow>): ReadonlyMap<string, ClimateStation> {
  const byId = new Map<string, { name: string; sites: StationSite[] }>();
  for (const row of rows) {
    const id = climateStationId(row.OBSERVING_FACILITY_CODE);
    const site: StationSite = {
      elevationM: readElevation(row.ALTITUDE, id),
      from: readSiteDate(row.VALID_PERIOD_BEGIN, 'first', id),
      point: readPosition(parseDecimalPoint(row.LATITUDE, row.LONGITUDE), id),
      to: readSiteDate(row.VALID_PERIOD_END, 'last', id),
    };
    const known = byId.get(id);
    if (known) known.sites.push(site);
    else byId.set(id, { name: row.OBSERVING_FACILITY_NAME, sites: [site] });
  }

  const stations = new Map<string, ClimateStation>();
  for (const [id, { name, sites }] of byId) {
    const { elevationM, point } = sites.reduce((latest, site) =>
      site.to > latest.to ? site : latest,
    );
    sites.sort((a, b) => (a.from < b.from ? -1 : 1));
    stations.set(id, { elevationM, id, name, point, sites });
  }
  return stations;
}

const climateStations = new SharedLoad<ReadonlyMap<string, ClimateStation>>({
  ...CLIMATE_INDEX,
  load: (_key, deadline) =>
    fetchRows(
      { columns: COLUMNS, filter: GERMAN_STATIONS, layer: LAYER, source: 'station_locations' },
      toStations,
      deadline,
    ),
  maxEntries: 1,
  source: 'station_locations',
});

/** The climate stations by `cdc:` id, about 14,200 of them, closed ones included. */
export async function getClimateStations(
  deadline: Deadline,
): Promise<ReadonlyMap<string, ClimateStation>> {
  const { value } = await climateStations.get('all', deadline);
  return value;
}

/**
 * DWD's German descriptions of the surroundings of stations, by `cdc:` id and then by the first day of the site. Sites
 * without one are left out. Read from DWD on every call, so ask for a few stations only.
 */
export function fetchSiteDescriptions(
  ids: readonly string[],
  deadline: Deadline,
): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>> {
  return fetchRows(
    {
      columns: ['OBSERVING_FACILITY_CODE', 'VALID_PERIOD_BEGIN', 'LOCAL_CONTEXT_DESCRIPTION'],
      filter: allOf(GERMAN_STATIONS, oneOf('OBSERVING_FACILITY_CODE', ids.map(stationCode))),
      layer: LAYER,
      source: 'station_locations',
    },
    (rows) => {
      const descriptions = new Map<string, Map<string, string>>(ids.map((id) => [id, new Map()]));
      for (const row of rows) {
        const text = row.LOCAL_CONTEXT_DESCRIPTION.trim();
        const ofStation = descriptions.get(climateStationId(row.OBSERVING_FACILITY_CODE));
        if (text !== '') ofStation?.set(row.VALID_PERIOD_BEGIN, text);
      }
      return descriptions;
    },
    deadline,
  );
}
