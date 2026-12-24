/**
 * @fileoverview The notice of a result: which sentences it has, and that the text shows it as one quoted line.
 * @module tests/tools/render/notice.test
 */

import { describe, expect, it, vi } from 'vitest';
import { addNotice, listInWords, noticeTrailer } from '@/mcp-server/tools/render/notice.js';
import { readMarkdown } from '../../helpers/read-markdown.js';

describe('the notice in the text', () => {
  it('is one quoted line, whatever a name in it holds', () => {
    const notice = 'The nearest station is Muskau\n\n## Bad\r\n> *x*.';
    const text = noticeTrailer.notice.render(notice);
    expect(text).not.toMatch(/[\r\n]/);
    expect(text.startsWith('> ')).toBe(true);
    expect(readMarkdown([text.slice(2)])).toEqual([[{ kind: 'paragraph', text: notice }]]);
  });
});

describe('addNotice', () => {
  const noticeOf = (...sentences: (string | undefined)[]) => {
    const notice = vi.fn<(text: string) => void>();
    addNotice({ enrich: { notice } }, sentences);
    return notice.mock.calls;
  };

  it('joins the sentences that apply', () => {
    expect(noticeOf('One.', undefined, 'Two.')).toEqual([['One. Two.']]);
  });

  it('sets none when no sentence applies', () => {
    expect(noticeOf(undefined)).toEqual([]);
    expect(noticeOf()).toEqual([]);
  });
});

describe('listInWords', () => {
  it.each([
    [[], ''],
    [['a'], 'a'],
    [['a', 'b'], 'a and b'],
    [['a', 'b', 'c'], 'a, b and c'],
  ])('writes %j as "%s"', (parts, text) => {
    expect(listInWords(parts)).toBe(text);
  });
});
