/**
 * @fileoverview The text of the blocks the climate tools share, read back with an independent Markdown parser and
 * compared with the values that went in. Names hold characters that mean something in Markdown.
 * @module tests/tools/render/climate-blocks.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import {
  renderCoverage,
  renderDayDefinitions,
  renderDoubtful,
  renderRelocations,
  renderStation,
} from '@/mcp-server/tools/render/climate-blocks.js';
import {
  coverageOutput,
  dayDefinitionsOutput,
  doubtfulValueOutput,
  relocationsOutput,
  stationOutput,
} from '@/mcp-server/tools/schemas/climate-output.js';
import { type ReadBlock, readMarkdown } from '../../helpers/read-markdown.js';

function read(markdown: string): ReadBlock[] {
  return readMarkdown([markdown])[0] ?? [];
}

/** Every text and number in a value, as text. */
function leaves(value: unknown): string[] {
  return typeof value === 'object' && value !== null
    ? Object.values(value).flatMap(leaves)
    : [String(value)];
}

/** The fields of a schema that a sample leaves out, lists of objects included. None may be, or a new field goes untested. */
function unsampled(schema: z.ZodType, sample: unknown): string[] {
  if (schema instanceof z.ZodOptional) return unsampled(schema.unwrap() as z.ZodType, sample);
  if (schema instanceof z.ZodArray) {
    return unsampled(schema.element as z.ZodType, (sample as unknown[])[0]);
  }
  if (!(schema instanceof z.ZodObject)) return [];
  return Object.entries(schema.shape).flatMap(([name, field]) => {
    const value = (sample as Record<string, unknown> | undefined)?.[name];
    return value === undefined ? [name] : unsampled(field as z.ZodType, value);
  });
}

const STATION = {
  alternatives: [
    {
      distance_km: 1.9,
      elevation_m: 279,
      first: '1949-01-01',
      id: 'cdc:1444',
      last: '2006-08-30',
      name: 'Freiburg|Herdern *alt*',
    },
    {
      distance_km: 0,
      elevation_m: -1.5,
      first: '1881-01-01',
      id: 'cdc:1346',
      last: '2026-12-22',
      name: 'Feldberg/Schwarzwald <Gipfel>',
    },
  ],
  chosen_because: 'nearest station with `temperature_max` since 1881\n# still reporting',
  distance_km: 3.7,
  elevation_m: 237,
  id: 'cdc:1443',
  latitude: 48.0232,
  longitude: 7.8343,
  name: '# Freiburg \\ (Flugplatz)',
  state: 'Baden-Württemberg',
};

describe('renderStation', () => {
  it('shows every field and every other station', () => {
    expect(unsampled(stationOutput, STATION)).toEqual([]);
    expect(read(renderStation(STATION))).toEqual([
      { kind: 'heading', level: 3, text: 'Station' },
      {
        items: [
          { label: 'Id', text: 'cdc:1443' },
          { label: 'Name', text: '# Freiburg \\ (Flugplatz)' },
          { label: 'State', text: 'Baden-Württemberg' },
          { label: 'Latitude', text: '48.0232' },
          { label: 'Longitude', text: '7.8343' },
          { label: 'Elevation', text: '237 m' },
          { label: 'Distance', text: '3.7 km' },
          {
            label: 'Chosen because',
            text: 'nearest station with `temperature_max` since 1881\n# still reporting',
          },
        ],
        kind: 'list',
      },
      { kind: 'paragraph', label: 'Other stations', text: '' },
      {
        header: ['Id', 'Name', 'Distance (km)', 'Elevation (m)', 'First', 'Last'],
        kind: 'table',
        rows: [
          ['cdc:1444', 'Freiburg|Herdern *alt*', '1.9', '279', '1949-01-01', '2006-08-30'],
          ['cdc:1346', 'Feldberg/Schwarzwald <Gipfel>', '0', '-1.5', '1881-01-01', '2026-12-22'],
        ],
      },
    ]);
  });

  it('says that there are no other stations', () => {
    const blocks = read(renderStation({ ...STATION, alternatives: [] }));
    expect(blocks).toHaveLength(2);
    expect(blocks[1]).toMatchObject({
      items: expect.arrayContaining([{ label: 'Other stations', text: 'none listed' }]),
    });
  });

  it('shows a distance of 0 and a height of 0', () => {
    const [, facts] = read(renderStation({ ...STATION, distance_km: 0, elevation_m: 0 }));
    expect(facts).toMatchObject({
      items: expect.arrayContaining([
        { label: 'Elevation', text: '0 m' },
        { label: 'Distance', text: '0 km' },
      ]),
    });
  });

  it('omits First and Last columns when alternatives come from a dateless station list', () => {
    const dateless = {
      ...STATION,
      alternatives: STATION.alternatives.map(({ first: _f, last: _l, ...rest }) => rest),
    };
    expect(read(renderStation(dateless)).at(-1)).toEqual({
      header: ['Id', 'Name', 'Distance (km)', 'Elevation (m)'],
      kind: 'table',
      rows: [
        ['cdc:1444', 'Freiburg|Herdern *alt*', '1.9', '279'],
        ['cdc:1346', 'Feldberg/Schwarzwald <Gipfel>', '0', '-1.5'],
      ],
    });
  });

  // § Output rules: absent values render as `not available`. The lines are left out instead.
  it('says that the state and the distance are not available', () => {
    const { distance_km: _distance, state: _state, ...sparse } = STATION;
    const [, facts] = read(renderStation(sparse));
    expect(facts).toMatchObject({
      items: expect.arrayContaining([
        { label: 'State', text: 'not available' },
        { label: 'Distance', text: 'not available' },
      ]),
    });
  });
});

