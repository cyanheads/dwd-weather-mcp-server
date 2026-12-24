/**
 * @fileoverview The record of every staged table: who may read it, what is in it, and when it goes. All callers without
 * a sign-in share one canvas, so a table is found by its whole name only, and nothing here lists names.
 * @module services/canvas/staged-tables
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import type { CanvasInstance, ColumnType, DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import { internalError } from '@cyanheads/mcp-ts-core/errors';
import { tableNotFound } from './sql-errors.js';
import { createTableName, isTableName } from './table-name.js';

/** The most that all callers together may have staged. */
const MAX_TABLES = 50;
const MAX_TOTAL_ROWS = 5_000_000;

/** How long a table stays after its last use, and how long at most. */
const IDLE_LIFE_MS = 60 * 60_000;
const MAX_LIFE_MS = 6 * 60 * 60_000;

/** After so long without a use, a table can make room for a new one. */
const SAFE_LIFE_MS = 10 * 60_000;

/** So many rows are written before other calls get a turn, and before a cancellation is seen. */
const ROWS_PER_TURN = 5000;

export type StagingTool =
  'dwd_compare_stations' | 'dwd_get_observations' | 'dwd_get_regional_climate';

/** A DATE or TIMESTAMP value is an ISO 8601 text, a `Date`, or milliseconds since 1970. A TIMESTAMP is in UTC. */
export type StagedValue = Date | boolean | number | string | null;

export interface StagedColumn {
  description: string;
  /** Letters, digits and underscores. */
  name: string;
  type: Extract<ColumnType, 'BOOLEAN' | 'DATE' | 'DOUBLE' | 'INTEGER' | 'TIMESTAMP' | 'VARCHAR'>;
  /** Left out for a column that has none. */
  unit?: string;
}

/** What a tool knows about the rows it wants to stage. */
export interface StageRequest {
  columns: readonly StagedColumn[];
  /** How many rows `rows` gives. */
  rowCount: number;
  /** Keyed by column name. A missing key is NULL. */
  rows: Iterable<Readonly<Record<string, StagedValue | undefined>>>;
  /** What the rows are, in a few words, such as `Daily values at Berlin-Tempelhof, 1948 to 2026`. */
  title: string;
  tool: StagingTool;
}

/** A staged table, as its owner may see it. */
export interface StagedTable {
  readonly columns: readonly StagedColumn[];
  /** ISO 8601. A query over the table moves it, up to six hours after staging. When space runs out it can go before. */
  readonly expiresAt: string;
  readonly name: string;
  readonly rowCount: number;
  /** The tool and its title for the rows. */
  readonly source: string;
}

interface Entry extends Omit<StagedTable, 'expiresAt'> {
  /** The canvas that holds the table, for dropping it in a call that has another one. */
  canvas: CanvasInstance;
  readonly createdAtMs: number;
  /** While rows are still being written, the table counts towards the bounds and can't be found. */
  isComplete: boolean;
  lastUsedAtMs: number;
  readonly tenantId: string | undefined;
}

export class StagedTables {
  readonly #canvas: DataCanvas;
  readonly #entries = new Map<string, Entry>();

  constructor(canvas: DataCanvas) {
    this.#canvas = canvas;
  }

  /**
   * Writes the rows to a new table, all of them or none.
   *
   * @returns `undefined` when all tables together would be more than there is room for.
   */
  async stage(
    ctx: Context,
    { columns, rowCount, rows, title, tool }: StageRequest,
  ): Promise<StagedTable | undefined> {
    const canvas = await this.#canvas.acquireShared(ctx, { onReplace: () => this.#forget(ctx) });
    await this.#dropExpired();
    // Nothing may wait between this check and the entry, so that two calls can't both take the last room.
    const unused = this.#findRoomFor(rowCount);
    if (!unused) return;
    const removals = unused.map((entry) => this.#remove(entry));
    const now = Date.now();
    const entry: Entry = {
      canvas,
      columns,
      createdAtMs: now,
      isComplete: false,
      lastUsedAtMs: now,
      name: createTableName(),
      rowCount,
      source: `${tool}: ${title}`,
      tenantId: ctx.tenantId,
    };
    this.#entries.set(entry.name, entry);
    try {
      await Promise.all(removals);
      await canvas.registerTable(entry.name, inTurns(rows, rowCount), {
        schema: columns.map(({ name, type }) => ({ name, nullable: true, type })),
        signal: ctx.signal,
        // The canvas has a timer of its own. It frees a table that no call comes back for.
        ttlMs: MAX_LIFE_MS,
      });
    } catch (error) {
      this.#entries.delete(entry.name);
      throw error;
    }
    entry.isComplete = true;
    entry.lastUsedAtMs = Date.now();
    return toStagedTable(entry);
  }

  /** @throws {McpError} `table_not_found` */
  async describe(ctx: Context, name: string): Promise<StagedTable> {
    await this.open(ctx);
    return toStagedTable(this.#find(ctx, name));
  }

  /**
   * Removes a table.
   *
   * @returns The table as it was.
   * @throws {McpError} `table_not_found`
   */
  async drop(ctx: Context, name: string): Promise<StagedTable> {
    await this.open(ctx);
    const entry = this.#find(ctx, name);
    await this.#remove(entry);
    return toStagedTable(entry);
  }

  /**
   * The caller's canvas, without the tables that have expired.
   *
   * @returns `undefined` when nothing is staged there.
   */
  async open(ctx: Context): Promise<CanvasInstance | undefined> {
    const canvas = await this.#canvas.acquireShared(ctx, {
      create: false,
      onReplace: () => this.#forget(ctx),
    });
    if (canvas) {
      // This one knows the canvas's latest expiry.
      for (const entry of this.#entries.values()) {
        if (entry.tenantId === ctx.tenantId) entry.canvas = canvas;
      }
    }
    await this.#dropExpired();
    return canvas;
  }

