/**
 * @fileoverview The intervals offered after a refusal must work on the same tool.
 * @module tests/tools/interval-recovery.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { compareStations } from '@/mcp-server/tools/definitions/compare-stations.tool.js';
import { getStationClimate } from '@/mcp-server/tools/definitions/get-station-climate.tool.js';

it.each([
  ['wind_gust_max', 'hour', ['10min', 'day']],
  ['vapor_pressure', 'hour', ['day', 'month', 'year']],
  ['wind_speed', 'month', ['10min', 'hour', 'day']],
  ['temperature_max', 'hour', ['10min', 'day', 'month', 'year']],
  ['snow_depth', '10min', ['day']],
  ['pressure_sea_level', '10min', ['hour']],
  ['cloud_cover', '10min', ['hour', 'day', 'month', 'year']],
  ['vapor_pressure', '10min', ['day', 'month', 'year']],
  ['soil_temperature_5cm', '10min', ['hour']],
  ['wind_force', '10min', ['month', 'year']],
  ['global_radiation', '10min', []],
  ['global_radiation', 'day', []],
  ['soil_moisture', 'day', []],
  ['soil_moisture_sand', 'day', []],
  ['potential_evapotranspiration', 'day', []],
  ['frost_depth', 'day', []],
] as const)(
  'offers only comparable intervals for %s (%s)',
  async (element, interval, available) => {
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
            hint: available.length
              ? expect.stringContaining(available.join(', '))
              : 'Use dwd_get_observations for one station.',
          },
        },
      },
    });
    const text = JSON.stringify(result.content);
    if ((available as readonly string[]).includes('10min')) {
      expect(text).toContain('10min');
    } else if (interval !== '10min') {
      expect(text).not.toContain('10min');
    }
    if (interval === 'hour' && (element === 'wind_gust_max' || element === 'vapor_pressure')) {
      expect(text).toContain('dwd_get_observations');
      expect(text).toContain('archive');
    }
    if (!available.length) {
      expect(text).toContain('Use dwd_get_observations for one station.');
    }
  },
);

it.each([
  ['wind_gust_max', ['day'], 'YYYY-MM-DD'],
  ['dew_point', [], 'dwd_compare_stations'],
  ['global_radiation', [], 'dwd_get_observations'],
  ['soil_moisture', [], 'dwd_get_observations'],
  ['soil_moisture_sand', [], 'dwd_get_observations'],
  ['potential_evapotranspiration', [], 'dwd_get_observations'],
  ['frost_depth', [], 'dwd_get_observations'],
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
      hint === 'dwd_get_observations'
        ? 'Use dwd_get_observations for one station.'
        : 'Use interval "hour" with dwd_get_observations for one station or dwd_compare_stations for several.';
    expect(result.structuredContent).toMatchObject({
      error: { data: { recovery: { hint: recovery } } },
    });
    expect(result.content).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining(recovery) }),
    );
  }
});
