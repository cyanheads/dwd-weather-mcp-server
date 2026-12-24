/**
 * @fileoverview Which warnings are in force, which of them cover a place, and their order, filters, counts and heights.
 * Every case that a warning may be lost in has one of its own, because "none in force" is the answer people act on.
 * @module tests/services/warnings/warning-match.test
 */

import { describe, expect, it } from 'vitest';
import type { WarningCell } from '@/services/places/place-index.js';
import { type CapWarning, parseWarning } from '@/services/warnings/cap-parser.js';
import {
  byImportance,
  countHazards,
  heightRangeOf,
  type PlaceWarning,
  passesFilters,
  warningsFor,
} from '@/services/warnings/warning-match.js';
import { type CapInput, capDocument } from '../../helpers/cap-file.js';

const NOW = new Date('2026-12-24T09:00:00Z');

const read = (input: CapInput = {}): CapWarning =>
  parseWarning(new TextEncoder().encode(capDocument(input)), 'en');

const cellsOf = (...ids: readonly string[]): WarningCell[] =>
  ids.map((id) => ({ id, kind: 'municipality', name: id, population: 1000 }));

const isInForce = (input: CapInput, at = NOW): boolean =>
  warningsFor([read(input)], undefined, at).length === 1;

describe('a warning is left out', () => {
  it.each([
    ['status Test', { status: 'Test' }],
    ['status Exercise', { status: 'Exercise' }],
    ['status System', { status: 'System' }],
    ['status Draft', { status: 'Draft' }],
    ['group TEST', { groups: ['TEST'] }],
    ['group TEST beside another', { groups: ['WIND', 'TEST'] }],
    ['event code 98', { eventCode: '98' }],
    ['event code 99', { eventCode: '99' }],
    ['message type Cancel', { messageType: 'Cancel' }],
    ['response type AllClear', { responseType: 'AllClear' }],
    ['an end a second ago', { expires: '2026-12-24T09:59:59+01:00' }],
    ['an end that is exactly now', { expires: '2026-12-24T10:00:00+01:00' }],
  ] satisfies [string, CapInput][])('with %s', (_what, input) => {
    expect(isInForce({ expires: null, ...input })).toBe(false);
  });
});

describe('a warning is kept', () => {
  it.each([
    ['an end in a second', { expires: '2026-12-24T10:00:01+01:00' }],
    ['an end in the summer offset, an hour ahead', { expires: '2026-12-24T12:00:00+02:00' }],
    ['no end', { expires: null }],
    ['a beginning still to come', { onset: '2026-12-25T18:00:00+01:00' }],
    ['message type Update', { messageType: 'Update' }],
    ['an unknown status', { status: 'Preliminary' }],
    ['a status in other letters', { status: 'actual' }],
    ['an unknown message type', { messageType: 'Ack' }],
    ['an unknown response type', { responseType: 'Shelter' }],
    ['no response type', { without: ['responseType'] }],
    ['an unknown level', { severity: 'Unknown' }],
    ['an unknown urgency', { urgency: 'Expected' }],
    ['an unknown group', { groups: ['VOLCANIC_ASH'] }],
    ['an unknown event code', { eventCode: '777' }],
    ['neither group nor event code', { eventCode: null, groups: [] }],
  ] satisfies [string, CapInput][])('with %s', (_what, input) => {
    expect(isInForce(input)).toBe(true);
  });

  it('at a moment before its end, although it has ended since', () => {
    const over = { expires: '2026-12-23T18:00:00+01:00' };
    expect(isInForce(over)).toBe(false);
    expect(isInForce(over, new Date('2026-12-23T16:59:59.999Z'))).toBe(true);
    expect(isInForce(over, new Date('2026-12-23T17:00:00Z'))).toBe(false);
  });
});

