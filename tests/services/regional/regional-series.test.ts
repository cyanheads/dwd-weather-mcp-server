/**
 * @fileoverview DWD's files of area averages: which one is read, that each value belongs to its region and year, files
 * that are damaged, how long a file is kept, the names of regions, ranks with ties, and means of reference periods.
 * @module tests/services/regional/regional-series.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReferencePeriod } from '@/services/climate/reference-periods.js';
import type { RegionalElement, RegionalSeries } from '@/services/regional/regional-series.js';
import { crlf, htmlPage } from '../../helpers/dwd-answers.js';
import { never, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  notModified,
  ownValue,
  REGIONS,
  regionalAddress,
  regionalAnswer,
  regionalFile,
  regionalLines,
  TITLE,
  YEARLY_RAIN,
  YEARLY_TEMPERATURE,
} from '../../helpers/regional-files.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with no file kept. */
let regional: typeof import('@/services/regional/regional-series.js');
beforeEach(async () => {
  vi.resetModules();
  regional = await import('@/services/regional/regional-series.js');
});

const YEAR = { kind: 'year' } as const;
const LIMITS = { requestMs: 20_000, totalMs: 30_000 };
const read = (call = startCall(LIMITS)) =>
  regional.getRegionalSeries('temperature', YEAR, call.deadline);

/** The column of a region by the name in the header line. */
const columnOf = (header: string) => ({ combined: false, header, name: header });
const yearsBetween = (first: number, last: number) =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index);

describe('the file of an element and period', () => {
  /** Folder and short name as in § 11 of the design. */
  const FILES: readonly [RegionalElement, folder: string, code: string][] = [
    ['temperature', 'air_temperature_mean', 'tm'],
    ['precipitation', 'precipitation', 'rr'],
    ['sunshine', 'sunshine_duration', 'sd'],
    ['ice_days', 'ice_days', 'txcs'],
    ['frost_days', 'frost_days', 'tnas'],
    ['summer_days', 'summer_days', 'txas'],
    ['hot_days', 'hot_days', 'txbs'],
    ['tropical_nights', 'tropical_nights_tminGE20', 'tnes'],
    ['wet_days_10mm', 'precipGE10mm_days', 'rrsfs'],
    ['wet_days_20mm', 'precipGE20mm_days', 'rrsgs'],
  ];

  it.each(FILES)('of %s for years is in %s as %s', async (element, folder, code) => {
    dwd.answer(
      regionalAddress(`annual/${folder}/regional_averages_${code}_year.txt`),
      regionalAnswer(regionalFile({ first: 1951 })),
    );
    const { series } = await regional.getRegionalSeries(element, YEAR, startCall().deadline);
    expect(series).toMatchObject({ fileDate: '2026-12-02', firstYear: 1951, lastYear: 2025 });
  });

  it.each(
    FILES.slice(0, 3).flatMap(([element, folder, code]) => [
      ...(['spring', 'summer', 'autumn', 'winter'] as const).map(
        (season) =>
          [element, season, { kind: 'season', season }, `seasonal/${folder}`, code] as const,
      ),
      ...[1, 6, 10, 12].map(
        (month) =>
          [
            element,
            String(month).padStart(2, '0'),
            { kind: 'month', month },
            `monthly/${folder}`,
            code,
          ] as const,
      ),
    ]),
  )('of %s for %s has that in its name', async (element, period, asked, folder, code) => {
    dwd.answer(
      regionalAddress(`${folder}/regional_averages_${code}_${period}.txt`),
      regionalAnswer(regionalFile({ first: 1951, period })),
    );
    const { series } = await regional.getRegionalSeries(element, asked, startCall().deadline);
    expect(series.firstYear).toBe(1951);
  });
});

