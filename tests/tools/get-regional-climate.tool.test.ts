/**
 * @fileoverview `dwd_get_regional_climate` through its whole contract: answers counted by hand from DWD's files, the
 * column of each state, which period and year are read, comparisons with the reference periods, ranks and pages, every
 * declared error, and the text of a result read back against its structured content.
 * @module tests/tools/get-regional-climate.tool.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlPage } from '../helpers/dwd-answers.js';
import { delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import {
  BRANDENBURG_BERLIN_YEARS,
  GERMANY_JUNES,
  GERMANY_YEARS,
  ownValue,
  type RegionalFileInput,
  regionalAddress,
  regionalAnswer,
  regionalFile,
  SUMMER_RAIN,
  summerRainFile,
  YEARLY_RAIN,
  YEARLY_TEMPERATURE,
} from '../helpers/regional-files.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with no file kept. */
let tool: typeof import('@/mcp-server/tools/definitions/get-regional-climate.tool.js')['getRegionalClimate'];
async function startTool(): Promise<void> {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-regional-climate.tool.js'))
    .getRegionalClimate;
}
beforeEach(startTool);
afterEach(() => {
  vi.unstubAllEnvs();
});

type Input = z.input<(typeof tool)['input']>;

async function call(input: Input, signal?: AbortSignal) {
  const { content, isError, structuredContent } = await runToolContract(tool, input, {
    ...(signal && { context: { signal } }),
  });
  const [text = '', trailer = ''] = content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return { data: structuredContent as Record<string, any>, isError, text, trailer };
}

/** An answer. An error fails the test. */
async function get(input: Input) {
  const result = await call(input);
  expect(result.isError, result.text).toBeFalsy();
  return result;
}

function errorIn({ data, isError, text }: Awaited<ReturnType<typeof call>>) {
  expect(isError, text).toBe(true);
  const { code, data: details, message } = data.error;
  // Both surfaces name the error.
  expect(text).toMatch(new RegExp(`\\(reason ${details.reason}[ )]`));
  return { code, details, hint: details.recovery?.hint, message, reason: details.reason };
}
const errorOf = async (input: Input) => errorIn(await call(input));

const WINTER = regionalAddress('seasonal/air_temperature_mean/regional_averages_tm_winter.txt');
const SUMMER = regionalAddress('seasonal/air_temperature_mean/regional_averages_tm_summer.txt');
const JUNE = regionalAddress('monthly/air_temperature_mean/regional_averages_tm_06.txt');
const HOT_DAYS = regionalAddress('annual/hot_days/regional_averages_txbs_year.txt');

const serve = (address: string, file?: RegionalFileInput): void =>
  dwd.answer(address, regionalAnswer(regionalFile(file)));
/** The yearly temperatures of Germany, or other values in their place, with 0 for every other region. */
const serveGermany = (address: string, valueIn: (year: number) => number, file = {}): void =>
  serve(address, {
    valueAt: (region, year) => (region === 'Deutschland' ? valueIn(year) : 0),
    ...file,
  });

/** The files of January to a month. */
function serveMonths(
  last: number,
  fileOf: (month: number) => RegionalFileInput,
  element = 'air_temperature_mean/regional_averages_tm',
): void {
  for (let month = 1; month <= last; month++) {
    const period = String(month).padStart(2, '0');
    serve(regionalAddress(`monthly/${element}_${period}.txt`), { period, ...fileOf(month) });
  }
}

const DATA =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const NOT_ALONE =
  'DWD does not publish Berlin, Hamburg or Bremen on their own: Berlin is in Brandenburg/Berlin, Hamburg and Bremen are in Niedersachsen/Hamburg/Bremen.';

