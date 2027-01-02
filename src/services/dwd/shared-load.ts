/**
 * @fileoverview Values from DWD that many calls use: loaded once for everyone who asks at the same
 * time, then kept until they are out of date.
 * @module services/dwd/shared-load
 */

import { requestCancelled } from '@cyanheads/mcp-ts-core/errors';
import { logger, type RequestContext, requestContextService } from '@cyanheads/mcp-ts-core/utils';
import { createDeadline, type Deadline, noteFallback } from './deadline.js';
import { isUpstreamFailure, upstreamTimeout } from './dwd-errors.js';
import { DWD_SOURCES, type DwdSource, recordNextUpdate } from './source-status.js';

const MOST_LOAD_MS = 60_000;

export interface Loaded<T> {
  /** When the load began: DWD may have published something newer while it ran. */
  readonly loadedAt: Date;
  readonly value: T;
}

export interface SharedValue<T> extends Loaded<T> {
  /** Present when this caller received the old copy because its refresh failed or timed out. */
  readonly refreshFailed?: true;
  /** The value is out of date, because its refresh failed or has not finished. */
  readonly stale: boolean;
}

interface Kept<T> extends Loaded<T> {
  /** A derived result can outlive the inventory it used. */
  readonly dependencies?: ReadonlyMap<DwdSource, Date>;
  refreshFailed?: true;
}

export interface SharedLoadOptions<T> {
  /**
   * When a value is due to be read again; `undefined` keeps it as long as the process runs. See
   * `freshFor` and `nextClimateUpdate`.
   */
  readonly freshUntil: (loadedAt: Date, key: string) => Date | undefined;
  /** How long after `loadedAt` a value may still be served when it cannot be refreshed. */
  readonly keepOldForMs: number;
  /**
   * Reads one value. Pass `deadline` on to the client, not the deadline of a tool call. `previous`
   * is the value being refreshed; return `previous.value` when DWD says it has not changed.
   */
  readonly load: (key: string, deadline: Deadline, previous: Loaded<T> | undefined) => Promise<T>;
  /** Beyond this number the value used least recently is dropped. */
  readonly maxEntries: number;
  /** The same for the size of all values together, where one can be many times as large as another. */
  readonly maxSize?: { readonly bytes: number; readonly sizeOf: (value: T) => number };
  /** Longest time for one load, 60 s by default. It may outlive the call that began it. */
  readonly mostLoadMs?: number;
  /** Whether a caller who finds an old value waits for the new one or takes the old one at once. */
  readonly refresh: 'background' | 'wait';
  /** Record fallback reads for this call when the caller uses the whole result. */
  readonly reportRefreshFailure?: true;
  readonly source: DwdSource;
}

interface RunningLoad<T> {
  readonly controller: AbortController;
  /** Runs on without waiters, because someone was told to ask again or is served the old value. */
  keepRunning: boolean;
  readonly result: Promise<Kept<T>>;
  /** Resolves when the load has ended either way. */
  readonly settled: Promise<void>;
  waiters: number;
}

/** The running loads of every `SharedLoad`, for shutdown. */
const runningLoads = new Set<Pick<RunningLoad<unknown>, 'controller' | 'settled'>>();

export class SharedLoad<T> {
  readonly #kept = new Map<string, Kept<T>>();
  readonly #options: SharedLoadOptions<T>;
  readonly #running = new Map<string, RunningLoad<T>>();

  constructor(options: SharedLoadOptions<T>) {
    this.#options = options;
  }

  /**
   * The value for `key`, loaded if need be. Waits at most `limits.requestMs` and never past the
   * deadline, then throws `upstream_timeout` while the load goes on for the next caller. An old
   * value that may still be served takes the place of an upstream failure.
   */
  async get(key: string, deadline: Deadline): Promise<SharedValue<T>> {
    const kept = this.#find(key);
    if (kept && this.#isFresh(key, kept)) return this.#serve(kept, false, deadline);

    const running = this.#running.get(key) ?? this.#start(key, kept, deadline.context);
    if (kept && this.#options.refresh === 'background') {
      running.keepRunning = true;
      return this.#serve(kept, true, deadline);
    }
    try {
      return this.#serve(await this.#wait(key, running, deadline), false, deadline);
    } catch (error) {
      if (kept && isUpstreamFailure(error)) return this.#serve(kept, true, deadline, true);
      throw error;
    }
  }

  #serve(copy: Kept<T>, stale: boolean, deadline: Deadline, fallback = false): SharedValue<T> {
    const { dependencies, loadedAt, value } = copy;
    if (dependencies) {
      for (const [source, readAt] of dependencies) noteFallback(deadline, source, readAt);
    }
    if (stale && (fallback || copy.refreshFailed)) {
      if (this.#options.reportRefreshFailure)
        noteFallback(deadline, this.#options.source, loadedAt);
      return { loadedAt, value, stale, refreshFailed: true };
    }
    return { loadedAt, value, stale };
  }

  /** Forgets a kept value that turned out to be of no use. The next caller has it loaded again. */
  drop(key: string): void {
    this.#kept.delete(key);
  }

  /** The kept value if it may still be served, counted as used just now. */
  #find(key: string): Kept<T> | undefined {
    const kept = this.#kept.get(key);
    if (!kept) return;
    this.#kept.delete(key);
    const age = Date.now() - kept.loadedAt.getTime();
    if (age >= this.#options.keepOldForMs && !this.#isFresh(key, kept)) return;
    this.#kept.set(key, kept);
    return kept;
  }

  #isFresh(key: string, { loadedAt }: Loaded<T>): boolean {
    const until = this.#options.freshUntil(loadedAt, key);
    return until === undefined || Date.now() < until.getTime();
  }

  #start(key: string, previous: Kept<T> | undefined, caller: RequestContext): RunningLoad<T> {
    const { mostLoadMs = MOST_LOAD_MS, source } = this.#options;
    const controller = new AbortController();
    const context = requestContextService.createRequestContext({
      operation: `dwd.load.${source}`,
      parentContext: { requestId: caller.requestId },
    });
    const limits = { requestMs: mostLoadMs, totalMs: mostLoadMs };
    const deadline = createDeadline(context, limits, controller.signal);
    const result = this.#load(key, deadline, previous);
    const running: RunningLoad<T> = {
      controller,
      keepRunning: false,
      result,
      settled: result.then(
        () => this.#forget(key, running),
        (error: unknown) => {
          this.#forget(key, running);
          if (previous && !controller.signal.aborted && isUpstreamFailure(error)) {
            previous.refreshFailed = true;
          }
          if (running.waiters === 0 && !controller.signal.aborted) {
            logger.warning(`Refreshing ${source} failed: ${String(error)}`, context);
          }
        },
      ),
      waiters: 0,
    };
    this.#running.set(key, running);
    runningLoads.add(running);
    return running;
  }

