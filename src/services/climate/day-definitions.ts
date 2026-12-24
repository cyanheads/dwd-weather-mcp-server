/**
 * @fileoverview What counts as a day at a station. The hours a daily value covers differ by element and have changed over
 * the years; DWD gives them in German, and this file puts the forms it uses into English.
 * @module services/climate/day-definitions
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import { allOf, equals, fetchRows } from '@/services/dwd/wfs.js';
import { CLIMATE_INDEX } from '@/services/stations/index-lifetimes.js';
import { stationCode } from '@/services/stations/station-ids.js';
import { isCalendarDate } from '@/services/time/calendar-date.js';
import { REMARK_HEADING } from './data-remarks.js';
import { type ElementName, getWfsClimateLayer } from './elements.js';

/** One definition, in the field names of results. Dates are `YYYY-MM-DD`, both included. */
export interface DayDefinition {
  /** In English. Absent when DWD's text has a form this file does not know. */
  covers?: string;
  from: string;
  /** In German, one statement to a line: where the values come from, the hours, and any remark. */
  text: string;
  to: string;
}

/**
 * DWD's texts for the hours. `VT.` is the day before, `FT.` the day after. `MEZ` is Central European Time, `MOZ` local
 * mean time, `GZ` legal time, and `NBL` the states of the former East Germany.
 */
const COVERS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    '00:00 - 24:00 UTC': '00:00 to 24:00 UTC',
    '00:00 - 24:00 UTC gemessen': '00:00 to 24:00 UTC',
    '23:51 - 23:50 UTC': '23:51 UTC on the day before to 23:50 UTC',
    '18:00 VT. - 18:00 UTC': '18:00 UTC on the day before to 18:00 UTC',
    '06:00 - 06 FT. UTC (05:51-05:50 FT.UTC)':
      '06:00 UTC to 06:00 UTC on the day after (exactly 05:51 to 05:50)',
    '05:51 - 05:50 FT. UTC': '05:51 UTC to 05:50 UTC on the day after',
    '05:50 UTC': 'one reading at 05:50 UTC',
    '06:00 UTC': 'one reading at 06:00 UTC',

    '00:00 - 24:00 MEZ': '00:00 to 24:00 Central European Time',
    '00:00 - 24:00 MEZ (bis 1961 MOZ)': meanTimeUntil(1961, '00:00 to 24:00'),
    '00:00-24:00 MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '00:00 to 24:00'),
    'ca. 00:00 - 24:00 FT. MEZ (bis 1986 MOZ)': meanTimeUntil(1986, 'about 00:00 to 24:00'),
    '21:00 VT. - 21:00 MEZ (bis 1961 MOZ)': meanTimeUntil(1961, '21:00 on the day before to 21:00'),
    '21:00 VT. - 07:00 MEZ (bis 1961 MOZ)': meanTimeUntil(1961, '21:00 on the day before to 07:00'),
    '21:30 VT. - 21:30 MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '21:30 on the day before to 21:30'),
    '21:30 VT. - 07:30 MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '21:30 on the day before to 07:30'),
    '14:00 VT. - 14:00 MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '14:00 on the day before to 14:00'),
    '07:00 VT. - 07:00 MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '07:00 on the day before to 07:00'),
    '14:00-14:00 FT MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '14:00 to 14:00 on the day after'),
    '07:00-07:00 FT MEZ (bis 1986 MOZ)': meanTimeUntil(1986, '07:00 to 07:00 on the day after'),
    '22:00 MEZ V. - 22:00 MEZ': '22:00 on the day before to 22:00, Central European Time',

    '00:00-24:00 MOZ': '00:00 to 24:00 local mean time',
    '20:00 VT. - 20:00 MOZ': '20:00 on the day before to 20:00, local mean time',
    '20:00 VT. - 08:00 MOZ': '20:00 on the day before to 08:00, local mean time',
    '21:00 VT. - 21:00 MOZ': '21:00 on the day before to 21:00, local mean time',
    '22:00 VT. - 22:00 MOZ': '22:00 on the day before to 22:00, local mean time',
    '07:00 VT. - 07:00 MOZ': '07:00 on the day before to 07:00, local mean time',
    '07:00 MOZ': 'one reading at 07:00 local mean time',
    '08:00 MOZ': 'one reading at 08:00 local mean time',
    '14:00 MOZ': 'one reading at 14:00 local mean time',

    'NBL:07:00-07:00 FT. GZ (bis 1990) sonst 07:30 - 07:30 FT. GZ':
      '07:30 to 07:30 on the day after, legal time; in East Germany until 1990 07:00 to 07:00 on the day after',
    'NBL:07:00-07:00 FT GZ (bis 1990) sonst 07:30 - 07:30 FT GZ':
      '07:30 to 07:30 on the day after, legal time; in East Germany until 1990 07:00 to 07:00 on the day after',
    'NBL:07:00 GZ (bis 1990) sonst 07:30 GZ':
      'one reading at 07:30 legal time; in East Germany until 1990 at 07:00',

    'arithm.Mittel aus mind. 21 Stundenwerten': 'mean of at least 21 hourly values',
    'arithm.Mittel aus 3 Terminwerten': 'mean of 3 readings',
    'arithm.Mittel aus 4 oder 8 Terminwerten': 'mean of 4 or 8 readings',
    'TMK=(TT1+TT2+(TT3*2))/4': 'mean of 3 readings, the last one counted twice',
  }),
);