describe('a place', () => {
  const both = read({
    areas: [
      { altitude: '3280.8399', cells: ['708311002'], name: 'Freiburg-Ost' },
      { cells: ['708311001'], name: 'Freiburg-West' },
      { cells: ['805962004'], name: 'Altena' },
    ],
    id: 'both',
  });
  const west = read({ id: 'west' });

  it('gets the warnings with one of its cells, each with those cells alone', () => {
    const found = warningsFor([both, west], cellsOf('708311001', '708311002'), NOW);
    expect(found).toEqual([
      {
        areas: [
          { cellId: '708311001', name: 'Freiburg-West' },
          { altitudeMinM: 1000, cellId: '708311002', name: 'Freiburg-Ost' },
        ],
        coversWholePlace: true,
        warning: both,
      },
      {
        areas: [{ cellId: '708311001', name: 'Freiburg-West' }],
        coversWholePlace: false,
        warning: west,
      },
    ]);
  });

  it('gets none that names other cells only, not even one whose number begins alike', () => {
    expect(warningsFor([both, west], cellsOf('70831100', '7083110011'), NOW)).toEqual([]);
    expect(warningsFor([west], cellsOf('708311002'), NOW)).toEqual([]);
  });

  it('counts a cell once that is among its cells twice', () => {
    const [found] = warningsFor([west], cellsOf('708311001', '708311001'), NOW);
    expect(found).toMatchObject({ coversWholePlace: true });
    expect(found?.areas).toHaveLength(1);
  });

  it('that is all of Germany gets every warning with all its areas and no coverage', () => {
    const [found, ...others] = warningsFor([both], undefined, NOW);
    expect(others).toEqual([]);
    expect(found?.areas.map(({ cellId }) => cellId)).toEqual([
      '708311002',
      '708311001',
      '805962004',
    ]);
    expect(found).not.toHaveProperty('coversWholePlace');
  });

  it('without cells gets no warning, as opposed to one of which the cells are not given', () => {
    expect(warningsFor([both], [], NOW)).toEqual([]);
  });
});

const inPlace = (input: CapInput = {}): PlaceWarning => ({ areas: [], warning: read(input) });

