/**
 * @fileoverview What DWD's four health files say: the day of each value, the clock times, the levels and words, and the
 * −1 that stands for no value. Expected values are those of docs/design.md, tool 5, with dates counted by hand.
 * @module tests/services/health/health-files.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  bioweatherFile,
  type FileHeaders,
  fileAnswer,
  HEALTH_FILES,
  type HealthProduct,
  ORDINARY_HALF_DAY,
  POLLEN_REGIONS,
  pollenFile,
  STRESS_KEYS,
  STRESS_TOWNS,
  stressFile,
  stressTimes,
  type ThreeDays,
  UV_TOWNS,
  uvFile,
  ZONES,
} from '../../helpers/health-server.js';
import { startCall } from '../../helpers/test-deadline.js';
import { useFakeClock } from '../../helpers/tracked-call.js';

/** 10:00 in Germany, an hour before the pollen and bioweather files of the day. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** The readers of a process that has read no file yet. */
let files: typeof import('@/services/health/health-files.js');
beforeEach(async () => {
  vi.resetModules();
  files = await import('@/services/health/health-files.js');
});

const { deadline } = startCall();

function serve(product: HealthProduct, file: unknown, headers?: FileHeaders): void {
  dwd.answer(HEALTH_FILES[product], fileAnswer(file, headers));
}

async function readPollen(file: unknown = pollenFile(), headers?: FileHeaders) {
  serve('pollen', file, headers);
  return files.getPollenForecast(deadline);
}
async function readUv(file: unknown = uvFile(), headers?: FileHeaders) {
  serve('uv', file, headers);
  return files.getUvForecast(deadline);
}
async function readStress(file: unknown = stressFile(), headers?: FileHeaders) {
  serve('thermal_stress', file, headers);
  return files.getStressForecast(deadline);
}
async function readBioweather(file: unknown = bioweatherFile(), headers?: FileHeaders) {
  serve('bioweather', file, headers);
  return files.getBioweather(deadline);
}

/** Hazel in the region of Freiburg. */
async function hazel(levels: ThreeDays, times: Parameters<typeof pollenFile>[0] = {}) {
  const { regions } = await readPollen(
    pollenFile({ ...times, levels: { 111: { Hasel: levels } } }),
  );
  return regions.get(111)?.plants.find(({ name }) => name === 'hazel')?.days;
}

