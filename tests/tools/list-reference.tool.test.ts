/**
 * @fileoverview `dwd_list_reference` through its whole contract. The text of each topic is read back with an independent
 * Markdown parser and has to hold every field of the structured content. What the lists say is tested in
 * `tests/services/reference/`.
 * @module tests/tools/list-reference.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import { listReference } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { type DwdRequest, fetchDwd } from '@/services/dwd/dwd-client.js';
import { recordFailure, recordNextUpdate, recordRead } from '@/services/dwd/source-status.js';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, useFakeDwd } from '../helpers/fake-dwd.js';
import { publishedInput } from '../helpers/published-schema.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { startCall } from '../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** With the number of entries each one has. */
const TOPICS = {
  attribution: 4,
  data_status: 27,
  elements: 31,
  identifiers: 3,
  quality: 17,
  regions: 71,
  warning_events: 59,
  warning_levels: 4,
  weather_codes: 60,
} as const;
type TopicName = keyof typeof TOPICS;

interface Entry {
  code: string;
  description: string;
  details?: Record<string, string>;
  name: string;
  name_de?: string;
}

interface Result {
  data_status_as_of?: string;
  entries: Entry[];
  notice?: string;
  summary: string;
  title: string;
  topic: string;
}

async function run(input: unknown) {
  const { content, isError, structuredContent } = await runToolContract(
    listReference,
    input as { topic: TopicName },
  );
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: structuredContent as unknown, isError, text, trailer };
}

async function look(input: unknown) {
  const { data, isError, text, trailer } = await run(input);
  expect(isError, text).toBeFalsy();
  return { data: data as Result, text, trailer };
}

async function errorOf(input: unknown) {
  const { data, isError, text } = await run(input);
  expect(isError, text).toBe(true);
  return (data as { error: { code: number; message: string } }).error;
}

/** What a reader of the text alone knows of a result. */
function readBack(blocks: readonly ReadBlock[], notice: readonly ReadBlock[]): unknown {
  const [heading, topic, summary, ...rest] = blocks;
  const last = rest.pop();
  const [asOf, ...unexpected] = rest;
  expect(unexpected).toEqual([]);
  return {
    asOf,
    entries: last?.kind === 'list' ? last.items : last,
    heading,
    notice,
    summary,
    topic,
  };
}

/** The same, as it has to follow from the structured content. */
function expectedText({ data_status_as_of, entries, notice, summary, title, topic }: Result) {
  return {
    asOf: data_status_as_of && { kind: 'paragraph', label: 'As of', text: data_status_as_of },
    entries:
      entries.length === 0
        ? { kind: 'paragraph', text: 'No entries.' }
        : entries.map(({ code, description, details, name, name_de }) => ({
            label: code,
            text: `${name}${name_de === undefined ? '' : ` (German: ${name_de})`}. ${description}`,
            ...(details && { facts: Object.entries(details) }),
          })),
    heading: { kind: 'heading', level: 2, text: title },
    notice: notice === undefined ? [] : [{ kind: 'quote', text: notice }],
    summary: { kind: 'paragraph', text: summary },
    topic: { kind: 'paragraph', label: 'Topic', text: topic },
  };
}

describe('the published tool', () => {
  it('takes a topic and an optional filter, and declares the wordless filter error', () => {
    const { properties, required } = publishedInput(listReference.input);
    expect(Object.keys(properties)).toEqual(['topic', 'filter']);
    expect(required).toEqual(['topic']);
    const topics = (properties.topic?.enum ?? []) as string[];
    expect([...topics].sort()).toEqual(Object.keys(TOPICS));
    expect(properties.filter).toMatchObject({ maxLength: 200, type: 'string' });
    expect(listReference.errors).toMatchObject([{ reason: 'filter_without_words' }]);
    expect(listReference.annotations).toEqual({
      idempotentHint: true,
      openWorldHint: false,
      readOnlyHint: true,
    });
  });
});