describe('the values of a file', () => {
  const ALL = yearsBetween(1881, 2025);

  it.each([
    ['as DWD writes it today', {}],
    ['with the regions the other way round', { columns: REGIONS.toReversed() }],
    ['with the year behind the regions', { columns: REGIONS.toReversed(), yearLast: true }],
    ['with a region that is new', { columns: ['Helgoland', ...REGIONS] }],
  ])('are those of their region and year in a file %s', async (_, layout) => {
    dwd.answer(YEARLY_TEMPERATURE, regionalAnswer(regionalFile(layout)));
    const { series } = await read();
    expect(series).toMatchObject({ firstYear: 1881, lastYear: 2025 });
    for (const region of REGIONS) {
      expect(regional.valuesOf(series, columnOf(region)), region).toEqual(
        ALL.map((year) => ownValue(region, year)),
      );
    }
  });

  it('can be negative, zero and whole numbers', async () => {
    const some: Record<number, string> = { 2023: '-10.97', 2024: '0.00', 2025: '7' };
    dwd.answer(
      YEARLY_TEMPERATURE,
      regionalAnswer(regionalFile({ valueAt: (_, year) => some[year] ?? 1 })),
    );
    const { series } = await read();
    expect(regional.valuesOf(series, columnOf('Hessen')).slice(-4)).toEqual([1, -10.97, 0, 7]);
  });

  it('may begin in 1961 and end in 2020, which every reference period needs', async () => {
    dwd.answer(
      YEARLY_TEMPERATURE,
      regionalAnswer(regionalFile({ first: 1961, last: 2020, valueAt: (_, year) => year - 1960 })),
    );
    const { series } = await read();
    const mean = (period: ReferencePeriod) =>
      regional.compareWithReference(0, series, {
        column: columnOf('Deutschland'),
        element: 'temperature',
        period,
      }).mean;
    // 1 to 30, 11 to 40, 21 to 50 and 31 to 60.
    expect(mean('1961-1990')).toBe(15.5);
    expect(mean('1971-2000')).toBe(25.5);
    expect(mean('1981-2010')).toBe(35.5);
    expect(mean('1991-2020')).toBe(45.5);
  });
});

