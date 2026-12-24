/**
 * @fileoverview The only way to DWD. It fixes the hosts, refuses redirects, queues requests, retries
 * once, limits what it reads, and tells an error page from an answer before anything is parsed.
 * @module src/services/dwd/dwd-client
 */

import { JsonRpcErrorCode, McpError, requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { createPacer, fetchWithTimeout } from '@cyanheads/mcp-ts-core/utils';
import type { Deadline } from './deadline.js';
import {
  hasReason,
  isCancelled,
  serverBusy,
  upstreamChanged,
  upstreamTimeout,
  upstreamUnavailable,
} from './dwd-errors.js';
import {
  DWD_SOURCES,
  type DwdHost,
  type DwdSource,
  recordFailure,
  recordRead,
} from './source-status.js';

const MB = 1_000_000;

/** The largest answer of each kind. An archive is measured as sent, everything else as decoded. */
export const BODY_LIMITS = {
  forecast_kmz: { archive: true, compressedBytes: MB, expandedBytes: 5 * MB, maxEntries: 1 },
  hourly_zip: {
    archive: true,
    compressedBytes: 20 * MB,
    expandedBytes: 120 * MB,
    maxEntries: Number.POSITIVE_INFINITY,
  },
  map_answer: { archive: false, compressedBytes: 10 * MB, expandedBytes: 40 * MB },
  text_file: { archive: false, compressedBytes: 5 * MB, expandedBytes: 5 * MB },
  warning_zip: {
    archive: true,
    compressedBytes: 10 * MB,
    expandedBytes: 80 * MB,
    maxEntries: 2000,
  },
} as const;

export type BodyLimit = keyof typeof BODY_LIMITS;

/** An answer as `parse` gets it. */
export interface DwdBody {
  readonly bytes: Uint8Array;
  /** When DWD wrote the file. Missing when DWD did not say. */
  readonly lastModified?: Date;
  /** Text of the forecast XML, the normals, and the national and sea bulletins. */
  latin1(): string;
  /** Text of everything else. Throws on bytes that are not UTF-8. */
  utf8(): string;
}

export interface DwdRequest<T> {
  /** Asked as well when the first host fails or is slow, for what DWD's backup map server has too. */
  readonly backupHost?: BackupHost;
  /** Fields of a POST. Without them the request is a GET. */
  readonly form?: Readonly<Record<string, string>>;
  readonly limit: BodyLimit;
  /** Turns the answer into a value. Whatever it throws reaches the caller as `upstream_changed`. */
  readonly parse: (body: DwdBody) => T | Promise<T>;
  readonly path: string;
  readonly query?: Readonly<Record<string, string>>;
  /** Decides the host, and is the line of `data_status` on which the outcome is noted. */
  readonly source: DwdSource;
}

export type BackupHost = 'brz-maps.dwd.de';

/** What DWD's web server says about a file. The map servers and the climate server send neither. */
export interface FileFacts {
  /** Missing when DWD sent none; the next read is then unconditional. */
  readonly etag?: string;
  readonly lastModified?: Date;
}

export type ConditionalAnswer<T> =
  { readonly changed: false } | (FileFacts & { readonly changed: true; readonly value: T });

const RETRY_DELAY_MS = 1000;
/** The map server often needs 5 to 10 s for one point, while its backup answers in under 1 s. */
const ASK_BACKUP_AFTER_MS = 2000;
/** A small file arrives in 2 to 5 s. One that takes longer than this usually never arrives, while a second request does. */
const ASK_AGAIN_AFTER_MS = 8000;
/** Not 504: DWD's gateway gives up after about 50 s, so a second try could not finish. */
const RETRIED_STATUSES: ReadonlySet<unknown> = new Set([429, 502, 503]);

const hostPacer = (host: string) =>
  createPacer({ maxConcurrent: 2, maxQueueDepth: 30, name: host });

const HOST_PACERS = {
  'brz-maps.dwd.de': hostPacer('brz-maps.dwd.de'),
  'cdc.dwd.de': hostPacer('cdc.dwd.de'),
  'maps.dwd.de': hostPacer('maps.dwd.de'),
  'opendata.dwd.de': hostPacer('opendata.dwd.de'),
  'www.dwd.de': hostPacer('www.dwd.de'),
} satisfies Record<BackupHost | DwdHost, ReturnType<typeof createPacer>>;

const OVERALL_PACER = createPacer({ maxConcurrent: 4, name: 'dwd' });

/** Reads one answer. A 404 is `upstream_unavailable`: the file or service is expected to exist. */
export async function fetchDwd<T>(request: DwdRequest<T>, deadline: Deadline): Promise<T> {
  const { value } = await ask(request, deadline);
  return value;
}

/** Reads a file that need not exist, such as the forecast of one point. A 404 gives `undefined`. */
export async function fetchDwdIfPresent<T>(
  request: DwdRequest<T>,
  deadline: Deadline,
): Promise<T | undefined> {
  const answer = await ask(request, deadline, { expectedStatus: 404 });
  return answer?.value;
}

/**
 * Reads a file only if it is no longer the one with `etag`. Pass `undefined` the first time. Only
 * `opendata.dwd.de` and `www.dwd.de` send an ETag.
 */
export async function fetchDwdIfChanged<T>(
  request: DwdRequest<T>,
  etag: string | undefined,
  deadline: Deadline,
): Promise<ConditionalAnswer<T>> {
  const answer = await ask(request, deadline, {
    expectedStatus: 304,
    ...(etag !== undefined && { etag }),
  });
  return answer ? { changed: true, ...answer } : { changed: false };
}

/**
 * Names of the files and folders in a directory of `opendata.dwd.de`, in DWD's order. A folder's
 * name ends in `/`. A listing is HTML, which every other function here takes for an error page.
 */
export async function fetchDwdDirectory(
  { path, source }: Pick<DwdRequest<unknown>, 'path' | 'source'>,
  deadline: Deadline,
): Promise<string[]> {
  const { value } = await ask({ limit: 'text_file', parse: parseListing, path, source }, deadline, {
    listing: true,
  });
  return value;
}

/** Refuses all further requests and those still queued. For `teardown`. */
export function disposeDwdClient(): void {
  for (const pacer of [...Object.values(HOST_PACERS), OVERALL_PACER]) pacer.dispose();
}

interface AskOptions {
  readonly etag?: string;
  /** A status that is an answer, not a failure. `ask` then returns `undefined`. */
  readonly expectedStatus?: 304 | 404;
  readonly listing?: boolean;
}

interface Answer<T> extends FileFacts {
  readonly value: T;
}

function ask<T>(
  request: DwdRequest<T>,
  deadline: Deadline,
  options?: Omit<AskOptions, 'expectedStatus'>,
): Promise<Answer<T>>;
function ask<T>(
  request: DwdRequest<T>,
  deadline: Deadline,
  options: AskOptions,
): Promise<Answer<T> | undefined>;
async function ask<T>(
  request: DwdRequest<T>,
  deadline: Deadline,
  options: AskOptions = {},
): Promise<Answer<T> | undefined> {
  const { source } = request;
  const { title } = DWD_SOURCES[source];
  if (deadline.remainingMs() === 0) {
    throw upstreamTimeout(`${title}: no time was left to ask DWD.`, { source });
  }
  try {
    const second = secondRequest(request);
    const reply = await (second
      ? sendTwice(request, second, options, deadline)
      : sendWithRetry(request, options, deadline));
    if (reply === 'expected status') {
      // A 404 says nothing about the source: it neither was read nor failed.
      if (options.expectedStatus === 304) recordRead(source);
      return;
    }
    const { bytes, ...facts } = reply;
    const value = await parseBody(request, bytes, facts);
    recordRead(source);
    return { ...facts, value };
  } catch (error) {
    const failure = toServiceError(error, source, deadline.signal);
    noteFailure(failure, source);
    throw failure;
  }
}

async function sendWithRetry(
  request: DwdRequest<unknown>,
  options: AskOptions,
  deadline: Deadline,
): Promise<Reply> {
  const { host } = DWD_SOURCES[request.source];
  try {
    return await send(host, request, options, deadline);
  } catch (error) {
    await waitToRetry(error, deadline);
    return send(host, request, options, deadline);
  }
}

/** A request sent beside one that is slow, or in place of its retry. */
interface SecondRequest {
  readonly afterMs: number;
  readonly host: keyof typeof HOST_PACERS;
}

/** `undefined` where an answer may take long although all is well: a second request would only add to DWD's work. */
function secondRequest(request: DwdRequest<unknown>): SecondRequest | undefined {
  if (request.backupHost) return { afterMs: ASK_BACKUP_AFTER_MS, host: request.backupHost };
  if (!isSmallFile(request)) return;
  return { afterMs: ASK_AGAIN_AFTER_MS, host: DWD_SOURCES[request.source].host };
}

/** Files that DWD only has to send. The other hosts work an answer out, and the archives are large. */
function isSmallFile({ limit, source }: DwdRequest<unknown>): boolean {
  const { host } = DWD_SOURCES[source];
  return (host === 'opendata.dwd.de' || host === 'www.dwd.de') && limit !== 'hourly_zip';
}

/** Takes the first answer to two requests. */
async function sendTwice(
  request: DwdRequest<unknown>,
  { afterMs, host: secondHost }: SecondRequest,
  options: AskOptions,
  deadline: Deadline,
): Promise<Reply> {
  const { host } = DWD_SOURCES[request.source];
  // How long the first host wants to be left alone does not concern its backup.
  const keepsPause = secondHost === host;
  const answered = new AbortController();
  const shared = { ...deadline, signal: AbortSignal.any([deadline.signal, answered.signal]) };
  const first = send(host, request, options, shared);
  let hasFailed = false;
  const answerOrPause = first.catch((error: unknown) => {
    hasFailed = true;
    return waitToRetry(error, shared, keepsPause ? undefined : afterMs);
  });
  const second = Promise.race([
    answerOrPause,
    sleep(afterMs, shared.signal).then(() => (hasFailed && keepsPause ? answerOrPause : undefined)),
  ]).then((answer) => answer ?? send(secondHost, request, options, shared));
  try {
    return await Promise.any([first, second]);
  } catch (error) {
    // Both failed. Of two hosts the first one's failure is told, of one host the last.
    throw error instanceof AggregateError ? error.errors[keepsPause ? 1 : 0] : error;
  } finally {
    answered.abort();
  }
}

/** Waits before the one retry, or throws the failure when a retry cannot mend it or does not fit in the time left. */
function waitToRetry(
  error: unknown,
  deadline: Deadline,
  longestMs = Number.POSITIVE_INFINITY,
): Promise<undefined> {
  const askedMs = retryDelayMs(error);
  if (askedMs === undefined || deadline.signal.aborted) throw error;
  const delayMs = Math.min(askedMs, longestMs);
  if (delayMs >= deadline.remainingMs()) throw error;
  return sleep(delayMs, deadline.signal);
}

/** How long to wait before the one retry, or `undefined` for a failure a retry cannot mend. */
function retryDelayMs(error: unknown): number | undefined {
  if (!(error instanceof McpError)) return;
  const status = statusOf(error);
  // Without a status, `ServiceUnavailable` means that the connection failed or an error page came.
  const retried =
    status === undefined
      ? error.code === JsonRpcErrorCode.ServiceUnavailable
      : RETRIED_STATUSES.has(status);
  if (!retried) return;
  return Math.max(RETRY_DELAY_MS, retryAfterMs(error.data?.retryAfter));
}

/** The wait a `Retry-After` header asks for, which gives seconds or a date. 0 without one. */
function retryAfterMs(header: unknown): number {
  const seconds = Number(header ?? 0);
  const ms = Number.isNaN(seconds) ? Date.parse(String(header)) - Date.now() : seconds * 1000;
  return Number.isNaN(ms) ? 0 : ms;
}

interface RawAnswer extends FileFacts {
  readonly bytes: Uint8Array;
}

/** What one request brought: a body, or the status that `AskOptions.expectedStatus` names. */
type Reply = RawAnswer | 'expected status';

function send(
  host: keyof typeof HOST_PACERS,
  request: DwdRequest<unknown>,
  options: AskOptions,
  deadline: Deadline,
): Promise<Reply> {
  const { signal } = deadline;
  const inTurn = <T>(work: () => Promise<T>): Promise<T> =>
    // The host's queue comes first, so that a slow host does not hold places in the overall one.
    HOST_PACERS[host].run(
      () => OVERALL_PACER.run(work, { maxWaitMs: deadline.remainingMs(), signal }),
      { maxWaitMs: deadline.remainingMs(), signal },
    );
  if (!isSmallFile(request)) return inTurn(() => exchange(host, request, options, deadline));

  // A stuck request is no work for DWD, so it gives its place up to those that wait.
  return new Promise((resolve, reject) => {
    inTurn(() => {
      const reply = exchange(host, request, options, deadline);
      resolve(reply);
      return settledOrStuck(reply);
    }).catch(reject);
  });
}

/** Resolves when `reply` has settled either way, or after the time in which a small file arrives. */
async function settledOrStuck(reply: Promise<Reply>): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ASK_AGAIN_AFTER_MS);
  reply.then(
    () => resolve(),
    () => resolve(),
  );
  await promise;
  clearTimeout(timer);
}