describe('what DWD has published', () => {
  const DRY_SUMMERS: Input = {
    element: 'precipitation',
    order: 'lowest',
    reference_periods: ['1991-2020', '1961-1990'],
    region: 'all',
    season: 'summer',
  };

  it('gives the summer of 2018 for every state, the driest since 1881 in Saxony-Anhalt', async () => {
    dwd.answer(SUMMER_RAIN, regionalAnswer(summerRainFile()));
    const { data } = await get({ ...DRY_SUMMERS, year: 2018 });
    expect(data).toMatchObject({
      attribution: [DATA],
      element: 'precipitation',
      file_date: '2026-09-02',
      first_year: 1881,
      last_complete_year: 2026,
      order: 'lowest',
      period: 'season',
      ranking: [],
      season: 'summer',
      unit: 'mm',
      year: 2018,
    });
    const rows = data.regions.map((region: Record<string, any>) => [
      region.name,
      region.published_as,
      region.value,
      region.rank,
      ...region.references.map(({ percent_of_normal }: Record<string, any>) => percent_of_normal),
    ]);
    // Ranks and percentages were counted from the same file with exact fractions.
    expect(rows).toEqual([
      ['Deutschland', 'Deutschland', 129.4, 2, 54, 54],
      ['Baden-Württemberg', 'Baden-Württemberg', 164.6, 5, 59, 56],
      ['Bayern', 'Bayern', 201.4, 7, 65, 64],
      ['Berlin', 'Brandenburg/Berlin', 109.6, 5, 57, 62],
      ['Brandenburg', 'Brandenburg', 109.6, 5, 57, 62],
      ['Bremen', 'Niedersachsen/Hamburg/Bremen', 103.2, 2, 46, 47],
      ['Hamburg', 'Niedersachsen/Hamburg/Bremen', 103.2, 2, 46, 47],
      ['Hessen', 'Hessen', 89.8, 2, 42, 40],
      ['Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern', 110.2, 5, 55, 59],
      ['Niedersachsen', 'Niedersachsen', 102.7, 2, 46, 47],
      ['Nordrhein-Westfalen', 'Nordrhein-Westfalen', 115, 3, 48, 48],
      ['Rheinland-Pfalz', 'Rheinland-Pfalz', 121.2, 9, 59, 56],
      ['Saarland', 'Saarland', 158.5, 23, 75, 70],
      ['Sachsen', 'Sachsen', 103.4, 2, 43, 47],
      ['Sachsen-Anhalt', 'Sachsen-Anhalt', 67.9, 1, 37, 39],
      ['Schleswig-Holstein', 'Schleswig-Holstein', 117.5, 4, 49, 53],
      ['Thüringen', 'Thüringen', 86.8, 1, 40, 41],
    ]);
    const driest = data.regions[14];
    expect(driest).toEqual({
      name: 'Sachsen-Anhalt',
      of: 146,
      published_as: 'Sachsen-Anhalt',
      rank: 1,
      references: [
        {
          difference: -116.8,
          difference_unit: 'mm',
          mean: 184.7,
          method: expect.stringMatching(/average.* 30 summer values from 1991 to 2020/),
          percent_of_normal: 37,
          period: '1991-2020',
        },
        {
          difference: -106.1,
          difference_unit: 'mm',
          mean: 174,
          method: expect.stringMatching(/average.* 30 summer values from 1961 to 1990/),
          percent_of_normal: 39,
          period: '1961-1990',
        },
      ],
      value: 67.9,
    });
  });

  it.each([
    [2003, [153, 7, 64, 64], [115.8, 8, 63, 67]],
    [2022, [142.9, 5, 59, 60], [96.3, 5, 52, 55]],
  ])('gives the dry summer of %i in Germany and Saxony-Anhalt', async (year, germany, anhalt) => {
    dwd.answer(SUMMER_RAIN, regionalAnswer(summerRainFile()));
    const { data } = await get({ ...DRY_SUMMERS, year });
    const summary = ({ rank, references, value }: Record<string, any>) => [
      value,
      rank,
      ...references.map(({ percent_of_normal }: Record<string, any>) => percent_of_normal),
    ];
    expect(summary(data.regions[0])).toEqual(germany);
    expect(summary(data.regions[14])).toEqual(anhalt);
  });

  it('gives the driest summers of Germany in order', async () => {
    dwd.answer(SUMMER_RAIN, regionalAnswer(summerRainFile()));
    const { data } = await get({ ...DRY_SUMMERS, limit: 4, region: 'Germany' });
    expect(data.ranking).toEqual([
      { rank: 1, value: 123.9, year: 1911 },
      { rank: 2, value: 129.4, year: 2018 },
      { rank: 3, value: 133, year: 1904 },
      { rank: 4, value: 138.2, year: 1976 },
    ]);
    // The newest summer is 2026, whose year has not ended.
    expect(data).toMatchObject({ regions: [{ rank: 12, value: 170.1 }], year: 2026 });
  });

  // Binary fractions add up to 239.7499…; 81 of 2,516 means in 37 of DWD's files end in such a half.
  it('gives 239.75 mm, the mean of the German summers from 1981 to 2010, as 239.8', async () => {
    dwd.answer(SUMMER_RAIN, regionalAnswer(summerRainFile()));
    const { data } = await get({
      element: 'precipitation',
      reference_periods: ['1981-2010'],
      season: 'summer',
      year: 2018,
    });
    // 129.4 mm fell in 2018: 110.35 less than the mean, and 53.97 % of it.
    expect(data.regions[0].references[0]).toMatchObject({
      difference: -110.4,
      mean: 239.8,
      percent_of_normal: 54,
    });
  });

  const serveYears = () =>
    serve(YEARLY_TEMPERATURE, {
      valueAt: (region, year) =>
        (region === 'Deutschland' ? GERMANY_YEARS : BRANDENBURG_BERLIN_YEARS)[year - 1881] ?? '',
    });

  it('gives 2024 as the warmest year of Germany and 2025 as the 8th of 145', async () => {
    serveYears();
    const { data } = await get({ year: 2025 });
    expect(data).toEqual({
      attribution: [DATA],
      cap: 10,
      element: 'temperature',
      file_date: '2026-12-02',
      first_year: 1881,
      last_complete_year: 2025,
      next_offset: 10,
      order: 'highest',
      period: 'year',
      ranking: [
        { rank: 1, value: 10.89, year: 2024 },
        { rank: 2, value: 10.63, year: 2023 },
        { rank: 3, value: 10.52, year: 2022 },
        { rank: 4, value: 10.45, year: 2018 },
        { rank: 5, value: 10.43, year: 2020 },
        { rank: 6, value: 10.33, year: 2014 },
        { rank: 7, value: 10.28, year: 2019 },
        { rank: 8, value: 10.03, year: 2025 },
        { rank: 9, value: 9.94, year: 2015 },
        { rank: 10, value: 9.87, year: 2000 },
      ],
      regions: [
        {
          name: 'Deutschland',
          of: 145,
          published_as: 'Deutschland',
          rank: 8,
          references: [
            {
              difference: 0.73,
              difference_unit: 'K',
              mean: 9.3,
              method: expect.stringMatching(/average.* 30 yearly values from 1991 to 2020/),
              period: '1991-2020',
            },
          ],
          value: 10.03,
        },
      ],
      shown: 10,
      totalCount: 145,
      truncated: true,
      unit: '°C',
      year: 2025,
    });
  });

  it('gives Berlin in 2025 as what it is, the average of Brandenburg and Berlin', async () => {
    serveYears();
    const { data } = await get({ region: 'Berlin', year: 2025 });
    expect(data).toMatchObject({
      notice: 'DWD publishes Berlin only together as Brandenburg/Berlin.',
      regions: [
        {
          name: 'Berlin',
          of: 145,
          published_as: 'Brandenburg/Berlin',
          rank: 12,
          references: [{ difference: 0.62, mean: 9.69 }],
          value: 10.31,
        },
      ],
    });
  });

  it('gives June 2026 as the second warmest after 2019', async () => {
    serveGermany(JUNE, (year) => GERMANY_JUNES[year - 1881] ?? 0, { last: 2026, period: '06' });
    const { data } = await get({ limit: 2, month: 6, year: 2026 });
    expect(data).toMatchObject({
      month: 6,
      period: 'month',
      ranking: [
        { rank: 1, value: 19.78, year: 2019 },
        { rank: 2, value: 19.39, year: 2026 },
      ],
      regions: [
        { of: 146, rank: 2, references: [{ difference: 3.04, mean: 16.35 }], value: 19.39 },
      ],
      year: 2026,
    });
    expect(data).not.toHaveProperty('season');
  });
});