describe('a damaged file', () => {
  it('is one with the mark DWD uses for a missing value', async () => {
    const gap = regionalFile({
      valueAt: (region, year) => (region === 'Hessen' && year === 1990 ? '-999.00' : 1),
    });
    dwd.answer(YEARLY_TEMPERATURE, regionalAnswer(gap));
    await expect(read()).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });

  const LINES = regionalLines();
  const whole = crlf(...LINES);
  /** The row of a year, and the file with other text in its place. */
  const at = (year: number) => 2 + year - 1881;
  const replaced = (index: number, ...lines: string[]) =>
    crlf(...LINES.toSpliced(index, 1, ...lines));
  const row = (year: number) => LINES[at(year)] ?? '';
  const ofRegion = (text: string) =>
    regionalFile({ valueAt: (region, year) => (region === 'Hessen' && year === 1990 ? text : 1) });
  const header = LINES[1] ?? '';

  it.each([
    ['a title without a date', replaced(0, TITLE.replace(/ erstellt am: \d+/, ''))],
    ['a title with a date in another form', replaced(0, TITLE.replace('20261202', '02.12.2026'))],
    ['no title', crlf(...LINES.slice(1))],
    ['a region that is missing', regionalFile({ columns: REGIONS.toSpliced(4, 1) })],
    ['a region under another name', replaced(1, header.replace('Thueringen;Deu', 'Thüringen;Deu'))],
    ['no column for the year', replaced(1, header.replace('Jahr;Jahr', 'Year;Year'))],
    ['a year that is missing', replaced(at(1990))],
    ['a year that comes twice', replaced(at(1990), row(1990), row(1990))],
    ['the newest year first', crlf(...LINES.slice(0, 2), ...LINES.slice(2).toReversed())],
    ['a year that is no number', replaced(at(1990), row(1990).replace('1990', 'MCMXC'))],
    ['a year without a value', ofRegion('')],
    ['a dash for a value', ofRegion('-')],
    ['a word for a value', ofRegion('n/a')],
    ['a decimal comma', ofRegion('8,45')],
    ['a value that is not finite', ofRegion('Infinity')],
    ['a value in another notation', ofRegion('1e1')],
    ['a row that lacks a value', replaced(at(1990), row(1990).replace(/[^;]*;$/, ''))],
    ['a row with one value too many', replaced(at(1990), `${row(1990)}8.45;`)],
    ['an end in the middle of a value', whole.slice(0, whole.indexOf('2003;year') + 40)],
    ['an end before the last line break', whole.slice(0, -2)],
    ['an end after the row of 2019', crlf(...LINES.slice(0, at(2020)))],
    ['a start in 1962', regionalFile({ first: 1962 })],
    ['no rows', crlf(...LINES.slice(0, 2))],
    ['nothing but a title', crlf(TITLE)],
    ['nothing at all', ''],
    ['bytes that are not UTF-8', undefined],
  ])('is refused as a changed layout: %s', async (_, text) => {
    const latin1 = Uint8Array.from(whole.replace('Gebiets', 'Gebi\u00e4ts'), (char) =>
      char.charCodeAt(0),
    );
    dwd.answer(
      YEARLY_TEMPERATURE,
      text === undefined ? new Response(latin1) : regionalAnswer(text),
    );
    await expect(read()).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed', source: 'regional_averages' },
    });
  });

  it('is told by what is wrong with it', async () => {
    dwd.answer(
      YEARLY_TEMPERATURE,
      regionalAnswer(regionalFile({ columns: REGIONS.toSpliced(4, 1) })),
      regionalAnswer(replaced(at(1990))),
      regionalAnswer(ofRegion('n/a')),
    );
    const messages: string[] = [];
    for (let time = 0; time < 3; time++) {
      messages.push(await read().then(String, ({ message }: Error) => message));
    }
    expect(messages[0]).toContain('Hessen');
    expect(messages[1]).toMatch(/1991.*1989/);
    expect(messages[2]).toContain('n/a');
  });

  it('is not kept, so the next call reads it again', async () => {
    dwd.answer(YEARLY_TEMPERATURE, regionalAnswer(ofRegion('')), regionalAnswer(whole));
    await expect(read()).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
    expect((await read()).series.lastYear).toBe(2025);
  });

  it('is not taken for a file when it is a page of the gateway', async () => {
    dwd.answer(YEARLY_TEMPERATURE, htmlPage(200), htmlPage(200));
    const call = track(read());
    await pass(1000);
    expect(call.error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('a file that was read', () => {
  const DAY_MS = 86_400_000;
  const answer = (last: number, etag?: string, title = TITLE) =>
    regionalAnswer(regionalFile({ last, title }), etag);
  const conditions = () => dwd.sent.map(({ request }) => request.headers.get('If-None-Match'));

  it('is asked for once a day', async () => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2024, '"one"'), answer(2025, '"two"'));
    await read();
    await pass(DAY_MS - 1);
    expect(await read()).toMatchObject({ series: { lastYear: 2024 }, stale: false });
    expect(dwd.sent).toHaveLength(1);
    await pass(1);
    expect(await read()).toMatchObject({ series: { lastYear: 2025 }, stale: false });
    expect(conditions()).toEqual([null, '"one"']);
  });

  it('is good for another day when DWD says it has not changed', async () => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2025, '"one"'), notModified(), notModified());
    const first = await read();
    await pass(DAY_MS);
    expect(await read()).toEqual({ series: first.series, stale: false });
    await pass(DAY_MS - 1);
    expect(await read()).toEqual({ series: first.series, stale: false });
    expect(dwd.sent).toHaveLength(2);
    await pass(1);
    await read();
    expect(conditions()).toEqual([null, '"one"', '"one"']);
  });

  it('is read whole again when DWD gave it no ETag', async () => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2024), answer(2025));
    await read();
    await pass(DAY_MS);
    expect((await read()).series.lastYear).toBe(2025);
    expect(conditions()).toEqual([null, null]);
  });

  it('is read once for all who ask at the same time', async () => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2025));
    const all = await Promise.all([read(), read(), read()]);
    expect(all.map(({ series }) => series.lastYear)).toEqual([2025, 2025, 2025]);
  });

  it('is kept apart from every other element and period', async () => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2025));
    dwd.answer(YEARLY_RAIN, answer(2024));
    dwd.answer(
      regionalAddress('monthly/air_temperature_mean/regional_averages_tm_01.txt'),
      regionalAnswer(regionalFile({ last: 2026, period: '01' })),
    );
    const { deadline } = startCall(LIMITS);
    const lastYears = async () => [
      (await read()).series.lastYear,
      (await regional.getRegionalSeries('precipitation', YEAR, deadline)).series.lastYear,
      (await regional.getRegionalSeries('temperature', { kind: 'month', month: 1 }, deadline))
        .series.lastYear,
    ];
    expect(await lastYears()).toEqual([2025, 2024, 2026]);
    expect(await lastYears()).toEqual([2025, 2024, 2026]);
    expect(dwd.sent).toHaveLength(3);
  });

  it.each([
    ['answers with an error', () => new Response('', { status: 500 })],
    ['has the file no more', () => new Response('', { status: 404 })],
    ['sends a file with another layout', () => regionalAnswer('Gebietsmittel\r\n')],
  ])('is served as an old copy for up to 30 days when DWD %s', async (_, failure) => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2024, '"one"'), failure(), failure(), failure());
    await read();
    await pass(DAY_MS);
    expect(await read()).toMatchObject({ series: { lastYear: 2024 }, stale: true });
    await pass(29 * DAY_MS - 1);
    expect(await read()).toMatchObject({ series: { lastYear: 2024 }, stale: true });
    await pass(1);
    await expect(read()).rejects.toMatchObject({ data: { source: 'regional_averages' } });
  });

  it('is new again once DWD answers', async () => {
    dwd.answer(
      YEARLY_TEMPERATURE,
      answer(2024, '"one"'),
      new Response('', { status: 500 }),
      answer(2025, '"two"'),
    );
    await read();
    await pass(DAY_MS);
    expect((await read()).stale).toBe(true);
    expect(await read()).toMatchObject({ series: { lastYear: 2025 }, stale: false });
  });

  it('must have been read before DWD can call it unchanged', async () => {
    dwd.answer(YEARLY_TEMPERATURE, notModified());
    await expect(read()).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });

  it('is served as an old copy when DWD does not answer within the 20 s of a request', async () => {
    dwd.answer(YEARLY_TEMPERATURE, answer(2025, '"one"'), never, never);
    await read();
    await pass(DAY_MS);
    const call = track(read());
    await pass(19_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value).toMatchObject({ series: { lastYear: 2025 }, stale: true });
    // The load itself has a minute.
    await pass(40_000);
  });
});