const COVERAGE = {
  expected: 53_156,
  first: '1881-01-01',
  gap_count: 23,
  gaps: [
    { from: '1922-01-01', missing: 9862, to: '1948-12-31' },
    { from: '1945-04-01', missing: 1, to: '1945-04-01' },
  ],
  last: '2026-12-22',
  present: 43_293,
};

describe('renderCoverage', () => {
  it('shows every field, and the count of gaps beside the ones listed', () => {
    expect(unsampled(coverageOutput, COVERAGE)).toEqual([]);
    expect(read(renderCoverage(COVERAGE, { title: 'Coverage' }))).toEqual([
      { kind: 'heading', level: 3, text: 'Coverage' },
      {
        items: [
          { label: 'First', text: '1881-01-01' },
          { label: 'Last', text: '2026-12-22' },
          { label: 'Values expected', text: '53156' },
          { label: 'Values present', text: '43293' },
          { label: 'Gaps', text: '23' },
        ],
        kind: 'list',
      },
      {
        header: ['Gap from', 'Gap to', 'Values missing'],
        kind: 'table',
        rows: [
          ['1922-01-01', '1948-12-31', '9862'],
          ['1945-04-01', '1945-04-01', '1'],
        ],
      },
    ]);
  });

  it('is one list, with the facts of the caller at its end, for a record without a gap', () => {
    const blocks = read(
      renderCoverage(
        { ...COVERAGE, gap_count: 0, gaps: [] },
        { facts: ['**Incomplete years:** 4', undefined], title: 'Coverage of the whole record' },
      ),
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ text: 'Coverage of the whole record' });
    expect(blocks[1]).toMatchObject({
      items: [
        { label: 'First' },
        { label: 'Last' },
        { label: 'Values expected' },
        { label: 'Values present' },
        { label: 'Gaps', text: '0' },
        { label: 'Incomplete years', text: '4' },
      ],
      kind: 'list',
    });
  });
});

const DOUBTFUL = [
  { date: '1921-07-28', quality_flag: 5, quality_level: 3, value: 38.5 },
  { date: '1893-01-19', quality_flag: 7, value: -0.4 },
];

