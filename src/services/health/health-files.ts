/**
 * @fileoverview DWD's four health forecasts: pollen, UV index, heat or cold stress, and bioweather. Each is one file for
 * all of Germany, written once a day. `today` in a file is the day it was issued, so every value gets its date here, and
 * −1 stands for a value that is missing.
 * @module services/health/health-files
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { SharedLoad } from '@/services/dwd/shared-load.js';
import type { DwdSource } from '@/services/dwd/source-status.js';
import { berlinClockToInstant } from '@/services/time/berlin-time.js';
import { addDays } from '@/services/time/calendar-date.js';

/** What every file says about itself. */
export interface Issue {
  /** The day that `today` stands for in the file, `YYYY-MM-DD`. */
  readonly firstDate: string;
  readonly issuedAt: Date;
  /** When DWD means to replace the file. */
  readonly nextUpdateAt: Date;
}

export const POLLEN_LEVELS = ['0', '0-1', '1', '1-2', '2', '2-3', '3'] as const;
export type PollenLevel = (typeof POLLEN_LEVELS)[number];

const POLLEN_LEVEL_TEXTS: Record<PollenLevel, string> = {
  '0': 'none',
  '0-1': 'none to low',
  '1': 'low',
  '1-2': 'low to medium',
  '2': 'medium',
  '2-3': 'medium to high',
  '3': 'high',
};

/** The plants by their key in the file, in the order in which they flower. */
const PLANTS = [
  { key: 'Hasel', name: 'hazel', name_de: 'Hasel' },
  { key: 'Erle', name: 'alder', name_de: 'Erle' },
  { key: 'Esche', name: 'ash', name_de: 'Esche' },
  { key: 'Birke', name: 'birch', name_de: 'Birke' },
  { key: 'Graeser', name: 'grasses', name_de: 'Gräser' },
  { key: 'Roggen', name: 'rye', name_de: 'Roggen' },
  { key: 'Beifuss', name: 'mugwort', name_de: 'Beifuß' },
  { key: 'Ambrosia', name: 'ragweed', name_de: 'Ambrosia' },
] as const;

/** The rows of all four forecasts have the field names of the output, so they go into a result unchanged. */
export interface PollenPlant {
  days: { date: string; level?: PollenLevel; text?: string }[];
  name: string;
  name_de: string;
}

export interface PollenForecast extends Issue {
  /** Name and plants of each region, by its number on DWD's map. */
  readonly regions: ReadonlyMap<
    number,
    { readonly name: string; readonly plants: readonly PollenPlant[] }
  >;
}

export interface UvDay {
  date: string;
  index?: number;
}

export const STRESS_LEVELS = ['none', 'low', 'medium', 'high', 'very high'] as const;
export type StressLevel = (typeof STRESS_LEVELS)[number];

/** DWD's page on the index uses `hoch`, its description of the file `stark`. */
const STRESS_BY_GERMAN: ReadonlyMap<string, StressLevel> = new Map([
  ['keine', 'none'],
  ['gering', 'low'],
  ['mittel', 'medium'],
  ['hoch', 'high'],
  ['stark', 'high'],
  ['sehr hoch', 'very high'],
]);

export interface StressHour {
  date: string;
  hour_cet: number;
  /** Absent for a word this server does not know, which `stress_de` then still has. */
  stress?: StressLevel;
  stress_de?: string;
}

/** A forecast for single towns. */
export interface TownForecast<Row> extends Issue {
  /** By the name the file gives the town. */
  readonly towns: ReadonlyMap<string, readonly Row[]>;
}

/** A line of the bioweather, in German. */
export interface NamedText {
  name: string;
  value?: string;
}

export interface BioweatherPeriod {
  date: string;
  effects: (NamedText & { parts: NamedText[] })[];
  half_day: 'afternoon' | 'morning';
  recommendations: NamedText[];
}

export interface BioweatherForecast extends Issue {
  /** Name and half days of each zone, by its letter. */
  readonly zones: ReadonlyMap<
    string,
    { readonly name: string; readonly periods: readonly BioweatherPeriod[] }
  >;
}

const FOLDER = '/climate_environment/health/alerts/';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A file is written once a day, up to an hour before the time it names itself. */
const RECHECK_MS = 10 * 60 * 1000;

export const getPollenForecast = healthFile('s31fg.json', 'pollen', parsePollen);
export const getUvForecast = healthFile('uvi.json', 'uv', parseUv);
export const getStressForecast = healthFile('gt.json', 'thermal_stress', parseStress);
export const getBioweather = healthFile('biowetter.json', 'bioweather', parseBioweather);

