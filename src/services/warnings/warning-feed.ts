/**
 * @fileoverview DWD's warning files: the newest one, shared by every caller, and those of the last two days. Each file
 * is the complete state at its time for land, coasts and lakes. An update replaces the warnings it refers to, and an
 * all-clear never appears: a warning that is missing from a file is over. Warnings for the open sea are in none of
 * DWD's CAP files, although the profile has codes for them.
 * @module services/warnings/warning-feed
 */

import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwdDirectory, fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import { upstreamChanged, warningsOutOfDate } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { readZip } from '@/services/dwd/zip.js';
import { toBerlinIso } from '@/services/time/berlin-time.js';
import { type CapWarning, parseWarning } from './cap-parser.js';

/** Languages DWD publishes its warnings in. */
export const WARNING_LANGUAGES = ['en', 'de', 'es', 'fr'] as const;
export type WarningLanguage = (typeof WARNING_LANGUAGES)[number];

/** Every warning in one file, those that a caller must not see included: `warningsFor` leaves them out. */
export interface WarningSnapshot {
  /** The file could not be read again just now, so a newer one may exist. */
  readonly stale: boolean;
  readonly warnings: readonly CapWarning[];
  /** When DWD wrote the file. */
  readonly writtenAt: Date;
}

/** DWD writes a file at least every 10 minutes, so an older one is no longer the newest. */
const NOTABLE_AGE_MS = 15 * 60_000;

/** Whether DWD may have issued a warning since the file was written that was in force at a moment. */
export const mayLackWarnings = (
  { stale, writtenAt }: Pick<WarningSnapshot, 'stale' | 'writtenAt'>,
  at: Date,
): boolean => stale || at.getTime() - writtenAt.getTime() > NOTABLE_AGE_MS;

interface WarningFile extends Omit<WarningSnapshot, 'stale'> {
  readonly etag?: string;
}

const FOLDER = '/weather/alerts/cap/COMMUNEUNION_DWD_STAT/';

const MINUTE_MS = 60_000;
/** DWD writes a file on every change and at least every 10 minutes. Beyond this age nothing can be said. */
const TOO_OLD_MS = 60 * MINUTE_MS;

const newestFiles = new SharedLoad<WarningFile>({
  freshUntil: freshFor(2 * MINUTE_MS),
  // Kept for good, because its own time decides whether it may be used. See `isTooOld`.
  keepOldForMs: Number.POSITIVE_INFINITY,
  load: (language: string, deadline, previous) =>
    readFile(newestFile(language), language, deadline, previous?.value),
  maxEntries: WARNING_LANGUAGES.length,
  refresh: 'wait',
  source: 'warnings',
});

const newestFile = (language: string) =>
  `Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_${language.toUpperCase()}.zip`;

/** Files of the last two days, which never change. */
const datedFiles = new SharedLoad<WarningFile>({
  freshUntil: () => undefined,
  keepOldForMs: Number.POSITIVE_INFINITY,
  load: (name, deadline) => readFile(name, languageOf(name), deadline),
  maxEntries: 8,
  refresh: 'wait',
  source: 'warnings',
});

/** Names of all files in the folder. */
const fileLists = new SharedLoad<string[]>({
  freshUntil: freshFor(10 * MINUTE_MS),
  keepOldForMs: TOO_OLD_MS,
  load: (_key, deadline) => readFileList(deadline),
  maxEntries: 1,
  refresh: 'wait',
  source: 'warning_files',
});

/**
 * The warnings in DWD's newest file.
 * @throws McpError `warnings_out_of_date` when the newest file that could be read is over 60 minutes old, and the
 * upstream reasons when none could be read
 */
