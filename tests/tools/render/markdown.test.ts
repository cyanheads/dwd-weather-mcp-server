/**
 * @fileoverview The pieces every `format()` is built from, read back with an independent Markdown parser: what comes out
 * is what went in.
 * @module tests/tools/render/markdown.test
 */

import { constantFrom, sample, string } from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  fact,
  factList,
  inline,
  joinBlocks,
  renderTable,
  type Scalar,
  tableCell,
} from '@/mcp-server/tools/render/markdown.js';
import { readMarkdown } from '../../helpers/read-markdown.js';

/** Text that means something in Markdown, on one line. */
const ONE_LINE = [
  '',
  'a|b',
  'a\\|b',
  '\\',
  'ends in a backslash \\',
  'C:\\Users\\x',
  '*bold*',
  '**bold**',
  '_x_ and snake_case',
  '`code`',
  '``',
  'a ` b',
  '~~gone~~',
  '<b>x</b>',
  '<!-- x -->',
  '<https://www.dwd.de>',
  'a < b > c',
  '# heading',
  '#',
  'closing #',
  '- item',
  '+ item',
  '1. item',
  '2) item',
  '> quote',
  '---',
  '***',
  '===',
  '| --- |',
  '[link](https://www.dwd.de)',
  '![image](x.png)',
  '[ref]: https://www.dwd.de',
  '&amp;',
  '&#10;',
  '&copy; AT&T',
  ' leading and trailing ',
  '\ttab\t',
  '\u00a0no-break\u00a0',
  'Frankfurt (Oder); Köln–Porz „Mitte“',
  'Tönisvorst 41.2 °C',
  '**Label:** value',
];

/** Text over several lines, with what each line could be read as. */
const MULTI_LINE = [
  'one\ntwo',
  'one\n\ntwo',
  '\nstarts with a break',
  'ends with a break\n',
  'one\n# heading',
  'one\n- item',
  'one\n    code',
  'one\n---',
  'one\n===',
  'one\n> quote',
  'one\n```\ncode',
  'a|b\n--|--',
  'one  \ntwo',
  'one\\\ntwo',
];

/** 400 short texts made mostly of characters that mean something in Markdown. The seed keeps them the same. */
const RANDOM = sample(
  string({ maxLength: 12, unit: constantFrom(...'\\\\`*_[]()#+-.!|<>&~=:; \n\tab1é') }),
  { numRuns: 400, seed: 20261223 },
);

const inList = (value: Scalar) =>
  factList([fact('Before', 'x'), fact('Label', value), fact('After', 'y')]);

const inTable = (value: Scalar) =>
  renderTable(
    [{ value }, { value: 'last' }],
    [
      { heading: 'Before', show: () => 'x' },
      { heading: 'Value', show: (row) => row.value },
      { heading: 'After', show: () => 'y' },
    ],
  );

const listWith = (text: string) => [
  {
    items: [
      { label: 'Before', text: 'x' },
      { label: 'Label', text },
      { label: 'After', text: 'y' },
    ],
    kind: 'list',
  },
];

const tableWith = (text: string) => [
  {
    header: ['Before', 'Value', 'After'],
    kind: 'table',
    rows: [
      ['x', text, 'y'],
      ['x', 'last', 'y'],
    ],
  },
];

describe('a text in a list of facts', () => {
  const texts = [...ONE_LINE, ...MULTI_LINE, ...RANDOM];

  it('reads back as it was', () => {
    expect(readMarkdown(texts.map(inList))).toEqual(texts.map(listWith));
  });

  it('reads a carriage return back as a line break', () => {
    expect(readMarkdown([inList('one\r\ntwo\rthree')])).toEqual([listWith('one\ntwo\nthree')]);
  });
});

describe('a text in a table', () => {
  const texts = [...ONE_LINE, ...MULTI_LINE, 'one\r\ntwo\rthree', ...RANDOM];

  it('reads back as it was, line breaks included, and the row stays one row', () => {
    expect(readMarkdown(texts.map(inTable))).toEqual(texts.map(tableWith));
  });

  it('can be the heading of a column', () => {
    const table = (heading: string) => renderTable([1], [{ heading, show: () => 'x' }]);
    expect(readMarkdown(ONE_LINE.map(table))).toEqual(
      ONE_LINE.map((heading) => [{ header: [heading], kind: 'table', rows: [['x']] }]),
    );
  });
});

describe('a text in a heading', () => {
  it('reads back as it was', () => {
    expect(readMarkdown(ONE_LINE.map((text) => `### ${inline(text)}`))).toEqual(
      ONE_LINE.map((text) => [{ kind: 'heading', level: 3, text }]),
    );
  });
});

describe('numbers, truth values and values that are absent', () => {
  it.each<[Scalar | null | undefined, string]>([
    [0, '0'],
    [-12.3, '-12.3'],
    [0.1, '0.1'],
    [1e21, '1e+21'],
    [true, 'true'],
    [false, 'false'],
    [null, 'not available'],
    [undefined, 'not available'],
  ])('%j reads back as %j', (value, text) => {
    expect(readMarkdown([inline(value)])).toEqual([[{ kind: 'paragraph', text }]]);
    const table = renderTable([0], [{ heading: 'A', show: () => value }]);
    expect(readMarkdown([table])).toEqual([[{ header: ['A'], kind: 'table', rows: [[text]] }]]);
    expect(tableCell(value)).toBe(inline(value));
  });
});

describe('fact', () => {
  it.each<[Scalar | null | undefined, string | undefined, string]>([
    [236, 'm', '236 m'],
    [0, 'mm', '0 mm'],
    [-4, 'm', '-4 m'],
    ['Freiburg', undefined, 'Freiburg'],
    // No unit after a value that is not there, and never a 0 in its place.
    [undefined, 'm', 'not available'],
    [null, 'km', 'not available'],
    [undefined, undefined, 'not available'],
  ])('shows %j with the unit %j as %j', (value, unit, text) => {
    expect(readMarkdown([fact('Elevation', value, unit)])).toEqual([
      [{ kind: 'paragraph', label: 'Elevation', text }],
    ]);
  });
});

describe('factList and joinBlocks', () => {
  it('leave out what is undefined', () => {
    expect(factList([undefined, 'a', undefined, 'b'])).toBe('- a\n- b');
    expect(joinBlocks([undefined, 'a', undefined, 'b'])).toBe('a\n\nb');
  });

  it('keep a heading, a list, a table and a text apart', () => {
    const text = joinBlocks([
      '### Heading',
      factList([fact('Label', 'value')]),
      renderTable([1], [{ heading: 'A', show: (row) => row }]),
      'Closing words.',
    ]);
    expect(readMarkdown([text])).toEqual([
      [
        { kind: 'heading', level: 3, text: 'Heading' },
        { items: [{ label: 'Label', text: 'value' }], kind: 'list' },
        { header: ['A'], kind: 'table', rows: [['1']] },
        { kind: 'paragraph', text: 'Closing words.' },
      ],
    ]);
  });
});

describe('renderTable', () => {
  it('keeps the order of rows and columns, and shows a hole in a row', () => {
    const rows = [{ a: 1, b: 'x' }, { a: 2 }, { a: 3, b: 'z' }];
    const text = renderTable<{ a: number; b?: string }>(rows, [
      { heading: 'B', show: ({ b }) => b },
      { heading: 'A', show: ({ a }) => a },
    ]);
    expect(readMarkdown([text])).toEqual([
      [
        {
          header: ['B', 'A'],
          kind: 'table',
          rows: [
            ['x', '1'],
            ['not available', '2'],
            ['z', '3'],
          ],
        },
      ],
    ]);
  });
});