/** A reader that keeps the newest copy of one file. */
function healthFile<T extends Issue>(
  name: string,
  source: DwdSource,
  parse: (json: unknown) => T,
): (deadline: Deadline) => Promise<T> {
  let nextUpdateAt: Date | undefined;
  const copies = new SharedLoad<{ readonly etag?: string; readonly file: T }>({
    // Read again as soon as the copy is due to be replaced, or it would be called out of date without a look.
    freshUntil: (loadedAt) => {
      const recheck = loadedAt.getTime() + RECHECK_MS;
      const due = nextUpdateAt?.getTime() ?? recheck;
      return new Date(due > loadedAt.getTime() ? Math.min(due, recheck) : recheck);
    },
    // The values end two days after the issue date.
    keepOldForMs: 2 * DAY_MS,
    load: async (_key, deadline, previous) => {
      const answer = await fetchDwdIfChanged(
        {
          limit: 'text_file',
          parse: (body) => parse(JSON.parse(body.utf8())),
          path: `${FOLDER}${name}`,
          source,
        },
        previous?.value.etag,
        deadline,
      );
      if (!answer.changed) {
        if (previous) return previous.value;
        throw upstreamChanged('DWD reported a health file as unchanged that was not read before.');
      }
      const { etag, lastModified, value } = answer;
      ({ nextUpdateAt } = value);
      // In winter the UV and stress files are on the server an hour before the time they give as their own.
      const isEarlier = lastModified !== undefined && lastModified < value.issuedAt;
      return {
        file: isEarlier ? { ...value, issuedAt: lastModified } : value,
        ...(etag !== undefined && { etag }),
      };
    },
    maxEntries: 1,
    refresh: 'wait',
    reportRefreshFailure: true,
    source,
  });
  return async (deadline) => (await copies.get('', deadline)).value.file;
}

/** A value that is a number in one file and text in another. */
const valueText = z.union([z.string(), z.number()]).transform(String);
const optionalValue = valueText.transform((text) => (text === '-1' ? undefined : text));

const threeDays = <T extends z.ZodType>(value: T) =>
  z.object({ dayafter_to: value, today: value, tomorrow: value });

/** One row for each of the three days, from the issue date on. */
function toDays<T, Row>(
  firstDate: string,
  { dayafter_to, today, tomorrow }: { dayafter_to: T; today: T; tomorrow: T },
  toRow: (date: string, value: T) => Row,
): Row[] {
  return [today, tomorrow, dayafter_to].map((value, days) =>
    toRow(addDays(firstDate, days), value),
  );
}

/** `2026-12-23 11:00 Uhr`, `2026-12-23 11:00` or `2026-12-23T07:30:00`, on the clock in Germany. */
const CLOCK_TIME = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(?::\d\d)?(?: Uhr)?$/;

function readClockTime(text: string): { date: string; instant: Date } {
  const [, date, time] = CLOCK_TIME.exec(text) ?? [];
  // Parsing a time turns 30 February into 2 March.
  const isDate = z.iso.date().safeParse(date).success;
  const instant = isDate && berlinClockToInstant(`${date}T${time}:00`);
  if (!date || !instant) throw upstreamChanged(`"${text}" is no time as the health files have it.`);
  return { date, instant };
}

const issueFields = { last_update: z.string(), next_update: z.string() };

function toIssue(file: { forecast_day?: string; last_update: string; next_update: string }): Issue {
  const issued = readClockTime(file.last_update);
  return {
    firstDate: file.forecast_day ?? issued.date,
    issuedAt: issued.instant,
    nextUpdateAt: readClockTime(file.next_update).instant,
  };
}

const pollenDays = threeDays(valueText.pipe(z.enum([...POLLEN_LEVELS, '-1'])));
const pollenSchema = z.object({
  ...issueFields,
  content: z
    .array(
      z.object({
        partregion_id: z.number(),
        partregion_name: z.string(),
        Pollen: z.object({
          Ambrosia: pollenDays,
          Beifuss: pollenDays,
          Birke: pollenDays,
          Erle: pollenDays,
          Esche: pollenDays,
          Graeser: pollenDays,
          Hasel: pollenDays,
          Roggen: pollenDays,
        }),
        region_id: z.number(),
        region_name: z.string(),
      }),
    )
    .nonempty(),
});

