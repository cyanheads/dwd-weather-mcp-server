/**
 * @fileoverview Works out how large a statement is once the engine has written it out: the columns for each star, the
 * expression for each alias, and the query for a name of its WITH. The engine plans a statement in one piece, so its
 * size is bounded before that. Where the parse leaves a size open, the larger one counts.
 * @module services/canvas/statement-size
 */

import { invalidSql, resultTooLarge } from './sql-errors.js';
import { columnsIn, nodesIn, type SqlNode } from './sql-tree.js';

/** The most tables that all parts of a statement may read together, each use counted. */
const MAX_TABLES = 40;

/** The most columns of one SELECT, with the fields in its records counted. */
const MAX_COLUMNS = 1000;

/** The most columns and values in all expressions together. SQL of the length allowed can't name more by itself. */
const MAX_TERMS = 5000;

/** How deep subqueries may be in each other, where the inner one can look at the outer. */
const MAX_DEPTH = 10;

/** SUMMARIZE works out about this many figures for each column. */
const TERMS_PER_SUMMARY = 15;

/** The most columns that DESCRIBE and SUMMARIZE give. */
const SHOWN_COLUMNS = 12;

/** Functions and types that make a record, or a list of records. */
const RECORDS: ReadonlySet<unknown> = new Set([
  'array_zip',
  'cast_to_type',
  'date_part',
  'datepart',
  'from_json',
  'from_json_strict',
  'histogram',
  'histogram_exact',
  'json_transform',
  'json_transform_strict',
  'list_histogram',
  'list_zip',
  'lttb',
  'map',
  'map_entries',
  'map_from_entries',
  'remap_struct',
  'replace_type',
  'row',
  'struct_concat',
  'struct',
  'struct_insert',
  'struct_pack',
  'struct_update',
  'struct_values',
  'tuple',
  'union',
  'union_value',
]);

/** Expressions that are true or false, whatever they compare. */
const CONDITIONS: ReadonlySet<unknown> = new Set(['BETWEEN', 'COMPARISON', 'CONJUNCTION']);

interface Cost {
  tables: number;
  /** Columns and values. */
  terms: number;
}

/** What an expression comes to. */
interface Value extends Cost {
  /** The columns that it makes. There is more than one with a star in it. */
  columns: number;
  /** The plain values in the type of each: one, or for a record all that are in it, two at least. */
  fields: number;
  isRecord: boolean;
}

/** The columns of a table, of a subquery or of a step of a WITH. */
interface Relation {
  /** The fields of each column, by its name. */
  byName: ReadonlyMap<string, number>;
  /** The fields of the largest column whose name isn't known. */
  unnamed: number;
  /** The fields of all columns together. */
  width: number;
}

/** What the names mean at one place of a statement. All of them are in lower case. */
interface Scope {
  readonly aliases: Map<string, Value>;
  /** Of the query so far. */
  readonly cost: Cost;
  readonly depth: number;
  readonly outer?: Scope;
  /** What the FROM has so far. */
  readonly relations: (Relation & { name: string })[];
  readonly staged: ReadonlyMap<string, readonly string[]>;
  /** The steps of the WITH. `isCopied` when the engine plans one again for each use. */
  readonly steps: Map<string, Cost & Relation & { isCopied: boolean }>;
}

const NOTHING: Value = { columns: 1, fields: 0, isRecord: false, tables: 0, terms: 0 };
const PLAIN: Value = { ...NOTHING, fields: 1, terms: 1 };

/**
 * Checks the size of a statement.
 *
 * @param query The query of the statement in the parse tree.
 * @param staged The columns of the staged tables that it names, by table in lower case.
 * @throws {McpError} `invalid_sql` for too many tables or levels, `result_too_large` for too many columns.
 */
export function checkSize(query: SqlNode, staged: Scope['staged']): void {
  sizeOfQuery(query, {
    aliases: new Map(),
    cost: { tables: 0, terms: 0 },
    depth: 0,
    relations: [],
    staged,
    steps: new Map(),
  });
}

