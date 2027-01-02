/**
 * @fileoverview What the DWD client sends, what it takes for an answer, and how it says that there was none. Time,
 * retries and cancellation are in `dwd-client-time.test.ts`, the backup host in `dwd-client-backup.test.ts`.
 * @module tests/services/dwd/dwd-client.test
 */

import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import {
  type DwdRequest,
  fetchDwd,
  fetchDwdDirectory,
  fetchDwdIfChanged,
  fetchDwdIfPresent,
} from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { type DwdSource, listSourceStatus } from '@/services/dwd/source-status.js';
import { GROWTH_FACTOR, IN_STEP } from '../../helpers/cpu-growth.js';
import {
  csvAnswer,
  dataMissingRefusal,
  directoryListing,
  htmlPage,
  redirectTo,
  timeRefusal,
  wfsRefusal,
} from '../../helpers/dwd-answers.js';
import { type Answer, streamed, useFakeDwd } from '../../helpers/fake-dwd.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock();
const dwd = useFakeDwd();

const PATH = '/weather/weather_reports/poi/10803-BEOB.csv';
const ADDRESS = `opendata.dwd.de${PATH}`;

const textRequest = (more: Partial<DwdRequest<string>> = {}): DwdRequest<string> => ({
  limit: 'text_file',
  parse: (body) => body.utf8(),
  path: PATH,
  source: 'reports',
  ...more,
});

/** Sends one request to one answer and waits until it has ended. */
async function ask(answer: Answer, more: Partial<DwdRequest<string>> = {}) {
  dwd.answer(ADDRESS, answer);
  const call = track(fetchDwd(textRequest(more), startCall().deadline));
  await pass(0);
  return call;
}

const statusOf = (source: DwdSource) => listSourceStatus().find((row) => row.source === source);

describe('a request', () => {
  it('goes to the host of its source over HTTPS, asks for gzip and does not follow redirects', async () => {
    dwd.answer(ADDRESS, new Response('text'));
    const call = track(fetchDwd(textRequest(), startCall().deadline));
    await pass(0);

    expect(call.value).toBe('text');
    expect(dwd.sent).toHaveLength(1);
    const [{ request }] = dwd.sent as [(typeof dwd.sent)[number]];
    expect(request.url).toBe(`https://${ADDRESS}`);
    expect(request.method).toBe('GET');
    expect(request.headers.get('accept-encoding')).toBe('gzip');
    expect(request.headers.has('if-none-match')).toBe(false);
    expect(request.redirect).toBe('manual');
  });

  it.each([
    ['measurements', 'cdc.dwd.de'],
    ['places', 'maps.dwd.de'],
    ['forecasts', 'opendata.dwd.de'],
    ['forecast_points', 'www.dwd.de'],
  ] as const)('for %s goes to %s', async (source, host) => {
    dwd.answer(`${host}${PATH}`, new Response('text'));
    const call = track(fetchDwd(textRequest({ source }), startCall().deadline));
    await pass(0);
    expect(call.value).toBe('text');
  });

  it('stays at its host when the path looks like another one', async () => {
    dwd.answer('opendata.dwd.de//example.org/file.csv', new Response('text'));
    const call = track(
      fetchDwd(textRequest({ path: '//example.org/file.csv' }), startCall().deadline),
    );
    await pass(0);
    expect(call.value).toBe('text');
  });

  it('carries its query encoded, so that a value cannot add a parameter', async () => {
    dwd.answer(ADDRESS, new Response('text'));
    const query = { CQL_FILTER: "SDO_NAME='Köln & Bonn=1+1'", count: '5' };
    track(fetchDwd(textRequest({ query }), startCall().deadline));
    await pass(0);
    expect([...(dwd.sent[0]?.url.searchParams ?? [])]).toEqual([
      ['CQL_FILTER', "SDO_NAME='Köln & Bonn=1+1'"],
      ['count', '5'],
    ]);
  });

  it('sends a form in the body and leaves the address without it', async () => {
    dwd.answer(ADDRESS, new Response('text'));
    track(
      fetchDwd(
        textRequest({ form: { CQL_FILTER: 'SDO_CODE IN (1443,5792)' } }),
        startCall().deadline,
      ),
    );
    await pass(0);
    const { request, url } = dwd.sent[0] as (typeof dwd.sent)[number];
    expect(request.method).toBe('POST');
    expect(url.search).toBe('');
    expect(request.headers.get('content-type')).toBe(
      'application/x-www-form-urlencoded;charset=UTF-8',
    );
    expect([...new URLSearchParams(await request.text())]).toEqual([
      ['CQL_FILTER', 'SDO_CODE IN (1443,5792)'],
    ]);
  });
});

