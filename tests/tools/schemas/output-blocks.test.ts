/**
 * @fileoverview The shared output blocks: the fields and optional fields that §§ `resolved` and Blocks shared by the
 * climate tools give them, and the credit lines of § Output rules.
 * @module tests/tools/schemas/output-blocks.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { attributionOutput } from '@/mcp-server/tools/schemas/attribution.js';
import {
  coverageOutput,
  dayDefinitionsOutput,
  doubtfulValueOutput,
  qualityLegendOutput,
  qualityOutput,
  relocationsOutput,
  stationOutput,
} from '@/mcp-server/tools/schemas/climate-output.js';
import { resolvedOutput } from '@/mcp-server/tools/schemas/resolved-output.js';
import { ATTRIBUTION } from '@/services/dwd/attribution.js';

/** Field names, with `?` after one that can be absent. */
function fields(schema: z.ZodObject): string[] {
  return Object.entries(schema.shape)
    .map(([name, field]) => ((field as z.ZodType).safeParse(undefined).success ? `${name}?` : name))
    .toSorted();
}

function list(names: string): string[] {
  return names.split(' ').toSorted();
}

describe('the fields of the shared blocks', () => {
  it.each<[string, z.ZodObject, string]>([
    [
      'station',
      stationOutput,
      'id name state? latitude longitude elevation_m distance_km? chosen_because alternatives',
    ],
    [
      'station.alternatives',
      stationOutput.shape.alternatives.element,
      'id name distance_km elevation_m first last',
    ],
    ['coverage', coverageOutput, 'first last expected present gap_count gaps'],
    ['coverage.gaps', coverageOutput.shape.gaps.element, 'from to missing'],
    ['relocations', relocationsOutput.element, 'from to latitude longitude elevation_m'],
    ['day_definitions', dayDefinitionsOutput.element, 'from to text covers?'],
    ['quality', qualityOutput, 'flag? level?'],
    ['quality_legend', qualityLegendOutput.unwrap(), 'flags levels'],
    ['quality_legend.flags', qualityLegendOutput.unwrap().shape.flags.element, 'code text'],
    ['quality_legend.levels', qualityLegendOutput.unwrap().shape.levels.element, 'code text'],
    // The design writes quality_level without a question mark.
    ['doubtful', doubtfulValueOutput, 'date value quality_flag quality_level?'],
    [
      'resolved',
      resolvedOutput,
      'input name kind district? state? latitude? longitude? matched_by merged_into? also_matches',
    ],
  ])('%s has those of the design', (_, schema, names) => {
    expect(fields(schema)).toEqual(list(names));
  });

  it('kind and matched_by have the values of the design', () => {
    expect(resolvedOutput.shape.kind.options.toSorted()).toEqual(
      list('municipality quarter district state lake coast sea station point germany'),
    );
    expect(resolvedOutput.shape.matched_by.options.toSorted()).toEqual(
      list('name short_name alias spelling station_name coordinates station_id'),
    );
  });
});

describe('the credit lines', () => {
  it('are the texts of the design', () => {
    expect(ATTRIBUTION).toEqual({
      data: 'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.',
      places: 'Places and warning areas: © GeoBasis-DE / BKG (data modified)',
      texts: 'Source: Deutscher Wetterdienst (CC BY 4.0)',
    });
  });

  it('go out as a list of texts', () => {
    expect(attributionOutput.parse([ATTRIBUTION.data, ATTRIBUTION.places])).toHaveLength(2);
    expect(attributionOutput.safeParse(ATTRIBUTION.data).success).toBe(false);
  });
});