/** @param outer The place where the query stands. */
function sizeOfQuery(query: SqlNode, outer: Scope): Cost & Relation {
  if (outer.depth > MAX_DEPTH) {
    throw invalidSql(
      `Subqueries may be ${MAX_DEPTH} deep, and these go deeper. Put the inner ones in a WITH before the SELECT.`,
    );
  }
  const scope: Scope = {
    ...outer,
    aliases: new Map(),
    cost: { tables: 0, terms: 0 },
    outer,
    relations: [],
    steps: new Map(outer.steps),
  };
  for (const { key, value } of nodesIn((query.cte_map as SqlNode).map)) {
    const { aliases, materialized, query_node } = value as SqlNode;
    const size = sizeOfQuery(query_node as SqlNode, scope);
    spend(scope, size);
    scope.steps.set(lower(key), {
      ...(isFilled(aliases) ? withoutNames(size) : size),
      isCopied: materialized === 'CTE_MATERIALIZE_NEVER',
    });
  }
  const isSelect = query.type === 'SELECT_NODE';
  const relation = isSelect ? sizeOfSelect(query, scope) : sizeOfParts(query, scope);

  const { tables, terms } = scope.cost;
  if (tables > MAX_TABLES) {
    throw invalidSql(
      `A query may read from ${MAX_TABLES} tables, and this one has more, each use counted. Read a table once, and tell its rows apart with GROUP BY, FILTER or a window.`,
    );
  }
  if (relation.width > MAX_COLUMNS) {
    throw resultTooLarge(
      `The result of a SELECT may have ${MAX_COLUMNS.toLocaleString('en-US')} columns, and one in this query has more, with the fields in its records counted. Name the columns you need.`,
    );
  }
  if (terms > MAX_TERMS) {
    throw resultTooLarge(
      `With each alias and each * written out, a query may have ${MAX_TERMS.toLocaleString('en-US')} columns and values, and this one has more. Name the columns you need, and put what you use often in a WITH.`,
    );
  }
  return { ...relation, tables, terms };
}

function sizeOfSelect(query: SqlNode, scope: Scope): Relation {
  const { cte_map, from_table, select_list, type, ...rest } = query;
  addRelations(from_table as SqlNode, scope);
  const byName = new Map<string, number>();
  let unnamed = 0;
  let width = 0;
  for (const item of nodesIn(select_list)) {
    const value = sizeOfValue(item, scope);
    const { isRecord } = value;
    const fields = isRecord ? value.fields : 1;
    spend(scope, value);
    if (item.class === 'STAR' && !item.columns) {
      width += value.columns + (isRecord ? fields : 0);
      for (const relation of relationsOf(item, scope)) {
        for (const [name, size] of relation.byName) raise(byName, name, Math.max(size, fields));
        const other = isFilled(item.rename_list) ? largestColumn(relation) : relation.unnamed;
        unnamed = Math.max(unnamed, other, isRecord ? fields : 0);
      }
      continue;
    }
    width += fields * value.columns;
    const path = Array.isArray(item.column_names) ? item.column_names : [];
    const name = lower(item.alias || path.at(-1));
    if (name) raise(byName, name, fields);
    // The fields of a record can come out as columns, under names of their own.
    if (!name || isRecord || value.columns > 1) unnamed = Math.max(unnamed, fields);
    if (item.alias) scope.aliases.set(name, { ...value, fields });
  }
  spend(scope, sizeOfValue(rest, scope));
  return { byName, unnamed, width };
}

/** The parts of a UNION and its like, or the two of a recursive WITH. */
function sizeOfParts(query: SqlNode, scope: Scope): Relation {
  const { children, cte_map, cte_name, left, right, type, ...rest } = query;
  const parts: Relation[] = [];
  for (const part of nodesIn(children ?? [left, right])) {
    const size = sizeOfQuery(part, scope);
    spend(scope, size);
    parts.push(size);
    if (cte_name) scope.steps.set(lower(cte_name), { ...withoutNames(size), isCopied: false });
  }
  spend(scope, sizeOfValue(rest, scope));
  // Records with other fields are put together into one that has them all.
  const isMerged = parts.some((part) => largestColumn(part) > 1);
  const width = isMerged ? widthOf(parts) : Math.max(...parts.map((part) => part.width));
  return { byName: new Map(), unnamed: isMerged ? width : 1, width };
}

/** Adds what a FROM reads to the scope, from left to right. */
function addRelations(table: SqlNode, scope: Scope): void {
  if (table.type === 'EMPTY') return;
  if (table.type === 'JOIN') {
    const { left, right, ...rest } = table;
    addRelations(left as SqlNode, scope);
    addRelations(right as SqlNode, scope);
    spend(scope, sizeOfValue(rest, scope));
    return;
  }
  const relation = sizeOfTable(table, scope);
  scope.relations.push({
    ...(isFilled(table.column_name_alias) ? withoutNames(relation) : relation),
    name: lower(table.alias || table.table_name),
  });
}

