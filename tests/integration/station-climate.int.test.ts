/**
 * @fileoverview Ranks in a record as long as DWD's longest ones: 146 years of days with many equal values, 27 years
 * without any, and doubtful ones among them. What is expected is found by counting the better values one by one.
 * @module tests/integration/station-climate.int.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notFound } from '../helpers/climate-files.js';
import { useFakeDwd } from '../helpers/fake-dwd.js';
import {
  type MeasuredRow,
  measurementAnswer,
  measurementQueries,
  seededRandom,
} from '../helpers/measurement-server.js';
import { normalsFile } from '../helpers/normals-files.js';
import { CLIMATE, times } from '../helpers/station-server.js';
import { useFakeClock } from '../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

let tool: typeof import('@/mcp-server/tools/definitions/get-station-climate.tool.js')['getStationClimate'];
beforeEach(async () => {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-station-climate.tool.js'))
    .getStationClimate;
});

const FIRST = '1881-01-01';
const LAST = '2026-12-23';

/** Values to 0.1 °C from -20 to 40, so that one is shared by about 70 days. One in 80 is doubtful. */
function longRecord(): MeasuredRow[] {
  const random = seededRandom(1443);
  const rows: MeasuredRow[] = [];
  for (let ms = Date.parse(FIRST); ms <= Date.parse(LAST); ms += 86_400_000) {
    const stamp = new Date(ms).toISOString().slice(0, 10);
    const value = Math.round(random() * 600 - 200) / 10;
    const flag = random() < 1 / 80 ? 5 : 1;
    if (stamp < '1922' || stamp >= '1949') rows.push({ code: '1443', flag, stamp, value });
  }
  return rows;
}

describe('a record of 146 years', () => {
  it('gives every date the rank that counting gives, in both orders and within a month', async () => {
    const rows = longRecord();
    const sound = rows.filter(({ flag }) => flag !== 5);
    // 53,317 days less the 9,862 of 1922 to 1948.
    expect(rows).toHaveLength(43_455);
    expect(sound.length).toBeGreaterThan(42_000);
    dwd.answer(
      CLIMATE,
      ...times(
        8,
        measurementAnswer(
          { P1D_T2M_X: rows },
          { series: [['1443', 'P1D_T2M_X', `${FIRST}T00:00:00`, `${LAST}T00:00:00`]] },
        ),
      ),
    );
    for (const measure of ['Sommertage', 'Heissetage', 'Eistage'] as const) {
      dwd.answer(normalsFile(measure, '1991-2020'), ...times(48, () => notFound()));
    }

    const monthOf = ({ stamp }: MeasuredRow) => Number(stamp.slice(5, 7));
    const picked = seededRandom(3);
    const targets = Array.from(
      { length: 12 },
      () => sound[Math.floor(picked() * sound.length)] ?? { code: '', stamp: '', value: 0 },
    );
    for (const target of targets) {
      const ofMonth = sound.filter((row) => monthOf(row) === monthOf(target));
      for (const order of ['highest', 'lowest'] as const) {
        const rankIn = (values: readonly MeasuredRow[]) =>
          1 +
          values.filter(({ value }) => {
            const difference = Number(value) - Number(target.value);
            return order === 'highest' ? difference > 0 : difference < 0;
          }).length;
        const input = { order, station_id: 'cdc:1443', target: target.stamp };
        const whole = await runToolContract(tool, input);
        expect(whole.structuredContent).toMatchObject({
          coverage: { present: rows.length, years_incomplete_count: 0 },
          target: {
            of: sound.length,
            rank: rankIn(sound),
            rank_in_month: rankIn(ofMonth),
            value: target.value,
          },
        });
        const month = await runToolContract(tool, { ...input, month: monthOf(target) });
        expect(month.structuredContent).toMatchObject({
          target: { of: ofMonth.length, rank: rankIn(ofMonth) },
        });
      }
    }
    // The record is asked for once and serves every call.
    const ofMapServer = dwd.sent.filter(({ url }) => url.host === 'cdc.dwd.de');
    expect(await measurementQueries(ofMapServer)).toMatchObject([{ layer: 'P1D_T2M_X' }]);
  });
});