describe('the value of a region', () => {
  /** What people send, the name in the result, the region as published, and the column in the file. */
  const STATES = [
    ['Deutschland', 'Deutschland', 'Deutschland', 'Deutschland'],
    ['Baden-Württemberg', 'Baden-Württemberg', 'Baden-Württemberg', 'Baden-Wuerttemberg'],
    ['Bavaria', 'Bayern', 'Bayern', 'Bayern'],
    ['BE', 'Berlin', 'Brandenburg/Berlin', 'Brandenburg/Berlin'],
    ['Brandenburg', 'Brandenburg', 'Brandenburg', 'Brandenburg'],
    ['Bremen', 'Bremen', 'Niedersachsen/Hamburg/Bremen', 'Niedersachsen/Hamburg/Bremen'],
    ['HH', 'Hamburg', 'Niedersachsen/Hamburg/Bremen', 'Niedersachsen/Hamburg/Bremen'],
    ['Hesse', 'Hessen', 'Hessen', 'Hessen'],
    ['MV', 'Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern'],
    ['Lower Saxony', 'Niedersachsen', 'Niedersachsen', 'Niedersachsen'],
    ['NRW', 'Nordrhein-Westfalen', 'Nordrhein-Westfalen', 'Nordrhein-Westfalen'],
    ['Rheinland–Pfalz', 'Rheinland-Pfalz', 'Rheinland-Pfalz', 'Rheinland-Pfalz'],
    ['Saarland', 'Saarland', 'Saarland', 'Saarland'],
    ['Sachsen', 'Sachsen', 'Sachsen', 'Sachsen'],
    ['Saxony-Anhalt', 'Sachsen-Anhalt', 'Sachsen-Anhalt', 'Sachsen-Anhalt'],
    ['schleswig holstein', 'Schleswig-Holstein', 'Schleswig-Holstein', 'Schleswig-Holstein'],
    ['Thu\u0308ringen', 'Thüringen', 'Thüringen', 'Thueringen'],
  ] as const;

  it('is that of its own column and year, alone and beside all others', async () => {
    serve(YEARLY_TEMPERATURE);
    const { data } = await get({ region: 'all', year: 2003 });
    const beside = data.regions;
    expect(beside).toHaveLength(17);
    for (const [index, [region, name, published, column]] of STATES.entries()) {
      const alone = (await get({ limit: 1, region, year: 2003 })).data;
      expect(alone.regions, region).toEqual([beside[index]]);
      expect(alone.regions[0], region).toMatchObject({
        name,
        published_as: published,
        value: ownValue(column, 2003),
      });
      // Values rise with the years, so the newest is the highest.
      expect(alone.ranking, region).toEqual([
        { rank: 1, value: ownValue(column, 2025), year: 2025 },
      ]);
    }
    expect(dwd.sent).toHaveLength(1);
  });

  it.each([
    ['Berlin/Brandenburg', 'Brandenburg/Berlin', 'Brandenburg/Berlin'],
    ['Bremen/Hamburg/Lower Saxony', 'Niedersachsen/Hamburg/Bremen', 'Niedersachsen/Hamburg/Bremen'],
    ['ST/TH', 'Thüringen/Sachsen-Anhalt', 'Thueringen/Sachsen-Anhalt'],
  ])('is that of the combination for %s, without a notice', async (region, name, column) => {
    serve(YEARLY_TEMPERATURE);
    const { data } = await get({ region });
    expect(data.regions).toMatchObject([
      { name, published_as: name, value: ownValue(column, 2025) },
    ]);
    expect(data).not.toHaveProperty('notice');
  });

  it.each(['Berlin', 'Hamburg', 'Bremen'])(
    'of %s comes with a notice that it is not the state alone',
    async (state) => {
      serve(YEARLY_TEMPERATURE);
      const { data, text, trailer } = await get({ region: state });
      const [{ published_as }] = data.regions;
      expect(published_as).toContain('/');
      expect(data.notice).toBe(`DWD publishes ${state} only together as ${published_as}.`);
      expect(trailer).toContain(data.notice);
      expect(text).toContain(published_as);
    },
  );

  it.each(['Brandenburg', 'Niedersachsen', 'Sachsen-Anhalt', 'Germany'])(
    'of %s, which has a column of its own, comes without one',
    async (region) => {
      serve(YEARLY_TEMPERATURE);
      const { data } = await get({ region });
      expect(data.regions[0].published_as).toBe(data.regions[0].name);
      expect(data).not.toHaveProperty('notice');
    },
  );

  it.each([undefined, '', '   '])('is that of Germany for the region %j', async (region) => {
    serve(YEARLY_TEMPERATURE);
    const { data } = await get({ ...(region !== undefined && { region }) });
    expect(data.regions.map(({ name }: { name: string }) => name)).toEqual(['Deutschland']);
  });
});

describe('the period', () => {
  /** Sent or not, and what is read then. `undefined` stands for the error. */
  const COMBINATIONS = [
    [{}, 'year'],
    [{ season: 'summer' }, 'season'],
    [{ month: 6 }, 'month'],
    [{ month: 6, season: 'summer' }, undefined],
    [{ period: 'year' }, 'year'],
    [{ period: 'year', season: 'summer' }, undefined],
    [{ month: 6, period: 'year' }, undefined],
    [{ month: 6, period: 'year', season: 'summer' }, undefined],
    [{ period: 'season' }, undefined],
    [{ period: 'season', season: 'summer' }, 'season'],
    [{ month: 6, period: 'season' }, undefined],
    [{ month: 6, period: 'season', season: 'summer' }, undefined],
    [{ period: 'month' }, undefined],
    [{ period: 'month', season: 'summer' }, undefined],
    [{ month: 6, period: 'month' }, 'month'],
    [{ month: 6, period: 'month', season: 'summer' }, undefined],
    [{ period: 'year_so_far', season: 'summer' }, undefined],
  ] as const;
  const NOT_AVAILABLE = {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Day counts exist for years only. For period season send season, for period month send month.',
    reason: 'period_not_available',
  };

  it.each(COMBINATIONS)('sent as %j is read as %s', async (input, expected) => {
    if (expected === undefined) {
      expect(await errorOf(input)).toMatchObject(NOT_AVAILABLE);
      expect(dwd.sent).toEqual([]);
      return;
    }
    serve(YEARLY_TEMPERATURE, { valueAt: () => 1 });
    serve(SUMMER, { period: 'summer', valueAt: () => 2 });
    serve(JUNE, { period: '06', valueAt: () => 3 });
    const { data } = await get(input);
    expect(data.period).toBe(expected);
    expect(data.regions[0].value).toBe({ month: 3, season: 2, year: 1 }[expected]);
    expect([data.season, data.month]).toEqual([
      expected === 'season' ? 'summer' : undefined,
      expected === 'month' ? 6 : undefined,
    ]);
    expect(dwd.sent).toHaveLength(1);
  });

  it.each(COMBINATIONS)('of a day count is a year or an error for %j', async (input, expected) => {
    const asked = { ...input, element: 'hot_days' } as const;
    if (expected === 'year') {
      serve(HOT_DAYS, { first: 1951 });
      expect((await get(asked)).data).toMatchObject({ first_year: 1951, period: 'year' });
    } else {
      expect(await errorOf(asked)).toMatchObject(NOT_AVAILABLE);
      expect(dwd.sent).toEqual([]);
    }
  });

  it.each([
    'ice_days',
    'frost_days',
    'summer_days',
    'hot_days',
    'tropical_nights',
    'wet_days_10mm',
    'wet_days_20mm',
  ] as const)('of %s is never a season or a month', async (element) => {
    for (const period of [
      { season: 'winter' as const },
      { month: 1 },
      { period: 'year_so_far' as const },
    ]) {
      const error = await errorOf({ element, ...period });
      expect(error).toMatchObject(NOT_AVAILABLE);
      expect(error.message).toContain(element);
    }
  });

  it('and the element are read whatever their case and separators, blank ones as not sent', async () => {
    serve(SUMMER_RAIN, { decimals: 1, period: 'summer' });
    serve(HOT_DAYS, { first: 1951 });
    const rain = { element: 'Niederschlag', order: 'LOWEST', period: ' Season ', season: 'SUMMER' };
    const blank = { element: 'Hot-Days', order: '', period: '', season: ' ' };
    expect((await get(rain as Input)).data).toMatchObject({
      element: 'precipitation',
      order: 'lowest',
      season: 'summer',
    });
    expect((await get(blank as Input)).data).toMatchObject({
      element: 'hot_days',
      order: 'highest',
      period: 'year',
    });
  });

  it.each<Input>([
    { month: 0 },
    { month: 13 },
    { month: 1.5 },
    { season: 'Sommerferien' },
    { element: 'wind_speed' },
  ])('or element that does not exist is refused: %j', async (input) => {
    expect((await call(input)).isError).toBe(true);
    expect(dwd.sent).toEqual([]);
  });
});

