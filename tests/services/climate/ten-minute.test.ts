/**
 * @fileoverview The small files with the 10-minute values of the last hours. Rows are those served for Freiburg and
 * Potsdam on 24 December 2026.
 * @module tests/services/climate/ten-minute.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIMATE_ELEMENTS, type ElementName } from '@/services/climate/elements.js';
import { readValues } from '@/services/climate/series-record.js';
import { stepText } from '@/services/climate/time-steps.js';
import {
  type NowGroup,
  notFound,
  nowArchive,
  nowFile,
  zipAnswer,
} from '../../helpers/climate-files.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let tenMinute: typeof import('@/services/climate/ten-minute.js');
beforeEach(async () => {
  vi.resetModules();
  tenMinute = await import('@/services/climate/ten-minute.js');
});

async function read(element: ElementName, stationId = 'cdc:1443'): Promise<[string, number][]> {
  const { deadline } = startCall();
  const record = await tenMinute.getNewestTenMinutes({ element, stationId }, deadline);
  return Array.from(readValues(record), ({ step, value, ...codes }) => {
    // The files have a level, but the design gives preliminary values without any quality.
    expect(codes).toEqual({});
    return [stepText(step, '10min'), value];
  });
}

type Rows = Parameters<typeof nowArchive>[0]['rows'];
const fileOf = (group: NowGroup, rows: Rows, header?: string) =>
  zipAnswer(nowArchive({ group, rows, station: '1443', ...(header && { header }) }));

const CHANGED = expect.objectContaining({
  data: expect.objectContaining({ reason: 'upstream_changed' }),
});

describe('the values of the last hours', () => {
  /** Element, file and column of the design's table; the fields of a row and the value in the result. */
  const COLUMNS = [
    ['temperature', 'TU', [1001.4, 5.3, 4.5, 92, 4.1], 5.3],
    ['humidity', 'TU', [1001.4, 5.3, 4.5, 92, 4.1], 92],
    ['dew_point', 'TU', [1001.4, 5.3, 4.5, 92, 4.1], 4.1],
    ['pressure_station', 'TU', [1001.4, 5.3, 4.5, 92, 4.1], 1001.4],
    ['temperature_max', 'extrema_temp', [7.3, -999, 7.2, 6.6], 7.3],
    ['temperature_min', 'extrema_temp', [7.3, -999, 7.2, 6.6], 7.2],
    ['ground_temperature_min', 'extrema_temp', [7.3, -999, 7.2, 6.6], 6.6],
    ['wind_speed', 'wind', [6.6, 210], 23.8],
    ['wind_direction', 'wind', [6.6, 210], 210],
    ['wind_gust_max', 'extrema_wind', [11.2, 2.9, 6.6, 200], 40.3],
    ['precipitation', 'nieder', [10, 0.05, 1], 0.05],
    ['sunshine', 'SOLAR', [0, 0, 0.167, -999], 0.167],
    ['global_radiation', 'SOLAR', [0, 18.7, 0.167, -999], 51.9],
  ] as const;

  it.each(COLUMNS)('of %s come from the file %s', async (element, group, fields, value) => {
    dwd.answer(nowFile(group, '1443'), fileOf(group, [['202612240000', ...fields]]));
    expect(await read(element)).toEqual([['2026-12-24T00:00:00Z', value]]);
  });

  it('exist for every element that has 10-minute values', () => {
    expect(COLUMNS.map(([element]) => element).toSorted()).toEqual(
      CLIMATE_ELEMENTS.filter(({ layers }) => layers['10min'])
        .map(({ name }) => name)
        .toSorted(),
    );
  });

  it('come in order, without those that are -999, and 0 is a value', async () => {
    dwd.answer(
      nowFile('nieder', '1443'),
      fileOf('nieder', [
        ['202612240020', 10, 0, 0],
        ['202612240010', 10, -999, 1],
        ['202612232350', 10, 0.13, 1],
      ]),
    );
    expect(await read('precipitation')).toEqual([
      ['2026-12-23T23:50:00Z', 0.13],
      ['2026-12-24T00:20:00Z', 0],
    ]);
  });

  it('are missing for one element of a file and not for the next', async () => {
    dwd.answer(nowFile('TU', '1443'), fileOf('TU', [['202612240000', 1001.4, -999, 4.5, 92, 4.1]]));
    expect(await read('temperature')).toEqual([]);
    expect(await read('humidity')).toEqual([['2026-12-24T00:00:00Z', 92]]);
  });

  it('are none at a station without the file', async () => {
    dwd.answer(nowFile('TU', '44'), notFound());
    expect(await read('temperature', 'cdc:44')).toEqual([]);
  });

  it('are asked for once in 10 minutes for all elements of a file', async () => {
    dwd.answer(
      nowFile('TU', '1443'),
      fileOf('TU', [['202612240000', 1001.4, 5.3, 4.5, 92, 4.1]]),
      fileOf('TU', [['202612240010', 1001.2, 5.4, 4.6, 92.5, 4.2]]),
    );
    await Promise.all([read('temperature'), read('dew_point')]);
    await pass(10 * 60_000 - 1);
    expect(await read('temperature')).toEqual([['2026-12-24T00:00:00Z', 5.3]]);
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(await read('temperature')).toEqual([['2026-12-24T00:10:00Z', 5.4]]);
    expect(dwd.sent).toHaveLength(2);
  });
});

describe('a file that is not what it should be', () => {
  const FIELDS = [1001.4, 5.3, 4.5, 92, 4.1] as const;
  it.each<[string, Rows, header?: string]>([
    ['text for a value', [['202612240000', 1001.4, 'k.A.', 4.5, 92, 4.1]]],
    ['a stamp that is no time', [['202612242510', ...FIELDS]]],
    ['a row with a field too few', [['202612240000', 1001.4, 5.3]]],
    ['no column of the element', [['202612240000', ...FIELDS]], 'PP_10;TX_10;TM5_10;RF_10;TD_10'],
  ])('has %s', async (_, rows, header) => {
    dwd.answer(nowFile('TU', '1443'), fileOf('TU', rows, header));
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it.each([
    ['with seconds', '20261224000000'],
    ['without minutes', '2026122400'],
    ['with a dash', '20261224-0000'],
  ])('has a stamp in another form, %s', async (_, stamp) => {
    dwd.answer(nowFile('TU', '1443'), fileOf('TU', [[stamp, ...FIELDS]]));
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it('has no file of values', async () => {
    const archive = nowArchive({ group: 'TU', name: 'liesmich.txt', rows: [], station: '1443' });
    dwd.answer(nowFile('TU', '1443'), zipAnswer(archive));
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it('has another station in its rows', async () => {
    const archive = nowArchive({
      group: 'TU',
      rows: [['202612240000', ...FIELDS]],
      station: '3987',
    });
    dwd.answer(nowFile('TU', '1443'), zipAnswer(archive));
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it('has a stamp between two values', async () => {
    dwd.answer(nowFile('TU', '1443'), fileOf('TU', [['202612240005', ...FIELDS]]));
    await expect(read('temperature')).rejects.toEqual(CHANGED);
  });

  it('did not come', async () => {
    dwd.answer(nowFile('TU', '1443'), htmlPage(504));
    await expect(read('temperature')).rejects.toEqual(
      expect.objectContaining({
        data: expect.objectContaining({ reason: 'upstream_unavailable' }),
      }),
    );
  });
});