function sizeOfTable(table: SqlNode, scope: Scope): Relation {
  switch (table.type) {
    case 'BASE_TABLE': {
      const name = lower(table.table_name);
      const step = scope.steps.get(name);
      if (step) {
        spend(scope, step.isCopied ? asTable(step) : { tables: 1, terms: 0 });
        return step;
      }
      spend(scope, { tables: 1, terms: 0 });
      const names = scope.staged.get(name) ?? [];
      return {
        byName: new Map(names.map((it) => [lower(it), 1])),
        unnamed: 0,
        width: names.length,
      };
    }
    case 'EXPRESSION_LIST': {
      const { fields, isRecord, tables, terms } = sizeOfValue(table.values, scope);
      spend(scope, asTable({ tables, terms }));
      const rows = table.values as unknown[][];
      const width = isRecord ? fields : Math.max(...rows.map(({ length }) => length));
      return { byName: new Map(), unnamed: isRecord ? fields : 1, width };
    }
    case 'PIVOT':
      return sizeOfPivot(table, scope);
    case 'SHOW_REF': {
      const { tables, terms, width } = sizeOfQuery(table.query as SqlNode, scope);
      const isSummary = table.show_type === 'SUMMARY';
      spend(scope, asTable({ tables, terms: terms + (isSummary ? width * TERMS_PER_SUMMARY : 0) }));
      return { byName: new Map(), unnamed: 1, width: SHOWN_COLUMNS };
    }
    case 'SUBQUERY': {
      // It can look at what is to its left.
      const depth = scope.depth + (scope.relations.length > 0 ? 1 : 0);
      const { node } = table.subquery as { node: SqlNode };
      const size = sizeOfQuery(node, { ...scope, depth });
      spend(scope, asTable(size));
      return size;
    }
    default: {
      // A function. Beside its rows it can number them.
      const { fields, tables, terms } = sizeOfValue(table.function, scope);
      spend(scope, asTable({ tables, terms }));
      return { byName: new Map(), unnamed: Math.max(1, fields), width: fields + 1 };
    }
  }
}

/** A PIVOT has a column for each of its figures and each way to combine its entries, an UNPIVOT has fewer. */
function sizeOfPivot({ aggregates, pivots, source }: SqlNode, scope: Scope): Relation {
  const before = scope.relations.length;
  addRelations(source as SqlNode, scope);
  const figures = sizeOfValue(aggregates, scope);
  const entries = sizeOfValue(pivots, scope);
  const sources = scope.relations.splice(before);
  const ways = nodesIn(pivots).reduce(
    (sum, it) => sum * Math.max(1, nodesIn(it.entries).length),
    1,
  );
  spend(scope, { tables: figures.tables, terms: figures.terms * ways });
  spend(scope, entries);
  const fields = Math.max(1, figures.fields, entries.isRecord ? entries.fields : 1);
  return {
    byName: new Map(),
    unnamed: Math.max(fields, ...sources.map(largestColumn)),
    width: widthOf(sources) + fields * ways,
  };
}

/** Of an expression, or of any part of the tree with expressions in it. */
function sizeOfValue(part: unknown, scope: Scope): Value {
  if (typeof part !== 'object' || part === null) return NOTHING;
  if (Array.isArray(part)) return sumOf(part, scope);
  const node = part as SqlNode;
  if (typeof node.type === 'string' && node.type.endsWith('_NODE')) {
    const size = sizeOfQuery(node, { ...scope, depth: scope.depth + 1 });
    const isRecord = largestColumn(size) > 1;
    return { ...NOTHING, ...asTable(size), fields: isRecord ? size.width : 1, isRecord };
  }
  if (node.class === 'COLUMN_REF') return sizeOfReference(node.column_names as string[], scope);
  if (node.class === 'CONSTANT') {
    // The fields of a record can be given in a text of JSON.
    const { text } = node.literal as { text?: string };
    return { ...PLAIN, fields: text?.split(':').length ?? 1 };
  }

  const { arguments: args, ...others } = node;
  let sum = sumOf(Object.values(others), scope);
  const lambdas: SqlNode[] = [];
  for (const { expression } of nodesIn(args)) {
    if ((expression as SqlNode).class === 'LAMBDA') lambdas.push(expression as SqlNode);
    else sum = add(sum, sizeOfValue(expression, scope));
  }
  for (const { expr, lhs } of lambdas) {
    // Its parameters are taken out of the other arguments.
    const fields = sum.isRecord ? sum.fields : 1;
    const parameters = new Map(columnsIn(lhs).map((name) => [name, fields]));
    const relations = [...scope.relations, { byName: parameters, name: '', unnamed: 0, width: 0 }];
    sum = add(sum, sizeOfValue(expr, { ...scope, relations }));
  }
  if (node.class === undefined) return sum;
  if (node.class === 'STAR') {
    const relations = relationsOf(node, scope);
    // Outside COLUMNS(…) it stands for the columns as they are.
    const largest = node.columns ? Math.max(1, ...relations.map(largestColumn)) : 1;
    sum = add(sum, {
      ...PLAIN,
      columns: widthOf(relations),
      fields: largest,
      isRecord: largest > 1,
    });
  }
  if (node.type === 'OPERATOR_UNPACK') {
    // All columns become arguments of one call.
    return { ...sum, columns: 1, fields: sum.fields * sum.columns, terms: sum.terms * sum.columns };
  }
  const isRecord =
    !CONDITIONS.has(node.class) &&
    (sum.isRecord || RECORDS.has(lower(node.function_name ?? node.type_name)));
  return { ...sum, fields: isRecord ? Math.max(2, sum.fields) : 1, isRecord };
}

