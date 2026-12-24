/**
 * @fileoverview Zip and KMZ files in the two layouts that DWD writes, built with Node's zlib. The sizes in the directory
 * can be made to differ from the content.
 * @module tests/helpers/zip-file
 */

import { crc32, deflateRawSync } from 'node:zlib';

export interface ZipInput {
  readonly content: string | Uint8Array;
  /** The size the directory gives, where it is not that of the content. */
  readonly declaredBytes?: number;
  /** Ends in `/` for a folder. */
  readonly name: string;
  /** Kept as it is instead of packed. */
  readonly stored?: boolean;
}

export interface ZipLayout {
  readonly comment?: string;
  /**
   * Forecast and warning files are written as a stream: the sizes stand behind the content, and the header before it
   * has 0. Measurement archives have them in the header, with extra fields that are longer there than in the directory.
   */
  readonly streamed?: boolean;
}

const VERSION = 20;
/** 24 December 2026, 08:00, in the date format of zip files. */
const DATE = ((2026 - 1980) << 9) | (12 << 5) | 24;
const TIME = 8 << 11;

export function zipFile(
  files: readonly ZipInput[],
  { comment = '', streamed = false }: ZipLayout = {},
): Uint8Array<ArrayBuffer> {
  const local: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;

  for (const { content, declaredBytes, name, stored = false } of files) {
    const bytes = Buffer.from(content);
    const packed = stored ? bytes : deflateRawSync(bytes);
    const expandedBytes = declaredBytes ?? bytes.byteLength;
    const nameBytes = Buffer.from(name);
    const localExtra = Buffer.alloc(streamed ? 0 : 28);
    const directoryExtra = Buffer.alloc(streamed ? 0 : 24);

    const facts = (inHeader: boolean): Buffer => {
      const fields = Buffer.alloc(24);
      const known = !(inHeader && streamed);
      fields.writeUInt16LE(VERSION, 0);
      fields.writeUInt16LE(streamed ? 0x808 : 0, 2);
      fields.writeUInt16LE(stored ? 0 : 8, 4);
      fields.writeUInt16LE(TIME, 6);
      fields.writeUInt16LE(DATE, 8);
      fields.writeUInt32LE(known ? crc32(bytes) : 0, 10);
      fields.writeUInt32LE(known ? packed.byteLength : 0, 14);
      fields.writeUInt32LE(known ? expandedBytes : 0, 18);
      fields.writeUInt16LE(nameBytes.byteLength, 22);
      return fields;
    };

    const extraLength = Buffer.alloc(2);
    extraLength.writeUInt16LE(localExtra.byteLength);
    const descriptor = Buffer.alloc(streamed ? 16 : 0);
    if (streamed) {
      descriptor.write('PK\x07\x08', 'latin1');
      descriptor.writeUInt32LE(crc32(bytes), 4);
      descriptor.writeUInt32LE(packed.byteLength, 8);
      descriptor.writeUInt32LE(expandedBytes, 12);
    }
    const file = Buffer.concat([
      Buffer.from('PK\x03\x04', 'latin1'),
      facts(true),
      extraLength,
      nameBytes,
      localExtra,
      packed,
      descriptor,
    ]);

    const tail = Buffer.alloc(16);
    tail.writeUInt16LE(directoryExtra.byteLength, 0);
    tail.writeUInt32LE(offset, 12);
    directory.push(
      Buffer.from('PK\x01\x02', 'latin1'),
      Buffer.from([VERSION, 3]),
      facts(false),
      tail,
      nameBytes,
      directoryExtra,
    );
    local.push(file);
    offset += file.byteLength;
  }

  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(entries.byteLength, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(Buffer.byteLength(comment), 20);
  return Uint8Array.from(Buffer.concat([...local, entries, end, Buffer.from(comment)]));
}
