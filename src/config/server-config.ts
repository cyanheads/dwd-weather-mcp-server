/**
 * @fileoverview The server's own environment variables. `CANVAS_PROVIDER_TYPE` belongs to the framework's configuration.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  clampLimits: z
    .stringbool()
    .default(true)
    .describe(
      'Serve a limit or days value above a tool’s maximum at that maximum, with a notice. When false, such a call fails.',
    ),
  dataframeDropEnabled: z
    .stringbool()
    .default(false)
    .describe('Register dwd_dataframe_drop as a callable tool.'),
});

const ENV_NAMES = {
  clampLimits: 'DWD_CLAMP_LIMITS',
  dataframeDropEnabled: 'DWD_DATAFRAME_DROP_ENABLED',
} as const satisfies Record<keyof typeof ServerConfigSchema.shape, string>;

/** The same flags, with an invalid value read as the default. */
const RegistrationFlagsSchema = z.object({
  clampLimits: ServerConfigSchema.shape.clampLimits.catch(true),
  dataframeDropEnabled: ServerConfigSchema.shape.dataframeDropEnabled.catch(false),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let config: ServerConfig | undefined;

/**
 * The parsed configuration, read once. `setup()` calls it, so an invalid value stops the start with a message naming
 * the variable.
 * @throws ConfigurationError
 */
export function getServerConfig(): ServerConfig {
  config ??= parseEnvConfig(ServerConfigSchema, ENV_NAMES);
  return config;
}

/**
 * The flags that decide what is registered, for use while tool definitions load. Never throws: definitions load before
 * `setup()`, and {@link getServerConfig} reports an invalid value there.
 */
export function getRegistrationFlags(): ServerConfig {
  return parseEnvConfig(RegistrationFlagsSchema, ENV_NAMES);
}