/** A column, a field of one, the whole row of a table, or an alias. */
function sizeOfReference(names: readonly string[], scope: Scope): Value {
  const [first = '', second] = names.map(lower);
  let fields = 1;
  for (let at: Scope | undefined = scope; at; at = at.outer) {
    const named = at.relations.filter(({ name }) => name === first);
    if (second !== undefined) {
      const size = Math.max(0, ...named.map((relation) => sizeOfColumn(relation, second)));
      if (size > 0) return { ...PLAIN, fields: size, isRecord: size > 1 };
    }
    fields = Math.max(fields, ...at.relations.map((relation) => sizeOfColumn(relation, first)));
    if (at.relations.some(({ byName }) => byName.has(first))) break;
    if (second === undefined) {
      fields = Math.max(fields, ...named.map(({ width }) => Math.max(2, width)));
      const alias = at.aliases.get(first);
      if (alias) {
        fields = Math.max(fields, alias.fields);
        return { ...alias, fields, isRecord: fields > 1 };
      }
    }
  }
  return { ...PLAIN, fields, isRecord: fields > 1 };
}

/** What a star stands for. A name before it is a table or a column with a record. */
function relationsOf({ relation_name }: SqlNode, scope: Scope): readonly Relation[] {
  if (!relation_name) return scope.relations;
  const name = lower(relation_name);
  for (let at: Scope | undefined = scope; at; at = at.outer) {
    const named = at.relations.filter((relation) => relation.name === name);
    if (named.length > 0) return named;
  }
  const { fields } = sizeOfReference([name], scope);
  return [{ byName: new Map(), unnamed: fields, width: fields }];
}

function sizeOfColumn({ byName, unnamed }: Relation, name: string): number {
  return byName.get(name) ?? unnamed;
}

function largestColumn({ byName, unnamed }: Relation): number {
  return Math.max(unnamed, ...byName.values());
}

function widthOf(relations: readonly Relation[]): number {
  return relations.reduce((sum, { width }) => sum + width, 0);
}

/** For columns that get new names. */
function withoutNames<R extends Relation>(relation: R): R {
  return { ...relation, byName: new Map(), unnamed: largestColumn(relation) };
}

function sumOf(parts: readonly unknown[], scope: Scope): Value {
  let sum = NOTHING;
  for (const part of parts) sum = add(sum, sizeOfValue(part, scope));
  return sum;
}

function add(one: Value, other: Value): Value {
  return {
    // Stars in one expression go through their columns together.
    columns: Math.max(one.columns, other.columns),
    fields: one.fields + other.fields,
    isRecord: one.isRecord || other.isRecord,
    tables: one.tables + other.tables,
    terms: one.terms + other.terms,
  };
}

/** Adds to what the query costs so far. An expression with a star is there once for each column. */
function spend({ cost }: Scope, { columns = 1, tables, terms }: Cost & Partial<Value>): void {
  cost.tables += tables * columns;
  cost.terms += terms * columns;
}

/** A subquery is one more thing to join, also when it reads no table. */
const asTable = ({ tables, terms }: Cost): Cost => ({ tables: Math.max(1, tables), terms });

function raise(sizes: Map<string, number>, name: string, size: number): void {
  sizes.set(name, Math.max(size, sizes.get(name) ?? 0));
}

const isFilled = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

const lower = (name: unknown): string => String(name ?? '').toLowerCase();
