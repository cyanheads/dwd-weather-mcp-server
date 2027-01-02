/**
 * @fileoverview DWD's zip and KMZ files: what is taken out of them, and that a damaged, cut or oversized one is refused.
 * The limits are those of the table in `docs/design.md`, § Client rules.
 * @module tests/services/dwd/zip.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { type ArchiveLimit, openZip, readGzip, readZip } from '@/services/dwd/zip.js';
import { type ZipInput, zipFile } from '../../helpers/zip-file.js';

const MB = 1_000_000;
const KML = 'MOSMIX_L_2026122403_10803.kml';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const read = (
  archive: Uint8Array,
  limit: ArchiveLimit = 'warning_zip',
  wanted?: (name: string) => boolean,
) => [...readZip(archive, limit, wanted)].map(({ bytes, name }) => [name, text(bytes)]);

function failureOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return 'no error';
}

const changed = (message: string) => ({
  code: JsonRpcErrorCode.SerializationError,
  data: { reason: 'upstream_changed' },
  message,
});
const DAMAGED = changed('the archive is damaged or cut off.');

const WARNINGS: readonly ZipInput[] = [
  { content: '<alert>Böen</alert>', name: 'a.xml' },
  { content: '', name: 'empty.xml' },
  { content: '<alert>Glätte</alert>'.repeat(5000), name: 'b.xml' },
];
const EXPANDED = WARNINGS.map(({ content, name }) => [name, content]);

describe('the files of an archive', () => {
  it.each([
    ['written as a stream, like forecasts and warnings', { streamed: true }],
    ['with sizes in front, like measurement archives', {}],
    ['with a comment at its end', { comment: 'DWD, 24.12.2026'.repeat(100) }],
  ])('come out in their order from one %s', (_what, layout) => {
    expect(read(zipFile(WARNINGS, layout))).toEqual(EXPANDED);
  });

  it('come out when they were stored unpacked', () => {
    const files = WARNINGS.map((file) => ({ ...file, stored: true }));
    expect(read(zipFile(files))).toEqual(EXPANDED);
  });

  it('come out of an archive that is a part of a larger buffer', () => {
    const archive = zipFile(WARNINGS);
    const buffer = new Uint8Array(archive.byteLength + 200).fill(0x50);
    buffer.set(archive, 100);
    expect(read(buffer.subarray(100, 100 + archive.byteLength))).toEqual(EXPANDED);
  });

  it('are those whose names are wanted, without the folders', () => {
    const files = [
      { content: '', name: 'produkt/', stored: true },
      { content: '1', name: 'Metadaten_Parameter_tu_stunde_01443.txt' },
      { content: '2', name: 'Metadaten_Geographie_01443.txt' },
      { content: '3', name: 'produkt_tu_stunde_20250621_20261222_01443.txt' },
    ];
    expect(read(zipFile(files), 'hourly_zip')).toHaveLength(3);
    expect(
      read(zipFile(files), 'hourly_zip', (name) => /^(produkt|Metadaten_Parameter)/.test(name)),
    ).toEqual([
      ['Metadaten_Parameter_tu_stunde_01443.txt', '1'],
      ['produkt_tu_stunde_20250621_20261222_01443.txt', '3'],
    ]);
  });

  it('are none when the wanted name is not there, and none in an empty archive', () => {
    expect(read(zipFile(WARNINGS), 'warning_zip', (name) => name === 'c.xml')).toEqual([]);
    expect(read(zipFile([]))).toEqual([]);
  });

  it('are expanded one at a time, only as far as the caller goes', () => {
    const broken = { content: 'text', declaredBytes: 5, name: 'broken.xml' };
    const files = readZip(zipFile([...WARNINGS, broken]), 'warning_zip');
    expect(files.next().value?.name).toBe('a.xml');
    expect(files.next().value?.name).toBe('empty.xml');
    expect(files.next().value?.name).toBe('b.xml');
    expect(failureOf(() => files.next())).toMatchObject(DAMAGED);
  });
});

describe('the limits of an archive', () => {
  it.each([
    ['forecast_kmz', 1],
    ['kostra_zip', 30],
    ['warning_zip', 2000],
  ] as const)('let %s have %i files and no more', (limit, most) => {
    const files = Array.from({ length: most + 1 }, (_, index) => ({
      content: 'x',
      name: `${index}.xml`,
    }));
    expect(read(zipFile(files.slice(1)), limit)).toHaveLength(most);
    expect(failureOf(() => read(zipFile(files), limit))).toMatchObject(
      changed(`the archive holds ${most + 1} files, over the ${most} allowed.`),
    );
  });

  it('count the files that are not wanted too', () => {
    const files = [
      { content: 'x', name: 'a.xml' },
      { content: 'x', name: KML },
    ];
    expect(
      failureOf(() => read(zipFile(files), 'forecast_kmz', (name) => name === KML)),
    ).toMatchObject(changed('the archive holds 2 files, over the 1 allowed.'));
  });

  it('let an hourly archive have any number of files', () => {
    const files = Array.from({ length: 2500 }, (_, index) => ({
      content: 'x',
      name: `${index}.txt`,
    }));
    expect(read(zipFile(files), 'hourly_zip')).toHaveLength(2500);
  });

  it.each([
    ['forecast_kmz', 5],
    ['kostra_zip', 15],
    ['warning_zip', 80],
    ['hourly_zip', 120],
  ] as const)('refuse %s above %i MB by the sizes in its directory', (limit, mb) => {
    // The content is short, so an archive that is let through fails for another reason.
    const declaring = (bytes: number) =>
      zipFile([{ content: 'x', declaredBytes: bytes, name: KML }]);
    expect(failureOf(() => read(declaring(mb * MB + 1), limit))).toMatchObject(
      changed(`the archive expands to ${mb * MB + 1} bytes, over the ${mb * MB} allowed.`),
    );
    expect(failureOf(() => read(declaring(mb * MB), limit))).toMatchObject(DAMAGED);
  });

  it('add up the files, and give none when all together are too large', () => {
    const half = { content: 'x', declaredBytes: 40 * MB, name: 'b.xml' };
    const archive = zipFile([{ content: 'x', name: 'a.xml' }, half, { ...half, name: 'c.xml' }]);
    expect(failureOf(() => readZip(archive, 'warning_zip').next())).toMatchObject(
      changed('the archive expands to 80000001 bytes, over the 80000000 allowed.'),
    );
  });

  it('leave out of the sum what is not wanted', () => {
    const archive = zipFile([
      { content: 'x', declaredBytes: 200 * MB, name: 'Metadaten_Geographie_01443.txt' },
      { content: 'values', name: 'produkt_tu_stunde.txt' },
    ]);
    expect(read(archive, 'hourly_zip', (name) => name.startsWith('produkt_'))).toEqual([
      ['produkt_tu_stunde.txt', 'values'],
    ]);
  });

  it('read a real 5 MB forecast', () => {
    const content = 'x'.repeat(5 * MB);
    expect(read(zipFile([{ content, name: KML }], { streamed: true }), 'forecast_kmz')).toEqual([
      [KML, content],
    ]);
  });
});

describe('a damaged archive', () => {
  const archive = zipFile(WARNINGS, { streamed: true });

  it('is refused at whatever byte it was cut off', () => {
    const lengths = Array.from({ length: archive.byteLength }, (_, length) => length);
    const accepted = lengths.filter(
      (length) => failureOf(() => read(archive.subarray(0, length))) === 'no error',
    );
    expect(accepted).toEqual([]);
    for (const length of [0, 21, 22, 100, archive.byteLength - 1]) {
      expect(failureOf(() => read(archive.subarray(0, length)))).toMatchObject(DAMAGED);
    }
  });

  it('is refused when its beginning is missing', () => {
    expect(failureOf(() => read(archive.subarray(40)))).toMatchObject(DAMAGED);
  });

  it.each([
    ['more', 1],
    ['less', -1],
  ])('is refused when a file holds %s than the directory says', (_what, difference) => {
    const content = 'x'.repeat(100_000);
    for (const stored of [false, true]) {
      const wrong = zipFile([
        { content, declaredBytes: content.length - difference, name: KML, stored },
      ]);
      expect(failureOf(() => read(wrong, 'forecast_kmz'))).toMatchObject(DAMAGED);
    }
  });

  it('is refused at the first step that is longer than the directory says, without unpacking the rest', () => {
    const content = new Uint8Array(40 * MB);
    const understated = zipFile([{ content, declaredBytes: 1000, name: KML }]);
    expect(understated.byteLength).toBeGreaterThan(38_000);
    // Damage that only a reader going on to the second step of 16 KB would come across.
    understated.fill(0xff, 20_000, 38_000);
    const failure = failureOf(() => read(understated, 'forecast_kmz'));
    expect(failure).toMatchObject(DAMAGED);
    expect((failure as Error).cause, 'what stopped it').toBeInstanceOf(RangeError);
  });

  it('is refused when it is no archive at all', () => {
    expect(
      failureOf(() => read(new TextEncoder().encode('FID,WERT\r\n'.repeat(100)))),
    ).toMatchObject(DAMAGED);
  });

  it('is refused when no file begins where the directory says', () => {
    const moved = zipFile([{ content: 'text', name: KML }]);
    moved[0] = 0;
    expect(failureOf(() => read(moved, 'forecast_kmz'))).toMatchObject(DAMAGED);
  });

  it('is refused with a packing method DWD does not use', () => {
    const changedMethod = zipFile([{ content: 'text', name: KML }]);
    const directoryAt = Buffer.from(changedMethod).indexOf('PK\x01\x02', 0, 'latin1');
    changedMethod[directoryAt + 10] = 12;
    expect(failureOf(() => read(changedMethod, 'forecast_kmz'))).toMatchObject(DAMAGED);
  });

  it('keeps what the unpacker said as the cause', () => {
    const wrong = zipFile([{ content: 'text'.repeat(500), name: KML }]);
    const start = 30 + KML.length + 28;
    wrong.fill(0xff, start, start + 10);
    expect((failureOf(() => read(wrong, 'forecast_kmz')) as Error).cause).toBeInstanceOf(Error);
  });
});

describe('an archive opened to be read in pieces', () => {
  const inPieces = async (archive: Uint8Array, limit: ArchiveLimit = 'hourly_zip') => {
    const files: [string, Uint8Array[]][] = [];
    for (const file of openZip(archive, limit)) {
      const pieces: Uint8Array[] = [];
      for await (const piece of file.pieces()) pieces.push(piece);
      files.push([file.name, pieces]);
    }
    return files;
  };

  it.each([false, true])('gives the same files, 64 KB at a time (stored: %s)', async (stored) => {
    const files = WARNINGS.map((file) => ({ ...file, stored }));
    const read = await inPieces(zipFile(files));
    expect(read.map(([name, pieces]) => [name, text(Buffer.concat(pieces))])).toEqual(EXPANDED);
    const sizes = read.flatMap(([, pieces]) => pieces.map(({ byteLength }) => byteLength));
    expect(sizes.length).toBeGreaterThan(2);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(65_536);
  });

  it('is refused by the sizes in its directory before a file is read', () => {
    const large = zipFile([{ content: 'x', declaredBytes: 120 * MB + 1, name: KML }]);
    expect(failureOf(() => openZip(large, 'hourly_zip'))).toMatchObject(
      changed('the archive expands to 120000001 bytes, over the 120000000 allowed.'),
    );
  });

  it.each([
    ['holds more than the directory says', { declaredBytes: 99_999 }],
    ['holds less than the directory says', { declaredBytes: 100_001 }],
  ])('is refused when a file %s', async (_what, size) => {
    const wrong = zipFile([{ content: 'x'.repeat(100_000), name: KML, ...size }]);
    await expect(inPieces(wrong)).rejects.toMatchObject(DAMAGED);
  });

  it('is refused when its content is damaged', async () => {
    const wrong = zipFile([{ content: 'text'.repeat(500), name: KML }]);
    const start = 30 + KML.length + 28;
    wrong.fill(0xff, start, start + 10);
    await expect(inPieces(wrong)).rejects.toMatchObject(DAMAGED);
  });
});

describe('readGzip', () => {
  const sample = 'StationsID;Termin;wbi_0\n3015;20270102 04:15;1\n'.repeat(200);
  const packed = gzipSync(new TextEncoder().encode(sample));

  it('expands a valid gzip file and handles slices of a larger buffer', () => {
    expect(text(readGzip(packed, 'gzip_file'))).toBe(sample);
    const buffer = new Uint8Array(packed.byteLength + 32).fill(0xaa);
    buffer.set(packed, 16);
    expect(text(readGzip(buffer.subarray(16, 16 + packed.byteLength), 'gzip_file'))).toBe(sample);
  });

  it('expands an empty gzip payload', () => {
    expect(readGzip(gzipSync(new Uint8Array()), 'gzip_file')).toEqual(new Uint8Array());
  });

  it('refuses non-gzip bytes, truncated streams, and corrupt CRC/payloads', () => {
    expect(
      failureOf(() => readGzip(new TextEncoder().encode('plain text'), 'gzip_file')),
    ).toMatchObject(DAMAGED);
    expect(failureOf(() => readGzip(packed.subarray(0, 9), 'gzip_file'))).toMatchObject(DAMAGED);
    expect(
      failureOf(() => readGzip(packed.subarray(0, packed.byteLength - 1), 'gzip_file')),
    ).toMatchObject(DAMAGED);
    expect(
      failureOf(() => readGzip(packed.subarray(0, Math.floor(packed.byteLength / 2)), 'gzip_file')),
    ).toMatchObject(DAMAGED);
    const badCrc = new Uint8Array(packed);
    badCrc[badCrc.byteLength - 5] = (badCrc[badCrc.byteLength - 5] ?? 0) ^ 0xff;
    expect(failureOf(() => readGzip(badCrc, 'gzip_file'))).toMatchObject(DAMAGED);
  });

  it('refuses a gzip stream whose expanded size exceeds gzip_file limit without unpacking the rest', () => {
    const bomb = gzipSync(new Uint8Array(10 * MB + 1));
    expect(failureOf(() => readGzip(bomb, 'gzip_file'))).toMatchObject(
      changed('the archive expands to more than the 10000000 bytes allowed.'),
    );
  });
});
