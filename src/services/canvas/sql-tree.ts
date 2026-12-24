/**
 * @fileoverview Walks a statement as the engine's own parser read it.
 * @module services/canvas/sql-tree
 */

type SqlNode = Readonly<Record<string, unknown>>;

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
