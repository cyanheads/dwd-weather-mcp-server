/**
 * @fileoverview The script that writes the lists of places, run whole against a few rows of DWD's layers. It works as
 * soon as it is imported and exports nothing, so the files it would write are caught here and `data/` stays as it is.
 * @module tests/scripts/update-places.test
 */

import { writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readDelimited } from '@/services/dwd/delimited-text.js';
import { csvAnswer, featuresAnswer, htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, useFakeDwd } from '../helpers/fake-dwd.js';
import { MAPS } from '../helpers/fake-map.js';
import { STATION_LIST, STATION_ROWS, stationListAnswer } from '../helpers/station-list.js';

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  writeFile: vi.fn(async () => {}),
}));

const dwd = useFakeDwd();

const BKG = '© GeoBasis-DE / BKG 2021 (Daten modifiziert)';
const FREIBURG = '"© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)"';

/** Rows of `dwd:Warngebiete_Gemeinden`, not in the order of their ids, with the columns in the layer's own order. */
const CELLS = [
  'FID,MIN_HEIGHT,WARNCELLID,TYPE,NAME,COPYRIGHT,AGS,EWZ_AX_GEM,KRSID,KREIS,BLID',
  `g.1,304,816067092,8,Gemeinde Georgenthal,${BKG},16067092,7261,16067,Gotha,16`,
  `g.2,195,708311002,7,Freiburg-Ost mit Schwarzwald,${FREIBURG},08311000,231195,08311,Freiburg im Breisgau,08`,
  `g.3,195,708311001,7,Freiburg-West,${FREIBURG},08311000,231195,08311,Freiburg im Breisgau,08`,
  `g.4,618,809472138,8,Gemeinde Fichtelberg,${BKG},09472138,1793,09472,Bayreuth,09`,
  `g.5,721,809777171,8,Mitgliedsgemeinde in Verwaltungsgemeinschaft Stötten a. Auerberg,${BKG},09777171,1890,09777,Ostallgäu,09`,
  `g.6,157,807332034,8,Gemeinde Lindenberg,${BKG},07332034,1058,07332,Bad Dürkheim,07`,
];

/** Rows of `dwd:VG250_Gemeinden`, which has none for Georgenthal in its present extent. */
const MUNICIPALITIES = [
  'FID,AGS,GF,GEN,BEZ,KREIS,LON_DEZ,LAT_DEZ',
  'm.1,09777171,4,Stötten a. Auerberg,Gemeinde,Ostallgäu,10.6887,47.737',
  'm.2,09472138,4,Fichtelberg,Gemeinde,Bayreuth,11.8511,49.9994',
  'm.3,08311000,4,Freiburg im Breisgau,Stadt,Freiburg im Breisgau,7.8499,47.9948',
  'm.4,07332034,4,Lindenberg,Gemeinde,Bad Dürkheim,8.0969,49.3813',
];

type Ring = readonly (readonly [longitude: number, latitude: number])[];

/** A closed square with its south-western corner at these coordinates. */
const square = (longitude: number, latitude: number, degrees: number): Ring => [
  [longitude, latitude],
  [longitude + degrees, latitude],
  [longitude + degrees, latitude + degrees],
  [longitude, latitude + degrees],
  [longitude, latitude],
];

const polygon = (...rings: readonly Ring[]) => ({ coordinates: rings, type: 'Polygon' });

/** Outlines by cell. Every cell not listed is a square of 0.2° around 10.1, 50.1. */
const OUTLINES: Readonly<Record<string, unknown>> = {
  // 0.4° wide, without its south-western quarter: (16 · 8.2 - 4 · 8.1) / 12, and the same way north.
  '708311001': polygon(square(8, 48, 0.4), square(8, 48, 0.2)),
  // The same, with each ring drawn the other way round.
  '708311002': polygon(square(8, 48, 0.4).toReversed(), square(8, 48, 0.2).toReversed()),
  // Two parts: (1 · 10.05 + 4 · 11.1) / 5 and (1 · 50.05 + 4 · 50.1) / 5.
  '816067092': {
    coordinates: [[square(10, 50, 0.1)], [square(11, 50, 0.2)]],
    type: 'MultiPolygon',
  },
};