describe('renderDoubtful', () => {
  it('shows every field, and a level that DWD did not give', () => {
    expect(unsampled(doubtfulValueOutput, DOUBTFUL[0])).toEqual([]);
    expect(read(renderDoubtful(DOUBTFUL, { count: 31, unit: '°C' }))).toEqual([
      { kind: 'heading', level: 3, text: 'Doubtful values, not ranked' },
      { items: [{ label: 'Number', text: '31' }], kind: 'list' },
      {
        header: ['Date', 'Value (°C)', 'Quality flag', 'Quality level'],
        kind: 'table',
        rows: [
          ['1921-07-28', '38.5', '5', '3'],
          ['1893-01-19', '-0.4', '7', 'not available'],
        ],
      },
    ]);
  });

  it('puts the columns of a list over many stations first', () => {
    const values = DOUBTFUL.map((value) => ({ ...value, name: 'Halle|Kröllwitz' }));
    const [, , table] = read(
      renderDoubtful(values, {
        columns: [{ heading: 'Station', show: ({ name }) => name }],
        count: 2,
        unit: 'mm',
      }),
    );
    expect(table).toMatchObject({
      header: ['Station', 'Date', 'Value (mm)', 'Quality flag', 'Quality level'],
      rows: [
        ['Halle|Kröllwitz', '1921-07-28', '38.5', '5', '3'],
        ['Halle|Kröllwitz', '1893-01-19', '-0.4', '7', 'not available'],
      ],
    });
  });

  it('says that there are none', () => {
    expect(read(renderDoubtful([], { count: 0, unit: '°C' }))).toEqual([
      { kind: 'heading', level: 3, text: 'Doubtful values, not ranked' },
      { items: [{ label: 'Number', text: '0' }], kind: 'list' },
    ]);
  });
});

const LOCATIONS = [
  { elevation_m: 269, from: '1881-01-01', latitude: 47.9981, longitude: 7.8425, to: '1921-12-31' },
  { elevation_m: 237, from: '2006-08-31', latitude: 48.0232, longitude: 7.8343, to: '2026-12-22' },
];

describe('renderRelocations', () => {
  it('shows every field of every location', () => {
    expect(unsampled(relocationsOutput, LOCATIONS)).toEqual([]);
    expect(read(renderRelocations(LOCATIONS))).toEqual([
      { kind: 'heading', level: 3, text: 'Locations of the station in this period' },
      {
        header: ['From', 'To', 'Latitude', 'Longitude', 'Elevation (m)'],
        kind: 'table',
        rows: [
          ['1881-01-01', '1921-12-31', '47.9981', '7.8425', '269'],
          ['2006-08-31', '2026-12-22', '48.0232', '7.8343', '237'],
        ],
      },
    ]);
  });

  it('says that the station did not move', () => {
    expect(read(renderRelocations([]))).toEqual([
      { kind: 'heading', level: 3, text: 'Locations of the station in this period' },
      { kind: 'paragraph', text: 'The station did not move.' },
    ]);
  });
});

const DEFINITIONS = [
  {
    covers: 'from 06:00 UTC to 06:00 UTC of the day after',
    from: '1971-01-01',
    text: '24 h | 05:51 UTC - 05:50 UTC FT\n*Summe*',
    to: '2026-12-22',
  },
  { from: '1881-01-01', text: 'unbekannt', to: '1970-12-31' },
];

describe('renderDayDefinitions', () => {
  it('shows every field, DWD’s text as it is, and where there is no English', () => {
    expect(unsampled(dayDefinitionsOutput, DEFINITIONS)).toEqual([]);
    expect(read(renderDayDefinitions(DEFINITIONS))).toEqual([
      { kind: 'heading', level: 3, text: 'What a day covers' },
      {
        header: ['From', 'To', 'Covers', 'As DWD gives it'],
        kind: 'table',
        rows: [
          [
            '1971-01-01',
            '2026-12-22',
            'from 06:00 UTC to 06:00 UTC of the day after',
            '24 h | 05:51 UTC - 05:50 UTC FT\n*Summe*',
          ],
          ['1881-01-01', '1970-12-31', 'not available', 'unbekannt'],
        ],
      },
    ]);
  });

  it('says that there is none', () => {
    expect(read(renderDayDefinitions([]))).toEqual([
      { kind: 'heading', level: 3, text: 'What a day covers' },
      { kind: 'paragraph', text: 'DWD gives no definition for this period.' },
    ]);
  });
});

describe('the samples above', () => {
  it('fit the schemas the results are checked against, and hold no value twice by accident', () => {
    expect(stationOutput.parse(STATION)).toEqual(STATION);
    expect(coverageOutput.parse(COVERAGE)).toEqual(COVERAGE);
    expect(z.array(doubtfulValueOutput).parse(DOUBTFUL)).toEqual(DOUBTFUL);
    expect(relocationsOutput.parse(LOCATIONS)).toEqual(LOCATIONS);
    expect(dayDefinitionsOutput.parse(DEFINITIONS)).toEqual(DEFINITIONS);
    expect(new Set(leaves(COVERAGE.gaps[0])).size).toBe(3);
  });
});
