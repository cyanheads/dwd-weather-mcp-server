/**
 * @fileoverview A server in a process of its own, spoken to over stdio as a client does. It runs under Bun, which reads
 * the TypeScript sources, in an empty folder, so that no `.env` of the repo is read and its log files stay out of it.
 * @module tests/helpers/stdio-server
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

interface Answer {
  error?: { code: number; message: string };
  id?: number;
  result?: any;
}

export interface StdioServer {
  /** The result of `initialize`: what the server says about itself. */
  readonly about: any;
  /** Sends any other request and gives its result. */
  ask(method: string, params?: Record<string, unknown>): Promise<any>;
  /** The result of `tools/call`. */
  call(name: string, input: Record<string, unknown>): Promise<any>;
  /** The names of `tools/list`, in its order. */
  listTools(): Promise<string[]>;
  /** Everything it has written so far that was no answer: its log, and messages to the client. */
  output(): string;
  /** Ends the process. */
  stop(): Promise<void>;
}

/** Starts a script of the repo, given by its path from the root, with a log of everything. */
export async function startStdioServer(
  script: string,
  env: Record<string, string> = {},
): Promise<StdioServer> {
  const folder = await mkdtemp(join(tmpdir(), 'dwd-stdio-server-'));
  const root = new URL('../../', import.meta.url);
  const child = spawn('bun', [fileURLToPath(new URL(script, root))], {
    cwd: folder,
    env: {
      HOME: folder,
      MCP_LOG_LEVEL: 'debug',
      MCP_TRANSPORT_TYPE: 'stdio',
      PATH: process.env.PATH,
      ...env,
    },
    stdio: 'pipe',
  });
  const written: string[] = [];
  const waiting = new Map<number, PromiseWithResolvers<any>>();
  let lastId = 0;

  child.stderr.setEncoding('utf8').on('data', (text: string) => written.push(text));
  createInterface({ input: child.stdout }).on('line', (line) => {
    const { error, id, result } = JSON.parse(line) as Answer;
    const request = id === undefined ? undefined : waiting.get(id);
    if (!request) {
      written.push(`${line}\n`);
      return;
    }
    waiting.delete(id as number);
    if (error) request.reject(new Error(error.message));
    else request.resolve(result);
  });
  const exited = once(child, 'exit').then(() => {
    const error = new Error(`The server has ended:\n${written.join('').slice(-2000)}`);
    for (const { reject } of waiting.values()) reject(error);
  });

  const write = (message: Record<string, unknown>) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  };
  const request = (method: string, params: Record<string, unknown>): Promise<any> => {
    const answer = Promise.withResolvers<any>();
    lastId += 1;
    waiting.set(lastId, answer);
    write({ id: lastId, method, params });
    return answer.promise;
  };

  const about = await request('initialize', {
    capabilities: {},
    clientInfo: { name: 'tests', version: '1.0.0' },
    protocolVersion: '2025-06-18',
  }).catch(async (error: unknown) => {
    // It has ended, so nobody will call `stop`.
    await rm(folder, { force: true, recursive: true });
    throw error;
  });
  write({ method: 'notifications/initialized' });
  await request('logging/setLevel', { level: 'debug' });

  return {
    about,
    ask: (method, params = {}) => request(method, params),
    call: (name, input) => request('tools/call', { arguments: input, name }),
    async listTools() {
      const { tools } = await request('tools/list', {});
      return tools.map(({ name }: { name: string }) => name);
    },
    output: () => written.join(''),
    async stop() {
      child.kill('SIGTERM');
      await exited;
      await rm(folder, { force: true, recursive: true });
    },
  };
}