async function exchange(
  host: keyof typeof HOST_PACERS,
  request: DwdRequest<unknown>,
  { etag, expectedStatus, listing = false }: AskOptions,
  deadline: Deadline,
): Promise<Reply> {
  const url = new URL(`https://${host}`);
  // Set as a property, the path cannot change the host.
  url.pathname = request.path;
  url.search = new URLSearchParams(request.query).toString();
  const response = await fetchWithTimeout(
    url,
    Math.min(deadline.limits.requestMs, deadline.remainingMs()),
    deadline.context,
    {
      errorBodyLimit: 4000,
      headers: {
        'Accept-Encoding': 'gzip',
        ...(etag !== undefined && { 'If-None-Match': etag }),
      },
      redirect: 'manual',
      signal: deadline.signal,
      ...(expectedStatus !== undefined && { expectedStatuses: [expectedStatus] }),
      ...(request.form && { body: new URLSearchParams(request.form), method: 'POST' }),
    },
  ).catch((error: unknown) => {
    if (expectedStatus !== undefined && statusOf(error) === expectedStatus) return;
    throw refusalBehind(error) ?? error;
  });
  if (!response) return 'expected status';
  const bytes = await readBody(response, request.limit);
  refuseErrorPage(bytes, request.source, listing);
  return { ...readFacts(response.headers), bytes };
}