describe('the filters', () => {
  it.each([
    ['Minor', [1]],
    ['Moderate', [1, 2]],
    ['Severe', [1, 2, 3]],
    ['Extreme', [1, 2, 3, 4]],
  ])('let level %s through for min_level %j', (severity, levels) => {
    const warning = inPlace({ severity });
    expect([1, 2, 3, 4].filter((minLevel) => passesFilters(warning, { minLevel }))).toEqual(levels);
  });

  it('let a warning about two hazards through for either, and for no other', () => {
    const warning = inPlace({ eventCode: '74', groups: ['SNOWDRIFT', 'WIND'] });
    const asked = ['snow', 'wind', 'ice', 'rain'] as const;
    expect(asked.map((hazard) => passesFilters(warning, { hazard, minLevel: 1 }))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('are applied together', () => {
    const warning = inPlace({ groups: ['WIND'], severity: 'Moderate' });
    expect(passesFilters(warning, { hazard: 'wind', minLevel: 2 })).toBe(true);
    expect(passesFilters(warning, { hazard: 'wind', minLevel: 3 })).toBe(false);
    expect(passesFilters(warning, { hazard: 'fog', minLevel: 2 })).toBe(false);
  });

  // docs/design.md, tool 3, "Unknown codes": a warning passes a filter that its unknown code leaves open.
  it.each([
    ['level', { groups: ['FOG'], severity: 'Unknown' }, { minLevel: 4 }],
    ['group', { groups: ['VOLCANIC_ASH'], severity: 'Extreme' }, { hazard: 'wind', minLevel: 4 }],
    [
      'group beside a known one',
      { groups: ['FOG', 'VOLCANIC_ASH'] },
      { hazard: 'wind', minLevel: 1 },
    ],
    [
      'event code without a group',
      { eventCode: '777', groups: [] },
      { hazard: 'wind', minLevel: 1 },
    ],
  ] as const)('let a warning with an unknown %s through', (_what, input, filters) => {
    expect(passesFilters(inPlace(input), filters)).toBe(true);
  });

  it.each([
    ['level', { groups: ['FOG'], severity: 'Unknown' }, { hazard: 'wind', minLevel: 1 }],
    ['group', { groups: ['VOLCANIC_ASH'], severity: 'Minor' }, { minLevel: 4 }],
    ['urgency', { severity: 'Minor', urgency: 'Expected' }, { minLevel: 4 }],
    ['event code with a known group', { eventCode: '777' }, { hazard: 'fog', minLevel: 1 }],
  ] as const)(
    'keep out a warning with an unknown %s by what is known of it',
    (_what, input, filters) => {
      expect(passesFilters(inPlace(input), filters)).toBe(false);
    },
  );
});

/** The ids after sorting, the same from both directions, so that an order already there hides nothing. */
function sorted(inputs: readonly CapInput[]): string[] {
  const warnings = inputs.map(inPlace);
  const ids = [...warnings].sort(byImportance).map(({ warning }) => warning.id);
  const reversed = [...warnings].reverse().sort(byImportance);
  expect(reversed.map(({ warning }) => warning.id)).toEqual(ids);
  return ids;
}

describe('the order', () => {
  it('is by level, then by beginning, then by id', () => {
    expect(
      sorted([
        { id: 'b', onset: '2026-12-24T08:00:00+01:00', severity: 'Moderate' },
        { id: 'late', onset: '2026-12-24T20:00:00+01:00', severity: 'Extreme' },
        { id: 'a', onset: '2026-12-24T08:00:00+01:00', severity: 'Moderate' },
        { id: 'minor', onset: '2026-12-20T08:00:00+01:00', severity: 'Minor' },
        { id: 'severe', onset: '2026-12-24T09:00:00+01:00', severity: 'Severe' },
        // 07:30 in German time, though its text sorts after 08:00.
        { id: 'offset', onset: '2026-12-24T08:30:00+02:00', severity: 'Moderate' },
      ]),
    ).toEqual(['late', 'severe', 'offset', 'a', 'b', 'minor']);
  });

  it('puts a level that is not known above the highest', () => {
    expect(
      sorted([
        { id: 'extreme', onset: '2026-12-24T01:00:00+01:00', severity: 'Extreme' },
        { id: 'unknown', onset: '2026-12-24T08:00:00+01:00', severity: 'Catastrophic' },
        { id: 'minor', severity: 'Minor' },
      ]),
    ).toEqual(['unknown', 'extreme', 'minor']);
  });

  // A known level keeps its place, so that a minor warning never stands above an extreme one.
  it.each([
    ['urgency', { urgency: 'Expected' }],
    ['group', { groups: ['VOLCANIC_ASH'] }],
    ['event code', { eventCode: '777' }],
  ] satisfies [string, CapInput][])(
    'leaves a warning with an unknown %s at its level',
    (_what, input) => {
      expect(
        sorted([
          { id: 'extreme', severity: 'Extreme' },
          { ...input, id: 'unknown', severity: 'Minor' },
        ]),
      ).toEqual(['extreme', 'unknown']);
    },
  );
});

describe('the counts', () => {
  it('are one row for each hazard at each level, in the order of the warnings', () => {
    const warnings = [
      { groups: ['WIND'], severity: 'Severe' },
      { groups: ['SNOWDRIFT', 'WIND'], severity: 'Moderate' },
      { groups: ['WIND'], severity: 'Moderate' },
      { groups: ['SLIPPERINESS', 'BLACK_ICE'], severity: 'Moderate' },
      { groups: ['WIND'], severity: 'Severe' },
    ].map(inPlace);
    expect(countHazards(warnings)).toEqual([
      { count: 2, hazard: 'wind', level: 3 },
      { count: 1, hazard: 'snow', level: 2 },
      { count: 2, hazard: 'wind', level: 2 },
      { count: 1, hazard: 'ice', level: 2 },
    ]);
  });

  it('leave out what is not known and never the warning', () => {
    const warnings = [
      { eventCode: null, groups: [], severity: 'Unknown' },
      { eventCode: null, groups: [], severity: 'Minor' },
      { groups: ['VOLCANIC_ASH'], severity: 'Unknown' },
      { eventCode: '777', groups: [], severity: 'Catastrophic' },
    ].map(inPlace);
    expect(countHazards(warnings)).toEqual([
      { count: 2 },
      { count: 1, level: 1 },
      { count: 1, hazard: 'VOLCANIC_ASH' },
    ]);
  });

  it('are none without warnings', () => {
    expect(countHazards([])).toEqual([]);
  });
});

describe('the height range', () => {
  const area = (altitudeMinM?: number, altitudeMaxM?: number) => ({
    cellId: '1',
    name: '1',
    ...(altitudeMinM !== undefined && { altitudeMinM }),
    ...(altitudeMaxM !== undefined && { altitudeMaxM }),
  });

  it.each([
    ['one area without limits', [area()], { varies: false }],
    ['one area with both', [area(600, 1500)], { maxM: 1500, minM: 600, varies: false }],
    ['two areas alike', [area(600), area(600)], { minM: 600, varies: false }],
    ['different lower limits', [area(1000), area(600)], { minM: 600, varies: true }],
    [
      'different upper limits',
      [area(undefined, 800), area(undefined, 1200)],
      { maxM: 1200, varies: true },
    ],
    // Down to sea level somewhere is the widest range.
    ['a lower limit in some areas', [area(600), area()], { varies: true }],
    ['an upper limit in some areas', [area(600, 800), area(600)], { minM: 600, varies: true }],
  ])('of %s', (_what, areas, range) => {
    expect(heightRangeOf(areas)).toEqual(range);
    expect(heightRangeOf([...areas].reverse())).toEqual(range);
  });
});
