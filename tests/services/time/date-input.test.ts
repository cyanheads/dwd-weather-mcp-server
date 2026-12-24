/**
 * @fileoverview Dates as callers send them: the words, ISO 8601, `dd.mm.yyyy`, clock times, and periods.
 * @module tests/services/time/date-input.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  type DateValue,
  datesCovered,
  instantsCovered,
  parseDateInput,
  parseDateRange,
} from '@/services/time/date-input.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';

const NOW = new Date('2026-12-23T12:00:00Z');

function parse(text: string, now = NOW): DateValue {
  return parseDateInput(text, { field: 'start', now });
}

/** What a call throws, or a failed test when it returns. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('Expected an error, but the call returned.');
}

const INVALID_DATE = {
  code: JsonRpcErrorCode.ValidationError,
  data: {
    reason: 'invalid_date',
    recovery: {
      hint: 'Correct the date as the message says. Dates are YYYY-MM-DD, YYYY-MM or YYYY; a time such as 2026-07-01T17:00 is German time, and 2026-07-01T15:00Z is UTC.',
    },
  },
};

describe('today, yesterday and tomorrow', () => {
  // The time, and the dates of yesterday, today and tomorrow in Berlin.
  it.each([
    ['a minute before midnight in winter', '2026-01-14T22:59Z', '01-13 01-14 01-15'],
    ['a minute after midnight in winter', '2026-01-14T23:01Z', '01-14 01-15 01-16'],
    ['a minute before midnight in summer', '2026-06-30T21:59Z', '06-29 06-30 07-01'],
    ['a minute after midnight in summer', '2026-06-30T22:01Z', '06-30 07-01 07-02'],
    ['a minute after midnight on the short day', '2026-03-28T23:01Z', '03-28 03-29 03-30'],
    ['a minute before midnight on the long day', '2026-10-25T22:59Z', '10-24 10-25 10-26'],
  ])('are Berlin dates %s', (_, now, days) => {
    const dates = ['yesterday', 'today', 'tomorrow'].map((word) => parse(word, new Date(now)));
    expect(dates).toEqual(
      days.split(' ').map((day) => ({ date: `2026-${day}`, precision: 'day' })),
    );
  });

  it.each([
    ['yesterday', '2026-12-31T23:01Z', '2026-12-31'],
    ['today', '2026-12-31T23:01Z', '2027-01-01'],
    ['tomorrow', '2026-12-31T22:59Z', '2027-01-01'],
    ['yesterday', '2028-02-29T23:01Z', '2028-02-29'],
    ['tomorrow', '2028-02-28T12:00Z', '2028-02-29'],
  ])('%s at %s is %s, over the end of a year or a February', (word, now, date) => {
    expect(parse(word, new Date(now))).toEqual({ date, precision: 'day' });
  });

  it.each(['TODAY', 'Today', '  today\n'])('are read from %j', (text) => {
    expect(parse(text)).toEqual({ precision: 'day', date: '2026-12-23' });
  });
});

describe('dates without a time', () => {
  it.each([
    ['2026', { precision: 'year', year: '2026' }],
    ['1719', { precision: 'year', year: '1719' }],
    ['2026-07', { precision: 'month', month: '2026-07' }],
    ['2026-07-01', { precision: 'day', date: '2026-07-01' }],
    ['1719-01-01', { precision: 'day', date: '1719-01-01' }],
    ['2028-02-29', { precision: 'day', date: '2028-02-29' }],
    ['2000-02-29', { precision: 'day', date: '2000-02-29' }],
    ['01.07.2026', { precision: 'day', date: '2026-07-01' }],
    ['1.7.2026', { precision: 'day', date: '2026-07-01' }],
    ['31.12.1999', { precision: 'day', date: '1999-12-31' }],
    ['29.2.2028', { precision: 'day', date: '2028-02-29' }],
    [' 2026-07-01 ', { precision: 'day', date: '2026-07-01' }],
  ] satisfies [string, DateValue][])('reads %j and keeps its precision', (text, value) => {
    expect(parse(text)).toEqual(value);
  });
});

describe('dates with a time', () => {
  it.each([
    // Berlin time when no offset is sent.
    ['2026-07-01T15:00', '2026-07-01T13:00:00.000Z'],
    ['2026-01-01T15:00', '2026-01-01T14:00:00.000Z'],
    ['2026-07-01 15:00', '2026-07-01T13:00:00.000Z'],
    ['2026-07-01T15', '2026-07-01T13:00:00.000Z'],
    ['2026-07-01T00:00', '2026-06-30T22:00:00.000Z'],
    ['2026-07-01T23:59:59', '2026-07-01T21:59:59.000Z'],
    ['2026-07-01T15:00:00.5', '2026-07-01T13:00:00.500Z'],
    ['2026-07-01T15:00:00,25', '2026-07-01T13:00:00.250Z'],
    ['2026-07-01T15:00:00.123456789', '2026-07-01T13:00:00.123Z'],
    ['01.07.2026 15:00', '2026-07-01T13:00:00.000Z'],
    ['1.7.2026 15:00:30', '2026-07-01T13:00:30.000Z'],
    // An offset decides.
    ['2026-07-01T15:00Z', '2026-07-01T15:00:00.000Z'],
    ['2026-07-01t15:00z', '2026-07-01T15:00:00.000Z'],
    ['2026-07-01T15:00:00+02:00', '2026-07-01T13:00:00.000Z'],
    ['2026-07-01T15:00+0200', '2026-07-01T13:00:00.000Z'],
    ['2026-07-01T15:00+02', '2026-07-01T13:00:00.000Z'],
    ['2026-07-01 15:00 +02:00', '2026-07-01T13:00:00.000Z'],
    ['2026-07-01T20:30-05:00', '2026-07-02T01:30:00.000Z'],
    ['2026-07-01T15:00+05:30', '2026-07-01T09:30:00.000Z'],
  ])('reads %j as %s', (text, instant) => {
    expect(parse(text)).toEqual({ precision: 'instant', instant: new Date(instant) });
  });

  it.each([
    ['the hour that occurs twice as the first one', '2026-10-25T02:30', '2026-10-25T00:30:00.000Z'],
    ['its second occurrence by its offset', '2026-10-25T02:30+01:00', '2026-10-25T01:30:00.000Z'],
    ['a skipped time by its offset', '2026-03-29T02:30+01:00', '2026-03-29T01:30:00.000Z'],
    ['the first time after the skipped hour', '2026-03-29T03:00', '2026-03-29T01:00:00.000Z'],
  ])('reads %s', (_, text, instant) => {
    expect(parse(text)).toEqual({ precision: 'instant', instant: new Date(instant) });
  });

  it.each(['2026-03-29T02:00', '2026-03-29T02:30', '29.03.2026 02:59'])(
    'refuses %s, which no German clock showed',
    (text) => {
      const error = thrownBy(() => parse(text));
      expect(error).toMatchObject(INVALID_DATE);
      expect((error as McpError).message).toBe(
        `start names a time that does not exist in Germany, because clocks were put forward over it: "${text}". Send a time one hour later, or give its offset, such as Z for UTC.`,
      );
    },
  );
});

describe('what is refused', () => {
  it.each([
    ['2026-13', 'month'],
    ['2026-00-10', 'month'],
    ['10.13.2026', 'month'],
    ['2026-02-29', 'day'],
    ['1900-02-29', 'day'],
    ['2026-04-31', 'day'],
    ['2026-07-00', 'day'],
    ['0.7.2026', 'day'],
    ['32.1.2026', 'day'],
    ['2026-02-30T10:00Z', 'day'],
  ])('%s names a %s that does not exist', (text, part) => {
    const error = thrownBy(() => parse(text));
    const message = `start names a ${part} that does not exist: "${text}".`;
    expect(error).toBeInstanceOf(McpError);
    expect(error).toMatchObject({ ...INVALID_DATE, message });
  });

  it.each([
    '',
    '   ',
    'now',
    'last week',
    '01.07.26',
    '7/1/2026',
    '2026/07/01',
    '26-07-01',
    '999',
    '0999-01-01',
    '12026-07-01',
    '-2026-07-01',
    '2026-07-01T24:00',
    '2026-07-01T15:60',
    '2026-07-01T15:00:60',
    '2026-07-01T15:00+25:00',
    '2026-07-01T',
    '2026-07-01-02',
    '2026-07-01..2026-07-05',
    '2026-07-01\n2026-07-02',
    'NaN',
  ])('%j is not a date in a form the server reads', (text) => {
    const error = thrownBy(() => parse(text));
    expect(error).toMatchObject(INVALID_DATE);
    expect((error as McpError).message).toBe(
      `start is not a date in a form this server reads: ${JSON.stringify(text)}.`,
    );
  });

  it.each([
    ['an en dash', '2026–07–01'],
    ['a no-break hyphen', '2026‑07‑01'],
    ['curly quotes', '“2026-07-01”'],
    ['a no-break space before the time', '2026-07-01\u00a015:00'],
  ])('a date pasted with %s is refused with the text and the form to send', (_, text) => {
    const error = thrownBy(() => parse(text));
    expect(error).toMatchObject(INVALID_DATE);
    expect((error as McpError).message).toContain(JSON.stringify(text));
  });
});

describe('datesCovered', () => {
  it.each([
    ['2026-07-01', '2026-07-01', '2026-07-01'],
    ['2026-07', '2026-07-01', '2026-07-31'],
    ['2026-09', '2026-09-01', '2026-09-30'],
    ['2026-02', '2026-02-01', '2026-02-28'],
    ['2028-02', '2028-02-01', '2028-02-29'],
    ['2026', '2026-01-01', '2026-12-31'],
    // An instant covers the date in Berlin, which is not the one in UTC here.
    ['2026-06-30T22:30Z', '2026-07-01', '2026-07-01'],
  ])('%s runs from %s to %s', (text, first, last) => {
    expect(datesCovered(parse(text))).toEqual({ first, last });
  });
});

describe('instantsCovered', () => {
  it.each([
    ['2026-07-01', '2026-06-30T22:00:00.000Z', '2026-07-01T22:00:00.000Z'],
    ['2026-03-29', '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z'],
    ['2026-10-25', '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    ['2026-10', '2026-09-30T22:00:00.000Z', '2026-10-31T23:00:00.000Z'],
    ['2026', '2025-12-31T23:00:00.000Z', '2026-12-31T23:00:00.000Z'],
    ['2026-07-01T15:00', '2026-07-01T13:00:00.000Z', '2026-07-01T13:00:00.000Z'],
  ])('%s runs from %s up to %s', (text, start, end) => {
    const covered = instantsCovered(parse(text));
    expect([covered.start.toISOString(), covered.end.toISOString()]).toEqual([start, end]);
  });
});

describe('parseDateRange', () => {
  it('leaves out the ends that were not sent', () => {
    expect(parseDateRange({}, NOW)).toEqual({});
    expect(parseDateRange({ start: '2026' }, NOW)).toEqual({
      start: { precision: 'year', year: '2026' },
    });
    expect(parseDateRange({ end: 'today' }, NOW)).toEqual({
      end: { precision: 'day', date: '2026-12-23' },
    });
  });

  it.each([
    ['one day', '2026-07-01', '2026-07-01'],
    ['one instant', '2026-07-01T15:00', '2026-07-01T15:00'],
    ['a day inside the month that ends the period', '2026-07-31', '2026-07'],
    ['the last instant of the day that ends the period', '2026-07-01T23:59:59', '2026-07-01'],
    ['the first instant of the day that starts it', '2026-07-01', '2026-07-01T00:00'],
    ['three centuries', '1719', '2026'],
    ['German dates', '1.12.2025', '2.1.2026'],
  ])('accepts %s', (_, start, end) => {
    expect(Object.keys(parseDateRange({ start, end }, NOW)).sort()).toEqual(['end', 'start']);
  });

  it.each([
    ['2026-07-02', '2026-07-01'],
    ['2026-07-02T00:00', '2026-07-01'],
    ['2026-07-02', '2026-07-01T23:59'],
    ['2026-07-01T15:01', '2026-07-01T15:00'],
    ['2026-08', '2026-07-31'],
    ['2027', '2026-12-31'],
    ['today', 'yesterday'],
  ])('refuses %s to %s', (start, end) => {
    const error = thrownBy(() => parseDateRange({ start, end }, NOW));
    expect(error).toMatchObject(INVALID_DATE);
    expect((error as McpError).message).toBe(`start ${start} is after end ${end}.`);
  });

  it('names the end that could not be read', () => {
    expect(thrownBy(() => parseDateRange({ start: '2026', end: 'soon' }, NOW))).toMatchObject({
      message: 'end is not a date in a form this server reads: "soon".',
    });
  });

  // A period may end on the last date that is written with four digits.
  it.each(['9999-12-31', '9999-12', '9999'])(
    'reads an end of %s, as sent for a period without one, or refuses it as invalid_date',
    (end) => {
      let result: unknown;
      try {
        result = parseDateRange({ start: '2020', end }, NOW).start;
      } catch (error) {
        result = error;
      }
      expect([
        { precision: 'year', year: '2020' },
        expect.objectContaining({ data: expect.objectContaining({ reason: 'invalid_date' }) }),
      ]).toContainEqual(result);
    },
  );
});

describe('the cost of reading a date', () => {
  it.each<[string, (size: number) => string]>([
    ['text 1', (size) => '2'.repeat(size)],
    ['text 2', (size) => `2026-07-01T15:00${' '.repeat(size)}x`],
    ['text 3', (size) => `2026-07-01T15:00:00.${'1'.repeat(size)}`],
    ['text 4', (size) => '1.'.repeat(size / 2)],
    ['text 5', (size) => `2026${'-07'.repeat(size / 3)}`],
  ])('grows in step with the length of %s', (_, build) => {
    const read = (text: string) => {
      try {
        parse(text);
      } catch (error) {
        if (!(error instanceof McpError)) throw error;
      }
    };
    expect(cpuGrowth(read, build)).toBeLessThan(IN_STEP);
  });
});
