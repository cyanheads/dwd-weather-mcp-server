/**
 * @fileoverview Reader for DWD's zip and KMZ files, held in memory and limited in size.
 * @module services/dwd/zip
 */

import { createInflateRaw, gunzipSync } from 'node:zlib';
import { Inflate } from 'fflate';
import { BODY_LIMITS, type BodyLimit } from './dwd-client.js';
import { upstreamChanged } from './dwd-errors.js';

export type ArchiveLimit = Extract<
  BodyLimit,
  'forecast_kmz' | 'hourly_zip' | 'kostra_zip' | 'warning_zip'
>;
export type GzipLimit = Extract<BodyLimit, 'gzip_file'>;

export interface ZipEntry {
  readonly bytes: Uint8Array;
  readonly name: string;
}

/** A file that is still packed. */
export interface PackedFile {
  readonly name: string;
  /**
   * Expands the file outside the main thread and yields it in pieces of up to 64 KB. Its size is checked on the way.
   * @throws McpError `upstream_changed` when the archive is damaged or cut off
   */
  pieces(): AsyncGenerator<Uint8Array>;
}

interface DirectoryEntry {
  readonly compressedBytes: number;
  readonly expandedBytes: number;
  readonly headerOffset: number;
  readonly method: number;
  readonly name: string;
}

const LOCAL_HEADER = 0x04034b50;
const DIRECTORY_ENTRY = 0x02014b50;
const DIRECTORY_END = 0x06054b50;
const DIRECTORY_END_BYTES = 22;
const LONGEST_COMMENT = 0xffff;
const STORED = 0;
const DEFLATED = 8;
/** A step expands to under 17 MB. */
const STEP_BYTES = 16 * 1024;
const PIECE_BYTES = 64 * 1024;

/**
 * Yields the files of an archive one at a time, so that only one is held expanded. Go through them
 * inside the request's `parse`. `wanted` chooses by name; an entry it refuses is never expanded and
 * does not count towards the size limit.
 *
 * The number of entries and their expanded sizes are checked in the archive's directory before the
 * first is expanded, and each size again while expanding. Throws `upstream_changed` when a limit is
 * passed or the archive is damaged or cut off.
 */
export function* readZip(
  archive: Uint8Array,
  limit: ArchiveLimit,
  wanted?: (name: string) => boolean,
): Generator<ZipEntry> {
  for (const entry of chooseEntries(archive, limit, wanted)) {
    yield { bytes: expand(archive, entry), name: entry.name };
  }
}

/** For files too large to be held expanded. `wanted` and the checks are those of {@link readZip}. */
export function openZip(
  archive: Uint8Array,
  limit: ArchiveLimit,
  wanted?: (name: string) => boolean,
): PackedFile[] {
  return chooseEntries(archive, limit, wanted).map((entry) => ({
    name: entry.name,
    pieces: () => expandInPieces(archive, entry),
  }));
}

/**
 * Expands a raw `.gz` file while checking its size and gzip trailer. Throws `upstream_changed`
 * when the bytes are not gzip, cut off, damaged, or expand past the limit.
 */
export function readGzip(archive: Uint8Array, limit: GzipLimit): Uint8Array {
  if (archive.byteLength < 18 || archive[0] !== 0x1f || archive[1] !== 0x8b) throw damaged();
  const { expandedBytes } = BODY_LIMITS[limit];
  try {
    const buffer = gunzipSync(archive, { maxOutputLength: expandedBytes });
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ERR_BUFFER_TOO_LARGE'
    ) {
      throw upstreamChanged(
        `the archive expands to more than the ${expandedBytes} bytes allowed.`,
        undefined,
        { cause: error },
      );
    }
    throw damaged(error);
  }
}

function chooseEntries(
  archive: Uint8Array,
  limit: ArchiveLimit,
  wanted: (name: string) => boolean = () => true,
): DirectoryEntry[] {
  const { expandedBytes, maxEntries } = BODY_LIMITS[limit];
  const entries = readDirectory(archive, maxEntries).filter(
    ({ name }) => !name.endsWith('/') && wanted(name),
  );
  const total = entries.reduce((sum, entry) => sum + entry.expandedBytes, 0);
  if (total > expandedBytes) {
    throw upstreamChanged(
      `the archive expands to ${total} bytes, over the ${expandedBytes} allowed.`,
    );
  }
  return entries;
}