describe('an answer', () => {
  it('reaches parse with the bytes that were sent, however they were split', async () => {
    const pieces = [Uint8Array.of(0, 1), Uint8Array.of(), Uint8Array.of(254, 255)];
    dwd.answer(ADDRESS, streamed(pieces).answer);
    const call = track(
      fetchDwd({ ...textRequest(), parse: ({ bytes }) => [...bytes] }, startCall().deadline),
    );
    await pass(0);
    expect(call.value).toEqual([0, 1, 254, 255]);
  });

  it('is waited for when parse takes its time', async () => {
    const call = await ask(new Response('text'), {
      parse: (body) => Promise.resolve(`${body.utf8()} read`),
    });
    expect(call.value).toBe('text read');
  });

  it('is read as UTF-8 even when a letter is split between two pieces', async () => {
    const bytes = new TextEncoder().encode('Fichtelberg/Erzgebirge, Böen');
    const cut = bytes.indexOf(0xc3) + 1;
    const call = await ask(streamed([bytes.subarray(0, cut), bytes.subarray(cut)]).answer);
    expect(call.value).toBe('Fichtelberg/Erzgebirge, Böen');
  });

  it('is read as Latin-1 where parse asks for that', async () => {
    const call = await ask(new Response(Uint8Array.of(0x42, 0xf6, 0x65, 0x6e, 0xdf)), {
      parse: (body) => body.latin1(),
    });
    expect(call.value).toBe('Böenß');
  });

  it('may be empty', async () => {
    const call = await ask(new Response(null));
    expect(call).toMatchObject({ status: 'resolved', value: '' });
  });

  it('may have HTML further on', async () => {
    const text = 'NAME\r\n<html>\r\n';
    expect((await ask(new Response(text))).value).toBe(text);
  });

  it.each([
    ['bytes that are not UTF-8', new Response(Uint8Array.of(0x42, 0xf6, 0x65, 0x6e)), {}],
    [
      'a layout that parse stumbles over',
      new Response('text'),
      { parse: (): string => JSON.parse('{') },
    ],
  ])('with %s is upstream_changed, with the reason as its cause', async (_what, answer, more) => {
    const { error } = await ask(answer, more);
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed', source: 'reports' },
      message: 'Current weather reports: the answer could not be read.',
    });
    expect((error as Error).cause).toBeInstanceOf(McpError);
    expect(((error as Error).cause as Error).cause).toBeInstanceOf(Error);
  });

  it('keeps the words and the details of an upstream_changed that parse threw', async () => {
    const { error } = await ask(new Response('text'), {
      parse: () => {
        throw upstreamChanged('the column WERT is missing.', { column: 'WERT' });
      },
    });
    expect(error).toMatchObject({
      data: { column: 'WERT', reason: 'upstream_changed', source: 'reports' },
      message: 'Current weather reports: the column WERT is missing.',
    });
  });
});

