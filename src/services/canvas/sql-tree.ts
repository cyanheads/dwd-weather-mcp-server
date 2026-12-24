/**
 * @fileoverview Walks a statement as the engine's own parser read it.
 * @module services/canvas/sql-tree
 */

/** An object of the parse tree. */
export type SqlNode = Readonly<Record<string, unknown>>;

/** Every object in a parse tree, and whether it is the function that a FROM reads. */
export function* nodesOf(tree: unknown): Generator<{ inFrom: boolean; node: SqlNode }> {
  const waiting = [{ inFrom: false, value: tree }];
  for (let next = waiting.pop(); next; next = waiting.pop()) {
    const { inFrom, value } = next;
    if (typeof value !== 'object' || value === null) continue;
    const node = value as SqlNode;
    yield { inFrom, node };
    for (const [key, child] of Object.entries(node)) {
      waiting.push({ inFrom: node.type === 'TABLE_FUNCTION' && key === 'function', value: child });
    }
  }
}

/** The objects in a list of the tree. Anything else has none. */
export function nodesIn(list: unknown): SqlNode[] {
  return Array.isArray(list) ? list.filter((item) => typeof item === 'object' && item) : [];
}

/** The first name of every column reference, in lower case. */
export function columnsIn(tree: unknown): string[] {
  return nodesOf(tree)
    .flatMap(({ node }) =>
      node.type === 'COLUMN_REF' && Array.isArray(node.column_names) ? [node.column_names[0]] : [],
    )
    .map((name) => String(name).toLowerCase())
    .toArray();
}