  async #load(key: string, deadline: Deadline, previous: Loaded<T> | undefined): Promise<Kept<T>> {
    const { freshUntil, load, source } = this.#options;
    const loadedAt = new Date();
    const value = await load(key, deadline, previous);
    const loaded = {
      loadedAt,
      value,
      ...(deadline.fallbacks.size > 0 && { dependencies: deadline.fallbacks }),
    };
    if (deadline.signal.aborted) return loaded;

    this.#kept.delete(key);
    this.#kept.set(key, loaded);
    this.#makeRoom();
    const nextUpdateAt = freshUntil(loadedAt, key);
    if (nextUpdateAt) recordNextUpdate(source, nextUpdateAt);
    return loaded;
  }

  /** Drops the values used least recently until the others are within the limits. A value above them alone goes too. */
  #makeRoom(): void {
    const { maxEntries, maxSize } = this.#options;
    const sizeOf = ({ value }: Loaded<T>) => maxSize?.sizeOf(value) ?? 0;
    const mostBytes = maxSize?.bytes ?? 0;
    let bytes = this.#kept.values().reduce((sum, kept) => sum + sizeOf(kept), 0);
    for (const [oldest, kept] of this.#kept) {
      if (this.#kept.size <= maxEntries && bytes <= mostBytes) break;
      this.#kept.delete(oldest);
      bytes -= sizeOf(kept);
    }
  }

  async #wait(key: string, running: RunningLoad<T>, deadline: Deadline): Promise<Kept<T>> {
    const { limits, signal } = deadline;
    const { source } = this.#options;
    const left = Promise.withResolvers<never>();
    const onAbort = () => left.reject(requestCancelled('The call was cancelled.', { source }));
    const timer = setTimeout(
      () => {
        running.keepRunning = true;
        left.reject(
          upstreamTimeout(`${DWD_SOURCES[source].title}: DWD did not finish answering in time.`, {
            source,
          }),
        );
      },
      Math.min(limits.requestMs, deadline.remainingMs()),
    );
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    running.waiters++;
    try {
      return await Promise.race([left.promise, running.result]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      running.waiters--;
      if (signal.aborted && running.waiters === 0 && !running.keepRunning) {
        // Forgotten at once, so that the next caller does not join a load that is ending.
        this.#forget(key, running);
        running.controller.abort();
      }
    }
  }

  #forget(key: string, running: RunningLoad<T>): void {
    if (this.#running.get(key) === running) this.#running.delete(key);
    runningLoads.delete(running);
  }
}

/** Aborts every running load and waits until each has ended. For `teardown`. */
export async function abortSharedLoads(): Promise<void> {
  const loads = [...runningLoads];
  for (const { controller } of loads) controller.abort();
  await Promise.all(loads.map(({ settled }) => settled));
}

/** For `freshUntil`: a value is read again `ms` after it was loaded. */
export function freshFor(ms: number): (loadedAt: Date) => Date {
  return (loadedAt) => new Date(loadedAt.getTime() + ms);
}

/** Minutes after midnight UTC at which DWD's daily loads of new climate data are through. */
const CLIMATE_UPDATES = [10 * 60 + 15, 14 * 60 + 15, 20 * 60 + 15];

/** For `freshUntil`: when DWD next has new climate data, which is at 10:15, 14:15 and 20:15 UTC. */
export function nextClimateUpdate(after: Date): Date {
  const midnight = Date.UTC(after.getUTCFullYear(), after.getUTCMonth(), after.getUTCDate());
  const minutes = (after.getTime() - midnight) / 60_000;
  const next = CLIMATE_UPDATES.find((update) => update > minutes) ?? 24 * 60 + 10 * 60 + 15;
  return new Date(midnight + next * 60_000);
}
