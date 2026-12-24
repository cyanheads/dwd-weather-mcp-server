/**
 * @fileoverview DWD's quality codes. The expected meanings are the ones in its data set description of daily values,
 * section "Quality information".
 * @module tests/services/climate/quality.test
 */

import { describe, expect, it } from 'vitest';
import {
  isDoubtful,
  parseQualityCode,
  QUALITY_FLAGS,
  QUALITY_LEVELS,
  qualityFlagText,
  qualityLevelText,
  TEN_MINUTE_FLAGS_NOTICE,
} from '@/services/climate/quality.js';

describe('quality flags', () => {
  it.each([
    [0, /not flagged/],
    [1, /no objections/],
    [2, /^corrected$/],
    [3, /confirmed.*objection rejected/],
    [4, /added or calculated/],
    [5, /^objected to$/],
    [6, /only formally checked/],
    [7, /^formally objected to$/],
  ])('gives flag %i the meaning DWD gives it', (flag, meaning) => {
    expect(qualityFlagText(flag)).toMatch(meaning);
  });

  it.each([-1, 8, 9, 10, 11, 111, 112, 211, Number.NaN])(
    'says that DWD does not explain flag %d, and does not call it doubtful',
    (flag) => {
      expect(qualityFlagText(flag)).toBe('not explained by DWD');
      expect(isDoubtful(flag)).toBe(false);
    },
  );

  it('calls 5 and 7 doubtful and no other flag, nor a value without one', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].filter(isDoubtful)).toEqual([5, 7]);
    expect(isDoubtful(undefined)).toBe(false);
  });

  it('lists the flags 0 to 7 once each, in order', () => {
    expect(QUALITY_FLAGS.map(({ code }) => code)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('has the notice of the design for 10-minute values', () => {
    expect(TEN_MINUTE_FLAGS_NOTICE).toBe(
      'DWD does not explain some quality flags of 10-minute values, so doubtful ones may not be picked out.',
    );
  });
});

describe('quality levels', () => {
  it.each([
    [1, /formal (check|control) only/],
    [2, /individually defined criteria/],
    [3, /automatic (check|control) and correction/],
    [5, /historic, subjective procedures/],
    [7, /second (check|control) done, before correction/],
    [8, /outside the routine/],
    [9, /not all parameters corrected/],
    [10, /finished, all corrections finished/],
  ])('gives level %i the meaning DWD gives it', (level, meaning) => {
    expect(qualityLevelText(level)).toMatch(meaning);
  });

  it.each([0, 4, 6, 11])('says that DWD does not explain level %i', (level) => {
    expect(qualityLevelText(level)).toBe('not explained by DWD');
  });

  it('lists the levels DWD describes', () => {
    expect(QUALITY_LEVELS.map(({ code }) => code)).toEqual([1, 2, 3, 5, 7, 8, 9, 10]);
  });
});

describe('parseQualityCode', () => {
  it.each([
    ['0', 0],
    ['5', 5],
    [' 10 ', 10],
    ['111', 111],
  ])('reads %j as %i', (text, code) => {
    expect(parseQualityCode(text)).toBe(code);
  });

  it.each(['', ' ', '-999', '-999 '])('reads %j as no code at all', (text) => {
    expect(parseQualityCode(text)).toBeUndefined();
  });

  it('reads text that is no number as NaN, so that a caller can tell it from no code', () => {
    expect(parseQualityCode('x')).toBeNaN();
  });
});
