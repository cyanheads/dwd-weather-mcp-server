/**
 * @fileoverview What DWD's forecasters write, word for word: the outlooks for the states, the two national overviews,
 * and the bulletins for the sea, the coast and the warnings at sea.
 * @module services/outlook/outlook-texts
 */

import { z } from '@cyanheads/mcp-ts-core';
import type { Deadline } from '@/services/dwd/deadline.js';
import { type DwdRequest, type FileFacts, fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { ifReadable } from '@/services/dwd/if-readable.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { GERMANY, type GermanState } from '@/services/places/regions.js';
import { daysInMonth } from '@/services/time/calendar-date.js';

export const OUTLOOK_SCOPES = [
  'state',
  'germany_short_range',
  'germany_medium_range',
  'sea',
  'coast',
  'sea_warnings',
] as const;
export type OutlookScope = (typeof OUTLOOK_SCOPES)[number];

/** The scopes whose text is one plain file. */
export type BulletinScope = Exclude<OutlookScope, 'state'>;

/** Languages of the bulletins for sea and coast. */
export const OUTLOOK_LANGUAGES = ['en', 'de'] as const;
export type OutlookLanguage = (typeof OUTLOOK_LANGUAGES)[number];

/** The kinds of section a caller can choose from. */
export const SECTION_IDS = [
  'headline',
  'pattern',
  'hazards',
  'forecast',
  'road',
  'details',
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

/** The one section of a text that is returned whole. */
export const WHOLE_TEXT = 'bulletin';

export interface OutlookSection {
  readonly from?: Date;
  readonly id: SectionId | typeof WHOLE_TEXT;
  /** DWD's own id of the section, or the name of the bulletin. */
  readonly sourceId: string;
  readonly text: string;
  readonly title: string;
  readonly to?: Date;
}

export interface Outlook {
  readonly issuedAt: Date;
  readonly language: string;
  readonly office?: string;
  readonly region: string;
  /** In DWD's order, without those that have no text. */
  readonly sections: readonly OutlookSection[];
  /** The file could not be read again just now, so a newer one may exist. */
  readonly stale: boolean;
  readonly validFrom?: Date;
  readonly validTo?: Date;
}

/** A file as last read, with what is needed to ask for it again. */
interface TextFile<T> extends FileFacts {
  readonly content: T;
}

const MINUTE_MS = 60_000;

/** DWD sends an ETag with these files, so asking again costs little. */
const SHARED_FILE = {
  freshUntil: freshFor(2 * MINUTE_MS),
  keepOldForMs: 60 * MINUTE_MS,
  refresh: 'wait',
  source: 'outlooks',
} as const;

const stateReports = new SharedLoad<TextFile<StateReport>>({
  ...SHARED_FILE,
  load: (region, deadline, previous) =>
    readFile(
      {
        parse: (body) => parseStateReport(JSON.parse(body.utf8()), body.lastModified ?? new Date()),
        path: `/weather/text_forecasts/json/VHDL01_${region}_latest.json`,
      },
      previous?.value,
      deadline,
    ),
  // 15 states and the two halves of Bavaria
  maxEntries: 17,
});

const bulletins = new SharedLoad<TextFile<{ issuedAt: Date; text: string }>>({
  ...SHARED_FILE,
  load: (path, deadline, previous) =>
    readFile(
      {
        parse: ({ lastModified, latin1 }) => {
          const text = readTransmission(latin1());
          const issuedAt = issueTimeOf(text, lastModified);
          if (!issuedAt) throw upstreamChanged('the text does not say when it was issued.');
          return { issuedAt, text };
        },
        path,
      },
      previous?.value,
      deadline,
    ),
  maxEntries: 7,
});

export interface StateOutlooks {
  /** One, or two for Bavaria. Never empty. */
  readonly outlooks: readonly Outlook[];
  /** The regions whose outlook could not be read. */
  readonly unread: readonly string[];
}

/**
 * The outlooks for a state. DWD writes two for Bavaria without saying which districts each half covers. When one of them
 * cannot be read, the other is still returned.
 * @throws McpError the upstream reasons when none could be read
 */
export async function readStateOutlooks(
  { name, outlookRegions }: GermanState,
  deadline: Deadline,
): Promise<StateOutlooks> {
  // The files name areas too, but one that splits its sections by area has only the parts.
  const regions = outlookRegions.map((file) => ({
    file,
    name: outlookRegions.length > 1 ? (HALVES.get(file) ?? file) : name,
  }));
  const loads = regions.map((region) => readStateOutlook(region, deadline));
  const answers = await Promise.all(loads.map((load) => ifReadable(load)));
  const outlooks = answers.filter((outlook) => outlook !== undefined);
  // With nothing left to show, the failure itself is the answer.
  if (outlooks.length === 0) await Promise.all(loads);
  return {
    outlooks,
    unread: regions.filter((_region, index) => !answers[index]).map((region) => region.name),
  };
}

/** The halves of Bavaria by the names of their files. */
const HALVES: ReadonlyMap<string, string> = new Map([
  ['Nordbayern', 'Nordbayern'],
  ['Suedbayern', 'Südbayern'],
]);

async function readStateOutlook(
  { file, name }: { file: string; name: string },
  deadline: Deadline,
): Promise<Outlook> {
  const { stale, value } = await stateReports.get(file, deadline);
  const { issued, language, office, sections, validFrom, validTo } = value.content;
  return {
    issuedAt: issued,
    language,
    ...(office !== undefined && { office }),
    region: name,
    sections: sections.flatMap(toSections),
    stale,
    validFrom,
    validTo,
  };
}

const isoInstant = z.iso.datetime({ offset: true });

const reportSectionSchema = z.object({
  area: z.array(
    z.object({
      elements: z.array(z.object({ element: z.string(), text: z.string() })),
      name: z.string(),
    }),
  ),
  id: z.string(),
  timeRange: z.object({ from: isoInstant, to: isoInstant }),
  title: z.string().optional(),
});

/** The parts used of DWD's schema `DWDBerichte.V1.1`, which leaves `office` and the titles optional. */
const stateReportSchema = z.object({
  issued: isoInstant,
  language: z.string(),
  office: z.string().optional(),
  sections: z.array(reportSectionSchema).nonempty(),
  validFrom: isoInstant,
  validTo: isoInstant,
});

interface ReportSection {
  readonly area: z.infer<typeof reportSectionSchema>['area'];
  readonly id: string;
  readonly timeRange: { readonly from: Date; readonly to: Date };
  readonly title?: string | undefined;
}

interface StateReport {
  readonly issued: Date;
  readonly language: string;
  readonly office?: string | undefined;
  readonly sections: readonly ReportSection[];
  readonly validFrom: Date;
  readonly validTo: Date;
}

/**
 * DWD's state outlook JSON writes ISO week-numbering years around New Year (1–3 January in the previous year, or late
 * December in the next). Picks the valid calendar date in `{year - 1, year, year + 1}` nearest to `near`, keeping the
 * original time and offset.
 */
function nearestYear(iso: string, near: Date): Date {
  const year = Number(iso.slice(0, 4));
  const month = Number(iso.slice(5, 7));
  const day = Number(iso.slice(8, 10));
  const rest = iso.slice(4);
  const target = near.getTime();
  let best = new Date(iso);
  let bestDistance = Math.abs(best.getTime() - target);
  for (const offset of [-1, 1] as const) {
    const candidateYear = year + offset;
    if (candidateYear < 0 || candidateYear > 9999 || day > daysInMonth(candidateYear, month)) {
      continue;
    }
    const candidate = new Date(`${String(candidateYear).padStart(4, '0')}${rest}`);
    const distance = Math.abs(candidate.getTime() - target);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

function parseStateReport(json: unknown, near: Date): StateReport {
  const raw = stateReportSchema.parse(json);
  return {
    ...raw,
    issued: nearestYear(raw.issued, near),
    validFrom: nearestYear(raw.validFrom, near),
    validTo: nearestYear(raw.validTo, near),
    sections: raw.sections.map((section) => ({
      ...section,
      timeRange: {
        from: nearestYear(section.timeRange.from, near),
        to: nearestYear(section.timeRange.to, near),
      },
    })),
  };
}

/** How DWD's section ids begin, such as `WARND1` and `FORECASTD0`, and the kind of section each one is. */
const KINDS_BY_PREFIX: readonly (readonly [prefix: string, kind: SectionId])[] = [
  ['HEADER', 'headline'],
  ['SYNOPTIC', 'pattern'],
  ['WARN', 'hazards'],
  ['FORECAST', 'forecast'],
  ['OUTLOOK', 'forecast'],
  ['ROAD', 'road'],
];

/** An id that begins like none of these counts as `details`, so that its text can still be asked for. */
const kindOf = (sourceId: string): SectionId =>
  KINDS_BY_PREFIX.find(([prefix]) => sourceId.startsWith(prefix))?.[1] ?? 'details';

/** The texts of one section of DWD: a single one, unless DWD splits it by area or weather element. */
function toSections({ area, id: sourceId, timeRange, title }: ReportSection): OutlookSection[] {
  const texts = area.flatMap(({ elements, name }) =>
    elements.map((element) => ({ ...element, area: name })),
  );
  return texts
    .filter(({ text }) => text.trim() !== '')
    .map(({ area, element, text }) => ({
      ...timeRange,
      id: kindOf(sourceId),
      sourceId,
      text,
      title: `${title ?? sourceId}${texts.length > 1 ? ` (${area}, ${element})` : ''}`,
    }));
}

interface Bulletin {
  /** `en, de` for the one that is written in both. */
  readonly language: string;
  readonly name: string;
  readonly path: string;
  readonly region: string;
  readonly title: string;
}

const OVERVIEWS = '/weather/text_forecasts/txt';
const MARITIME = '/weather/maritime/forecast';

const shortRange: Bulletin = {
  language: 'de',
  name: 'SXDL31',
  path: `${OVERVIEWS}/SXDL31_DWAV_LATEST`,
  region: GERMANY.name,
  title: 'Synoptische Übersicht Kurzfrist',
};

const mediumRange: Bulletin = {
  language: 'de',
  name: 'SXDL33',
  path: `${OVERVIEWS}/SXDL33_DWAV_LATEST`,
  region: GERMANY.name,
  title: 'Synoptische Übersicht Mittelfrist',
};

/** The seas in English, then the coasts in German. DWD's `english` folder has the same file. */
const seaWarnings: Bulletin = {
  language: 'en, de',
  name: 'WODL45',
  path: `${MARITIME}/german/WODL45_EDZW_LATEST`,
  region: 'German Bight, Western and Southern Baltic, German coasts',
  title: 'Strong wind, gale and storm warnings for sea areas',
};

const BULLETINS: Readonly<Record<BulletinScope, Readonly<Record<OutlookLanguage, Bulletin>>>> = {
  coast: {
    de: {
      language: 'de',
      name: 'FQEN51',
      path: `${MARITIME}/german/FQEN51_EDZW_LATEST`,
      region: 'Deutsche Nord- und Ostseeküste',
      title: 'Seewetterbericht Deutsche Nord- und Ostseeküste',
    },
    en: {
      language: 'en',
      name: 'FQEN71',
      path: `${MARITIME}/english/FQEN71_EDZW_LATEST`,
      region: 'German coasts of the North Sea and Baltic Sea',
      title: 'Weather report for the German coast',
    },
  },
  germany_medium_range: { de: mediumRange, en: mediumRange },
  germany_short_range: { de: shortRange, en: shortRange },
  sea: {
    de: {
      language: 'de',
      name: 'FQEN50',
      path: `${MARITIME}/german/FQEN50_EDZW_LATEST`,
      region: 'Nord- und Ostsee',
      title: 'Seewetterbericht für Nord- und Ostsee',
    },
    en: {
      language: 'en',
      name: 'FQEN70',
      path: `${MARITIME}/english/FQEN70_EDZW_LATEST`,
      region: 'North Sea and Baltic Sea',
      title: 'Weather and sea bulletin for the North Sea and Baltic Sea',
    },
  },
  sea_warnings: { de: seaWarnings, en: seaWarnings },
};

/**
 * The newest text of a scope that is one plain file.
 * @param language decides between the texts for sea and coast; the others exist once
 * @throws McpError the upstream reasons
 */
export async function readBulletin(
  scope: BulletinScope,
  language: OutlookLanguage,
  deadline: Deadline,
): Promise<Outlook> {
  const bulletin = BULLETINS[scope][language];
  const { stale, value } = await bulletins.get(bulletin.path, deadline);
  const { issuedAt, text } = value.content;
  const isOverview = scope === 'germany_short_range' || scope === 'germany_medium_range';
  const parts = isOverview ? splitOverview(text) : [{ id: WHOLE_TEXT, text } as const];
  return {
    issuedAt,
    language: bulletin.language,
    region: bulletin.region,
    sections: parts.map((part) => ({ ...part, sourceId: bulletin.name, title: bulletin.title })),
    stale,
  };
}

/** The dashes under the heading of the long part. The lines DWD draws further down are of underscores. */
const isRule = (line: string): boolean => /^-{10,} *$/.test(line);

/** A national overview as its summary and the long part below it, or whole as `headline` when no dashes part them. */
function splitOverview(text: string): Pick<OutlookSection, 'id' | 'text'>[] {
  const lines = text.split('\n');
  // The line above the dashes is the heading of what follows.
  const start = lines.findIndex(isRule) - 1;
  if (start < 1) return [{ id: 'headline', text }];
  return [
    { id: 'headline', text: joinWritten(lines.slice(0, start)) },
    { id: 'details', text: lines.slice(start).join('\n') },
  ];
}

/** DWD leaves these around the bulletins for sea and coast. The national overviews have neither. */
const START_OF_TRANSMISSION = String.fromCodePoint(1);
const END_OF_TRANSMISSION = String.fromCodePoint(3);

/**
 * The text of a file, with nothing but line ends and blank lines around it changed.
 * @throws Error for a file that breaks off, or has nothing below its header: it must not pass for "no warnings"
 */
function readTransmission(raw: string): string {
  if (raw.includes(START_OF_TRANSMISSION) && !raw.includes(END_OF_TRANSMISSION)) {
    throw new Error('The text breaks off.');
  }
  // Lines end in one or two carriage returns and a line feed.
  const marks = [START_OF_TRANSMISSION, END_OF_TRANSMISSION, '\r'];
  const lines = marks.reduce((rest, mark) => rest.replaceAll(mark, ''), raw).split('\n');
  const text = joinWritten(lines);
  const body = HEADER.test(text) ? text.split('\n').slice(1).join('\n') : text;
  if (body.trim() === '') throw new Error('The file has no text.');
  return text;
}

/** Lines as one text, without the blank ones before the first word and after the last. */
function joinWritten(lines: readonly string[]): string {
  const isWritten = (line: string) => line.trim() !== '';
  return lines.slice(lines.findIndex(isWritten), lines.findLastIndex(isWritten) + 1).join('\n');
}

/** Product, office, then day, hour and minute in UTC, such as `WODL45 DWHA 240600`. */
const HEADER = /^[A-Z]{4}\d\d [A-Z]{4} (\d\d)([01]\d|2[0-3])([0-5]\d)\b/;

/**
 * When a bulletin was issued. The header gives no month, so it is the one that puts the day nearest to when the file was
 * written. DWD writes some files before the time in their header, so the nearest may lie after it. A text without a
 * header, as the medium-range overview is, counts as issued when its file was written.
 */
function issueTimeOf(text: string, writtenAt: Date | undefined): Date | undefined {
  const header = HEADER.exec(text);
  if (!header) return writtenAt;
  const [day = 0, hour = 0, minute = 0] = header.slice(1).map(Number);
  const near = writtenAt ?? new Date();
  const distance = (time: Date) => Math.abs(time.getTime() - near.getTime());
  const [nearest] = [-1, 0, 1]
    .map((step) => Date.UTC(near.getUTCFullYear(), near.getUTCMonth() + step, day, hour, minute))
    .map((time) => new Date(time))
    // Date.UTC carries the 31st of a shorter month over into the next.
    .filter((time) => time.getUTCDate() === day)
    .sort((one, other) => distance(one) - distance(other));
  return nearest ?? writtenAt;
}

/** Reads a file unless it is still the one read before. */
async function readFile<T>(
  request: Pick<DwdRequest<T>, 'parse' | 'path'>,
  previous: TextFile<T> | undefined,
  deadline: Deadline,
): Promise<TextFile<T>> {
  const answer = await fetchDwdIfChanged(
    { ...request, limit: 'text_file', source: 'outlooks' },
    previous?.etag,
    deadline,
  );
  if (!answer.changed) {
    if (previous) return previous;
    throw upstreamChanged('DWD reported a text as unchanged that was not read before.');
  }
  const { changed: _changed, value: content, ...facts } = answer;
  return { ...facts, content };
}