describe('the day of each value', () => {
  it.each([
    ['yesterday', '2026-12-23', ['2026-12-23', '2026-12-24', '2026-12-25']],
    ['today', '2026-12-24', ['2026-12-24', '2026-12-25', '2026-12-26']],
    ['at the turn of the year', '2026-12-30', ['2026-12-30', '2026-12-31', '2027-01-01']],
    ['at the end of a February', '2027-02-27', ['2027-02-27', '2027-02-28', '2027-03-01']],
    ['at the end of a leap February', '2028-02-28', ['2028-02-28', '2028-02-29', '2028-03-01']],
    ['when the clocks go forward', '2026-03-28', ['2026-03-28', '2026-03-29', '2026-03-30']],
    ['when the clocks go back', '2026-10-24', ['2026-10-24', '2026-10-25', '2026-10-26']],
  ])('counts from the issue date of a file issued %s', async (_when, issued, dates) => {
    const { firstDate } = await readPollen(pollenFile({ lastUpdate: `${issued} 11:00 Uhr` }));
    expect(firstDate).toBe(issued);

    vi.resetModules();
    files = await import('@/services/health/health-files.js');
    expect(await hazel(['1', '2', '3'], { lastUpdate: `${issued} 11:00 Uhr` })).toEqual([
      { date: dates[0], level: '1', text: 'low' },
      { date: dates[1], level: '2', text: 'medium' },
      { date: dates[2], level: '3', text: 'high' },
    ]);

    const uv = await readUv(
      uvFile({ forecastDay: issued, towns: { ...UV_TOWNS, Freiburg: [3, 4, 5] } }),
    );
    expect(uv.towns.get('Freiburg')).toEqual([
      { date: dates[0], index: 3 },
      { date: dates[1], index: 4 },
      { date: dates[2], index: 5 },
    ]);
  });

  it('is that of forecast_day in the town files, although they were written the evening before', async () => {
    const times = { forecastDay: '2026-12-25', lastUpdate: '2026-12-24T23:30:00' };
    const uv = await readUv(uvFile(times));
    expect(uv.firstDate).toBe('2026-12-25');
    expect(uv.towns.get('Freiburg')?.[0]?.date).toBe('2026-12-25');
    const stress = await readStress(stressFile(times));
    expect(stress.firstDate).toBe('2026-12-25');
    expect(stress.towns.get('Freiburg')?.[0]?.date).toBe('2026-12-25');
  });

  it('is that of the German clock when it has just become the next day there', async () => {
    // 23:30 UTC on the 23rd.
    const { firstDate, issuedAt } = await readPollen(
      pollenFile({ lastUpdate: '2026-12-24 00:30 Uhr' }),
    );
    expect(firstDate).toBe('2026-12-24');
    expect(issuedAt.toISOString()).toBe('2026-12-23T23:30:00.000Z');
  });

  it('goes with the 13 stress times in their order, up to 03:00 on the third day after', async () => {
    const words = STRESS_KEYS.map((key) => `Wort ${key}`);
    const { towns } = await readStress(
      stressFile({
        forecastDay: '2026-12-29',
        towns: { ...STRESS_TOWNS, Freiburg: stressTimes(words) },
      }),
    );
    const at = (date: string, hour_cet: number, key: string) => ({
      date,
      hour_cet,
      stress_de: `Wort ${key}`,
    });
    expect(towns.get('Freiburg')).toEqual([
      at('2026-12-29', 3, 'today_03MEZ'),
      at('2026-12-29', 9, 'today_09MEZ'),
      at('2026-12-29', 15, 'today_15MEZ'),
      at('2026-12-29', 21, 'today_21MEZ'),
      at('2026-12-30', 3, 'tomorrow_03MEZ'),
      at('2026-12-30', 9, 'tomorrow_09MEZ'),
      at('2026-12-30', 15, 'tomorrow_15MEZ'),
      at('2026-12-30', 21, 'tomorrow_21MEZ'),
      at('2026-12-31', 3, 'dayafter_to_03MEZ'),
      at('2026-12-31', 9, 'dayafter_to_09MEZ'),
      at('2026-12-31', 15, 'dayafter_to_15MEZ'),
      at('2026-12-31', 21, 'dayafter_to_21MEZ'),
      at('2027-01-01', 3, 'after_threedays_03MEZ'),
    ]);
  });

  it('keeps the hours of winter time in summer', async () => {
    const { towns } = await readStress(
      stressFile({ forecastDay: '2026-07-01', lastUpdate: '2026-07-01T07:30:00' }),
    );
    expect(towns.get('Berlin')?.map(({ date, hour_cet }) => `${date} ${hour_cet}`)).toEqual([
      '2026-07-01 3',
      '2026-07-01 9',
      '2026-07-01 15',
      '2026-07-01 21',
      '2026-07-02 3',
      '2026-07-02 9',
      '2026-07-02 15',
      '2026-07-02 21',
      '2026-07-03 3',
      '2026-07-03 9',
      '2026-07-03 15',
      '2026-07-03 21',
      '2026-07-04 3',
    ]);
  });

  it('is the one each half day of the bioweather gives itself, from the first afternoon on', async () => {
    const own = (word: string) => ({ effects: [[word, word]] as const, recommendations: [] });
    const { zones } = await readBioweather(
      bioweatherFile({
        dates: ['2026-12-30', '2026-12-31', '2027-01-01'],
        halfDays: {
          H: {
            dayafter_to_afternoon: own('fünfter'),
            dayafter_to_morning: own('vierter'),
            today_afternoon: own('erster'),
            tomorrow_afternoon: own('dritter'),
            tomorrow_morning: own('zweiter'),
          },
        },
      }),
    );
    const period = (date: string, half_day: string, word: string) => ({
      date,
      effects: [{ name: word, parts: [], value: word }],
      half_day,
      recommendations: [],
    });
    expect(zones.get('H')).toEqual({
      name: 'Baden',
      periods: [
        period('2026-12-30', 'afternoon', 'erster'),
        period('2026-12-31', 'morning', 'zweiter'),
        period('2026-12-31', 'afternoon', 'dritter'),
        period('2027-01-01', 'morning', 'vierter'),
        period('2027-01-01', 'afternoon', 'fünfter'),
      ],
    });
  });
});