describe('a body that is no answer', () => {
  it.each([
    ['WFS', 'InvalidParameterValue', wfsRefusal()],
    ['WFS with status 200', 'InvalidParameterValue', wfsRefusal({ status: 200 })],
    ['WMS with status 200', 'InvalidDimensionValue', timeRefusal()],
  ])('from the map server (%s) is upstream_changed, with its code', async (_w, code, answer) => {
    const call = await ask(answer);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { exceptionCode: code, reason: 'upstream_changed', source: 'reports' },
      message: `Current weather reports: DWD's map server refused the request (${code}).`,
    });
    expect(dwd.sent).toHaveLength(1);
  });

  it('from the map server is recognised without its XML line and without a code', async () => {
    const call = await ask(
      new Response('\n<ServiceExceptionReport><ServiceException>x</ServiceException>'),
    );
    expect(call.error).toMatchObject({
      data: { reason: 'upstream_changed' },
      message: "Current weather reports: DWD's map server refused the request.",
    });
  });

  it('finds the code of a refusal that quotes a filter longer than the error text kept', async () => {
    const text = `Could not parse CQL filter list: SDO_CODE IN (${'1443,'.repeat(4000)}1443)`;
    const call = await ask(wfsRefusal({ code: 'NoApplicableCode', text }));
    expect(call.error).toMatchObject({
      data: { exceptionCode: 'NoApplicableCode', reason: 'upstream_changed' },
    });
  });

  it('because the map server has no data just now is upstream_unavailable', async () => {
    dwd.answer(ADDRESS, dataMissingRefusal(), dataMissingRefusal());
    const call = track(fetchDwd(textRequest(), startCall().deadline));
    await pass(8000);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', retryable: true, source: 'reports' },
    });
  });

  it.each([
    ['<html>', '<html><head><title>404 Not Found</title></head></html>'],
    ['<!DOCTYPE html>', '<!DOCTYPE html>\n<html lang="de"></html>'],
    ['blank lines first', '\r\n\r\n<HTML></HTML>'],
  ])('is upstream_unavailable when it is an HTML page (%s) with status 200', async (_w, page) => {
    dwd.answer(ADDRESS, ...Array.from({ length: 2 }, () => new Response(page)));
    const call = track(fetchDwd(textRequest(), startCall().deadline));
    await pass(1000);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable', source: 'reports' },
      message: 'Current weather reports: an HTML page came instead of the data.',
    });
  });

  it.each([400, 401, 403, 404, 408, 500, 501, 504])(
    'with status %i is upstream_unavailable and is not asked again',
    async (status) => {
      const call = await ask(htmlPage(status));
      expect(call.error).toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'upstream_unavailable', retryable: true, source: 'reports', status },
        message: `Current weather reports: DWD answered with an error (status ${status}).`,
      });
      await pass(40_000);
      expect(dwd.sent).toHaveLength(1);
    },
  );

  it('is upstream_unavailable when it is a redirect, whose target is never asked', async () => {
    const call = await ask(redirectTo(`https://${ADDRESS}/`));
    expect(call.error).toMatchObject({
      data: { reason: 'upstream_unavailable', status: 301 },
      message:
        'Current weather reports: DWD answered with a redirect, which is not followed (status 301).',
    });
    await pass(40_000);
    expect(dwd.sent).toHaveLength(1);
  });
});

describe('the size of an answer', () => {
  const MB = 1_000_000;
  /** The framework's fetch helper takes one piece before anyone reads. */
  const READ_AHEAD = 1;

  function* pieces(count: number, bytes: number): Generator<Uint8Array> {
    const piece = new Uint8Array(bytes);
    for (let index = 0; index < count; index++) yield piece;
  }

  const sizeOf = (limit: DwdRequest<unknown>['limit'], answer: Answer) => {
    dwd.answer(ADDRESS, answer);
    return track(
      fetchDwd(
        { ...textRequest(), limit, parse: ({ bytes }) => bytes.byteLength },
        startCall().deadline,
      ),
    );
  };

  it.each([
    ['text_file', 5],
    ['forecast_kmz', 1],
    ['gzip_file', 2],
    ['kostra_zip', 2],
    ['warning_zip', 10],
    ['hourly_zip', 20],
    ['map_answer', 10],
  ] as const)('of %s is refused above %i MB as declared, before any is read', async (limit, mb) => {
    const over = streamed(pieces(100, 10), { headers: { 'Content-Length': String(mb * MB + 1) } });
    const refused = sizeOf(limit, over.answer);
    await pass(0);
    expect(refused.error).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed' },
      message: `Current weather reports: the answer is larger than the ${mb} MB this server reads.`,
    });
    expect(over.cancelled()).toBe(true);
    expect(over.pulled()).toBeLessThanOrEqual(READ_AHEAD);

    const at = streamed(pieces(1, 10), { headers: { 'Content-Length': String(mb * MB) } });
    const read = sizeOf(limit, at.answer);
    await pass(0);
    expect(read.value).toBe(10);
  });

  it.each([
    ['text_file', 5],
    ['forecast_kmz', 1],
    ['gzip_file', 2],
    ['kostra_zip', 2],
    ['warning_zip', 10],
    ['hourly_zip', 20],
    ['map_answer', 40],
  ] as const)('of %s is refused above %i MB while it is read', async (limit, mb) => {
    const quarter = MB / 4;
    const full = sizeOf(limit, streamed(pieces(mb * 4, quarter)).answer);
    await pass(0);
    expect(full.value).toBe(mb * MB);

    function* over(): Generator<Uint8Array> {
      yield new Uint8Array(1);
      yield* pieces(1000, quarter);
    }
    const body = streamed(over());
    const refused = sizeOf(limit, body.answer);
    await pass(0);
    expect(refused.error).toMatchObject({
      data: { reason: 'upstream_changed' },
      message: `Current weather reports: the answer is larger than the ${mb} MB this server reads.`,
    });
    expect(body.cancelled()).toBe(true);
    expect(body.pulled()).toBeLessThanOrEqual(1 + mb * 4 + READ_AHEAD);
  });

  it('is counted unpacked when a small one was declared, as a packed text file has', async () => {
    const body = streamed(pieces(1000, MB), { headers: { 'Content-Length': '90000' } });
    const refused = sizeOf('text_file', body.answer);
    await pass(0);
    expect(refused.error).toMatchObject({ data: { reason: 'upstream_changed' } });
    expect(body.pulled()).toBeLessThanOrEqual(6 + READ_AHEAD);
  });
});