export async function readNewestWarnings(
  language: WarningLanguage,
  deadline: Deadline,
): Promise<WarningSnapshot> {
  const { stale, value } = await newestFiles.get(language, deadline);
  const now = new Date();
  if (isTooOld(value.writtenAt, now)) {
    throw warningsOutOfDate(
      `The newest warning file of DWD that could be read is from ${toBerlinIso(value.writtenAt)}, over an hour before ${toBerlinIso(now)}.`,
    );
  }
  return { stale, warnings: value.warnings, writtenAt: value.writtenAt };
}

/** The answer for a moment that no file is for. */
export type NoFile =
  /** The moment is in the future or before the oldest file DWD keeps. */
  | { readonly oldestFileAt: Date }
  /** DWD wrote no file in the 60 minutes before the moment. */
  | { readonly lastFileAt: Date };

/**
 * The warnings in the last file written at or before a moment.
 * @throws McpError with the upstream reasons
 */
export async function readWarningsAt(
  at: Date,
  language: WarningLanguage,
  deadline: Deadline,
): Promise<NoFile | WarningSnapshot> {
  const isPast = at <= new Date();
  const list = await fileLists.get('', deadline);
  // The kept list ends where it was read. For a moment since then it is read again, for this call alone.
  const isCovered = !isPast || list.loadedAt >= at;
  const files = datedFilesIn(isCovered ? list.value : await readFileList(deadline), language);
  const [oldest] = files;
  if (!oldest) throw upstreamChanged(`the folder lists no warning file in ${language}.`);
  const last = isPast ? files.findLast(({ writtenAt }) => writtenAt <= at) : undefined;
  if (!last) return { oldestFileAt: oldest.writtenAt };

  if (isTooOld(last.writtenAt, at)) return { lastFileAt: last.writtenAt };
  const { value } = await datedFiles.get(last.name, deadline);
  return { stale: false, warnings: value.warnings, writtenAt: value.writtenAt };
}

const readFileList = (deadline: Deadline): Promise<string[]> =>
  fetchDwdDirectory({ path: FOLDER, source: 'warning_files' }, deadline);

/** The dated files of one language, oldest first. */
const datedFilesIn = (names: readonly string[], language: WarningLanguage) =>
  names
    .flatMap((name) => {
      const writtenAt = languageOf(name) === language ? writtenAtOf(name) : undefined;
      return writtenAt ? [{ name, writtenAt }] : [];
    })
    .sort((one, other) => one.writtenAt.getTime() - other.writtenAt.getTime());

/** Time in UTC and language. The files named `MUL` hold all languages at once and are not used. */
const FILE_NAME =
  /^Z_CAP_C_EDZW_(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_([A-Z]{2})\.zip$/;

const languageOf = (name: string): string => FILE_NAME.exec(name)?.[7]?.toLowerCase() ?? '';

function writtenAtOf(name: string): Date | undefined {
  const [, year, month, day, hour, minute, second] = FILE_NAME.exec(name) ?? [];
  const instant = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`);
  return Number.isNaN(instant.getTime()) ? undefined : instant;
}

async function readFile(
  name: string,
  language: string,
  deadline: Deadline,
  previous?: WarningFile,
): Promise<WarningFile> {
  const answer = await fetchDwdIfChanged(
    {
      limit: 'warning_zip',
      parse: ({ bytes, lastModified: writtenAt }) => {
        if (!writtenAt) throw upstreamChanged('the warning file does not say when it was written.');
        const files = readZip(bytes, 'warning_zip');
        return {
          warnings: Array.from(files, (file) => parseWarning(file.bytes, language)),
          writtenAt,
        };
      },
      path: `${FOLDER}${name}`,
      source: 'warnings',
    },
    previous?.etag,
    deadline,
  );
  if (!answer.changed) {
    if (previous) return previous;
    throw upstreamChanged('DWD reported a warning file as unchanged that was not read before.');
  }
  const { etag, value } = answer;
  return { ...value, ...(etag !== undefined && { etag }) };
}

const isTooOld = (writtenAt: Date, at: Date): boolean =>
  at.getTime() - writtenAt.getTime() > TOO_OLD_MS;
