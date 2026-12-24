/**
 * @fileoverview The text of the blocks that most results have: the place, the SQL table and the credits.
 * @module tests/tools/render/result-blocks.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  renderAttribution,
  renderResolved,
  renderStagedTable,
} from '@/mcp-server/tools/render/result-blocks.js';
import { ATTRIBUTION } from '@/mcp-server/tools/schemas/attribution.js';
import { resolvedOutput } from '@/mcp-server/tools/schemas/resolved-output.js';
import { stagedTableOutput } from '@/services/canvas/stage-table.js';
import { type ReadBlock, readMarkdown } from '../../helpers/read-markdown.js';

function read(markdown: string): ReadBlock[] {
  return readMarkdown([markdown])[0] ?? [];
}

/** One field each, with characters that mean something in Markdown where a caller or DWD writes the text. */
const RESOLVED: z.infer<typeof resolvedOutput> = {
  also_matches: ['Freiburg (Elbe)', 'Landkreis *Harz*', 'Halle | Westf.'],
  district: 'Stadtkreis_Freiburg_',
  input: '# Freiburg\n- <b>im</b> Breisgau \\',
  kind: 'municipality',
  latitude: 47.995,
  longitude: 7.85,
  matched_by: 'short_name',
  merged_into: 'Neue `Gemeinde`',
  name: 'Freiburg im Breisgau',
  state: 'Baden-Württemberg',
};

describe('renderResolved', () => {
  it('shows every field', () => {
    expect(Object.keys(RESOLVED).toSorted()).toEqual(Object.keys(resolvedOutput.shape).toSorted());
    expect(read(renderResolved(RESOLVED))).toEqual([
      { kind: 'heading', level: 3, text: 'Place' },
      {
        items: [
          { label: 'Sent', text: '# Freiburg\n- <b>im</b> Breisgau \\' },
          { label: 'Name', text: 'Freiburg im Breisgau' },
          { label: 'Kind', text: 'municipality' },
          { label: 'District', text: 'Stadtkreis_Freiburg_' },
          { label: 'State', text: 'Baden-Württemberg' },
          { label: 'Latitude', text: '47.995' },
          { label: 'Longitude', text: '7.85' },
          { label: 'Matched by', text: 'short_name' },
          { label: 'Merged into', text: 'Neue `Gemeinde`' },
          { label: 'Also matches', text: 'Freiburg (Elbe); Landkreis *Harz*; Halle | Westf.' },
        ],
        kind: 'list',
      },
    ]);
  });

  it('shows coordinates of 0 and says that nothing else matches', () => {
    const [, facts] = read(
      renderResolved({
        also_matches: [],
        input: '0, 0',
        kind: 'point',
        latitude: 0,
        longitude: 0,
        matched_by: 'coordinates',
        name: '0, 0',
      }),
    );
    expect(facts).toMatchObject({
      items: expect.arrayContaining([
        { label: 'Latitude', text: '0' },
        { label: 'Longitude', text: '0' },
        { label: 'Also matches', text: 'nothing else' },
      ]),
    });
  });

  // § Output rules: absent values render as `not available`. The lines are left out instead.
  it('says that the district and the state are not available, as for a sea area', () => {
    const [, facts] = read(
      renderResolved({
        also_matches: [],
        input: 'German Bight',
        kind: 'sea',
        matched_by: 'alias',
        name: 'Deutsche Bucht',
      }),
    );
    expect(facts).toMatchObject({
      items: expect.arrayContaining([
        { label: 'District', text: 'not available' },
        { label: 'State', text: 'not available' },
      ]),
    });
  });
});

describe('renderStagedTable', () => {
  it('shows every field and every column', () => {
    const table = {
      columns: [
        { name: 'station_name', type: 'VARCHAR' },
        { name: 'values|odd', type: 'DECIMAL(18,3)[]' },
      ],
      expires_at: '2026-12-23T13:00:00.000Z',
      name: 'dwd_observations_k3x9',
      next_step: 'Call dwd_dataframe_query with a *SELECT* over this table.',
      row_count: 46_020,
    };
    expect(Object.keys(table).toSorted()).toEqual(Object.keys(stagedTableOutput.shape).toSorted());
    expect(read(renderStagedTable(table))).toEqual([
      { kind: 'heading', level: 3, text: 'SQL table' },
      {
        items: [
          { label: 'Name', text: 'dwd_observations_k3x9' },
          { label: 'Rows', text: '46020' },
          { label: 'Expires', text: '2026-12-23T13:00:00.000Z' },
          { label: 'Next step', text: 'Call dwd_dataframe_query with a *SELECT* over this table.' },
        ],
        kind: 'list',
      },
      {
        header: ['Column', 'Type'],
        kind: 'table',
        rows: [
          ['station_name', 'VARCHAR'],
          ['values|odd', 'DECIMAL(18,3)[]'],
        ],
      },
    ]);
  });
});

describe('renderAttribution', () => {
  it('shows each line as DWD’s licence words it', () => {
    const quarter = '© Stadt Köln | [OpenStreetMap](https://www.openstreetmap.org) contributors';
    expect(read(renderAttribution([ATTRIBUTION.data, ATTRIBUTION.places, quarter]))).toEqual([
      { kind: 'heading', level: 3, text: 'Credits' },
      {
        items: [
          {
            text: 'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.',
          },
          { text: 'Places and warning areas: © GeoBasis-DE / BKG (data modified)' },
          { text: quarter },
        ],
        kind: 'list',
      },
    ]);
  });
});