describe('fetchDwdIfPresent', () => {
  it('gives the value of a file that is there', async () => {
    dwd.answer(ADDRESS, new Response('text'));
    const call = track(fetchDwdIfPresent(textRequest(), startCall().deadline));
    await pass(0);
    expect(call).toMatchObject({ status: 'resolved', value: 'text' });
  });

  it('gives undefined for a 404, which says nothing about the source', async () => {
    dwd.answer(ADDRESS, htmlPage(404, '404 Not Found'));
    const call = track(
      fetchDwdIfPresent(textRequest({ source: 'forecasts' }), startCall().deadline),
    );
    await pass(0);
    expect(call.status).toBe('resolved');
    expect(call.value).toBeUndefined();
    expect(statusOf('forecasts')).not.toHaveProperty('lastFailure');
  });

  it.each([403, 410, 500])('fails for status %i', async (status) => {
    dwd.answer(ADDRESS, htmlPage(status));
    const call = track(fetchDwdIfPresent(textRequest(), startCall().deadline));
    await pass(0);
    expect(call.error).toMatchObject({ data: { reason: 'upstream_unavailable', status } });
  });
});

describe('fetchDwdIfChanged', () => {
  const ETAG = '"5270c-65812a8a1d3c0"';
  const LAST_MODIFIED = 'Thu, 24 Dec 2026 08:55:12 GMT';

  it('asks without a condition the first time and gives what DWD says about the file', async () => {
    dwd.answer(
      ADDRESS,
      new Response('text', { headers: { ETag: ETAG, 'Last-Modified': LAST_MODIFIED } }),
    );
    const call = track(fetchDwdIfChanged(textRequest(), undefined, startCall().deadline));
    await pass(0);
    expect(dwd.sent[0]?.request.headers.has('if-none-match')).toBe(false);
    expect(call.value).toEqual({
      changed: true,
      etag: ETAG,
      lastModified: new Date('2026-12-24T08:55:12Z'),
      value: 'text',
    });
  });

  it('leaves out what DWD did not send', async () => {
    dwd.answer(ADDRESS, new Response('text'), new Response('text'));
    const call = track(fetchDwdIfChanged(textRequest(), undefined, startCall().deadline));
    await pass(0);
    expect(call.value).toEqual({ changed: true, value: 'text' });
    expect(Object.keys(call.value ?? {}).sort()).toEqual(['changed', 'value']);

    const plain = track(fetchDwd(textRequest(), startCall().deadline));
    await pass(0);
    expect(plain.value).toBe('text');
  });

  it('sends the ETag it knows, and a 304 counts as read', async () => {
    dwd.answer(ADDRESS, new Response(null, { status: 304 }));
    const call = track(
      fetchDwdIfChanged(textRequest({ source: 'warnings' }), ETAG, startCall().deadline),
    );
    await pass(0);
    expect(dwd.sent[0]?.request.headers.get('if-none-match')).toBe(ETAG);
    expect(call).toMatchObject({ status: 'resolved', value: { changed: false } });
    expect(statusOf('warnings')?.lastReadAt).toEqual(new Date('2026-12-24T09:00:00Z'));
  });

  it('fails for a file that is gone', async () => {
    dwd.answer(ADDRESS, htmlPage(404));
    const call = track(fetchDwdIfChanged(textRequest(), ETAG, startCall().deadline));
    await pass(0);
    expect(call.error).toMatchObject({ data: { reason: 'upstream_unavailable', status: 404 } });
  });
});