function meanTimeUntil(year: number, hours: string): string {
  return `${hours}, Central European Time, until ${year} local mean time`;
}

/** `ADDITIONAL_INFO` has these three headings, mostly with nothing after the last two. */
const HEADINGS = /Additional Info:|Considerations:|References:/;

/** Columns of DWD's table of definitions, which has a row for each station, series and stretch of time. */
export const DEFINITION_COLUMNS = [
  'VALID_PERIOD_BEGIN',
  'VALID_PERIOD_END',
  'DATA_PROCESSING',
  'ADDITIONAL_INFO',
] as const;
export const DEFINITION_LAYER = 'CDC:WMDR_REPORT_DATAGENERATION_I18N';

/** The one kind of markup in these texts. */
const LINK = /<a href="([^"]+)">([^<]*)<\/a>/g;

/** @throws McpError `upstream_changed` for a date in another form or one that does not exist */
export function toDefinition(
  row: Record<(typeof DEFINITION_COLUMNS)[number], string>,
): DayDefinition {
  for (const date of [row.VALID_PERIOD_BEGIN, row.VALID_PERIOD_END]) {
    if (!isCalendarDate(date)) throw upstreamChanged(`a definition has the date "${date}".`);
  }
  const parts = row.ADDITIONAL_INFO.replace(LINK, ' $2 ($1)')
    .split(HEADINGS)
    .map((part) => part.replace(/\s+/g, ' ').trim());
  const [, hours = '', remark, reference] = parts;
  const covers = COVERS.get(hours);
  const lines = [
    row.DATA_PROCESSING.trim(),
    // Without the headings the text is a single part.
    parts[0],
    hours,
    remark && `${REMARK_HEADING} ${remark}`,
    reference && `References: ${reference}`,
  ];
  return {
    from: row.VALID_PERIOD_BEGIN,
    to: row.VALID_PERIOD_END,
    text: lines.filter(Boolean).join('\n'),
    ...(covers !== undefined && { covers }),
  };
}

/** A key is the station's number and the series name, with a space between them. */
const definitions = new SharedLoad<readonly DayDefinition[]>({
  ...CLIMATE_INDEX,
  load: (key, deadline) => {
    const [code = '', property = ''] = key.split(' ');
    return fetchRows(
      {
        columns: DEFINITION_COLUMNS,
        filter: allOf(
          equals('LANGUAGE', 'de'),
          equals('OBSERVING_FACILITY_CODE', code),
          equals('OBSERVED_PROPERTY_CODE', property),
        ),
        layer: DEFINITION_LAYER,
        source: 'day_definitions',
      },
      (rows) => Array.from(rows, toDefinition).sort((a, b) => (a.from < b.from ? -1 : 1)),
      deadline,
    );
  },
  maxEntries: 300,
  source: 'day_definitions',
});

/**
 * What the daily values of an element cover at a station, oldest first. Only definitions that hold on a day of the period
 * are given, with their whole dates.
 */
export async function getDayDefinitions(
  { element, stationId }: { element: ElementName; stationId: string },
  { first, last }: { first: string; last: string },
  deadline: Deadline,
): Promise<DayDefinition[]> {
  const { property } = getWfsClimateLayer(element, 'day');
  const { value } = await definitions.get(`${stationCode(stationId)} ${property}`, deadline);
  return value.filter(({ from, to }) => from <= last && to >= first);
}

/**
 * Whether a definition of hours of sunshine says that they are stamped in true solar time (`WOZ`), as those of older
 * instruments are, and not in UTC. True solar time is 25 to 60 minutes ahead of UTC in Germany.
 */
export const isSolarTime = ({ text }: DayDefinition): boolean => text.includes('WOZ');

/**
 * The last date of a period on which a station's hours of sunshine are stamped in true solar time.
 * @returns `null` when all of the period is in UTC
 */
export async function findSolarTimeEnd(
  stationId: string,
  { first, last }: { first: string; last: string },
  deadline: Deadline,
): Promise<string | null> {
  const { property } = getWfsClimateLayer('sunshine', 'hour');
  const { value } = await definitions.get(`${stationCode(stationId)} ${property}`, deadline);
  const latest = value.findLast(
    (definition) => isSolarTime(definition) && definition.from <= last && definition.to >= first,
  );
  if (!latest) return null;
  return latest.to > last ? last : latest.to;
}

/** For hours of sunshine whose definitions could not be read. */
export const SOLAR_TIME_UNREAD =
  "Whether hours of sunshine are stamped in true solar time is not known, because DWD's definitions could not be read.";

/** Whether the hours of a day differ among definitions, not only the origin of the values. */
export function hasDayChanged(list: readonly DayDefinition[]): boolean {
  return new Set(list.map(({ covers, text }) => covers ?? text)).size > 1;
}