describe('a topic', () => {
  it('has the same in its text as in its structured content, and sends no request', async () => {
    // One source of each state.
    recordRead('radar');
    recordNextUpdate('radar', new Date('2026-12-24T09:05:00Z'));
    recordFailure('pollen', 'upstream_changed');
    recordRead('waters');
    await pass(60_000);
    recordFailure('waters', 'upstream_timeout');

    const names = Object.keys(TOPICS) as TopicName[];
    const inputs = [
      ...names.map((topic) => ({ topic })),
      { filter: 'Höchsttemperatur', topic: 'elements' },
      { filter: 'tornado', topic: 'warning_events' },
      { filter: 'tornado', topic: 'data_status' },
    ];
    const results = await Promise.all(inputs.map(look));
    const read = readMarkdown(results.flatMap(({ text, trailer }) => [text, trailer]));
    for (const [index, { data }] of results.entries()) {
      const blocks = read[2 * index] ?? [];
      expect(readBack(blocks, read[2 * index + 1] ?? []), data.topic).toEqual(expectedText(data));
    }
    expect(names.map((_, index) => [names[index], results[index]?.data.entries.length])).toEqual(
      Object.entries(TOPICS),
    );
    expect(dwd.sent).toEqual([]);
  });

  it.each(['Data-Status', 'data status', 'DATA_STATUS', ' data_status ', 'data\u2013status'])(
    'may be written as %j',
    async (topic) => {
      expect((await look({ topic })).data.topic).toBe('data_status');
    },
  );

  it('says as of when only where there are ages', async () => {
    await pass(90_000);
    expect((await look({ topic: 'data_status' })).data.data_status_as_of).toBe(
      '2026-12-24T09:01:30Z',
    );
    for (const topic of Object.keys(TOPICS).filter((name) => name !== 'data_status')) {
      expect((await look({ topic })).data).not.toHaveProperty('data_status_as_of');
    }
  });

  it.each([{}, { topic: '' }, { topic: ' ' }, { topic: null }])(
    'is required: %j',
    async (input) => {
      const { code, message } = await errorOf(input);
      expect(code).toBe(JsonRpcErrorCode.InvalidParams);
      expect(message).toContain('topic');
    },
  );

  it('that does not exist is refused with the list of those that do', async () => {
    const { code, message } = await errorOf({ topic: 'postcodes' });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    for (const topic of Object.keys(TOPICS)) expect(message).toContain(topic);
  });
});

describe('a filter', () => {
  it.each(['---', '...', '???', '-', '\u0301'])('rejects a wordless filter %j', async (filter) => {
    const result = await run({ filter, topic: 'regions' });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({
      error: {
        code: JsonRpcErrorCode.ValidationError,
        data: {
          reason: 'filter_without_words',
          recovery: { hint: expect.stringContaining('Bayern') },
        },
      },
    });
    expect(result.text).toContain('filter_without_words');
  });
  it('keeps what matches, in the order of the list, without a notice', async () => {
    const { data, trailer } = await look({ filter: 'level 4 hail', topic: 'warning_events' });
    expect(data.entries.map(({ code }) => code)).toEqual(['49', '95', '96']);
    expect(data).not.toHaveProperty('notice');
    expect(trailer).toBe('');
  });

  it.each(['', '  ', '\n'])('that is blank is not set: %j', async (filter) => {
    expect((await look({ filter, topic: 'regions' })).data.entries).toHaveLength(TOPICS.regions);
  });

  it.each(['tornado', 'notarealword', '999999'])(
    'that keeps nothing says so on both surfaces, with title and summary: %j',
    async (filter) => {
      const { data, text, trailer } = await look({ filter, topic: 'warning_events' });
      const notice = 'Nothing under warning_events matches; call without filter for the full list.';
      expect(data).toMatchObject({ entries: [], notice, title: 'Warning events' });
      expect(trailer.trim()).toBe(`> ${notice}`);
      expect(text).toContain('No entries.');
      expect(data.summary).toMatch(/\S/);
    },
  );

  it('has 200 characters at most, without the spaces around it that a paste brings along', async () => {
    const longest = `level 4${' hail'.repeat(38)} 49`;
    expect(longest).toHaveLength(200);
    for (const filter of [longest, `${' '.repeat(50)}${longest}\n`]) {
      const { data } = await look({ filter, topic: 'warning_events' });
      expect(data.entries.map(({ code }) => code)).toEqual(['49']);
    }
    const { code, message } = await errorOf({ filter: `${longest}9`, topic: 'warning_events' });
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(message).toContain('filter: ');
  });
});