interface Layers {
  readonly cells?: readonly string[];
  readonly municipalities?: readonly string[];
  readonly outlines?: Readonly<Record<string, unknown>>;
}

/** The parameters of a request, which stand in the address or, when they are long, in a form. */
async function parametersOf(request: Request): Promise<URLSearchParams> {
  const { searchParams } = new URL(request.url);
  return request.method === 'POST' ? new URLSearchParams(await request.text()) : searchParams;
}

const answerLayer =
  ({ cells = CELLS, municipalities = MUNICIPALITIES, outlines = OUTLINES }: Layers): Answer =>
  async (request) => {
    const parameters = await parametersOf(request);
    const filter = parameters.get('CQL_FILTER') ?? '';
    if (parameters.get('propertyName') === 'WARNCELLID,SHAPE') {
      const ids = /^WARNCELLID IN \((.+)\)$/.exec(filter)?.[1]?.split(',') ?? [];
      return featuresAnswer(
        ...ids.map((id) => ({
          geometry: id in outlines ? outlines[id] : polygon(square(10, 50, 0.2)),
          properties: { WARNCELLID: Number(id) },
        })),
      );
    }
    switch (parameters.get('typeNames')) {
      case 'dwd:Warngebiete_Gemeinden':
        return csvAnswer(...cells);
      case 'dwd:VG250_Gemeinden':
        return filter === 'GF=4' ? csvAnswer(...municipalities) : htmlPage(400);
      default:
        return htmlPage(404);
    }
  };

