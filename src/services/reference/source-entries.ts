/**
 * @fileoverview What this server knows about each DWD source, in words: whether it reads, since when, and what went
 * wrong last. Nothing here sends a request.
 * @module services/reference/source-entries
 */

import { readFileSync } from 'node:fs';
import { z } from '@cyanheads/mcp-ts-core';
import {
  listSourceStatus,
  type SourceFailureReason,
  type SourceStatus,
} from '@/services/dwd/source-status.js';

const listsExtractedOn = z.iso
  .date()
  .parse(readFileSync(new URL('../../../data/extracted-on.txt', import.meta.url), 'utf8').trim());

const FAILURES: Record<SourceFailureReason, string> = {
  upstream_changed: 'its answer did not have the expected layout',
  upstream_timeout: 'it did not answer in time',
  upstream_unavailable: 'it did not answer usably',
};

const STEPS = [
  { unit: 'day', ms: 86_400_000 },
  { unit: 'hour', ms: 3_600_000 },
  { unit: 'minute', ms: 60_000 },
] as const;

const relativeTime = new Intl.RelativeTimeFormat('en');

/** `3 minutes ago`, `in 2 hours`, in the largest unit of which at least one has passed. */
function fromNow(time: Date, now: Date): string {
  const ms = time.getTime() - now.getTime();
  const step = STEPS.find((candidate) => Math.abs(ms) >= candidate.ms);
  if (step) return relativeTime.format(Math.trunc(ms / step.ms), step.unit);
  return ms > 0 ? 'in less than a minute' : 'less than a minute ago';
}

/** ISO 8601 in UTC, to the second. */
export const toUtc = (time: Date): string => time.toISOString().replace(/\.\d+Z$/, 'Z');

/** A source can hold many copies, each due at its own time. What is told is when the first of them is due. */
function describeNextUpdate(nextUpdateAt: Date | undefined, now: Date): string {
  if (!nextUpdateAt) return '';
  return nextUpdateAt > now
    ? ` Next update expected ${fromNow(nextUpdateAt, now)}.`
    : ' An update is due and is read at the next call that needs it.';
}

function describeState({ lastFailure, lastReadAt, nextUpdateAt }: SourceStatus, now: Date) {
  const readAgo = lastReadAt && `Last read ${fromNow(lastReadAt, now)}.`;
  const next = describeNextUpdate(nextUpdateAt, now);
  if (!lastFailure) {
    return readAgo
      ? { state: 'working', text: `${readAgo}${next}` }
      : { state: 'not read yet', text: 'Not read yet: no call has needed it.' };
  }

  const failed = `${fromNow(lastFailure.at, now)}: ${FAILURES[lastFailure.reason]}.`;
  if (lastReadAt && lastReadAt > lastFailure.at) {
    return { state: 'working', text: `${readAgo}${next} It failed before that, ${failed}` };
  }
  return {
    state: 'failing',
    text: `The last attempt failed ${failed} ${readAgo ?? 'It has not been read since this server started.'} The next call that needs it tries again.`,
  };
}

/** One entry for each source, in alphabetical order of its key. */
export function listSourceEntries(now: Date) {
  return listSourceStatus().map((status) => {
    const { host, lastFailure, lastReadAt, nextUpdateAt, source, title } = status;
    const { state, text } = describeState(status, now);
    return {
      code: source,
      name: title,
      description:
        source === 'places'
          ? `Packaged place lists extracted on ${listsExtractedOn}. ${text}`
          : text,
      details: {
        state,
        ...(source === 'places' && { lists_extracted_on: listsExtractedOn }),
        host,
        ...(lastReadAt && { last_read: toUtc(lastReadAt) }),
        ...(lastFailure && {
          last_failure: toUtc(lastFailure.at),
          failure_reason: lastFailure.reason,
        }),
        ...(nextUpdateAt && { next_update: toUtc(nextUpdateAt) }),
      },
    };
  });
}