describe('the year', () => {
  const NOT_AVAILABLE = {
    code: JsonRpcErrorCode.ValidationError,
    hint: 'Choose a year between the first and last named in the message. DWD adds a year, season or month once it has ended. For temperature, precipitation and sunshine of a running year send period year_so_far, or period month and a month that is over.',
    reason: 'year_not_available',
  };

  it.each([
    [undefined, 2025],
    [2025, 2025],
    [1881, 1881],
    [1961, 1961],
  ])('sent as %s is %i', async (year, expected) => {
    serve(YEARLY_TEMPERATURE);
    const { data } = await get({ ...(year !== undefined && { year }) });
    expect(data).toMatchObject({
      first_year: 1881,
      last_complete_year: 2025,
      regions: [{ of: 145, rank: 2026 - expected, value: ownValue('Deutschland', expected) }],
      year: expected,
    });
  });

  it.each([1880, 2027, 1, 9999])('%i is refused with the years there are', async (year) => {
    serve(YEARLY_TEMPERATURE);
    const error = await errorOf({ region: 'all', year });
    expect(error).toMatchObject(NOT_AVAILABLE);
    for (const named of [1881, 2025, year]) expect(error.message).toContain(String(named));
    expect(dwd.sent).toHaveLength(1);
  });

  it('that has begun is refused as a whole one, and when none of its months is over', async () => {
    serve(YEARLY_TEMPERATURE);
    const asWhole = await errorOf({ period: 'year', year: 2026 });
    expect(asWhole).toMatchObject(NOT_AVAILABLE);
    expect(dwd.sent).toHaveLength(1);

    serveMonths(12, () => ({ last: 2025 }));
    const inJanuary = await errorOf({ year: 2026 });
    expect(inJanuary).toMatchObject(NOT_AVAILABLE);
    expect(inJanuary.message).toBe(asWhole.message);
  });

  it('of a winter is that of its January, so the first is 1882', async () => {
    serve(WINTER, { first: 1882, last: 2026, period: 'winter' });
    const { data } = await get({ order: 'lowest', season: 'winter', year: 1882 });
    expect(data).toMatchObject({
      first_year: 1882,
      last_complete_year: 2026,
      regions: [{ of: 145, rank: 1, value: ownValue('Deutschland', 1882) }],
    });
    expect((await get({ season: 'winter' })).data.year).toBe(2026);
    for (const year of [1881, 2027]) {
      const error = await errorOf({ season: 'winter', year });
      expect(error).toMatchObject(NOT_AVAILABLE);
      expect(error.message).toMatch(/1882.*2026.*January/);
    }
  });

  it('of a month can be later than the last whole year', async () => {
    serve(JUNE, { last: 2026, period: '06' });
    expect((await get({ month: 6 })).data).toMatchObject({ last_complete_year: 2026, year: 2026 });
  });

  it.each([0, -1, 2025.5, 10_000])('%d is no year at all', async (year) => {
    expect((await call({ year })).isError).toBe(true);
    expect(dwd.sent).toEqual([]);
  });
});

describe('a year so far', () => {
  /** Germany from January to November, from DWD's monthly files of 2 December 2026. */
  const MONTHS: Record<number, readonly number[]> = {
    2018: [3.72, -1.87, 2.36, 12.32, 16.03, 17.73, 20.29, 19.91, 15.09, 10.72, 5.21],
    2023: [3.62, 3.21, 5.74, 7.53, 13.08, 18.56, 18.72, 18.26, 17.29, 11.85, 5.63],
    2024: [1.5, 6.58, 7.48, 10.07, 15.05, 16.76, 18.81, 19.87, 15.41, 11.03, 5.14],
    2026: [-0.79, 2.77, 6.3, 9.17, 14.05, 19.39, 19.53, 19.74, 15.86, 10.62, 3.44],
  };
  /** 5 °C in every month of the other years. December 2026 is not over. */
  const serveNovember = () =>
    serveMonths(12, (month) => ({
      last: month === 12 ? 2025 : 2026,
      valueAt: (region, year) => (region === 'Deutschland' ? (MONTHS[year]?.[month - 1] ?? 5) : 1),
    }));

  it('answers for the running year when only that is sent, ranked among the same months', async () => {
    serve(YEARLY_TEMPERATURE);
    serveNovember();
    const { data, trailer } = await get({ limit: 5, year: 2026 });
    const expectedNotice =
      'DWD has no yearly value for 2026 yet, so the values are for January to November of each year.';
    // The eleven values of 2026 add up to 120.08, those of 2024 to 127.70, of 2023 to 123.49 and of 2018 to 121.51.
    // 29 years with 5 and one with 11.05 have the mean 156.05 / 30.
    expect(data).toMatchObject({
      file_date: '2026-12-02',
      first_year: 1881,
      last_complete_year: 2026,
      method:
        "DWD publishes no value for a year so far. This server computed those for January to November of every year, each the plain mean of the 11 monthly values that DWD publishes, as DWD's own yearly values follow from all twelve.",
      month: 11,
      notice: expectedNotice,
      period: 'year_so_far',
      ranking: [
        { rank: 1, value: 11.61, year: 2024 },
        { rank: 2, value: 11.23, year: 2023 },
        { rank: 3, value: 11.05, year: 2018 },
        { rank: 4, value: 10.92, year: 2026 },
        { rank: 5, value: 5, year: 1881 },
      ],
      regions: [
        {
          of: 146,
          rank: 4,
          references: [
            {
              difference: 5.72,
              difference_unit: 'K',
              mean: 5.2,
              method:
                'Plain average of the 30 January to November values from 1991 to 2020; the difference was computed before rounding.',
              period: '1991-2020',
            },
          ],
          value: 10.92,
        },
      ],
      year: 2026,
    });
    expect(trailer).toContain(expectedNotice);
  });

  it('uses the same notice in early January and for January alone, and updates the period description', async () => {
    expect(tool.input.shape.period.description).toContain(
      'year_so_far when only year is sent and DWD has no yearly value for it yet',
    );
    vi.setSystemTime(new Date('2027-01-02T09:00:00Z'));
    serve(YEARLY_TEMPERATURE);
    serveMonths(12, (month) => ({
      last: month === 1 ? 2026 : 2025,
      valueAt: () => 2,
    }));
    const { data, trailer } = await get({ year: 2026 });
    const expectedNotice =
      'DWD has no yearly value for 2026 yet, so the values are for January of each year.';
    expect(data).toMatchObject({
      month: 1,
      notice: expectedNotice,
      period: 'year_so_far',
      year: 2026,
    });
    expect(trailer).toContain(expectedNotice);
  });

  it.each(['year_so_far', 'Year to date', 'YTD'])(
    'is the newest one for the period %s, and any other year has the same months',
    async (period) => {
      serveNovember();
      const { data } = await get({ period } as Input);
      expect(data).toMatchObject({ month: 11, regions: [{ rank: 4, value: 10.92 }], year: 2026 });
      expect(data.notice).toBeUndefined();
      const earlier = await get({ period, year: 2018 } as Input);
      expect(earlier.data).toMatchObject({ month: 11, regions: [{ rank: 3, value: 11.05 }] });
    },
  );

  it('ends with the month asked for, whose files alone are read, and rain is added up', async () => {
    const rain = [10.1, 20.2, 30.4];
    serveMonths(
      3,
      (month) => ({
        decimals: 1,
        last: 2026,
        valueAt: (_, year) => (year === 2026 ? (rain[month - 1] ?? 0) : 20),
      }),
      'precipitation/regional_averages_rr',
    );
    const { data } = await get({ element: 'precipitation', month: 3, period: 'year_so_far' });
    expect(data).toMatchObject({
      method: expect.stringContaining(
        'January to March of every year, each the sum of the 3 monthly values',
      ),
      month: 3,
      regions: [
        {
          rank: 1,
          references: [{ difference: 0.7, mean: 60, percent_of_normal: 101 }],
          value: 60.7,
        },
      ],
      year: 2026,
    });
    expect(dwd.sent).toHaveLength(3);
  });

  it('can be January alone', async () => {
    serveMonths(1, () => ({ last: 2026, valueAt: () => 1 }));
    const { data } = await get({ month: 1, period: 'year_so_far' });
    expect(data.method).toContain(
      'for January of every year, each the plain mean of the one monthly',
    );
  });

  it('rounds a half away from zero, above it and below', async () => {
    // 1.00 and 1.01 have the mean 1.005, which no binary fraction holds.
    const sign = (region: string) => (region === 'Bayern' ? -1 : 1);
    serveMonths(2, (month) => ({ valueAt: (region) => sign(region) * (month === 1 ? 1 : 1.01) }));
    const meanOf = async (region: string) =>
      (await get({ month: 2, period: 'year_so_far', region })).data.regions[0].value;
    expect([await meanOf('Hessen'), await meanOf('Bayern')]).toEqual([1.01, -1.01]);
  });

  it('with all twelve months is the year as DWD publishes it', async () => {
    serve(YEARLY_TEMPERATURE);
    const whole = {
      period: 'year',
      regions: [{ value: ownValue('Deutschland', 2025) }],
      year: 2025,
    };
    const asked = await get({ month: 12, period: 'year_so_far' });
    expect(asked.data).toMatchObject(whole);
    expect(asked.data).not.toHaveProperty('method');
    expect(dwd.sent).toHaveLength(1);

    serveMonths(12, () => ({ valueAt: () => 1 }));
    expect((await get({ period: 'year_so_far' })).data).toMatchObject(whole);
  });

  it('is read for three elements at once, whose 36 files are more than may wait for DWD', async () => {
    const elements = {
      precipitation: 'precipitation/regional_averages_rr',
      sunshine: 'sunshine_duration/regional_averages_sd',
      temperature: 'air_temperature_mean/regional_averages_tm',
    } as const;
    for (const name of Object.values(elements)) {
      serveMonths(12, (month) => ({ first: 1951, last: month === 12 ? 2025 : 2026 }), name);
    }
    const names = Object.keys(elements) as (keyof typeof elements)[];
    const results = await Promise.all(
      names.map((element) => get({ element, period: 'year_so_far' })),
    );
    expect(results.map(({ data }) => [data.element, data.month, data.regions[0].of])).toEqual(
      names.map((element) => [element, 11, 76]),
    );
    expect(dwd.sent).toHaveLength(36);
  });
});

