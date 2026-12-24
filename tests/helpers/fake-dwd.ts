/**
 * @fileoverview DWD's servers for tests: a `fetch` that answers by exact host and path, once per registered answer, and
 * that fails like the real one when a request is aborted.
 * @module tests/helpers/fake-dwd
 */

import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect } from 'vitest';

/** An answer, or a function that gives one when the request arrives. */
export type Answer = Response | ((request: Request) => Promise<Response> | Response);

export interface SentRequest {
  /** Reading of `performance.now()` when the request went out. */
  readonly atMs: number;
  /** Has its own `signal`, which shows whether the request was aborted. */
  readonly request: Request;
  readonly url: URL;
}

export interface FakeDwd {
  /**
   * Registers answers for `address`, a host and path such as `opendata.dwd.de/weather/x.csv`. Each serves one request,
   * in order. A request beyond them fails the test when it ends.
   */
  answer(address: string, ...answers: readonly Answer[]): void;
  /** The requests so far, in the order they were sent. */
  readonly sent: readonly SentRequest[];
}

const addressOf = (request: Request): string => {
  const { host, pathname } = new URL(request.url);
  return `${host}${pathname}`;
};

const CLIMATE_STATIONS = 'CDC:WMDR_REPORT_FACILITY_LOCATION_I18N';

/** Whether a request is for the whole list of climate stations, which every name that no other list has is looked up in. */
const asksForStations = (request: Request): boolean => {
  const { searchParams } = new URL(request.url);
  return (
    searchParams.get('typeNames') === CLIMATE_STATIONS &&
    !searchParams.get('propertyName')?.includes('LOCAL_CONTEXT_DESCRIPTION')
  );
};

/** The list of climate stations without a station, for tests that are not about it. */
const noStations = (request: Request): Response =>
  new Response(`FID,${new URL(request.url).searchParams.get('propertyName')}\r\n`, {
    headers: { 'Content-Type': 'text/csv;charset=UTF-8' },
  });

/**
 * Puts the fake in place of `fetch` for every test of the file. Call it once, at the top. A request for the list of
 * climate stations needs no answer registered: without one the list is empty.
 */
export function useFakeDwd(): FakeDwd {
  const sent: SentRequest[] = [];
  const http = createFetchMock([], {
    onUnhandled: (request) => {
      if (!asksForStations(request)) throw new Error(`No answer for ${request.url}`);
      sent.push({ atMs: performance.now(), request, url: new URL(request.url) });
      return noStations(request);
    },
  });
  beforeEach(() => {
    http.install();
  });
  afterEach(() => {
    const strays = http.calls
      .filter(({ request, route }) => route === undefined && !asksForStations(request))
      .map(({ request }) => addressOf(request));
    http.restore();
    http.reset();
    sent.length = 0;
    expect(strays, 'requests that no answer was registered for').toEqual([]);
  });
  return {
    answer(address, ...answers) {
      for (const answer of answers) {
        http.route({
          match: (request) => addressOf(request) === address,
          once: true,
          respond: (request) => {
            sent.push({ atMs: performance.now(), request, url: new URL(request.url) });
            return typeof answer === 'function' ? answer(request) : answer;
          },
        });
      }
    },
    sent,
  };
}

/** Runs `onAbort` when the request is aborted, at once if it already was. */
function whenAborted({ signal }: Request, onAbort: (reason: unknown) => void): void {
  if (signal.aborted) onAbort(signal.reason);
  else signal.addEventListener('abort', () => onAbort(signal.reason), { once: true });
}

/** The answer comes after `ms`, or the request fails when it is aborted before. */
export const delayed =
  (ms: number, answer: Response): Answer =>
  (request) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(answer), ms);
      whenAborted(request, (reason) => {
        clearTimeout(timer);
        reject(reason);
      });
    });

/** No answer ever comes. The request ends only when it is aborted. */
export const never: Answer = (request) =>
  new Promise((_resolve, reject) => {
    whenAborted(request, reject);
  });

/** The connection fails before any answer. */
export const noConnection: Answer = () =>
  Promise.reject(new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') }));

/** A body that a test sends piece by piece. */
export interface StreamedBody {
  readonly answer: Answer;
  /** Whether the reader gave the rest up. */
  readonly cancelled: () => boolean;
  /** How many pieces the reader has asked for. */
  readonly pulled: () => number;
}

/**
 * An answer whose body comes in pieces, one each time the reader asks. After the last one the body ends, or breaks off
 * or stays open when `ending` says so.
 */
export function streamed(
  pieces: Iterable<Uint8Array>,
  {
    ending = 'end',
    headers = {},
  }: {
    readonly ending?: 'break' | 'end' | 'stall';
    readonly headers?: Readonly<Record<string, string>>;
  } = {},
): StreamedBody {
  const source = pieces[Symbol.iterator]();
  let cancelled = false;
  let pulled = 0;
  return {
    answer: (request) => {
      const body = new ReadableStream<Uint8Array>(
        {
          cancel() {
            cancelled = true;
          },
          async pull(controller) {
            const next = source.next();
            if (!next.done) {
              pulled++;
              controller.enqueue(next.value);
            } else if (ending === 'end') controller.close();
            else if (ending === 'break') controller.error(new TypeError('terminated'));
            else await new Promise(() => {});
          },
          start(controller) {
            whenAborted(request, (reason) => controller.error(reason));
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(body, { headers });
    },
    cancelled: () => cancelled,
    pulled: () => pulled,
  };
}
