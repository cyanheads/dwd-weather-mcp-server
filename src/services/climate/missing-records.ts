/**
 * @fileoverview National records that DWD names in its publications but that its daily data lacks, because the
 * station's daily values begin later. Results that would have held them carry a notice.
 * @module services/climate/missing-records
 */

import type { GeoPoint } from '@/services/places/geo-point.js';
import type { ElementName } from './elements.js';
import type { RankOrder } from './ranking-parts.js';

export interface MissingRecord {
  element: ElementName;
  /** The sentence added to results. */
  notice: string;
  order: RankOrder;
  point: GeoPoint;
  stationId: string;
  /** `YYYY-MM-DD` */
  valueDate: string;
}

export const MISSING_RECORDS: readonly MissingRecord[] = [
  {
    stationId: 'cdc:2360',
    point: { latitude: 48.6018, longitude: 11.6769 },
    element: 'temperature_min',
    order: 'lowest',
    valueDate: '1929-02-12',
    notice:
      'DWD names -37.8 °C at Wolnzach-Hüll on 1929-02-12 as the lowest temperature ever measured in its network (as of November 2025). Its daily data for that station starts in 1936, so the value is not in this list: https://www.dwd.de/DE/wetter/thema_des_tages/2025/11/20.html',
  },
];

/** Records a ranking of the daily values of an element lacks, whatever its period. */
export function findMissingRecords(element: ElementName, order: RankOrder): MissingRecord[] {
  return MISSING_RECORDS.filter((row) => row.element === element && row.order === order);
}