describe('fetchDwdDirectory', () => {
  const FOLDER = '/weather/alerts/cap/';

  async function list(...answers: Answer[]) {
    dwd.answer(`opendata.dwd.de${FOLDER}`, ...answers);
    const call = track(
      fetchDwdDirectory({ path: FOLDER, source: 'warning_files' }, startCall().deadline),
    );
    await pass(1000);
    return call;
  }

  it('gives the names in the order of the page, folders with their slash, without the way up', async () => {
    const names = ['Z949_-BEOB.csv', '10803-BEOB.csv', 'COMMUNEUNION_CELLS_DIFF/'];
    const call = await list(new Response(directoryListing(FOLDER, names)));
    expect(call.value).toEqual(names);
  });

  it('decodes names', async () => {
    const page = directoryListing(FOLDER, ['Böen 1.csv']);
    expect(page).toContain('<a href="B%C3%B6en%201.csv">');
    expect((await list(new Response(page))).value).toEqual(['Böen 1.csv']);
  });

  it('gives an empty list for an empty folder', async () => {
    expect((await list(new Response(directoryListing(FOLDER, [])))).value).toEqual([]);
  });

  it('is upstream_changed for a page that breaks off, even between two names', async () => {
    const page = directoryListing(FOLDER, ['a.zip', 'b.zip']);
    const call = await list(new Response(page.slice(0, page.indexOf('<a href="b.zip">'))));
    expect(call.error).toMatchObject({
      data: { reason: 'upstream_changed', source: 'warning_files' },
      message: 'List of warning files: the file list is cut off.',
    });
  });

  it('is upstream_unavailable for an HTML page that is no list', async () => {
    const call = await list(htmlPage(200), htmlPage(200));
    expect(call.error).toMatchObject({
      data: { reason: 'upstream_unavailable' },
      message: 'List of warning files: an HTML page came instead of the data.',
    });
  });

  it('takes work in step with the length of the page', async () => {
    const leastCpuMicros = async (links: number) => {
      const page = directoryListing(FOLDER, []).replace('<hr>', '<a href="x'.repeat(links));
      const rounds: number[] = [];
      for (let round = 0; round < 5; round++) {
        const before = process.threadCpuUsage();
        const call = await list(new Response(page));
        const { system, user } = process.threadCpuUsage(before);
        rounds.push(system + user);
        expect(call.status).toBe('resolved');
      }
      return Math.min(...rounds);
    };
    const small = await leastCpuMicros(20_000);
    expect((await leastCpuMicros(20_000 * GROWTH_FACTOR)) / small).toBeLessThan(IN_STEP);
  });

  it('is the only way to read a folder: for every other request the page is an error page', async () => {
    dwd.answer(
      ADDRESS,
      ...Array.from({ length: 2 }, () => new Response(directoryListing(FOLDER, ['a.zip']))),
    );
    const call = track(fetchDwd(textRequest(), startCall().deadline));
    await pass(1000);
    expect(call.error).toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });
});

describe('what is noted about a source', () => {
  const NOW = new Date('2026-12-24T09:00:00Z');

  it('is the time of a reading that was understood', async () => {
    const call = await ask(csvAnswer('FID', 'x.1'), { source: 'pollen' });
    expect(call.status).toBe('resolved');
    expect(statusOf('pollen')).toEqual({
      host: 'opendata.dwd.de',
      lastReadAt: NOW,
      source: 'pollen',
      title: 'Pollen forecast',
    });
  });

  it('is no reading but a failure when the answer could not be understood', async () => {
    await ask(new Response(Uint8Array.of(0xff)), { source: 'uv' });
    expect(statusOf('uv')).toEqual({
      host: 'opendata.dwd.de',
      lastFailure: { at: NOW, reason: 'upstream_changed' },
      source: 'uv',
      title: 'UV index forecast',
    });
  });

  it('is a failure when there was no usable answer', async () => {
    await ask(htmlPage(500), { source: 'outlooks' });
    expect(statusOf('outlooks')?.lastFailure).toEqual({ at: NOW, reason: 'upstream_unavailable' });
  });

  it('is nothing for a radar time that DWD does not have', async () => {
    dwd.answer(`maps.dwd.de${PATH}`, timeRefusal());
    const call = track(fetchDwd(textRequest({ source: 'radar' }), startCall().deadline));
    await pass(0);
    expect(call.status).toBe('rejected');
    expect(statusOf('radar')).not.toHaveProperty('lastFailure');
  });
});
