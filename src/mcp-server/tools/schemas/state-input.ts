/**
 * @fileoverview The `state` input of the tools that take all stations of a federal state.
 * @module mcp-server/tools/schemas/state-input
 */

import { stateNotFound } from '@/services/dwd/dwd-errors.js';
import { findState, type GermanState } from '@/services/places/regions.js';

/** @throws NotFound `state_not_found` when the text names no German state */
export function readState(text: string): GermanState {
  const state = findState(text);
  if (!state) throw stateNotFound(text);
  return state;
}