  /**
   * Counts a query as a use of the tables it names. Names of another form are left to the engine, since a query can
   * give names of its own in its WITH.
   *
   * @param names In lower case.
   * @returns The columns of each staged table among them.
   * @throws {McpError} `table_not_found` when a staged table's name among them is unknown or expired.
   */
  use(ctx: Context, names: Iterable<string>): Map<string, string[]> {
    const entries = [...names].filter(isTableName).map((name) => this.#find(ctx, name));
    const now = Date.now();
    for (const entry of entries) entry.lastUsedAtMs = now;
    return new Map(entries.map(({ columns, name }) => [name, columns.map((it) => it.name)]));
  }

  #find(ctx: Context, name: string): Entry {
    const entry = this.#entries.get(name);
    if (!entry?.isComplete || entry.tenantId !== ctx.tenantId) throw tableNotFound();
    return entry;
  }

  /** The canvas of this tenant is gone, and its tables with it. */
  #forget({ tenantId }: Context): void {
    for (const entry of this.#entries.values()) {
      if (entry.tenantId === tenantId) this.#entries.delete(entry.name);
    }
  }

  /**
   * The tables that have to go for a new one, those that were not used for longest.
   *
   * @returns `undefined` when there would not be enough room without tables that are in use.
   */
  #findRoomFor(rowCount: number): Entry[] | undefined {
    let tables = this.#entries.size;
    let rows = this.#entries.values().reduce((sum, entry) => sum + entry.rowCount, 0);
    const hasRoom = () => tables < MAX_TABLES && rows + rowCount <= MAX_TOTAL_ROWS;
    const usedBefore = Date.now() - SAFE_LIFE_MS;
    const unused = [...this.#entries.values()]
      .filter((entry) => entry.isComplete && entry.lastUsedAtMs <= usedBefore)
      .sort((a, b) => a.lastUsedAtMs - b.lastUsedAtMs);
    const chosen: Entry[] = [];
    for (const entry of unused) {
      if (hasRoom()) break;
      chosen.push(entry);
      tables -= 1;
      rows -= entry.rowCount;
    }
    return hasRoom() ? chosen : undefined;
  }

  async #dropExpired(): Promise<void> {
    const now = Date.now();
    const expired = this.#entries
      .values()
      .filter((entry) => entry.isComplete && expiryOf(entry) <= now)
      .toArray();
    await Promise.all(expired.map((entry) => this.#remove(entry)));
  }

  /** Afterwards the name is unknown. Rows that the engine couldn't free now go when the canvas's own timer comes by. */
  async #remove(entry: Entry): Promise<void> {
    this.#entries.delete(entry.name);
    // The error would name a table that can be another caller's.
    await entry.canvas.drop(entry.name).catch(() => false);
  }
}

function toStagedTable(entry: Entry): StagedTable {
  const { columns, name, rowCount, source } = entry;
  return { columns, expiresAt: new Date(expiryOf(entry)).toISOString(), name, rowCount, source };
}

/** The canvas can go before the table's own time is up. */
function expiryOf({ canvas, createdAtMs, lastUsedAtMs }: Entry): number {
  return Math.min(
    lastUsedAtMs + IDLE_LIFE_MS,
    createdAtMs + MAX_LIFE_MS,
    Date.parse(canvas.expiresAt),
  );
}

/**
 * The rows, with a pause after every {@link ROWS_PER_TURN}. The bounds rest on the count, so a wrong one ends the
 * staging.
 */
async function* inTurns<Row>(rows: Iterable<Row>, rowCount: number): AsyncGenerator<Row> {
  let count = 0;
  for (const row of rows) {
    count += 1;
    if (count % ROWS_PER_TURN === 0) await new Promise((resolve) => setImmediate(resolve));
    yield row;
  }
  if (count !== rowCount) {
    throw internalError(`${count} rows came for a table that was announced with ${rowCount}.`);
  }
}
