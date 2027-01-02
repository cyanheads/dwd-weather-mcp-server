/**
 * @fileoverview Every tool of the server, in the order a client lists them.
 * @module mcp-server/tools/definitions
 */

import type { AnyToolDefinition } from '@cyanheads/mcp-ts-core/tools';
import { compareStations } from './compare-stations.tool.js';
import { dataframeDescribe } from './dataframe-describe.tool.js';
import { dataframeDrop } from './dataframe-drop.tool.js';
import { dataframeQuery } from './dataframe-query.tool.js';
import { findStations } from './find-stations.tool.js';
import { getHealthForecast } from './get-health-forecast.tool.js';
import { getObservations } from './get-observations.tool.js';
import { getOutlook } from './get-outlook.tool.js';
import { getRainRadar } from './get-rain-radar.tool.js';
import { getRainReturnPeriods } from './get-rain-return-periods.tool.js';
import { getRegionalClimate } from './get-regional-climate.tool.js';
import { getStationClimate } from './get-station-climate.tool.js';
import { getWarnings } from './get-warnings.tool.js';
import { getWeather } from './get-weather.tool.js';
import { listReference } from './list-reference.tool.js';
import { rankStations } from './rank-stations.tool.js';

export const allToolDefinitions: AnyToolDefinition[] = [
  getWeather,
  getRainRadar,
  getWarnings,
  getOutlook,
  getHealthForecast,
  findStations,
  getObservations,
  compareStations,
  getStationClimate,
  rankStations,
  getRegionalClimate,
  getRainReturnPeriods,
  listReference,
  dataframeDescribe,
  dataframeQuery,
  dataframeDrop,
];