describe('the clock times of a file', () => {
  it.each([
    ['2026-12-23 11:00 Uhr', '2026-12-23T10:00:00.000Z'],
    ['2026-12-23 11:00', '2026-12-23T10:00:00.000Z'],
    ['2026-12-23T07:30:00', '2026-12-23T06:30:00.000Z'],
    ['2026-07-01 11:00 Uhr', '2026-07-01T09:00:00.000Z'],
    ['2026-07-01 11:00', '2026-07-01T09:00:00.000Z'],
    ['2026-07-01T07:30:00', '2026-07-01T05:30:00.000Z'],
    // The days on which the clocks change, after the change.
    ['2026-03-29 11:00 Uhr', '2026-03-29T09:00:00.000Z'],
    ['2026-10-25 11:00 Uhr', '2026-10-25T10:00:00.000Z'],
  ])('"%s" is on the clock in Germany', async (text, instant) => {
    const issue = await readPollen(pollenFile({ lastUpdate: text, nextUpdate: text }));
    expect(issue.issuedAt.toISOString()).toBe(instant);
    expect(issue.nextUpdateAt.toISOString()).toBe(instant);
    const town = await readStress(stressFile({ lastUpdate: text, nextUpdate: text }));
    expect(town.issuedAt.toISOString()).toBe(instant);
    expect(town.nextUpdateAt.toISOString()).toBe(instant);
  });

  const NO_TIMES = [
    '',
    '-1',
    '2026-12-23',
    '11:00 Uhr',
    '23.12.2026 11:00 Uhr',
    '2026-12-23 11 Uhr',
    '2026-13-01 11:00 Uhr',
    '2026-12-32 11:00 Uhr',
    '2026-12-23 25:00 Uhr',
    '2026-12-23 11:60 Uhr',
    '2026-12-23 11:00 Uhr, vorläufig',
  ];
  it.each(NO_TIMES)('"%s" is none, so the layout has changed', async (text) => {
    await expect(readPollen(pollenFile({ lastUpdate: text }))).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed', source: 'pollen' },
    });
    await expect(readUv(uvFile({ nextUpdate: text }))).rejects.toMatchObject({
      data: { reason: 'upstream_changed', source: 'uv' },
    });
  });

  it('30 February is none either', async () => {
    await expect(
      readPollen(pollenFile({ lastUpdate: '2026-02-30 11:00 Uhr' })),
    ).rejects.toMatchObject({ data: { reason: 'upstream_changed' } });
  });
});

describe('the time of issue', () => {
  it.each([
    // In winter the file is there an hour before the time it gives.
    [
      'when the file was there before the time it gives',
      { forecastDay: '2026-12-24', lastUpdate: '2026-12-24T07:30:00' },
      'Thu, 24 Dec 2026 05:31:23 GMT',
      '2026-12-24T05:31:23.000Z',
    ],
    [
      'when the file came after the time it gives',
      { forecastDay: '2026-07-01', lastUpdate: '2026-07-01T07:30:00' },
      'Wed, 01 Jul 2026 05:31:23 GMT',
      '2026-07-01T05:30:00.000Z',
    ],
    [
      'when the server gives no time',
      { forecastDay: '2026-12-24', lastUpdate: '2026-12-24T07:30:00' },
      undefined,
      '2026-12-24T06:30:00.000Z',
    ],
  ])('is the earlier one %s', async (_when, times, lastModified, instant) => {
    const headers = lastModified ? { lastModified } : {};
    expect((await readUv(uvFile(times), headers)).issuedAt.toISOString()).toBe(instant);
    expect((await readStress(stressFile(times), headers)).issuedAt.toISOString()).toBe(instant);
  });

  it('does not move the days when the file was there on the evening before', async () => {
    const pollen = await readPollen(pollenFile({ lastUpdate: '2026-12-24 00:30 Uhr' }), {
      lastModified: 'Wed, 23 Dec 2026 22:40:00 GMT',
    });
    expect(pollen.issuedAt.toISOString()).toBe('2026-12-23T22:40:00.000Z');
    expect(pollen.firstDate).toBe('2026-12-24');
    expect(pollen.regions.get(111)?.plants[0]?.days[0]?.date).toBe('2026-12-24');
  });
});

