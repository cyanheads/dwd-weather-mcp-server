/**
 * @fileoverview What a day covers at many stations at once. Most stations of an area share a definition, so each is given
 * once, with the stations it holds for. DWD's remarks are part of the text and can concern a few of them only, such as the
 * rain gauges that gave wrong values in 2021.
 * @module services/climate/shared-definitions
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { allOf, atLeast, atMost, equals, fetchRows, oneOf } from '@/services/dwd/wfs.js';
import { climateStationId, stationCode } from '@/services/stations/station-ids.js';
import {
  type DayDefinition,
  DEFINITION_COLUMNS,
  DEFINITION_LAYER,
  isSolarTime,
  toDefinition,
} from './day-definitions.js';
import { type ClimateSeries, type ElementName, getWfsClimateLayer } from './elements.js';

/** A definition in the field names of results, with its dates cut to the period. */
export interface SharedDayDefinition extends DayDefinition {
  station_ids: string[];
}

interface Dates {
  readonly first: string;
  readonly last: string;
}

/** The definitions of some stations that hold on a day of the period, with their dates cut to it. */
function fetchDefinitions(
  { element, interval }: ClimateSeries,
  stationIds: readonly string[],
  { first, last }: Dates,
  deadline: Deadline,
): Promise<{ definition: DayDefinition; stationId: string }[]> {
  return fetchRows(
    {
      columns: ['OBSERVING_FACILITY_CODE', ...DEFINITION_COLUMNS],
      filter: allOf(
        equals('LANGUAGE', 'de'),
        equals('OBSERVED_PROPERTY_CODE', getWfsClimateLayer(element, interval).property),
        oneOf('OBSERVING_FACILITY_CODE', stationIds.map(stationCode)),
        atMost('VALID_PERIOD_BEGIN', last),
        atLeast('VALID_PERIOD_END', first),
      ),
      layer: DEFINITION_LAYER,
      source: 'day_definitions',
    },
    (rows) =>
      Array.from(rows, (row) => {
        const definition = toDefinition(row);
        const { from, to } = definition;
        return {
          definition: {
            ...definition,
            from: from > first ? from : first,
            to: to < last ? to : last,
          },
          stationId: climateStationId(row.OBSERVING_FACILITY_CODE),
        };
      }),
    deadline,
  );
}

/** What the daily values of an element cover at some stations, oldest first and the most common one first. */
export async function getSharedDayDefinitions(
  element: ElementName,
  stationIds: readonly string[],
  period: Dates,
  deadline: Deadline,
): Promise<SharedDayDefinition[]> {
  const rows = await fetchDefinitions({ element, interval: 'day' }, stationIds, period, deadline);
  const shared = new Map<string, { definition: DayDefinition; ids: Set<string> }>();
  for (const { definition, stationId } of rows) {
    const key = [definition.from, definition.to, definition.text].join('\n');
    const known = shared.get(key);
    if (known) known.ids.add(stationId);
    else shared.set(key, { definition, ids: new Set([stationId]) });
  }
  return Array.from(shared.values(), ({ definition, ids }) => ({
    ...definition,
    station_ids: stationIds.filter((id) => ids.has(id)),
  })).sort(
    (a, b) =>
      a.from.localeCompare(b.from) ||
      b.station_ids.length - a.station_ids.length ||
      // DWD gives its rows in no fixed order.
      a.to.localeCompare(b.to) ||
      a.text.localeCompare(b.text),
  );
}

/**
 * The stations whose hours of sunshine are stamped in true solar time (`WOZ`) at some time in a period, and the last such
 * date. See `findSolarTimeEnd` in `day-definitions.ts` for a single station.
 * @returns `null` when all of them are in UTC
 */
export async function findSolarTimeStations(
  stationIds: readonly string[],
  period: Dates,
  deadline: Deadline,
): Promise<{ last: string; stationIds: string[] } | null> {
  const series = { element: 'sunshine', interval: 'hour' } as const;
  const rows = await fetchDefinitions(series, stationIds, period, deadline);
  const solar = rows.filter(({ definition }) => isSolarTime(definition));
  const last = solar
    .map(({ definition }) => definition.to)
    .sort()
    .at(-1);
  if (last === undefined) return null;
  return { last, stationIds: [...new Set(solar.map(({ stationId }) => stationId))] };
}