describe('data_status after real calls', () => {
  it('distinguishes the packaged lists from later map reads', async () => {
    recordRead('places');
    const { data, text } = await look({ topic: 'data_status' });
    const places = data.entries.find(({ code }) => code === 'places');
    expect(places?.details).toMatchObject({
      last_read: '2026-12-24T09:00:00Z',
      lists_extracted_on: '2026-12-23',
    });
    expect(places?.description).toContain('Packaged place lists extracted on 2026-12-23');
    expect(text).toContain('Packaged place lists extracted on 2026-12-23');
    expect(data.entries.filter((entry) => entry.details?.lists_extracted_on)).toHaveLength(1);
  });
  const PATH = '/weather/weather_reports/poi/10803-BEOB.csv';
  const request = (parse: DwdRequest<unknown>['parse']): DwdRequest<unknown> => ({
    limit: 'text_file',
    parse,
    path: PATH,
    source: 'reports',
  });

  async function read(answer: Answer, parse: DwdRequest<unknown>['parse'] = (body) => body.utf8()) {
    dwd.answer(`opendata.dwd.de${PATH}`, answer);
    const call = track(fetchDwd(request(parse), startCall().deadline));
    await pass(60_000);
    expect(call.status).not.toBe('pending');
    return call;
  }

  async function reports() {
    const sent = dwd.sent.length;
    const { data } = await look({ filter: 'current weather reports', topic: 'data_status' });
    expect(data.entries.map(({ code }) => code)).toContain('reports');
    // Looking does not read anything.
    expect(dwd.sent).toHaveLength(sent);
    return data.entries.find(({ code }) => code === 'reports');
  }

  it('tells a source that was not read, read, unreadable, down and read again', async () => {
    const host = 'opendata.dwd.de';
    expect((await reports())?.details).toEqual({ host, state: 'not read yet' });

    expect((await read(new Response('text'))).status).toBe('resolved');
    expect(await reports()).toMatchObject({
      description: 'Last read 1 minute ago.',
      details: { host, last_read: '2026-12-24T09:00:00Z', state: 'working' },
    });

    // An answer came, and could not be read.
    const unreadable = await read(new Response('text'), () => JSON.parse('{'));
    expect(unreadable.status).toBe('rejected');
    expect(await reports()).toMatchObject({
      description:
        'The last attempt failed 1 minute ago: its answer did not have the expected layout. Last read 2 minutes ago. The next call that needs it tries again.',
      details: {
        failure_reason: 'upstream_changed',
        host,
        last_failure: '2026-12-24T09:01:00Z',
        last_read: '2026-12-24T09:00:00Z',
        state: 'failing',
      },
    });

    const down = await read(htmlPage(500, '500 Internal Server Error'));
    expect(down.status).toBe('rejected');
    expect((await reports())?.details).toEqual({
      failure_reason: 'upstream_unavailable',
      host,
      last_failure: '2026-12-24T09:02:00Z',
      last_read: '2026-12-24T09:00:00Z',
      state: 'failing',
    });

    expect((await read(new Response('text'))).status).toBe('resolved');
    expect(await reports()).toMatchObject({
      description:
        'Last read 1 minute ago. It failed before that, 2 minutes ago: it did not answer usably.',
      details: { last_read: '2026-12-24T09:03:00Z', state: 'working' },
    });
  });
});
