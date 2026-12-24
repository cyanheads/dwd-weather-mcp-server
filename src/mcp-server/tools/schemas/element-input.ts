/**
 * @fileoverview The climate element as an input, shared by the station climate tools.
 * @module mcp-server/tools/schemas/element-input
 */

import { z } from '@cyanheads/mcp-ts-core';
import { ELEMENT_NAMES, ELEMENT_SPELLINGS } from '@/services/climate/elements.js';
import { enumText } from './text-input.js';

/**
 * Turns `tmax`, `Höchsttemperatur` or `TXK` into `temperature_max`. For an element that may be left out or has a
 * default: `z.preprocess(elementText, z.enum(ELEMENT_NAMES).optional())`.
 */
export const elementText = enumText(ELEMENT_NAMES, ELEMENT_SPELLINGS);

/** One required element, also as the item of an array. */
export const elementInput = z
  .preprocess(elementText, z.enum(ELEMENT_NAMES))
  .describe(
    'Climate element. dwd_list_reference with topic elements lists units and the intervals each one exists in.',
  );