function readFacts(headers: Headers): FileFacts {
  const etag = headers.get('etag');
  const lastModified = new Date(headers.get('last-modified') ?? Number.NaN);
  return {
    ...(etag !== null && { etag }),
    ...(!Number.isNaN(lastModified.getTime()) && { lastModified }),
  };
}

/** Reads a body up to its limit. `fetch` hands over decoded bytes, so only archives are counted as sent. */
async function readBody(response: Response, limit: BodyLimit): Promise<Uint8Array> {
  const { archive, compressedBytes, expandedBytes } = BODY_LIMITS[limit];
  const maximum = archive ? compressedBytes : expandedBytes;
  const declared = Number(response.headers.get('content-length'));
  if (declared > compressedBytes) {
    await response.body?.cancel();
    throw tooLarge(compressedBytes);
  }
  if (!response.body) return new Uint8Array();

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    size += part.value.byteLength;
    if (size > maximum) {
      await reader.cancel();
      throw tooLarge(maximum);
    }
    chunks.push(part.value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

const tooLarge = (maximum: number): McpError =>
  upstreamChanged(`the answer is larger than the ${maximum / MB} MB this server reads.`);

const HTML_START = /^<(?:!doctype html|html)/i;
const EXCEPTION_START = /^(?:<\?xml[^>]*>\s*)?<(?:ows:ExceptionReport|ServiceExceptionReport)\b/;
const EXCEPTION_CODE = /<(?:ows:Exception exceptionCode|ServiceException code)="(\w+)"/;

/** The refusal of a map server that came with status 400, in the same terms as one with status 200. */
function refusalBehind(error: unknown): McpError | undefined {
  if (!(error instanceof McpError) || statusOf(error) !== 400) return;
  const body = typeof error.data?.body === 'string' ? error.data.body.trimStart() : '';
  return EXCEPTION_START.test(body) ? refusedRequest(body) : undefined;
}

/** Tells DWD's two ways of saying no from an answer. Both can arrive with status 200. */
function refuseErrorPage(bytes: Uint8Array, source: DwdSource, listing: boolean): void {
  const start = decode(bytes.subarray(0, 4000), 'latin1').trimStart();
  if (HTML_START.test(start) && !(listing && start.includes('<title>Index of '))) {
    throw upstreamUnavailable('an HTML page came instead of the data.', { source });
  }
  if (EXCEPTION_START.test(start)) throw refusedRequest(start);
}

/** What GeoServer says while DWD puts new files under a layer, for some seconds every 5 minutes with the radar. */
const DATA_MISSING = /Could not read coverage data/;
/** After this time the new files are there. */
const DATA_BACK_AFTER_S = 8;

function refusedRequest(xml: string): McpError {
  if (DATA_MISSING.test(xml)) {
    return upstreamUnavailable("DWD's map server could not read its data just now.", {
      retryAfter: DATA_BACK_AFTER_S,
    });
  }
  const exceptionCode = EXCEPTION_CODE.exec(xml)?.[1];
  return upstreamChanged(
    `DWD's map server refused the request${exceptionCode ? ` (${exceptionCode})` : ''}.`,
    exceptionCode ? { exceptionCode } : {},
    { cause: new Error(xml) },
  );
}

/** The code DWD's map server gives for a time that a layer does not have. */
export const TIME_NOT_AVAILABLE = 'InvalidDimensionValue';

async function parseBody<T>(
  { parse }: DwdRequest<T>,
  bytes: Uint8Array,
  { lastModified }: FileFacts,
): Promise<T> {
  try {
    return await parse({
      bytes,
      ...(lastModified && { lastModified }),
      latin1: () => decode(bytes, 'latin1'),
      utf8: () => decode(bytes, 'utf-8'),
    });
  } catch (error) {
    if (hasReason(error, 'upstream_changed')) throw error;
    throw upstreamChanged('the answer could not be read.', undefined, { cause: error });
  }
}

const decode = (bytes: Uint8Array, encoding: 'latin1' | 'utf-8'): string =>
  new TextDecoder(encoding, { fatal: true }).decode(bytes);

function parseListing(body: DwdBody): string[] {
  const html = body.utf8();
  if (!html.trimEnd().endsWith('</html>')) throw upstreamChanged('the file list is cut off.');
  return Array.from(html.matchAll(/<a href="([^"]+)">/g), ([, name = '']) =>
    decodeURIComponent(name),
  ).filter((name) => name !== '../');
}

/** The HTTP status behind a failed request, or `undefined` when no answer came. */
function statusOf(error: unknown): number | undefined {
  const status = error instanceof McpError ? error.data?.status : undefined;
  return typeof status === 'number' ? status : undefined;
}

/** Puts a failure into the terms of `dwd-errors.ts`. An error of another kind passes unchanged. */
function toServiceError(error: unknown, source: DwdSource, signal: AbortSignal): unknown {
  const options = { cause: error };
  if (signal.aborted) {
    return isCancelled(error)
      ? error
      : requestCancelled('The call was cancelled.', { source }, options);
  }
  if (!(error instanceof McpError)) return error;

  const { title } = DWD_SOURCES[source];
  if (hasReason(error, 'upstream_changed')) {
    return upstreamChanged(`${title}: ${error.message}`, { ...error.data, source }, options);
  }
  if (hasReason(error, 'upstream_unavailable')) {
    return upstreamUnavailable(`${title}: ${error.message}`, { ...error.data, source }, options);
  }
  if (error.data?.reason === 'pacer_shed') {
    return serverBusy(Number(error.data.retryAfter), options);
  }
  const status = statusOf(error);
  // The status comes before the code: the fetch helper reports a 504 as a timeout.
  if (status !== undefined) return fromStatus(status, error, source);
  if (error.code === JsonRpcErrorCode.Timeout) {
    return upstreamTimeout(`${title}: DWD did not finish answering in time.`, { source }, options);
  }
  if (error.code === JsonRpcErrorCode.ServiceUnavailable) {
    return upstreamUnavailable(`${title}: the connection to DWD failed.`, { source }, options);
  }
  return error;
}

function fromStatus(status: number, error: McpError, source: DwdSource): McpError {
  const { title } = DWD_SOURCES[source];
  const what = status >= 300 && status < 400 ? 'a redirect, which is not followed' : 'an error';
  return upstreamUnavailable(
    `${title}: DWD answered with ${what} (status ${status}).`,
    { source, status },
    { cause: error },
  );
}

/** Notes a failure that says something about the source; a full queue or a cancelled call does not. */
function noteFailure(failure: unknown, source: DwdSource): void {
  if (!(failure instanceof McpError) || failure.data?.exceptionCode === TIME_NOT_AVAILABLE) return;
  for (const reason of ['upstream_changed', 'upstream_timeout', 'upstream_unavailable'] as const) {
    if (hasReason(failure, reason)) recordFailure(source, reason);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<undefined> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(undefined);
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}