function parsePollen(json: unknown): PollenForecast {
  const file = pollenSchema.parse(json);
  const issue = toIssue(file);
  const regions = file.content.map((region) => {
    // Two states are one region each. Their part is −1 and has no name.
    const isWhole = region.partregion_id === -1;
    const plants = PLANTS.map(({ key, ...names }) => ({
      ...names,
      days: toDays(issue.firstDate, region.Pollen[key], (date, level) => ({
        date,
        ...(level !== '-1' && { level, text: POLLEN_LEVEL_TEXTS[level] }),
      })),
    }));
    const name = isWhole ? region.region_name : region.partregion_name;
    return [isWhole ? region.region_id : region.partregion_id, { name, plants }] as const;
  });
  return { ...issue, regions: new Map(regions) };
}

const townFile = <T extends z.ZodType>(forecast: T) =>
  z.object({
    ...issueFields,
    content: z.array(z.object({ city: z.string(), forecast })).nonempty(),
    forecast_day: z.iso.date(),
  });

const uvIndex = valueText.pipe(z.string().regex(/^(?:-1|\d+)$/)).transform(Number);
const uvSchema = townFile(threeDays(uvIndex));

function parseUv(json: unknown): TownForecast<UvDay> {
  const file = uvSchema.parse(json);
  const issue = toIssue(file);
  const towns = file.content.map(({ city, forecast }) => {
    const days = toDays(issue.firstDate, forecast, (date, index) => ({
      date,
      ...(index !== -1 && { index }),
    }));
    return [city, days] as const;
  });
  return { ...issue, towns: new Map(towns) };
}

const stressSchema = townFile(z.record(z.string(), optionalValue));

/** `tomorrow_15MEZ`: a day counted from the issue date, and an hour of winter time all year. */
const STRESS_KEY = /^(today|tomorrow|dayafter_to|after_threedays)_(\d\d)MEZ$/;
const DAYS_AFTER_ISSUE = ['today', 'tomorrow', 'dayafter_to', 'after_threedays'];

function parseStress(json: unknown): TownForecast<StressHour> {
  const file = stressSchema.parse(json);
  const issue = toIssue(file);
  const towns = file.content.map(({ city, forecast }) => {
    const hours = Object.entries(forecast).map(([key, german]) => {
      const [, day, hour] = STRESS_KEY.exec(key) ?? [];
      if (!day) throw upstreamChanged(`"${key}" is not a time of the stress forecast.`);
      return toStressHour(
        addDays(issue.firstDate, DAYS_AFTER_ISSUE.indexOf(day)),
        Number(hour),
        german,
      );
    });
    hours.sort((a, b) => a.date.localeCompare(b.date) || a.hour_cet - b.hour_cet);
    return [city, hours] as const;
  });
  return { ...issue, towns: new Map(towns) };
}

function toStressHour(date: string, hour: number, german: string | undefined): StressHour {
  const stress = german === undefined ? undefined : STRESS_BY_GERMAN.get(german);
  return {
    date,
    hour_cet: hour,
    ...(stress !== undefined && { stress }),
    ...(german !== undefined && { stress_de: german }),
  };
}

const namedText = z
  .object({ name: z.string(), value: optionalValue })
  .transform(({ name, value }): NamedText => ({ name, ...(value !== undefined && { value }) }));

/** The effects without parts have no `subeffect`. */
const effect = z
  .object({ name: z.string(), subeffect: z.array(namedText).default([]), value: optionalValue })
  .transform(({ name, subeffect, value }) => ({
    name,
    ...(value !== undefined && { value }),
    parts: subeffect,
  }));

const halfDay = z.object({
  date: z.iso.date(),
  effect: z.array(effect).nonempty(),
  recomms: z.array(namedText),
});

const bioweatherSchema = z.object({
  ...issueFields,
  zone: z
    .array(
      z.object({
        dayafter_to_afternoon: halfDay,
        dayafter_to_morning: halfDay,
        id: z.string(),
        name: z.string(),
        today_afternoon: halfDay,
        tomorrow_afternoon: halfDay,
        tomorrow_morning: halfDay,
      }),
    )
    .nonempty(),
});

function parseBioweather(json: unknown): BioweatherForecast {
  const file = bioweatherSchema.parse(json);
  const zones = file.zone.map(({ id, name, ...half }) => {
    const periods = [
      toPeriod('afternoon', half.today_afternoon),
      toPeriod('morning', half.tomorrow_morning),
      toPeriod('afternoon', half.tomorrow_afternoon),
      toPeriod('morning', half.dayafter_to_morning),
      toPeriod('afternoon', half.dayafter_to_afternoon),
    ];
    return [id, { name, periods }] as const;
  });
  return { ...toIssue(file), zones: new Map(zones) };
}

const toPeriod = (
  half: BioweatherPeriod['half_day'],
  { date, effect: effects, recomms }: z.infer<typeof halfDay>,
): BioweatherPeriod => ({ date, half_day: half, effects, recommendations: recomms });
