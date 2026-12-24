/**
 * @fileoverview The DWD client over the built-in `fetch` and a real connection to a server on this machine. It shows
 * what a made-up `Response` cannot: how a packed body arrives, that a redirect comes back unfollowed, and that giving up
 * closes the connection.
 * @module tests/integration/dwd-client.int.test
 */

import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { constants, createGzip, gzipSync } from 'node:zlib';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type DwdRequest, fetchDwd, fetchDwdIfChanged } from '@/services/dwd/dwd-client.js';
import { equals, fetchRows } from '@/services/dwd/wfs.js';
import { crlf } from '../helpers/dwd-answers.js';
import { startCall } from '../helpers/test-deadline.js';

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

/** Less than the wait before a retry, so that a failure is told at once. */
const NO_RETRY = { requestMs: 900, totalMs: 900 };

let handler: Handler;
let origin: string;
const requests: IncomingMessage[] = [];
const server = createServer((request, response) => {
  requests.push(request);
  handler(request, response);
});

beforeAll(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
});

beforeEach(() => {
  requests.length = 0;
  const builtIn = globalThis.fetch;
  // Only the address changes: the client talks to fixed hosts over HTTPS.
  vi.stubGlobal('fetch', (input: URL, init: RequestInit) => {
    const { host, pathname, search } = new URL(input);
    return builtIn(`${origin}/${host}${pathname}${search}`, init);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const textRequest = (more: Partial<DwdRequest<string>> = {}): DwdRequest<string> => ({
  limit: 'text_file',
  parse: (body) => body.utf8(),
  path: '/weather/file.txt',
  source: 'reports',
  ...more,
});

describe('a packed answer in chunks, as the climate server sends it', () => {
  const DAYS = 48_933;
  const table = crlf(
    'FID,SDO_CODE,ZEITSTEMPEL,WERT,EINHEIT',
    ...Array.from({ length: DAYS }, (_, day) => {
      const date = new Date(Date.UTC(1893, 0, 1 + day)).toISOString().slice(0, 19);
      return `OBS_DEU_P1D_T2M_X.${day},2115,${date},${(day % 400) / 10},°C`;
    }),
  );

  it('is unpacked and read whole', async () => {
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'text/csv' });
      const gzip = createGzip({ flush: constants.Z_SYNC_FLUSH });
      gzip.pipe(response);
      // An odd size, so that chunks end inside letters and lines.
      for (let at = 0, bytes = Buffer.from(table); at < bytes.length; at += 10_007) {
        gzip.write(bytes.subarray(at, at + 10_007));
      }
      gzip.end();
    };
    const summary = await fetchRows(
      {
        columns: ['WERT', 'ZEITSTEMPEL'],
        filter: equals('SDO_CODE', '2115'),
        layer: 'CDC:OBS_DEU_P1D_T2M_X',
        source: 'measurements',
        unit: '°C',
      },
      (rows) => {
        let count = 0;
        let last = '';
        for (const { ZEITSTEMPEL } of rows) {
          count++;
          last = ZEITSTEMPEL;
        }
        return { count, last };
      },
      startCall().deadline,
    );
    // Day 48,933 counted from 1 January 1893.
    expect(summary).toEqual({ count: DAYS, last: '2026-12-22T00:00:00' });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.headers['accept-encoding']).toBe('gzip');
    expect(requests[0]?.url).toMatch(/^\/cdc\.dwd\.de\/geoserver\/CDC\/ows\?/);
  });

  it('is a failed connection when it breaks off, never a shorter table', async () => {
    const packed = gzipSync(table);
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Encoding': 'gzip' });
      response.write(packed.subarray(0, packed.length / 2), () => response.destroy());
    };
    await expect(fetchDwd(textRequest(), startCall(NO_RETRY).deadline)).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
      message: 'Current weather reports: the connection to DWD failed.',
    });
  });

  it('is counted unpacked: one that grows over the limit is refused', async () => {
    const packed = gzipSync(Buffer.alloc(5_000_001));
    expect(packed.length).toBeLessThan(10_000);
    handler = (_request, response) => {
      response.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': packed.length });
      response.end(packed);
    };
    await expect(fetchDwd(textRequest(), startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      message: 'Current weather reports: the answer is larger than the 5 MB this server reads.',
    });
  });
});

describe('a connection', () => {
  it('is closed when more was declared than the client reads', async () => {
    const closed = Promise.withResolvers<boolean>();
    handler = (_request, response) => {
      response.on('close', () => closed.resolve(response.writableFinished));
      response.writeHead(200, { 'Content-Length': 5_000_001 });
      response.write('x');
    };
    await expect(fetchDwd(textRequest(), startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
    });
    expect(await closed.promise).toBe(false);
  });

  it('is closed when the call is cancelled in the middle of the body', async () => {
    const closed = Promise.withResolvers<boolean>();
    const { cancel, deadline } = startCall();
    handler = (_request, response) => {
      response.on('close', () => closed.resolve(response.writableFinished));
      response.writeHead(200);
      response.write('x', () => cancel());
    };
    await expect(fetchDwd(textRequest(), deadline)).rejects.toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
    });
    expect(await closed.promise).toBe(false);
  });

  it('is not made to the target of a redirect', async () => {
    handler = (_request, response) => {
      response.writeHead(301, { Location: `${origin}/elsewhere` });
      response.end();
    };
    await expect(fetchDwd(textRequest(), startCall().deadline)).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable', status: 301 },
    });
    expect(requests.map(({ url }) => url)).toEqual(['/opendata.dwd.de/weather/file.txt']);
  });

  it('carries a form and an ETag as the server expects them', async () => {
    const bodies: string[] = [];
    handler = (request, response) => {
      request.setEncoding('utf8');
      let body = '';
      request.on('data', (part: string) => {
        body += part;
      });
      request.on('end', () => {
        bodies.push(body);
        response.writeHead(request.headers['if-none-match'] ? 304 : 200);
        response.end();
      });
    };
    await fetchDwd(textRequest({ form: { CQL_FILTER: "NAME='Köln'" } }), startCall().deadline);
    expect(requests[0]?.method).toBe('POST');
    expect(requests[0]?.headers['content-type']).toBe(
      'application/x-www-form-urlencoded;charset=UTF-8',
    );
    expect(bodies[0]).toBe('CQL_FILTER=NAME%3D%27K%C3%B6ln%27');

    await expect(
      fetchDwdIfChanged(textRequest(), '"5270c"', startCall().deadline),
    ).resolves.toEqual({ changed: false });
    expect(requests[1]?.headers['if-none-match']).toBe('"5270c"');
  });
});