function readDirectory(archive: Uint8Array, maxEntries: number): DirectoryEntry[] {
  const view = viewOf(archive);
  const end = findDirectoryEnd(view);
  const count = view.getUint16(end + 10, true);
  if (count > maxEntries) {
    throw upstreamChanged(`the archive holds ${count} files, over the ${maxEntries} allowed.`);
  }
  const entries: DirectoryEntry[] = [];
  let at = view.getUint32(end + 16, true);
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || view.getUint32(at, true) !== DIRECTORY_ENTRY) throw damaged();
    const nameBytes = view.getUint16(at + 28, true);
    const nameStart = at + 46;
    entries.push({
      compressedBytes: view.getUint32(at + 20, true),
      expandedBytes: view.getUint32(at + 24, true),
      headerOffset: view.getUint32(at + 42, true),
      method: view.getUint16(at + 10, true),
      name: new TextDecoder().decode(archive.subarray(nameStart, nameStart + nameBytes)),
    });
    at = nameStart + nameBytes + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

const viewOf = ({ buffer, byteLength, byteOffset }: Uint8Array): DataView =>
  new DataView(buffer, byteOffset, byteLength);

/** The directory's end record is the last thing in the file, before an optional comment. */
function findDirectoryEnd(view: DataView): number {
  const last = view.byteLength - DIRECTORY_END_BYTES;
  for (let at = last; at >= Math.max(0, last - LONGEST_COMMENT); at--) {
    if (view.getUint32(at, true) === DIRECTORY_END) return at;
  }
  throw damaged();
}

/** The content of an entry as it stands in the archive. */
function findPacked(
  archive: Uint8Array,
  { compressedBytes, expandedBytes, headerOffset, method }: DirectoryEntry,
): Uint8Array {
  const view = viewOf(archive);
  if (headerOffset + 30 > view.byteLength || view.getUint32(headerOffset, true) !== LOCAL_HEADER) {
    throw damaged();
  }
  const start =
    headerOffset +
    30 +
    view.getUint16(headerOffset + 26, true) +
    view.getUint16(headerOffset + 28, true);
  const packed = archive.subarray(start, start + compressedBytes);
  if (method !== DEFLATED && (method !== STORED || packed.byteLength !== expandedBytes)) {
    throw damaged();
  }
  return packed;
}

function expand(archive: Uint8Array, entry: DirectoryEntry): Uint8Array {
  const packed = findPacked(archive, entry);
  if (entry.method === STORED) return packed;

  const expanded = new Uint8Array(entry.expandedBytes);
  let size = 0;
  const inflate = new Inflate((chunk) => {
    // `set` throws once the chunks together are larger than the directory said.
    expanded.set(chunk, size);
    size += chunk.byteLength;
  });
  try {
    for (let at = 0; at < packed.byteLength; at += STEP_BYTES) {
      inflate.push(packed.subarray(at, at + STEP_BYTES), at + STEP_BYTES >= packed.byteLength);
    }
  } catch (cause) {
    throw damaged(cause);
  }
  if (size !== entry.expandedBytes) throw damaged();
  return expanded;
}

async function* expandInPieces(
  archive: Uint8Array,
  entry: DirectoryEntry,
): AsyncGenerator<Uint8Array> {
  const packed = findPacked(archive, entry);
  if (entry.method === STORED) {
    for (let at = 0; at < packed.byteLength; at += PIECE_BYTES) {
      yield packed.subarray(at, at + PIECE_BYTES);
    }
    return;
  }
  const inflate = createInflateRaw({ chunkSize: PIECE_BYTES });
  inflate.end(packed);
  let size = 0;
  try {
    for await (const piece of inflate) {
      size += piece.byteLength;
      if (size > entry.expandedBytes) throw new RangeError('more than the directory says');
      yield piece;
    }
  } catch (cause) {
    throw damaged(cause);
  }
  if (size !== entry.expandedBytes) throw damaged();
}

const damaged = (cause?: unknown) =>
  upstreamChanged('the archive is damaged or cut off.', undefined, { cause });