describe('the comparison with reference periods', () => {
  /**
   * 80 mm in each year to 1990, 100 mm after it and 107.5 mm in 2015, so the means are 100.25, 93.33, 86.67 and 80.
   * 2025 had 150 mm.
   */
  const rain = (year: number) =>
    year === 2025 ? 150 : year === 2015 ? 107.5 : year > 1990 ? 100 : 80;
  const RAIN = { element: 'precipitation' } as const;
  const compared = {
    '1961-1990': { difference: 70, mean: 80, percent_of_normal: 188, period: '1961-1990' },
    '1971-2000': { difference: 63.3, mean: 86.7, percent_of_normal: 173, period: '1971-2000' },
    '1981-2010': { difference: 56.7, mean: 93.3, percent_of_normal: 161, period: '1981-2010' },
    // 150 less the mean as shown would be 49.7.
    '1991-2020': { difference: 49.8, mean: 100.3, percent_of_normal: 150, period: '1991-2020' },
  } as const;
  type Period = keyof typeof compared;
  const referencesOf = async (periods?: readonly string[]) => {
    const { data } = await get({
      ...RAIN,
      ...(periods && { reference_periods: periods as Period[] }),
    });
    return data.regions[0].references;
  };

  it.each<[readonly string[] | undefined, readonly Period[]]>([
    [undefined, ['1991-2020']],
    [['1991-2020'], ['1991-2020']],
    [['1981-2010'], ['1981-2010']],
    [Array(5).fill('1991-2020'), ['1991-2020']],
    [['1971-2000'], ['1971-2000']],
    [['1961-1990'], ['1961-1990']],
    [
      ['1961-1990', '1991-2020', '1971-2000', '1981-2010'],
      ['1961-1990', '1991-2020', '1971-2000', '1981-2010'],
    ],
    [
      ['1961-1990', '1991-2020', '1961-1990'],
      ['1961-1990', '1991-2020'],
    ],
    [
      ['1961\u20131990', ' 1991 - 2020 '],
      ['1961-1990', '1991-2020'],
    ],
    [[], []],
  ])('is made for %j in the order asked for', async (sent, expected) => {
    serveGermany(YEARLY_RAIN, rain, { decimals: 1 });
    const references = await referencesOf(sent);
    expect(references).toEqual(
      expected.map((period) => ({
        ...compared[period],
        difference_unit: 'mm',
        method: expect.stringContaining(`from ${period.replace('-', ' to ')}`),
      })),
    );
  });

  it.each([[['1951-1980']], [['1991-2020', '']]])('is refused for %j', async (periods) => {
    expect((await call({ reference_periods: periods as Period[] })).isError).toBe(true);
    expect(dwd.sent).toEqual([]);
  });

  it('rounds a mean of 8.105 °C up like any other half', async () => {
    serveGermany(YEARLY_TEMPERATURE, (year) => (year % 2 === 0 ? 8.1 : 8.11));
    const { data } = await get({});
    expect(data.regions[0].references[0].mean).toBe(8.11);
  });

  it('rounds a half below zero away from it, and gives no minus zero', async () => {
    // The mean is -0.005, and 2025 lies 0.005 above it.
    serveGermany(YEARLY_TEMPERATURE, (year) => (year % 2 === 0 ? -0.01 : 0));
    const { data } = await get({});
    expect(data.regions[0].references).toMatchObject([{ difference: 0.01, mean: -0.01 }]);
  });

  it('takes the percentage from the mean as it is, not as shown', async () => {
    // 29 years with 2 mm and one with 9.5 give 2.25, shown as 2.3. 4.6 mm are 204 % of it, and 200 % of 2.3.
    const little = (year: number) => (year === 2025 ? 4.6 : year === 2000 ? 9.5 : 2);
    serveGermany(YEARLY_RAIN, little, { decimals: 1 });
    expect(await referencesOf()).toMatchObject([{ mean: 2.3, percent_of_normal: 204 }]);
  });

  it('is made with the values of the region itself', async () => {
    const ofRegion: Record<string, number> = { Bayern: 100, Saarland: 50 };
    serve(YEARLY_RAIN, {
      decimals: 1,
      valueAt: (region, year) => (year === 2025 ? 75 : (ofRegion[region] ?? 75)),
    });
    const { data } = await get({ ...RAIN, region: 'all' });
    const differences = data.regions.map(({ name, references }: Record<string, any>) => [
      name,
      references[0].difference,
      references[0].percent_of_normal,
    ]);
    expect(differences.filter(([, difference]: number[]) => difference !== 0)).toEqual([
      ['Bayern', -25, 75],
      ['Saarland', 25, 150],
    ]);
  });

  it.each([
    ['temperature', 'air_temperature_mean/regional_averages_tm', '°C', 'K', false],
    ['precipitation', 'precipitation/regional_averages_rr', 'mm', 'mm', true],
    ['sunshine', 'sunshine_duration/regional_averages_sd', 'h', 'h', true],
    ['ice_days', 'ice_days/regional_averages_txcs', 'days', 'days', false],
    ['frost_days', 'frost_days/regional_averages_tnas', 'days', 'days', false],
    ['summer_days', 'summer_days/regional_averages_txas', 'days', 'days', false],
    ['hot_days', 'hot_days/regional_averages_txbs', 'days', 'days', false],
    ['tropical_nights', 'tropical_nights_tminGE20/regional_averages_tnes', 'days', 'days', false],
    ['wet_days_10mm', 'precipGE10mm_days/regional_averages_rrsfs', 'days', 'days', false],
    ['wet_days_20mm', 'precipGE20mm_days/regional_averages_rrsgs', 'days', 'days', false],
  ] as const)('of %s has its units and decimals', async (element, file, unit, unitOf, hasShare) => {
    // 20 years with 10 and ten with 11 give 10.333…
    const valueIn = (year: number) => (year === 2025 ? 12.5 : year > 2010 ? 11 : 10);
    serveGermany(regionalAddress(`annual/${file}_year.txt`), valueIn, { first: 1951 });
    const { data } = await get({ element });
    expect(data.unit).toBe(unit);
    expect(data.regions[0].references).toEqual([
      {
        ...(hasShare
          ? { difference: 2.2, mean: 10.3, percent_of_normal: 121 }
          : { difference: 2.17, mean: 10.33 }),
        difference_unit: unitOf,
        method: expect.any(String),
        period: '1991-2020',
      },
    ]);
  });

  it('holds for a mean below zero', async () => {
    serveGermany(WINTER, (year) => (year === 2026 ? 1.5 : -0.5), {
      first: 1882,
      last: 2026,
      period: 'winter',
    });
    const { data } = await get({ season: 'winter' });
    expect(data.regions[0].references).toMatchObject([{ difference: 2, mean: -0.5 }]);
  });
});