const logged: string[] = [];
beforeEach(() => {
  vi.resetModules();
  vi.mocked(writeFile).mockClear();
  vi.spyOn(console, 'log').mockImplementation((line: string) => {
    logged.push(line);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  logged.length = 0;
});

/** Runs the script. More answers are ready than it needs. */
async function run(layers: Layers = {}, stations: readonly string[] = STATION_ROWS): Promise<void> {
  // The script must never get at the real files.
  expect(vi.isMockFunction((await import('node:fs/promises')).writeFile)).toBe(true);
  dwd.answer(MAPS, ...Array.from({ length: 10 }, () => answerLayer(layers)));
  dwd.answer(STATION_LIST, stationListAnswer(stations));
  await import('../../scripts/update-places.js');
}

/** What was written, by the name of the file. */
const written = (): Record<string, string> =>
  Object.fromEntries(
    vi
      .mocked(writeFile)
      .mock.calls.map(([file, text]) => [String(file).split('/data/')[1], String(text)]),
  );

/** `latitude longitude` of each centre by the ids of its cells. */
const centres = (): Map<string, string> =>
  new Map(
    Array.from(
      readDelimited(written()['centres.csv'] ?? '', ',', ['CELLS', 'LAT_DEZ', 'LON_DEZ']),
      ({ CELLS: ids, LAT_DEZ, LON_DEZ }) => [ids, `${LAT_DEZ} ${LON_DEZ}`],
    ),
  );

describe('update-places', () => {
  it('writes both layers sorted by key, and the credit of quarters only', async () => {
    await run();
    expect(written()['warning-cells.csv']).toBe(`\
WARNCELLID,TYPE,NAME,AGS,KREIS,KRSID,BLID,EWZ_AX_GEM,MIN_HEIGHT,COPYRIGHT
708311001,7,Freiburg-West,08311000,Freiburg im Breisgau,08311,08,231195,195,${FREIBURG}
708311002,7,Freiburg-Ost mit Schwarzwald,08311000,Freiburg im Breisgau,08311,08,231195,195,${FREIBURG}
807332034,8,Gemeinde Lindenberg,07332034,Bad Dürkheim,07332,07,1058,157,
809472138,8,Gemeinde Fichtelberg,09472138,Bayreuth,09472,09,1793,618,
809777171,8,Mitgliedsgemeinde in Verwaltungsgemeinschaft Stötten a. Auerberg,09777171,Ostallgäu,09777,09,1890,721,
816067092,8,Gemeinde Georgenthal,16067092,Gotha,16067,16,7261,304,
`);
    expect(written()['municipalities.csv']).toBe(`\
AGS,GEN,BEZ,KREIS,LON_DEZ,LAT_DEZ
07332034,Lindenberg,Gemeinde,Bad Dürkheim,8.0969,49.3813
08311000,Freiburg im Breisgau,Stadt,Freiburg im Breisgau,7.8499,47.9948
09472138,Fichtelberg,Gemeinde,Bayreuth,11.8511,49.9994
09777171,Stötten a. Auerberg,Gemeinde,Ostallgäu,10.6887,47.737
`);
    expect(Object.keys(written()).toSorted()).toEqual([
      'centres.csv',
      'extracted-on.txt',
      'municipalities.csv',
      'warning-cells.csv',
    ]);
  });

  it('dates the extracted lists in UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T23:50:00Z') });
    try {
      await run();
      expect(written()['extracted-on.txt']).toBe('2026-12-30\n');
    } finally {
      vi.useRealTimers();
    }
  });

  it('finds the centre of gravity with a hole, drawn either way, and of two parts', async () => {
    await run();
    expect(centres().get('708311001')).toBe('48.2333 8.2333');
    expect(centres().get('708311002')).toBe('48.2333 8.2333');
    expect(centres().get('816067092')).toBe('50.09 10.89');
  });

  it('has a centre for every quarter, coast, lake and new municipality, and no other', async () => {
    await run();
    const ids = [...centres().keys()];
    // Three cells of towns, 8 coasts, 23 lakes, and the three parts of Lake Constance together.
    expect(ids).toHaveLength(35);
    expect(ids).toContain('208438000 208439000 208440000');
    expect(ids.filter((id) => /^[78]/.test(id))).toEqual(['708311001', '708311002', '816067092']);
    // Sea areas have no outline.
    expect(ids.filter((id) => id.startsWith('4'))).toEqual([]);
    expect(ids).toEqual(ids.toSorted((one, other) => one.localeCompare(other)));
  });

  it('quotes a name with a comma or quotes, so that it reads back the same', async () => {
    const name = 'Freiburg-"Ost", mit Schwarzwald';
    const cells = CELLS.map((row) =>
      row.replace('Freiburg-Ost mit Schwarzwald', `"${name.replaceAll('"', '""')}"`),
    );
    await run({ cells });
    const rows = readDelimited(written()['warning-cells.csv'] ?? '', ',', ['NAME', 'WARNCELLID']);
    expect(rows.find(({ WARNCELLID }) => WARNCELLID === '708311002')?.NAME).toBe(name);
  });

  it('says how many rows each file has, and no more while the names of stations are right', async () => {
    const { exitCode } = process;
    await run();
    expect(logged).toEqual([
      'data/warning-cells.csv: 6 rows',
      'data/municipalities.csv: 4 rows',
      'data/centres.csv: 35 rows',
    ]);
    expect(process.exitCode).toBe(exitCode);
  });

  it('says which names stations share with towns far away when those have changed', async () => {
    const { exitCode } = process;
    try {
      // Without Lindenberg, and with a station on the Brocken called like the town of Freiburg.
      const stations = STATION_ROWS.filter((row) => !row.includes('Lindenberg'));
      const brocken = STATION_ROWS[2].replace('Brocken', 'Freiburg').replace(';10453;', ';99999;');
      await run({}, [...stations, brocken]);
      expect(logged.at(-1)).toBe(
        'NAMES_OF_DISTANT_STATIONS should be: fichtelberg, freiburg, stoetten',
      );
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = exitCode;
    }
  });

  it('writes nothing when a cell has no outline', async () => {
    const outlines = { ...OUTLINES, '816067092': null };
    await expect(run({ outlines })).rejects.toThrow('A warning cell has no outline.');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('writes nothing when a layer lacks a column', async () => {
    const municipalities = ['FID,AGS,GF', 'm.1,09777171,4'];
    await expect(run({ municipalities })).rejects.toMatchObject({
      data: { column: 'GEN', reason: 'upstream_changed' },
    });
    expect(writeFile).not.toHaveBeenCalled();
  });
});
