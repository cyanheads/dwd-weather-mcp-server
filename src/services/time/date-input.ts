/**
 * @fileoverview The one parser for dates a caller sends: `today`, `yesterday`, `tomorrow`, ISO 8601 and `dd.mm.yyyy`.
 * @module services/time/date-input
 */

import { invalidDate } from '@/services/dwd/dwd-errors.js';
import { berlinClockToInstant, berlinDate, berlinDayStart } from './berlin-time.js';
import { addDays, daysInMonth } from './calendar-date.js';

/** A parsed date that keeps the precision it was sent with. */
export type DateValue =
  | { precision: 'day'; date: string }
  | { precision: 'instant'; instant: Date }
  | { precision: 'month'; month: string }
  | { precision: 'year'; year: string };

/** A clock time, with an offset when the caller sent one. */
const TIME =
  '[T ](?<hour>[01]\\d|2[0-3])(?::(?<minute>[0-5]\\d)(?::(?<second>[0-5]\\d)(?:[.,](?<fraction>\\d{1,9}))?)?)? ?(?<offset>Z|[+-][01]\\d(?::?[0-5]\\d)?)?';

/** Four digits from 1000 on. DWD's oldest series begins in 1719. */
const YEAR = '(?<year>[1-9]\\d{3})';

const ISO_DATE = new RegExp(`^${YEAR}(?:-(?<month>\\d{2})(?:-(?<day>\\d{2})(?:${TIME})?)?)?$`);

const GERMAN_DATE = new RegExp(`^(?<day>\\d{1,2})\\.(?<month>\\d{1,2})\\.${YEAR}(?:${TIME})?$`);

/** Offset text such as `Z`, `+02:00`, `+0200` or `+02` in the form `Date.parse` reads. */
function normalizeOffset(offset: string): string {
  if (offset === 'Z') return offset;
  const digits = offset.slice(1).replace(':', '').padEnd(4, '0');
  return `${offset[0]}${digits.slice(0, 2)}:${digits.slice(2)}`;
}

/**
 * Reads one date. Clock times are Berlin time unless they carry an offset. A date without a time stays a date, so the
 * caller of this function decides which instants it covers.
 * @param field name of the input, for the message
 * @param now the current time, which gives `today`, `yesterday` and `tomorrow` their Berlin date
 * @param today the date that `today` means where it is not the one in Berlin
 * @throws ValidationError `invalid_date` for text in another form and for a date or clock time that does not exist
 */
export function parseDateInput(
  text: string,
  { field, now, today = berlinDate(now) }: { field: string; now: Date; today?: string },
): DateValue {
  const input = text.trim().toUpperCase();
  if (input === 'TODAY') return { precision: 'day', date: today };
  if (input === 'YESTERDAY') return { precision: 'day', date: addDays(today, -1) };
  if (input === 'TOMORROW') return { precision: 'day', date: addDays(today, 1) };

  const parts = (ISO_DATE.exec(input) ?? GERMAN_DATE.exec(input))?.groups;
  if (!parts?.year) {
    throw invalidDate(
      `${field} is not a date in a form this server reads: ${JSON.stringify(text)}.`,
    );
  }
  const { year } = parts;
  if (!parts.month) return { precision: 'year', year };

  const month = parts.month.padStart(2, '0');
  const monthNumber = Number(month);
  if (monthNumber < 1 || monthNumber > 12) {
    throw invalidDate(`${field} names a month that does not exist: ${JSON.stringify(text)}.`);
  }
  if (!parts.day) return { precision: 'month', month: `${year}-${month}` };

  const day = parts.day.padStart(2, '0');
  if (Number(day) < 1 || Number(day) > daysInMonth(Number(year), monthNumber)) {
    throw invalidDate(`${field} names a day that does not exist: ${JSON.stringify(text)}.`);
  }
  const date = `${year}-${month}-${day}`;
  if (!parts.hour) return { precision: 'day', date };

  const fraction = parts.fraction ? `.${parts.fraction.slice(0, 3)}` : '';
  const clockTime = `${date}T${parts.hour}:${parts.minute ?? '00'}:${parts.second ?? '00'}${fraction}`;
  const instant = parts.offset
    ? new Date(`${clockTime}${normalizeOffset(parts.offset)}`)
    : berlinClockToInstant(clockTime);
  if (!instant) {
    throw invalidDate(
      `${field} names a time that does not exist in Germany, because clocks were put forward over it: ${JSON.stringify(text)}. Send a time one hour later, or give its offset, such as Z for UTC.`,
    );
  }
  return { precision: 'instant', instant };
}

/** The first and last calendar date a value covers, `YYYY-MM-DD`. An instant covers its Berlin date. */
export function datesCovered(value: DateValue): { first: string; last: string } {
  switch (value.precision) {
    case 'day':
      return { first: value.date, last: value.date };
    case 'instant': {
      const date = berlinDate(value.instant);
      return { first: date, last: date };
    }
    case 'month': {
      const days = daysInMonth(Number(value.month.slice(0, 4)), Number(value.month.slice(5)));
      return { first: `${value.month}-01`, last: `${value.month}-${days}` };
    }
    case 'year':
      return { first: `${value.year}-01-01`, last: `${value.year}-12-31` };
  }
}

/** The instants a value covers in German time. `end` is the first instant after it, or the instant itself. */
export function instantsCovered(value: DateValue): { end: Date; start: Date } {
  if (value.precision === 'instant') return { end: value.instant, start: value.instant };
  const { first, last } = datesCovered(value);
  return { end: berlinDayStart(addDays(last, 1)), start: berlinDayStart(first) };
}

/**
 * Reads the two ends of a period, either of which may be left out.
 * @param today as in {@link parseDateInput}
 * @throws ValidationError `invalid_date` as {@link parseDateInput}, and when the start is after the end
 */
export function parseDateRange(
  { end, start }: { end?: string | undefined; start?: string | undefined },
  now: Date,
  today = berlinDate(now),
): { end?: DateValue; start?: DateValue } {
  const range = {
    ...(start !== undefined && { start: parseDateInput(start, { field: 'start', now, today }) }),
    ...(end !== undefined && { end: parseDateInput(end, { field: 'end', now, today }) }),
  };
  if (range.start && range.end && isAfter(range.start, range.end)) {
    throw invalidDate(`start ${start} is after end ${end}.`);
  }
  return range;
}

/** True when nothing of `start` lies inside or before `end`. */
function isAfter(start: DateValue, end: DateValue): boolean {
  const first = instantsCovered(start).start;
  const limit = instantsCovered(end).end;
  return end.precision === 'instant' ? first > limit : first >= limit;
}