describe('the regions a text stands for', () => {
  const found = (text: string) =>
    regional.findRegions(text)?.map(({ column, name }) => [name, column.name, column.combined]);

  it.each([
    ['BW', 'Baden-Württemberg', 'Baden-Württemberg', 'Baden-Württemberg'],
    ['BY', 'Bayern', 'Bavaria', 'Bayern'],
    ['BE', 'Berlin', 'Berlin', 'Brandenburg/Berlin'],
    ['BB', 'Brandenburg', 'Brandenburg', 'Brandenburg'],
    ['HB', 'Bremen', 'Bremen', 'Niedersachsen/Hamburg/Bremen'],
    ['HH', 'Hamburg', 'Hamburg', 'Niedersachsen/Hamburg/Bremen'],
    ['HE', 'Hessen', 'Hesse', 'Hessen'],
    ['MV', 'Mecklenburg-Vorpommern', 'Mecklenburg-Western Pomerania', 'Mecklenburg-Vorpommern'],
    ['NI', 'Niedersachsen', 'Lower Saxony', 'Niedersachsen'],
    ['NW', 'Nordrhein-Westfalen', 'North Rhine-Westphalia', 'Nordrhein-Westfalen'],
    ['RP', 'Rheinland-Pfalz', 'Rhineland-Palatinate', 'Rheinland-Pfalz'],
    ['SL', 'Saarland', 'Saarland', 'Saarland'],
    ['SN', 'Sachsen', 'Saxony', 'Sachsen'],
    ['ST', 'Sachsen-Anhalt', 'Saxony-Anhalt', 'Sachsen-Anhalt'],
    ['SH', 'Schleswig-Holstein', 'Schleswig-Holstein', 'Schleswig-Holstein'],
    ['TH', 'Thüringen', 'Thuringia', 'Thüringen'],
  ])('are, for %s, %s or %s, that state as published', (code, german, english, published) => {
    const expected = [[german, published, published.includes('/')]];
    for (const text of [code, code.toLowerCase(), `DE-${code}`, german, english]) {
      expect(found(text), text).toEqual(expected);
    }
    // As a word processor and a file name on a Mac write it.
    expect(found(` \u201e${german.replace('-', '\u2013')}\u201c `)).toEqual(expected);
    expect(found(german.normalize('NFD'))).toEqual(expected);
    expect(found(`${english}, Germany`)).toEqual(expected);
  });

  it.each(['Germany', 'germany', 'Deutschland', 'DEUTSCHLAND', 'DE', ' de '])(
    'are Germany for %j',
    (text) => {
      expect(found(text)).toEqual([['Deutschland', 'Deutschland', false]]);
    },
  );

  it.each([
    'all',
    'All',
    'ALL',
    ' all ',
    '"all"',
    '\u201call\u201d',
    'all states',
    'alle',
    'alle Bundesl\u00e4nder',
  ])('are Germany and then the 16 states by name for %j', (text) => {
    expect(found(text)).toEqual([
      ['Deutschland', 'Deutschland', false],
      ['Baden-Württemberg', 'Baden-Württemberg', false],
      ['Bayern', 'Bayern', false],
      ['Berlin', 'Brandenburg/Berlin', true],
      ['Brandenburg', 'Brandenburg', false],
      ['Bremen', 'Niedersachsen/Hamburg/Bremen', true],
      ['Hamburg', 'Niedersachsen/Hamburg/Bremen', true],
      ['Hessen', 'Hessen', false],
      ['Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern', false],
      ['Niedersachsen', 'Niedersachsen', false],
      ['Nordrhein-Westfalen', 'Nordrhein-Westfalen', false],
      ['Rheinland-Pfalz', 'Rheinland-Pfalz', false],
      ['Saarland', 'Saarland', false],
      ['Sachsen', 'Sachsen', false],
      ['Sachsen-Anhalt', 'Sachsen-Anhalt', false],
      ['Schleswig-Holstein', 'Schleswig-Holstein', false],
      ['Thüringen', 'Thüringen', false],
    ]);
  });

  it.each([
    [
      'Brandenburg/Berlin',
      [
        'Brandenburg/Berlin',
        'Berlin/Brandenburg',
        'BB/BE',
        'Berlin / Brandenburg',
        'be/Brandenburg',
        'Berlin-Brandenburg',
        'Berlin und Brandenburg',
        'Brandenburg and Berlin',
        'Berlin, Brandenburg',
      ],
    ],
    [
      'Niedersachsen/Hamburg/Bremen',
      [
        'Niedersachsen/Hamburg/Bremen',
        'Niedersachsen/Bremen/Hamburg',
        'Hamburg/Niedersachsen/Bremen',
        'Hamburg/Bremen/Niedersachsen',
        'Bremen/Niedersachsen/Hamburg',
        'Bremen/Hamburg/Niedersachsen',
        'HH/HB/NI',
        'Lower Saxony/Hamburg/Bremen',
        'Niedersachsen, Hamburg, Bremen',
        'Niedersachsen, Hamburg und Bremen',
        'Lower Saxony, Hamburg & Bremen',
      ],
    ],
    [
      'Thüringen/Sachsen-Anhalt',
      [
        'Thüringen/Sachsen-Anhalt',
        'Sachsen-Anhalt/Thüringen',
        'Thu\u0308ringen/Sachsen\u2013Anhalt',
        'Thueringen/Sachsen-Anhalt',
        'Thuringia/Saxony-Anhalt',
        'ST/TH',
      ],
    ],
  ])('are %s for its states joined in any order and spelling', (name, texts) => {
    for (const text of texts) expect(found(text), text).toEqual([[name, name, true]]);
  });

  it.each([
    ['two states DWD does not join', 'Bayern/Hessen'],
    ['the same with a comma', 'Bayern, Hessen'],
    ['a part of three that DWD joins', 'Hamburg/Bremen'],
    ['a state and the one it is joined with twice', 'Berlin/Brandenburg/Brandenburg'],
    ['a state joined with itself', 'Thüringen/Thüringen'],
    ['a state and a town', 'Brandenburg/Potsdam'],
    ['two towns', 'Potsdam/Cottbus'],
    ['a town', 'Freiburg im Breisgau'],
    ['a town with the name of a state in it', 'Brandenburg an der Havel'],
    ['a part of a state', 'Oberbayern'],
    ['a state of another country', 'Bayern, Österreich'],
    ['a slash', '/'],
    ['a name of an object', 'constructor'],
    ['no letter', '\u2013'],
  ])('are none for %s', (_, text) => {
    expect(found(text)).toBeUndefined();
  });
});