describe('−1 is no value', () => {
  const dates = ['2026-12-23', '2026-12-24', '2026-12-25'];

  it('as text for pollen', async () => {
    expect(await hazel(['-1', '0', '-1'])).toEqual([
      { date: dates[0] },
      { date: dates[1], level: '0', text: 'none' },
      { date: dates[2] },
    ]);
  });
  it('as a number for pollen', async () => {
    expect(await hazel([-1, '0', '-1'])).toEqual([
      { date: dates[0] },
      { date: dates[1], level: '0', text: 'none' },
      { date: dates[2] },
    ]);
  });

  const uvDays = (days: ThreeDays) =>
    readUv(uvFile({ towns: { ...UV_TOWNS, Freiburg: days } })).then(({ towns }) =>
      towns.get('Freiburg'),
    );
  it('as a number for the UV index', async () => {
    expect(await uvDays([0, -1, 2])).toEqual([
      { date: '2026-12-24', index: 0 },
      { date: '2026-12-25' },
      { date: '2026-12-26', index: 2 },
    ]);
  });
  it('as text for the UV index', async () => {
    expect(await uvDays([0, '-1', 2])).toEqual([
      { date: '2026-12-24', index: 0 },
      { date: '2026-12-25' },
      { date: '2026-12-26', index: 2 },
    ]);
  });

  it.each([-1, '-1'])('as %j for the stress', async (missing) => {
    const { towns } = await readStress(
      stressFile({
        towns: { ...STRESS_TOWNS, Freiburg: stressTimes([missing, 'keine', missing]) },
      }),
    );
    expect(towns.get('Freiburg')?.slice(0, 3)).toEqual([
      { date: '2026-12-24', hour_cet: 3 },
      { date: '2026-12-24', hour_cet: 9, stress: 'none', stress_de: 'keine' },
      { date: '2026-12-24', hour_cet: 15 },
    ]);
    expect(towns.get('Freiburg')).toHaveLength(13);
  });

  it.each([-1, '-1'])('as %j for a group, a part and a recommendation', async (missing) => {
    const { zones } = await readBioweather(
      bioweatherFile({
        halfDays: {
          H: {
            today_afternoon: {
              effects: [
                [
                  'Befinden',
                  missing,
                  [
                    ['Schlafqualität', missing],
                    ['Reizbarkeit', 'kein Einfluss'],
                  ],
                ],
              ],
              recommendations: [['Asthma', missing]],
            },
          },
        },
      }),
    );
    expect(zones.get('H')?.periods[0]).toEqual({
      date: '2026-12-23',
      effects: [
        {
          name: 'Befinden',
          parts: [{ name: 'Schlafqualität' }, { name: 'Reizbarkeit', value: 'kein Einfluss' }],
        },
      ],
      half_day: 'afternoon',
      recommendations: [{ name: 'Asthma' }],
    });
  });
});

