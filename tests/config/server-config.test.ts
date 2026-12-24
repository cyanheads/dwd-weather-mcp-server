/**
 * @fileoverview The server's own environment variables, against § Config of the design. Each case loads the module anew,
 * because the configuration is read once. A blank value stands for an unset one, so that no `.env` file is read in.
 * @module tests/config/server-config.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, describe, expect, it, vi } from 'vitest';

async function load({ clamp = '', drop = '' }: { clamp?: string; drop?: string }) {
  vi.resetModules();
  vi.stubEnv('DWD_CLAMP_LIMITS', clamp);
  vi.stubEnv('DWD_DATAFRAME_DROP_ENABLED', drop);
  return import('@/config/server-config.js');
}

afterEach(() => {
  vi.unstubAllEnvs();
});

const DEFAULTS = { clampLimits: true, dataframeDropEnabled: false };

describe('getServerConfig', () => {
  it('lowers large limits and hides the drop tool unless told otherwise', async () => {
    const { getRegistrationFlags, getServerConfig } = await load({});
    expect(getServerConfig()).toEqual(DEFAULTS);
    expect(getRegistrationFlags()).toEqual(DEFAULTS);
  });

  it.each([
    ['true', true],
    ['TRUE', true],
    ['1', true],
    ['yes', true],
    ['on', true],
    ['false', false],
    ['False', false],
    ['0', false],
    ['no', false],
    ['off', false],
  ])('reads %s as %s for both settings', async (text, value) => {
    const { getRegistrationFlags, getServerConfig } = await load({ clamp: text, drop: text });
    const flags = { clampLimits: value, dataframeDropEnabled: value };
    expect(getServerConfig()).toEqual(flags);
    expect(getRegistrationFlags()).toEqual(flags);
  });

  it('reads the two settings apart', async () => {
    const { getServerConfig } = await load({ clamp: 'false' });
    expect(getServerConfig()).toEqual({ clampLimits: false, dataframeDropEnabled: false });
    const other = await load({ drop: 'true' });
    expect(other.getServerConfig()).toEqual({ clampLimits: true, dataframeDropEnabled: true });
  });

  it.each([
    [{ clamp: 'maybe' }, 'DWD_CLAMP_LIMITS', 'DWD_DATAFRAME_DROP_ENABLED'],
    [{ drop: '2' }, 'DWD_DATAFRAME_DROP_ENABLED', 'DWD_CLAMP_LIMITS'],
  ])('stops on %j and names the variable', async (env, named, other) => {
    const { getServerConfig } = await load(env);
    let thrown: unknown;
    try {
      getServerConfig();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: JsonRpcErrorCode.ConfigurationError });
    expect((thrown as Error).message).toContain(named);
    expect((thrown as Error).message).not.toContain(other);
  });

  it('is read once', async () => {
    const { getServerConfig } = await load({ clamp: 'false' });
    const first = getServerConfig();
    vi.stubEnv('DWD_CLAMP_LIMITS', 'true');
    expect(getServerConfig()).toBe(first);
  });
});

describe('getRegistrationFlags', () => {
  it('reads an invalid value as the default, and the valid one beside it as sent', async () => {
    const { getRegistrationFlags } = await load({ clamp: 'maybe', drop: 'true' });
    expect(getRegistrationFlags()).toEqual({ clampLimits: true, dataframeDropEnabled: true });
    const other = await load({ clamp: 'false', drop: 'maybe' });
    expect(other.getRegistrationFlags()).toEqual({
      clampLimits: false,
      dataframeDropEnabled: false,
    });
  });
});
