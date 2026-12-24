/**
 * @fileoverview The functions that a caller's SQL may not use, or only with certain arguments, and what works in their
 * place.
 * @module services/canvas/sql-functions
 */

import { z } from '@cyanheads/mcp-ts-core';
import { invalidSql } from './sql-errors.js';
import { nodesOf } from './sql-tree.js';

interface Refusal {
  /** A whole sentence about what works in its place. */
  readonly instead?: string;
  /** The one place where it is refused. Unset, it is refused everywhere. */
  readonly only?: 'in FROM' | 'outside FROM';
  readonly why?: string;
}

const REFUSED: Refusal = {};

/**
 * Agents reach for these out of habit, to round a share or pad a month, so each says what does the same. With `concat`
 * and not `||`, which Markdown escapes would break.
 */
const FORMATTED: Refusal = {
  instead: "concat(round(x, 1), '%') makes the same text, and strftime(…) formats a date.",
};
const padded = (example: string): Refusal => ({
  instead: `${example} pads a short text.`,
});
/** These work in FROM only. */
const rowSource = (name: string): Refusal => ({
  only: 'outside FROM',
  instead: `It works in FROM: SELECT … FROM ${name}(…).`,
});
/** These work outside FROM only. */
const HISTOGRAM_TABLE: Refusal = {
  only: 'in FROM',
  instead: 'histogram(…) works in the SELECT list, where it counts each value.',
};
const LONG_TEXTS: Refusal = {
  instead: 'jaro_winkler_similarity(…) compares two texts as well.',
};
const FOLD: Refusal = {
  instead: "list_sum(x), list_max(x) or list_aggregate(x, 'avg') sum up a list.",
};

const SQL_IN_TEXT: Refusal = { why: 'because it takes SQL as a text' };
const IDLE: Refusal = { why: 'because it only waits' };
const ENGINE_RECORDS: Refusal = { why: "because it reads the engine's own records" };

const REFUSALS: ReadonlyMap<string, Refusal> = new Map([
  [
    'approx_top_k',
    {
      instead: 'Count with GROUP BY, and take the first with ORDER BY and LIMIT.',
    },
  ],
  ['array_reduce', FOLD],
  ['array_resize', REFUSED],
  ['array_select', REFUSED],
  ['bitstring', REFUSED],
  ['bitstring_agg', REFUSED],
  ['combine_aggr', REFUSED],
  ['equi_width_bins', REFUSED],
  ['format', FORMATTED],
  ['generate_series', rowSource('generate_series')],
  ['histogram', HISTOGRAM_TABLE],
  ['histogram_values', HISTOGRAM_TABLE],
  ['json_pretty', REFUSED],
  ['list_reduce', FOLD],
  ['list_resize', REFUSED],
  ['list_select', REFUSED],
  ['lpad', padded("right(concat('00', x), 2)")],
  ['printf', FORMATTED],
  ['range', rowSource('range')],
  ['reduce', FOLD],
  ['repeat', REFUSED],
  ['rpad', padded("left(concat(x, '  '), 2)")],
  ['variant_bytes_to_variant', REFUSED],

  ['damerau_levenshtein', LONG_TEXTS],
  ['editdist3', LONG_TEXTS],
  ['levenshtein', LONG_TEXTS],

  ['duckdb_format_sql', SQL_IN_TEXT],
  ['json_execute_serialized_sql', SQL_IN_TEXT],
  ['json_serialize_plan', SQL_IN_TEXT],
  ['json_serialize_sql', SQL_IN_TEXT],
  ['query', SQL_IN_TEXT],
  ['query_table', { why: 'because it takes the name of a table as a text' }],
  ['to_aggregate_state', { why: 'because it takes the name of a function as a text' }],

  ['pg_sleep', IDLE],
  ['sleep_ms', IDLE],
]);

/** A call, as the parser gives it. */
const callSchema = z.object({
  arguments: z.array(
    z.object({
      expression: z.object({
        class: z.string(),
        /** The body of a lambda. */
        expr: z.unknown().optional(),
        /** The function's name, where it is a call itself. */
        function_name: z.string().optional(),
        /** The parameters of a lambda. */
        lhs: z.unknown().optional(),
        literal: z.object({ kind: z.string(), text: z.string() }).optional(),
      }),
    }),
  ),
  function_name: z.string(),
  /** The function's name comes last. What is before it can be a schema or the first argument. */
  qualified_name: z.object({ path: z.array(z.string()) }),
});
type Call = z.infer<typeof callSchema>;
type Argument = Call['arguments'][number];

