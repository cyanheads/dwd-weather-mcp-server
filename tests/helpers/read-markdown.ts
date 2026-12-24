/**
 * @fileoverview Reads Markdown back with a parser that shares no code with the server: the CommonMark and GFM parser
 * built into Bun, in a process of its own, because the tests themselves run under Node.
 * @module tests/helpers/read-markdown
 */

import { execFileSync } from 'node:child_process';

/** An item of a list, or a paragraph. `label` is the bold text it begins with, without the colon. */
export interface ReadItem {
  /** Labels and texts of a second line in an item of a list: `**unit:** °C; **day:** mean of the day`. */
  facts?: [label: string, text: string][];
  label?: string;
  text: string;
}

export type ReadBlock =
  | { kind: 'code' | 'quote'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { items: ReadItem[]; kind: 'list' }
  | ({ kind: 'paragraph' } & ReadItem)
  | { header: string[]; kind: 'table'; rows: string[][] };

const PROGRAM =
  'const texts = await Bun.stdin.json(); console.log(JSON.stringify(texts.map((text) => Bun.markdown.html(text))));';

const BLOCK =
  /<h([1-6])>(.*?)<\/h\1>\n?|<ul>\n?(.*?)<\/ul>\n?|<p>(.*?)<\/p>\n?|<table>\n?(.*?)<\/table>\n?|<pre><code>(.*?)\n<\/code><\/pre>\n?|<blockquote>\n<p>(.*?)<\/p>\n<\/blockquote>\n?/gsy;

const ENTITIES: Record<string, string> = { '&amp;': '&', '&gt;': '>', '&lt;': '<', '&quot;': '"' };

/** The text of an HTML fragment. A hard break is a line break; any other tag means that a value was read as syntax. */
function toText(html: string): string {
  const text = html.replaceAll('<br />\n', '\n');
  const tag = /<[^>]*>/.exec(text);
  if (tag) throw new Error(`A value was read as Markdown: ${tag[0]} in ${JSON.stringify(html)}`);
  return text.replace(/&(?:amp|gt|lt|quot);/g, (entity) => ENTITIES[entity] ?? entity);
}

function toItem(html: string): ReadItem {
  const [, label, rest] = /^<strong>(.*?):<\/strong>(?: (.*))?$/s.exec(html) ?? [];
  return label === undefined
    ? { text: toText(html) }
    : { label: toText(label), text: toText(rest ?? '') };
}

/** An item of a list, which can have a second line that is made of labels and their texts alone. */
function toListItem(html: string): ReadItem {
  const lineEnd = html.indexOf('\n<strong>');
  if (lineEnd < 0) return toItem(html);
  const facts = html
    .slice(lineEnd + 1)
    .split(/; (?=<strong>)/)
    .map((fact): [string, string] => {
      const { label, text } = toItem(fact);
      if (label === undefined) throw new Error(`Not a labelled text: ${JSON.stringify(fact)}`);
      return [label, text];
    });
  return { ...toItem(html.slice(0, lineEnd)), facts };
}

function matchAll(html: string, tag: string): string[] {
  return [...html.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, 'gs'))].map(
    ([, inner]) => inner ?? '',
  );
}

function toBlocks(html: string): ReadBlock[] {
  const blocks: ReadBlock[] = [];
  BLOCK.lastIndex = 0;
  while (BLOCK.lastIndex < html.length) {
    const start = BLOCK.lastIndex;
    const match = BLOCK.exec(html);
    if (!match) throw new Error(`Unexpected block in ${JSON.stringify(html.slice(start))}`);
    const [, level, heading, list, paragraph, table, code, quote] = match;
    if (heading !== undefined) {
      blocks.push({ kind: 'heading', level: Number(level), text: toText(heading) });
    } else if (list !== undefined) {
      blocks.push({ items: matchAll(list, 'li').map(toListItem), kind: 'list' });
    } else if (paragraph !== undefined) {
      // One that is bold as a whole is a caption of what follows: a label without a text.
      const [, caption] = /^<strong>([^<]*[^<:])<\/strong>$/.exec(paragraph) ?? [];
      const item = caption === undefined ? toItem(paragraph) : { label: toText(caption), text: '' };
      blocks.push({ kind: 'paragraph', ...item });
    } else if (code !== undefined) {
      blocks.push({ kind: 'code', text: toText(code) });
    } else if (quote !== undefined) {
      blocks.push({ kind: 'quote', text: toText(quote) });
    } else {
      const [header = [], ...rows] = matchAll(table ?? '', 'tr').map((row) =>
        [...matchAll(row, 'th'), ...matchAll(row, 'td')].map(toText),
      );
      blocks.push({ header, kind: 'table', rows });
    }
  }
  return blocks;
}

/** The blocks of each text. Parsing many texts in one call starts one process. */
export function readMarkdown(texts: readonly string[]): ReadBlock[][] {
  const output = execFileSync('bun', ['-e', PROGRAM], {
    encoding: 'utf8',
    input: JSON.stringify(texts),
    maxBuffer: 64 * 1024 * 1024,
  });
  return (JSON.parse(output) as string[]).map(toBlocks);
}