describe('the ranking', () => {
  /** Seven equal years at the ranks 9 to 15, two at the top, and 3 days for all others. */
  const EQUAL = [1955, 1962, 1970, 1987, 1999, 2003, 2018];
  const TOP = [1994, 2022];
  const BETWEEN = [1983, 1992, 1995, 2006, 2015, 2019];
  const hot = (year: number) =>
    TOP.includes(year)
      ? 20
      : BETWEEN.includes(year)
        ? 10 + BETWEEN.indexOf(year)
        : EQUAL.includes(year)
          ? 9.5
          : 3;
  const HOT = { element: 'hot_days' } as const;
  const serveHot = () => serveGermany(HOT_DAYS, hot, { first: 1951 });
  const ranksOf = ({ ranking }: Record<string, any>) =>
    ranking.map(({ rank, year }: Record<string, number>) => [rank, year]);

  it('gives equal years one rank and the next one the number of years before it', async () => {
    serveHot();
    const first = (await get(HOT)).data;
    expect(ranksOf(first)).toEqual([
      [1, 1994],
      [1, 2022],
      [3, 2019],
      [4, 2015],
      [5, 2006],
      [6, 1995],
      [7, 1992],
      [8, 1983],
      [9, 1955],
      [9, 1962],
    ]);
    expect(first).toMatchObject({ cap: 10, next_offset: 10, shown: 10, totalCount: 75 });
    const second = (await get({ ...HOT, limit: 6, offset: 10 })).data;
    expect(ranksOf(second)).toEqual([
      [9, 1970],
      [9, 1987],
      [9, 1999],
      [9, 2003],
      [9, 2018],
      [16, 1951],
    ]);
  });

  it('gives the year asked for the same rank as in the list', async () => {
    serveHot();
    for (const [year, rank] of [
      [2022, 1],
      [2018, 9],
      [2025, 16],
    ] as const) {
      expect((await get({ ...HOT, year })).data.regions).toMatchObject([{ of: 75, rank }]);
    }
  });

  it('starts with the lowest when that is asked for', async () => {
    serveHot();
    const lowest = { ...HOT, order: 'lowest', year: 1994 } as const;
    // 60 years with 3 days, 7 with 9.5, 6 between and 2 at the top.
    const { data } = await get({ ...lowest, limit: 100, offset: 58 });
    expect(ranksOf(data)).toEqual([
      [1, 2024],
      [1, 2025],
      ...EQUAL.map((year) => [61, year]),
      ...BETWEEN.map((year, index) => [68 + index, year]),
      ...TOP.map((year) => [74, year]),
    ]);
    expect(data).toMatchObject({ order: 'lowest', regions: [{ of: 75, rank: 74, value: 20 }] });
  });

  it('holds every year once when next_offset is followed to the end', async () => {
    serveHot();
    const years: number[] = [];
    let pages = 0;
    for (let offset: number | undefined = 0; offset !== undefined; pages++) {
      const { data } = await get({ ...HOT, limit: 20, offset });
      years.push(...data.ranking.map(({ year }: Record<string, number>) => year));
      offset = data.next_offset;
    }
    expect(pages).toBe(4);
    expect(years.toSorted()).toEqual(Array.from({ length: 75 }, (_, index) => 1951 + index));
  });

  it('ends on a full page without another one', async () => {
    serveHot();
    const { data } = await get({ ...HOT, limit: 5, offset: 70 });
    expect(data.ranking).toHaveLength(5);
    expect(data.totalCount).toBe(75);
    for (const field of ['next_offset', 'truncated', 'shown', 'cap', 'notice']) {
      expect(data).not.toHaveProperty(field);
    }
    expect((await get({ ...HOT, limit: 4, offset: 70 })).data.next_offset).toBe(74);
  });

  it.each([75, 5000])('is empty at offset %i, past the end', async (offset) => {
    serveHot();
    const { data, text } = await get({ ...HOT, offset });
    expect(data).toMatchObject({
      notice: `offset ${offset} is past the end: the ranking has 75 years.`,
      ranking: [],
      regions: [{ rank: 16 }],
      totalCount: 75,
    });
    expect(data).not.toHaveProperty('next_offset');
    expect(text).toContain('No year on this page.');
  });

  describe('at the maximum of 200', () => {
    // 211 years, longer than any series DWD has.
    const LONG = { first: 1815 };

    it('is served in full, and a larger limit as that with a word on it', async () => {
      serve(YEARLY_TEMPERATURE, LONG);
      const most = (await get({ limit: 200 })).data;
      expect(most.ranking).toHaveLength(200);
      expect(most).toMatchObject({ cap: 200, next_offset: 200, shown: 200, totalCount: 211 });
      expect(most).not.toHaveProperty('notice');
      const more = (await get({ limit: 201 })).data;
      expect(more.ranking).toEqual(most.ranking);
      expect(more).toMatchObject({
        cap: 200,
        next_offset: 200,
        notice: "limit 201 is above this tool's maximum of 200; 200 were returned.",
      });
      const rest = (await get({ limit: 5000, offset: 200 })).data;
      expect(rest.ranking).toHaveLength(11);
      expect(rest.notice).toBe("limit 5000 is above this tool's maximum of 200; 11 were returned.");
    });

    it('is refused above it when limits are not clamped', async () => {
      vi.stubEnv('DWD_CLAMP_LIMITS', 'false');
      await startTool();
      serve(YEARLY_TEMPERATURE, LONG);
      expect((await get({ limit: 200 })).data.ranking).toHaveLength(200);
      const error = await errorOf({ limit: 201 });
      expect(error).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        details: { maximum: 200, requested: 201 },
        hint: 'Repeat the call with a value at or below the maximum named in the message.',
        reason: 'limit_too_large',
      });
      expect(error.message).toContain('200');
    });
  });

  it.each([{ limit: 0 }, { limit: -5 }, { limit: 2.5 }, { offset: -1 }, { offset: 0.5 }])(
    'has no page for %j',
    async (page) => {
      expect((await call(page)).isError).toBe(true);
      expect(dwd.sent).toEqual([]);
    },
  );

  it('is left out for all regions, whatever page is asked for', async () => {
    serve(YEARLY_TEMPERATURE);
    for (const page of [{}, { limit: 5000 }, { offset: 500 }, { limit: 200, offset: 10 }]) {
      const { data, text } = await get({ region: 'all', ...page });
      expect(data).toMatchObject({ notice: NOT_ALONE, ranking: [] });
      expect(data.regions).toHaveLength(17);
      for (const field of ['next_offset', 'totalCount', 'truncated', 'shown', 'cap']) {
        expect(data).not.toHaveProperty(field);
      }
      expect(text).toContain('The ranking of all years is given for one region at a time.');
    }
  });
});

