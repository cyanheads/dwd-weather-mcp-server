/**
 * @fileoverview The error rows that tools repeat for failures of the service layer, against the errors that layer
 * throws. A client reads the rows before a call and the error after it, so both have to say the same.
 * @module tests/tools/error-texts.test
 */

import type { McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import * as errors from '@/services/dwd/dwd-errors.js';

const THROWN: readonly McpError[] = [
  errors.elementNotInInterval('text'),
  errors.invalidDate('text'),
  errors.limitTooLarge('limit', 2, 1),
  errors.locationConflict('text'),
  errors.locationMissing(),
  errors.noStationNearby('text'),
  errors.outsideGermany(0, 0),
  errors.outsideWarningArea(0, 0),
  errors.placeAmbiguous('Halle', []),
  errors.placeHasNoState('text'),
  errors.placeNotFound('text'),
  errors.placeTooBroad('Bayern', []),
  errors.serverBusy(1),
  errors.stateNotFound('text'),
  errors.stationIdAmbiguous('text'),
  errors.stationNotFound('text'),
  errors.upstreamChanged('text'),
  errors.upstreamTimeout('text'),
  errors.upstreamUnavailable('text'),
  errors.warningsOutOfDate('text'),
];

/** The SQL tools have a service layer of their own, whose errors have no recovery text to compare. */
const SQL_REASONS = [
  'invalid_sql',
  'query_timeout',
  'result_too_large',
  'sql_too_long',
  'table_not_found',
];

const thrownByReason = new Map(
  THROWN.map(({ code, data }) => [
    data?.reason,
    {
      code,
      recovery: (data as { recovery: { hint: string } }).recovery.hint,
      retryable: data?.retryable as boolean | undefined,
    },
  ]),
);

const rows = allToolDefinitions.flatMap(({ errors: declared = [], name }) =>
  declared
    .filter(({ thrownBy }) => thrownBy === 'service')
    .map((row) => ({ name, reason: row.reason, row })),
);

describe('error rows for the service layer', () => {
  it('knows an error for every reason that a tool declares', () => {
    const unknown = rows
      .filter(({ reason }) => !thrownByReason.has(reason) && !SQL_REASONS.includes(reason))
      .map(({ name, reason }) => `${name}: ${reason}`);
    expect(unknown).toEqual([]);
  });

  it('has a tool that declares each error', () => {
    const declared = new Set(rows.map(({ reason }) => reason));
    expect([...thrownByReason.keys()].filter((reason) => !declared.has(String(reason)))).toEqual(
      [],
    );
  });

  it.each(rows.filter(({ reason }) => thrownByReason.has(reason)))(
    '$name declares $reason as it is thrown',
    ({ reason, row }) => {
      const { code, recovery, retryable } = row;
      expect({ code, recovery, retryable }).toEqual(thrownByReason.get(reason));
    },
  );
});
