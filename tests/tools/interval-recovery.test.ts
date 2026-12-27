/**
 * @fileoverview The intervals offered after a refusal must work on the same tool.
 * @module tests/tools/interval-recovery.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { compareStations } from '@/mcp-server/tools/definitions/compare-stations.tool.js';
import { getStationClimate } from '@/mcp-server/tools/definitions/get-station-climate.tool.js';

it.each([
  ['wind_gust_max', 'hour', ['day']],
  ['vapor_pressure', 'hour', ['day', 'month', 'year']],
  ['wind_speed', 'month', ['hour', 'day']],
  ['temperature_max', 'hour', ['day', 'month', 'year']],
] as const)('offers only comparable intervals for %s', async (element, interval, available) => {
  const result = await runToolContract(compareStations, {
    station_ids: ['cdc:1443'],
    element,
    interval,
    start: '2026-10-25',
    end: '2026-10-25',
  });
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'element_not_in_interval',
        available,
        recovery: {
          hint: expect.stringContaining(available.join(', ')),
        },
      },
    },
  });
  const text = JSON.stringify(result.content);
  expect(text).not.toContain('10min');
  if (element === 'wind_gust_max' || element === 'vapor_pressure') {
    expect(text).toContain('dwd_get_observations');
    expect(text).toContain('archive');
  }
});

it.each([
  ['wind_gust_max', ['day'], 'YYYY-MM-DD'],
  ['dew_point', [], 'dwd_compare_stations'],
] as const)('offers only station climate periods for %s', async (element, available, hint) => {
  const result = await runToolContract(getStationClimate, {
    station_id: 'cdc:1443',
    element,
    period: 'month',
  });
  expect(result.structuredContent).toMatchObject({
    error: {
      data: {
        reason: 'element_not_in_interval',
        available,
        recovery: {
          hint: expect.stringContaining(hint),
        },
      },
    },
  });
  expect(JSON.stringify(result.content)).toContain(hint);
  if (!available.length) {
    const recovery =
      'Use interval "hour" with dwd_get_observations for one station or dwd_compare_stations for several.';
    expect(result.structuredContent).toMatchObject({
      error: { data: { recovery: { hint: recovery } } },
    });
    expect(result.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining(recovery) }),
    );
  }
});
