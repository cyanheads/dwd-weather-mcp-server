#!/usr/bin/env node
/**
 * @fileoverview dwd-weather-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { normalizeEnv } from '@cyanheads/mcp-ts-core/config';
import { getRegistrationFlags, getServerConfig } from './config/server-config.js';
import { buildInstructions } from './mcp-server/server-instructions.js';
import {
  closeSqlTables,
  detectSqlEngine,
  setCanvas,
  whyNoSqlTables,
} from './services/canvas/canvas-accessor.js';
import { disposeDwdClient } from './services/dwd/dwd-client.js';
import { abortSharedLoads } from './services/dwd/shared-load.js';

// Loads ./.env under Node; Bun loads it on its own. The framework's settings are first read in createApp(), which
// reports an invalid one without a stack.
getRegistrationFlags();
// SQL tables are on by default; CANVAS_PROVIDER_TYPE=none turns them off.
process.env.CANVAS_PROVIDER_TYPE =
  normalizeEnv({ provider: process.env.CANVAS_PROVIDER_TYPE }).provider ?? 'duckdb';
await detectSqlEngine();

// Imported here, because definitions read DWD_* and whether there are SQL tables while they load.
const { allToolDefinitions } = await import('./mcp-server/tools/definitions/index.js');

await createApp({
  name: 'dwd-weather-mcp-server',
  title: 'dwd-weather-mcp-server',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: allToolDefinitions,
  resources: [],
  prompts: [],
  skills: 'skills',
  instructions: buildInstructions({ hasSqlTables: whyNoSqlTables() === undefined }),
  // No tool asks the client anything, so no call needs a session to come back to.
  sessionMode: 'stateless',

  setup(core) {
    // An invalid DWD_* value stops the start here, instead of failing every call.
    getServerConfig();
    setCanvas(core.canvas);
  },

  async teardown() {
    await abortSharedLoads();
    disposeDwdClient();
    closeSqlTables();
  },
});