describe('a notice', () => {
  const DAY_MS = 86_400_000;
  const down = () => new Response('', { status: 500 });

  it('says that an older file is served when DWD cannot be read', async () => {
    dwd.answer(YEARLY_TEMPERATURE, regionalAnswer(regionalFile()), down(), down());
    expect((await get({})).data).not.toHaveProperty('notice');
    await pass(DAY_MS);
    const OLD =
      'DWD could not be read again just now, so there may be a newer file than that of 2026-12-02.';
    expect((await get({})).data).toMatchObject({ notice: OLD, regions: [{ rank: 1 }] });
    // One after the other, in the order in which the design lists them.
    expect((await get({ region: 'Bremen' })).data.notice).toBe(
      `DWD publishes Bremen only together as Niedersachsen/Hamburg/Bremen. ${OLD}`,
    );
  });

  it('says that there is no SQL table on a server without SQL, with the result as it is', async () => {
    serve(YEARLY_TEMPERATURE);
    const plain = (await get({ limit: 3 })).data;
    const { notice, ...staged } = (await get({ limit: 3, stage: true })).data;
    expect(staged).toEqual(plain);
    expect(notice).toBe(
      'SQL tables are not available on this server, so this result has none. Where next_offset is given, page with offset instead.',
    );
  });
});

describe('an error', () => {
  /** Word for word as docs/design.md has them. */
  const RECOVERY = {
    limit_too_large: 'Repeat the call with a value at or below the maximum named in the message.',
    period_not_available:
      'Day counts exist for years only. For period season send season, for period month send month.',
    region_not_found:
      'Use Germany, all, or a state from dwd_list_reference with topic regions. For a town use dwd_get_station_climate.',
    server_busy:
      'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
    upstream_changed:
      "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    upstream_timeout:
      'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
    upstream_unavailable:
      "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
    year_not_available:
      'Choose a year between the first and last named in the message. DWD adds a year, season or month once it has ended. For temperature, precipitation and sunshine of a running year send period year_so_far, or period month and a month that is over.',
  };

  it('is one of those the design gives this tool', () => {
    const declared = tool.errors?.map(({ reason, recovery }) => [reason, recovery]) ?? [];
    expect(Object.fromEntries(declared)).toEqual(RECOVERY);
  });

  it.each([
    'Freiburg im Breisgau',
    'Brandenburg an der Havel',
    'Oberbayern',
    'Bayern/Hessen',
    'Hamburg/Bremen',
    'Österreich',
    '80331',
    'constructor',
    '__proto__',
    '\u2013',
  ])('for the region %j says that it is no state', async (region) => {
    const error = await errorOf({ region });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.NotFound,
      details: { region },
      hint: RECOVERY.region_not_found,
      reason: 'region_not_found',
    });
    expect(error.message).toContain(region);
    expect(dwd.sent).toEqual([]);
  });

  it('comes for a region of more than 200 characters', async () => {
    expect((await call({ region: 'B'.repeat(201) })).isError).toBe(true);
    expect((await errorOf({ region: 'B'.repeat(200) })).reason).toBe('region_not_found');
  });

  it.each([
    ['a status of the server', () => new Response('', { status: 500 })],
    ['a file that is not there', () => new Response('', { status: 404 })],
    ['another address', () => new Response(null, { headers: { Location: '/' }, status: 301 })],
    ['a page of the gateway', () => htmlPage(504)],
  ])('for %s says that DWD did not answer', async (_, answer) => {
    dwd.answer(YEARLY_TEMPERATURE, answer());
    expect(await errorOf({})).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      details: { retryable: true, source: 'regional_averages' },
      hint: RECOVERY.upstream_unavailable,
      reason: 'upstream_unavailable',
    });
  });

  it('for a file with another layout says so, for one region and for all', async () => {
    const changed = regionalFile().replace('Bayern', 'Freistaat');
    dwd.answer(YEARLY_TEMPERATURE, regionalAnswer(changed), regionalAnswer(changed));
    for (const region of ['Hessen', 'all']) {
      expect(await errorOf({ region })).toMatchObject({
        code: JsonRpcErrorCode.SerializationError,
        details: { retryable: false },
        hint: RECOVERY.upstream_changed,
        reason: 'upstream_changed',
      });
    }
  });

  it('comes after 20 s without an answer, and the file is there for the next call', async () => {
    // Asked for a second time after 8 s, without luck. The first answer comes in the end.
    dwd.answer(YEARLY_TEMPERATURE, delayed(25_000, regionalAnswer(regionalFile())), never);
    const late = track(call({}));
    await pass(19_999);
    expect(late.status).toBe('pending');
    await pass(1);
    if (!late.value) throw new Error('The call has not ended.');
    expect(errorIn(late.value)).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      details: { retryable: true },
      hint: RECOVERY.upstream_timeout,
      reason: 'upstream_timeout',
    });
    await pass(5000);
    expect((await get({})).data.year).toBe(2025);
    expect(dwd.sent).toHaveLength(2);
  });

  it('comes when two requests run and thirty wait', async () => {
    const files = ['temperature', 'precipitation', 'sunshine'].flatMap((element) =>
      Array.from({ length: 12 }, (_, month) => ({ element, month: month + 1 }) as Input),
    );
    const [first = '', second = ''] = ['01', '02'].map((month) =>
      regionalAddress(`monthly/air_temperature_mean/regional_averages_tm_${month}.txt`),
    );
    dwd.answer(first, never);
    dwd.answer(second, never);
    const caller = new AbortController();
    const calls = files.map((input) => track(call(input, caller.signal)));
    await pass(1000);
    const refused = calls.filter(({ status }) => status === 'resolved');
    expect(refused).toHaveLength(36 - 32);
    for (const { value } of refused) {
      expect(value && errorIn(value)).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        details: { retryAfter: expect.any(Number), retryable: true },
        hint: RECOVERY.server_busy,
        reason: 'server_busy',
      });
    }
    caller.abort();
    await pass(1000);
  });

  it('comes for a call that was cancelled, whose request ends with it', async () => {
    dwd.answer(YEARLY_TEMPERATURE, never);
    const caller = new AbortController();
    const cancelled = track(call({}, caller.signal));
    await pass(1000);
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([false]);
    caller.abort();
    await pass(0);
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true]);
    expect(cancelled.value?.isError).toBe(true);
    expect(cancelled.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
  });
});

