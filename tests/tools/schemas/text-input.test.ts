/**
 * @fileoverview Blank text read as unset, and enum values matched whatever their case and separators.
 * @module tests/tools/schemas/text-input.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { describe, expect, it } from 'vitest';
import { blankAsUnset, enumText } from '@/mcp-server/tools/schemas/text-input.js';
import { publishedInput } from '../../helpers/published-schema.js';

const TOPICS = ['data_status', 'quality', 'day'] as const;

describe('blankAsUnset', () => {
  const optional = blankAsUnset(z.string().optional());
  const withDefault = blankAsUnset(z.string().default('Berlin'));

  it.each(['', ' ', '\t\n', '\u00a0', undefined])('reads %j as not sent', (value) => {
    expect(optional.parse(value)).toBeUndefined();
    expect(withDefault.parse(value)).toBe('Berlin');
  });

  it('hands on every other text as sent, spaces included', () => {
    expect(optional.parse(' Köln-Porz ')).toBe(' Köln-Porz ');
    expect(optional.parse('0')).toBe('0');
  });

  it('still refuses what is no text', () => {
    expect(optional.safeParse(7).success).toBe(false);
    expect(optional.safeParse(null).success).toBe(false);
  });

  it('fails for a required text that is blank', () => {
    expect(blankAsUnset(z.string()).safeParse('  ').success).toBe(false);
  });
});

describe('enumText', () => {
  const topic = z.preprocess(enumText(TOPICS), z.enum(TOPICS).default('day'));

  it.each([
    'data_status',
    'data-status',
    'data status',
    'DATA_STATUS',
    'Data-Status',
    'dataStatus',
    ' data_status ',
    'data\u2011status',
    '\u201cdata_status\u201d',
  ])('reads %j as data_status', (value) => {
    expect(topic.parse(value)).toBe('data_status');
  });

  it.each(['', '  ', undefined])('takes the default for %j', (value) => {
    expect(topic.parse(value)).toBe('day');
  });

  it.each(['status', 'data_statuses', 'dat_status', '-', 7, null, ['day']])(
    'refuses %j and lists the values',
    (value) => {
      const result = topic.safeParse(value);
      expect(result.success).toBe(false);
      expect(result.error?.issues).toHaveLength(1);
      expect(result.error?.issues[0]).toMatchObject({ code: 'invalid_value', values: [...TOPICS] });
    },
  );

  it('prefers a value to a further spelling that reads the same', () => {
    const spellings = new Map<string, (typeof TOPICS)[number]>([
      ['quality', 'day'],
      ['flags', 'quality'],
    ]);
    const read = enumText(TOPICS, spellings);
    expect(read('Quality')).toBe('quality');
    expect(read('FLAGS')).toBe('quality');
  });

  it('publishes the values and the default of the enum inside', () => {
    expect(publishedInput(z.object({ topic })).properties.topic).toEqual({
      default: 'day',
      enum: ['data_status', 'quality', 'day'],
      type: 'string',
    });
  });
});