describe('the rank of a year', () => {
  const HESSEN = columnOf('Hessen');
  const seriesOf = (...values: number[]): RegionalSeries => ({
    fileDate: '2026-12-02',
    firstYear: 1882,
    lastYear: 1881 + values.length,
    values: new Map([
      ['Bayern', values.map(() => 99)],
      ['Hessen', values],
    ]),
  });
  const ranked = (values: number[], order: 'highest' | 'lowest') =>
    regional
      .rankYears(seriesOf(...values), HESSEN, order)
      .map(({ rank, value, year }) => [rank, year, value]);

  it('is shared by equal values, and the next one counts all before it', () => {
    const values = [3, 5, 5, 1, 3, 5, 0, 1, 4];
    expect(ranked(values, 'highest')).toEqual([
      [1, 1883, 5],
      [1, 1884, 5],
      [1, 1887, 5],
      [4, 1890, 4],
      [5, 1882, 3],
      [5, 1886, 3],
      [7, 1885, 1],
      [7, 1889, 1],
      [9, 1888, 0],
    ]);
    expect(ranked(values, 'lowest')).toEqual([
      [1, 1888, 0],
      [2, 1885, 1],
      [2, 1889, 1],
      [4, 1882, 3],
      [4, 1886, 3],
      [6, 1890, 4],
      [7, 1883, 5],
      [7, 1884, 5],
      [7, 1887, 5],
    ]);
  });

  it('compares numbers, not their digits, on both sides of zero', () => {
    const values = [-2.5, 10.03, 9.94, -10.97, 0];
    expect(ranked(values, 'highest').map(([, , value]) => value)).toEqual([
      10.03, 9.94, 0, -2.5, -10.97,
    ]);
    expect(ranked(values, 'lowest').map(([rank, year]) => [rank, year])).toEqual([
      [1, 1885],
      [2, 1882],
      [3, 1886],
      [4, 1884],
      [5, 1883],
    ]);
  });

  it('is 1 for every year when all are equal', () => {
    expect(ranked([0, 0, 0], 'lowest')).toEqual([
      [1, 1882, 0],
      [1, 1883, 0],
      [1, 1884, 0],
    ]);
  });

  it('leaves the values of the series in the order of the years', () => {
    const series = seriesOf(1, 3, 2);
    regional.rankYears(series, HESSEN, 'highest');
    expect(regional.valuesOf(series, HESSEN)).toEqual([1, 3, 2]);
  });
});