describe('pollen', () => {
  it.each([
    ['0', 'none'],
    ['0-1', 'none to low'],
    ['1', 'low'],
    ['1-2', 'low to medium'],
    ['2', 'medium'],
    ['2-3', 'medium to high'],
    ['3', 'high'],
  ])('level %s is "%s"', async (level, text) => {
    const [today] = (await hazel([level, '0', '0'])) ?? [];
    expect(today).toEqual({ date: '2026-12-23', level, text });
  });

  it('is given for eight plants, each with its own values', async () => {
    const { regions } = await readPollen(
      pollenFile({
        levels: {
          111: {
            Ambrosia: ['0-1', '0', '0'],
            Beifuss: ['1', '0', '0'],
            Birke: ['1-2', '0', '0'],
            Erle: ['2', '0', '0'],
            Esche: ['2-3', '0', '0'],
            Graeser: ['3', '0', '0'],
            Hasel: ['0', '1', '0'],
            Roggen: ['0', '0', '1'],
          },
        },
      }),
    );
    expect(
      regions
        .get(111)
        ?.plants.map(({ days, name, name_de }) => [name, name_de, ...days.map((day) => day.level)]),
    ).toEqual([
      ['hazel', 'Hasel', '0', '1', '0'],
      ['alder', 'Erle', '2', '0', '0'],
      ['ash', 'Esche', '2-3', '0', '0'],
      ['birch', 'Birke', '1-2', '0', '0'],
      ['grasses', 'Gräser', '3', '0', '0'],
      ['rye', 'Roggen', '0', '0', '1'],
      ['mugwort', 'Beifuß', '1', '0', '0'],
      ['ragweed', 'Ambrosia', '0-1', '0', '0'],
    ]);
  });

  it('has 27 regions by the number on the map, and two of them are whole states', async () => {
    const { regions } = await readPollen(
      pollenFile({ levels: { 20: { Erle: ['1', '1', '1'] }, 50: { Erle: ['3', '3', '3'] } } }),
    );
    const parts = POLLEN_REGIONS.filter(([, part]) => part !== -1);
    expect(parts).toHaveLength(25);
    expect(Object.fromEntries([...regions].map(([number, { name }]) => [number, name]))).toEqual({
      ...Object.fromEntries(parts.map(([, part, , name]) => [part, name])),
      20: 'Mecklenburg-Vorpommern',
      50: 'Brandenburg und Berlin',
    });
    const alder = (region: number) => regions.get(region)?.plants[1]?.days[0]?.level;
    expect([alder(20), alder(50), alder(111)]).toEqual(['1', '3', '0']);
  });
});

describe('stress', () => {
  it.each([
    ['keine', 'none'],
    ['gering', 'low'],
    ['mittel', 'medium'],
    ['hoch', 'high'],
    ['stark', 'high'],
    ['sehr hoch', 'very high'],
  ])('"%s" is %s', async (german, stress) => {
    const { towns } = await readStress(stressFile({ towns: { Ulm: stressTimes([german]) } }));
    expect(towns.get('Ulm')?.[0]).toEqual({
      date: '2026-12-24',
      hour_cet: 3,
      stress,
      stress_de: german,
    });
  });

  it.each(['extrem', 'Gering', '0', 'constructor'])(
    'keeps the unknown word "%s" and gives no level for it',
    async (german) => {
      const { towns } = await readStress(stressFile({ towns: { Ulm: stressTimes([german]) } }));
      expect(towns.get('Ulm')?.[0]).toEqual({
        date: '2026-12-24',
        hour_cet: 3,
        stress_de: german,
      });
    },
  );

  it('has a row for each time of a file that has fewer of them', async () => {
    const { towns } = await readStress(
      stressFile({ towns: { Ulm: { tomorrow_09MEZ: 'hoch', today_15MEZ: 'mittel' } } }),
    );
    expect(towns.get('Ulm')).toEqual([
      { date: '2026-12-24', hour_cet: 15, stress: 'medium', stress_de: 'mittel' },
      { date: '2026-12-25', hour_cet: 9, stress: 'high', stress_de: 'hoch' },
    ]);
  });
});