/** Functions that are fine with some arguments only. */
const ARGUMENT_CHECKS: ReadonlyMap<string, (call: Call) => void> = new Map([
  ['aggregate', checkNamedAggregate],
  ['array_aggr', checkNamedAggregate],
  ['array_aggregate', checkNamedAggregate],
  ['list_aggr', checkNamedAggregate],
  ['list_aggregate', checkNamedAggregate],

  ['apply', checkLambda],
  ['array_apply', checkLambda],
  ['array_transform', checkLambda],
  ['list_apply', checkLambda],
  ['list_transform', checkLambda],

  ['concat_ws', checkSeparator],
  ['regexp_replace', checkReplacement],
  ['replace', checkReplacement],
]);

/**
 * Checks a node of a parse tree that calls a function, as a window function too.
 *
 * @param name Its `function_name`, which the parser gives in lower case.
 * @throws {McpError} `invalid_sql`, naming the function and, where there is one, what does the same.
 */
export function checkCall(name: string, node: unknown, inFrom: boolean): void {
  checkName(name, inFrom);
  ARGUMENT_CHECKS.get(name)?.(callSchema.parse(node));
}

function checkName(name: string, inFrom: boolean): void {
  const refusal = REFUSALS.get(name) ?? (name.startsWith('duckdb_') ? ENGINE_RECORDS : undefined);
  if (!refusal || refusal.only === (inFrom ? 'outside FROM' : 'in FROM')) return;
  const { instead, why } = refusal;
  throw invalidSql(
    `${name}() is refused here${why === undefined ? '' : `, ${why}`}.${instead === undefined ? '' : ` ${instead}`}`,
  );
}

/**
 * These take the name of an aggregate as a text. The engine takes any constant expression for it, so what isn't a plain
 * text is refused.
 */
function checkNamedAggregate({ arguments: args, function_name: caller, qualified_name }: Call) {
  // With a dot, the name comes second or first.
  const isDotted = qualified_name.path.length > 1;
  for (const { expression } of args.slice(isDotted ? 0 : 1, 2)) {
    if (expression.literal?.kind === 'STRING') {
      checkName(expression.literal.text.toLowerCase(), false);
    } else if (!isDotted || !isNeverAName(expression)) {
      throw invalidSql(
        `${caller}() is refused here unless the name of its aggregate is a plain text, as in ${caller}(x, 'sum').`,
      );
    }
  }
}

/** A column isn't constant, and a list written out in the SQL is no text. */
function isNeverAName({ class: kind, function_name }: Argument['expression']): boolean {
  return kind === 'COLUMN_REF' || kind === 'CONSTANT' || function_name === 'list_value';
}

/** Both texts have to be in the SQL itself. */
function checkReplacement({ arguments: args, function_name: caller }: Call): void {
  if (args.slice(1).every(isText)) return;
  throw invalidSql(
    `${caller}() is refused here unless what it looks for and what it puts there are plain texts, as in ${caller}(x, '.', ',').`,
  );
}

/** The separator has to be in the SQL itself. */
function checkSeparator({ arguments: [separator], qualified_name }: Call): void {
  if (qualified_name.path.length === 1 && separator && isText(separator)) return;
  throw invalidSql(
    "concat_ws() is refused here unless its separator is a plain text, as in concat_ws(', ', x, y).",
  );
}

/** A lambda may read the list it goes through, and nothing else. */
function checkLambda({ arguments: args, function_name: caller }: Call): void {
  for (const { expression } of args) {
    if (expression.class !== 'LAMBDA') continue;
    const own = new Set(columnsIn(expression.lhs));
    for (const { node } of nodesOf(expression.expr)) {
      if (node.type === 'LAMBDA') for (const name of columnsIn(node.lhs)) own.add(name);
    }
    const outer = columnsIn(expression.expr).find((name) => !own.has(name));
    if (outer !== undefined) {
      throw invalidSql(
        `The lambda in ${caller}() may use its own parameters only, and this one uses ${outer}. Take the list apart with unnest(…) to use other columns.`,
      );
    }
  }
}

/** The first name of every column reference, in lower case. */
function columnsIn(tree: unknown): string[] {
  return nodesOf(tree)
    .flatMap(({ node }) =>
      node.type === 'COLUMN_REF' && Array.isArray(node.column_names) ? [node.column_names[0]] : [],
    )
    .map((name) => String(name).toLowerCase())
    .toArray();
}

function isText({ expression }: Argument): boolean {
  return expression.literal?.kind === 'STRING';
}
