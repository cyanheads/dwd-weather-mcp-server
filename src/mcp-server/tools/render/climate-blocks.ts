/**
 * @fileoverview Markdown of the blocks the climate tools share. Each function shows every field of its block in
 * `schemas/climate-output.ts`, and an empty list says that it is empty.
 * @module mcp-server/tools/render/climate-blocks
 */

import type { z } from '@cyanheads/mcp-ts-core';
import type {
  coverageOutput,
  dayDefinitionsOutput,
  doubtfulValueOutput,
  observationStationOutput,
  qualityLegendOutput,
  relocationsOutput,
} from '../schemas/climate-output.js';
import { type Column, fact, factList, joinBlocks, renderTable } from './markdown.js';

type DayDefinition = z.infer<typeof dayDefinitionsOutput>[number];
type DoubtfulValue = z.infer<typeof doubtfulValueOutput>;
type AlternativeStation = z.infer<typeof observationStationOutput>['alternatives'][number];

/** One table distinguishes a flag from a level with the same number. */
export function renderQualityLegend(
  legend: z.infer<typeof qualityLegendOutput>,
): string | undefined {
  if (!legend) return;
  const rows = [
    ...legend.flags.map((entry) => ({ kind: 'Flag', ...entry })),
    ...legend.levels.map((entry) => ({ kind: 'Level', ...entry })),
  ];
  return joinBlocks([
    '### Quality legend',
    renderTable(rows, [
      { heading: 'Kind', show: ({ kind }) => kind },
      { heading: 'Code', show: ({ code }) => code },
      { heading: 'Meaning', show: ({ text }) => text },
    ]),
  ]);
}

export function renderStation(station: z.infer<typeof observationStationOutput>): string {
  const { alternatives, distance_km } = station;
  const hasDates = alternatives.some(
    ({ first, last }) => first !== undefined || last !== undefined,
  );
  return joinBlocks([
    '### Station',
    factList([
      fact('Id', station.id),
      fact('Name', station.name),
      fact('State', station.state),
      fact('Latitude', station.latitude),
      fact('Longitude', station.longitude),
      fact('Elevation', station.elevation_m, 'm'),
      fact('Distance', distance_km, 'km'),
      fact('Chosen because', station.chosen_because),
      alternatives.length === 0 ? fact('Other stations', 'none listed') : undefined,
    ]),
    alternatives.length === 0
      ? undefined
      : joinBlocks([
          '**Other stations:**',
          renderTable(alternatives, [
            { heading: 'Id', show: ({ id }) => id },
            { heading: 'Name', show: ({ name }) => name },
            { heading: 'Distance (km)', show: (other) => other.distance_km },
            { heading: 'Elevation (m)', show: ({ elevation_m }) => elevation_m },
            ...(hasDates
              ? [
                  { heading: 'First', show: ({ first }: AlternativeStation) => first },
                  { heading: 'Last', show: ({ last }: AlternativeStation) => last },
                ]
              : []),
          ]),
        ]),
  ]);
}

/** @param facts more lines for the list, for a result with more to say about coverage */
export function renderCoverage(
  { expected, first, gap_count, gaps, last, present }: z.infer<typeof coverageOutput>,
  { facts = [], title }: { facts?: Parameters<typeof factList>[0]; title: string },
): string {
  return joinBlocks([
    `### ${title}`,
    factList([
      fact('First', first),
      fact('Last', last),
      fact('Values expected', expected),
      fact('Values present', present),
      fact('Gaps', gap_count),
      ...facts,
    ]),
    gaps.length === 0
      ? undefined
      : renderTable(gaps, [
          { heading: 'Gap from', show: ({ from }) => from },
          { heading: 'Gap to', show: ({ to }) => to },
          { heading: 'Values missing', show: ({ missing }) => missing },
        ]),
  ]);
}

/**
 * @param count `doubtful_count` of the result, which can be larger than the list
 * @param columns more columns, shown first, for a list that names the station of each value
 */
export function renderDoubtful<Value extends DoubtfulValue>(
  values: readonly Value[],
  {
    columns = [],
    count,
    unit,
  }: { columns?: readonly Column<Value>[]; count: number; unit: string },
): string {
  return joinBlocks([
    '### Doubtful values, not ranked',
    factList([fact('Number', count)]),
    values.length === 0
      ? undefined
      : renderTable(values, [
          ...columns,
          { heading: 'Date', show: ({ date }) => date },
          { heading: `Value (${unit})`, show: ({ value }) => value },
          { heading: 'Quality flag', show: ({ quality_flag }) => quality_flag },
          { heading: 'Quality level', show: ({ quality_level }) => quality_level },
        ]),
  ]);
}

/** Name the station when several share a comparison. */
export function renderRelocations(
  locations: z.infer<typeof relocationsOutput>,
  station = 'the station',
): string {
  return joinBlocks([
    `### Locations of ${station} in this period`,
    locations.length === 0
      ? 'The station did not move.'
      : renderTable(locations, [
          { heading: 'From', show: ({ from }) => from },
          { heading: 'To', show: ({ to }) => to },
          { heading: 'Latitude', show: ({ latitude }) => latitude },
          { heading: 'Longitude', show: ({ longitude }) => longitude },
          { heading: 'Elevation (m)', show: ({ elevation_m }) => elevation_m },
        ]),
  ]);
}

/**
 * @param columns more columns, shown last, for definitions that name their stations
 * @param empty what to say when there is no definition
 */
export function renderDayDefinitions<Definition extends DayDefinition>(
  definitions: readonly Definition[],
  {
    columns = [],
    empty = 'DWD gives no definition for this period.',
  }: { columns?: readonly Column<Definition>[]; empty?: string } = {},
): string {
  return joinBlocks([
    '### What a day covers',
    definitions.length === 0
      ? empty
      : renderTable(definitions, [
          { heading: 'From', show: ({ from }) => from },
          { heading: 'To', show: ({ to }) => to },
          { heading: 'Covers', show: ({ covers }) => covers },
          { heading: 'As DWD gives it', show: ({ text }) => text },
          ...columns,
        ]),
  ]);
}