describe('bioweather', () => {
  it('has the eleven zones by letter, with the parts of each group and texts as written', async () => {
    const { zones } = await readBioweather();
    expect([...zones].map(([letter, { name }]) => [letter, name])).toEqual(ZONES);
    expect(zones.get('K')?.periods[1]).toEqual({
      date: '2026-12-24',
      effects: [
        {
          name: 'Wettereinfluss auf das allgemeine Befinden',
          parts: [
            { name: 'Kopfschmerz- bzw. Migräneanfälligkeit', value: 'geringe Gefährdung' },
            { name: 'Schlafqualität', value: 'kein Einfluss' },
          ],
          value: 'geringe Gefährdung',
        },
        {
          name: 'Wettereinfluss auf Herz- und Kreislaufgeschehen (hypotone Form)',
          parts: [
            {
              name: 'Anfälligkeit für Kreislaufbeschwerden (Mattigkeit, Schwindel)',
              value: 'kein Einfluss',
            },
          ],
          value: 'kein Einfluss',
        },
        { name: 'Thermische Belastung', parts: [], value: 'schwache Kältereize' },
      ],
      half_day: 'morning',
      recommendations: ORDINARY_HALF_DAY.recommendations.map(([name, value]) => ({ name, value })),
    });
  });
});

describe('another layout', () => {
  type Reader = 'getBioweather' | 'getPollenForecast' | 'getStressForecast' | 'getUvForecast';
  const READERS: Record<HealthProduct, Reader> = {
    bioweather: 'getBioweather',
    pollen: 'getPollenForecast',
    thermal_stress: 'getStressForecast',
    uv: 'getUvForecast',
  };
  const read = (product: HealthProduct, answer: Answer) => {
    dwd.answer(HEALTH_FILES[product], answer);
    return files[READERS[product]](deadline);
  };
  const without = <T extends object>(file: T, field: keyof T) => ({ ...file, [field]: undefined });

  const CHANGED: [string, HealthProduct, unknown][] = [
    [
      'a pollen level DWD never had',
      'pollen',
      pollenFile({ levels: { 111: { Hasel: ['4', '0', '0'] } } }),
    ],
    ['no pollen region', 'pollen', { ...pollenFile(), content: [] }],
    ['no pollen issue date', 'pollen', without(pollenFile(), 'last_update')],
    [
      'pollen without a day',
      'pollen',
      JSON.stringify(pollenFile()).replaceAll('dayafter_to', 'in_two_days'),
    ],
    [
      'pollen without a plant',
      'pollen',
      JSON.stringify(pollenFile()).replaceAll('Ambrosia', 'Ragweed'),
    ],
    ['no UV town', 'uv', uvFile({ towns: {} })],
    ['no day of the UV forecast', 'uv', without(uvFile(), 'forecast_day')],
    ['a UV index below −1', 'uv', uvFile({ towns: { Ulm: [-2, 0, 0] } })],
    ['a UV index that is a word', 'uv', uvFile({ towns: { Ulm: ['hoch', 0, 0] } })],
    ['a UV index that is null', 'uv', uvFile({ towns: { Ulm: [null, 0, 0] } })],
    ['no stress town', 'thermal_stress', stressFile({ towns: {} })],
    [
      'a stress day that does not exist',
      'thermal_stress',
      stressFile({ forecastDay: '2026-02-30' }),
    ],
    [
      'a stress time in another zone',
      'thermal_stress',
      stressFile({ towns: { Ulm: { ...stressTimes(), today_10MESZ: 'keine' } } }),
    ],
    ['no bioweather zone', 'bioweather', { ...bioweatherFile(), zone: [] }],
    [
      'a half day without effects',
      'bioweather',
      bioweatherFile({ halfDays: { A: { today_afternoon: { effects: [] } } } }),
    ],
    [
      'no half day of the name',
      'bioweather',
      JSON.stringify(bioweatherFile()).replaceAll('tomorrow_morning', 'tomorrow_early'),
    ],
    ['a file cut off half-way', 'uv', JSON.stringify(uvFile()).slice(0, 400)],
    ['a list in place of a file', 'pollen', []],
  ];
  it.each(CHANGED)('%s fails as upstream_changed', async (_what, product, file) => {
    await expect(read(product, fileAnswer(file))).rejects.toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      data: { reason: 'upstream_changed', source: product },
    });
  });

  it.each(Object.keys(READERS) as HealthProduct[])(
    'is not what an error page in place of the %s file means: the server failed',
    async (product) => {
      await expect(read(product, htmlPage(504))).rejects.toMatchObject({
        code: JsonRpcErrorCode.ServiceUnavailable,
        data: { reason: 'upstream_unavailable', source: product },
      });
    },
  );
});