/** Puts the structured content together again from the text alone. */
function readBack(blocks: readonly ReadBlock[], quote: ReadBlock | undefined, trailer: string) {
  const sections = new Map<string, ReadBlock[]>();
  let current: ReadBlock[] = [];
  for (const block of blocks) {
    if (block.kind === 'heading') {
      current = [];
      sections.set(block.text, current);
    } else current.push(block);
  }
  const itemsIn = (heading: string) =>
    (sections.get(heading) ?? []).flatMap((block) => (block.kind === 'list' ? block.items : []));
  const rowsIn = (heading: string) =>
    (sections.get(heading) ?? []).flatMap((block) =>
      block.kind === 'table'
        ? block.rows.map(
            (cells) => new Map(block.header.map((name, index) => [name, cells[index] ?? ''])),
          )
        : [],
    );
  const facts = new Map(itemsIn('Regional climate').map(({ label, text }) => [label, text]));
  const methods = itemsIn('Regions').map(({ label = '', text }) => [label.slice(5), text]);
  const unit = facts.get('Unit');
  const next = blocks.find((block) => block.kind === 'paragraph' && block.label === 'Next offset');
  const fields = {
    attribution: itemsIn('Credits').map(({ text }) => text),
    element: facts.get('Element'),
    file_date: facts.get('Computed by DWD on'),
    first_year: facts.get('First year'),
    last_complete_year: facts.get('Last complete year'),
    method: facts.get('Method'),
    month: facts.get('Month') ?? facts.get('Last month'),
    next_offset: next && 'text' in next ? next.text : undefined,
    notice: quote && 'text' in quote ? quote.text : undefined,
    order: facts.get('Rank 1')?.replace(' value', ''),
    period: facts.get('Period'),
    ranking: rowsIn('Ranking').map((cells) => ({
      rank: cells.get('Rank'),
      value: cells.get(`Value (${unit})`),
      year: cells.get('Year'),
    })),
    regions: rowsIn('Regions').map((cells) => ({
      name: cells.get('Region'),
      of: cells.get('Of'),
      published_as: cells.get('Published as'),
      rank: cells.get('Rank'),
      references: methods.map(([period, method]) => {
        const [difference, difference_unit] =
          cells.get(`Difference from ${period}`)?.split(' ') ?? [];
        const percent = cells.get(`Percent of ${period}`);
        return {
          difference,
          difference_unit,
          mean: cells.get(`Mean ${period} (${unit})`),
          method,
          ...(percent !== undefined && { percent_of_normal: percent }),
          period,
        };
      }),
      value: cells.get(`Value (${unit})`),
    })),
    season: facts.get('Season'),
    totalCount: /^\*\*(\d+) total\*\*$/m.exec(trailer)?.[1],
    unit,
    year: facts.get('Year'),
    ...Object.fromEntries(
      [...trailer.matchAll(/^\*\*(truncated|shown|cap):\*\* (.*)$/gm)].map(([, name, value]) => [
        name,
        value,
      ]),
    ),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

const asText = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(asText);
  if (typeof value !== 'object' || value === null) return String(value);
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, asText(inner)]));
};

describe('the text of a result', () => {
  it('says all that the structured content does', async () => {
    dwd.answer(SUMMER_RAIN, regionalAnswer(summerRainFile()));
    serve(YEARLY_TEMPERATURE);
    serve(WINTER, { first: 1882, last: 2026, period: 'winter', valueAt: (_, year) => 1990 - year });
    serveMonths(12, (month) => ({ last: month === 12 ? 2025 : 2026 }));
    serve(HOT_DAYS, { first: 1951 });
    const FOUR = ['1961-1990', '1991-2020', '1971-2000', '1981-2010'] as const;
    const summer = { element: 'precipitation', season: 'summer' } as const;
    const results = [
      await get({ ...summer, region: 'all', year: 2018 }),
      await get({ ...summer, reference_periods: [...FOUR], region: 'all', year: 2003 }),
      await get({ ...summer, order: 'lowest', region: 'Sachsen-Anhalt', year: 2018 }),
      await get({ region: 'Thüringen/Sachsen-Anhalt' }),
      await get({ limit: 500, offset: 140, region: 'Hamburg' }),
      await get({ month: 6, reference_periods: [...FOUR] }),
      await get({ order: 'lowest', season: 'winter' }),
      await get({ element: 'hot_days', offset: 75, reference_periods: [] }),
      await get({ reference_periods: [], region: 'all', stage: true }),
      await get({ year: 2026 }),
    ];
    const quotes = results.map(({ trailer }) => /^>.*$/m.exec(trailer)?.[0] ?? '');
    const read = readMarkdown([...results.map(({ text }) => text), ...quotes]);
    for (const [index, { data, trailer }] of results.entries()) {
      const [quote] = read[results.length + index] ?? [];
      expect(readBack(read[index] ?? [], quote, trailer)).toEqual(asText(data));
    }
    // What was compared has something of each kind to say.
    expect(results.map(({ data }) => [data.regions.length, data.ranking.length])).toEqual([
      [17, 0],
      [17, 0],
      [1, 10],
      [1, 10],
      [1, 5],
      [1, 10],
      [1, 10],
      [1, 0],
      [17, 0],
      [1, 10],
    ]);
  });
});
