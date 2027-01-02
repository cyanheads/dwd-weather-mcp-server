/**
 * @fileoverview Reading DWD's forecast for one point: units, gaps, the real layout, and files that are damaged. A damaged
 * file must fail, because a forecast with its values one hour off looks like any other.
 * @module tests/services/forecast/mosmix.test
 */

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForecastStep, PointForecast } from '@/services/forecast/mosmix.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { type Answer, useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  type ForecastInput,
  forecastAddress,
  forecastAnswer,
  forecastKmz,
  forecastXml,
  hourly,
  type StepValues,
} from '../../helpers/forecast-file.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, useFakeClock } from '../../helpers/tracked-call.js';
import { zipFile } from '../../helpers/zip-file.js';

useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let getPointForecast: typeof import('@/services/forecast/mosmix.js')['getPointForecast'];
beforeEach(async () => {
  vi.resetModules();
  ({ getPointForecast } = await import('@/services/forecast/mosmix.js'));
});

const FREIBURG = forecastAddress('10803');

async function read(answer: Answer): Promise<PointForecast> {
  dwd.answer(FREIBURG, answer);
  const forecast = await getPointForecast('mosmix:10803', startCall().deadline);
  if (!forecast) throw new Error('There is no forecast');
  return forecast;
}
const readSteps = async (input: ForecastInput) => (await read(forecastAnswer(input))).steps;

/** Values to three decimals, so that a rounding in the last binary digit does not count. */
const plain = (step: ForecastStep | undefined) =>
  Object.fromEntries(
    Object.entries(step ?? {}).map(([name, value]) => [
      name,
      typeof value === 'number' ? Number(value.toFixed(3)) : value,
    ]),
  );

describe('a file as DWD writes it', () => {
  const REAL = readFileSync(
    new URL('../../fixtures/dwd/MOSMIX_L_2026122403_P0489.kml', import.meta.url),
    'latin1',
  );
  const readReal = async () => {
    dwd.answer(forecastAddress('P0489'), forecastAnswer(REAL));
    return getPointForecast('mosmix:P0489', startCall().deadline);
  };

  it('gives the point, its height, the time of issue and every step', async () => {
    const forecast = await readReal();
    expect(forecast).toMatchObject({
      elevationM: 8,
      issuedAt: new Date('2026-12-24T03:00:00Z'),
      point: { latitude: 53.55, longitude: 9.98 },
    });
    expect(forecast?.steps.map(({ at }) => at.toISOString().slice(0, 13))).toEqual(
      hourly('2026-12-24T04', '2026-12-25T06').map(({ at }) => at),
    );
  });

  it('gives values in the units of the results', async () => {
    const steps = (await readReal())?.steps;
    expect(plain(steps?.[0])).toEqual({
      at: new Date('2026-12-24T04:00:00Z'),
      cloudCoverPct: 98,
      dewPointC: 7.1,
      globalRadiationWhM2: 0,
      groundTemperatureC: 7.7,
      precipitationMm: 0.7,
      pressureMslHpa: 1007.1,
      rainChanceHourPct: 75,
      snowMm: 0,
      sunshineMin: 0,
      temperatureC: 8.5,
      visibilityKm: 27.4,
      weatherCode: 61,
      windDirectionDeg: 271,
      windGustKmh: 46.296,
      windSpeedKmh: 22.212,
    });
    // At 11 UTC 840 seconds of sunshine, 220 kJ/m² radiation, and more clouds by `N` than by `Neff`.
    expect(plain(steps?.[7])).toMatchObject({
      cloudCoverPct: 83,
      globalRadiationWhM2: 61.111,
      sunshineMin: 14,
    });
  });

  it('has highs, lows and the chance of rain for 24 hours at a few steps only', async () => {
    const steps = (await readReal())?.steps ?? [];
    const rare = steps
      .map(plain)
      .filter((step) => step.highC ?? step.lowC ?? step.rainChanceDayPct)
      .map(({ at, highC, lowC, rainChanceDayPct }) => [
        (at as unknown as Date).toISOString().slice(0, 13),
        highC,
        lowC,
        rainChanceDayPct,
      ]);
    expect(rare).toEqual([
      ['2026-12-24T06', 9.1, 6.8, 99],
      ['2026-12-24T07', undefined, undefined, 98],
      ['2026-12-24T18', 9.5, 7.1, undefined],
      ['2026-12-25T06', 8.7, 7.6, 99],
    ]);
  });
});

describe('a value', () => {
  const at = '2026-12-24T10';

  it.each<[string, StepValues, number | undefined]>([
    ['the effective one', { N: 100, Neff: 40 }, 40],
    ['the effective one of 0 %', { N: 100, Neff: 0 }, 0],
    ['the total where there is no effective one', { N: 63 }, 63],
    ['none', {}, undefined],
  ])('of the cloud cover is %s', async (_, values, expected) => {
    const [step] = await readSteps({ steps: [{ at, ...values }] });
    expect(step.cloudCoverPct).toBe(expected);
  });

  it('that the file leaves out is absent, not 0', async () => {
    const [step] = await readSteps({ steps: [{ at }] });
    expect(plain(step)).toEqual({ at: new Date('2026-12-24T10:00:00Z') });
  });

  it('of 0 stays 0', async () => {
    const zeros = {
      DD: 0,
      FF: 0,
      FX1: 0,
      R101: 0,
      RR1c: 0,
      RRS1c: 0,
      Rad1h: 0,
      Rd02: 0,
      SunD1: 0,
      T5cm: 273.15,
      ww: 0,
    };
    const [step] = await readSteps({ steps: [{ at, ...zeros }] });
    expect(plain(step)).toEqual({
      at: new Date('2026-12-24T10:00:00Z'),
      globalRadiationWhM2: 0,
      groundTemperatureC: 0,
      precipitationMm: 0,
      rainChanceDayPct: 0,
      rainChanceHourPct: 0,
      snowMm: 0,
      sunshineMin: 0,
      weatherCode: 0,
      windDirectionDeg: 0,
      windGustKmh: 0,
      windSpeedKmh: 0,
    });
  });

  it('converts RRS1c as mm water equivalent, T5cm from kelvin to Celsius, and Rad1h from kJ/m² to Wh/m²', async () => {
    const [step] = await readSteps({
      steps: [{ at, RR1c: 2.3, RRS1c: 1.4, Rad1h: 850, T5cm: 268.55, TTT: 274.25 }],
    });
    expect(plain(step)).toMatchObject({
      globalRadiationWhM2: 236.111,
      groundTemperatureC: -4.6,
      precipitationMm: 2.3,
      snowMm: 1.4,
      temperatureC: 1.1,
    });
  });

  it('stays at its own step beside gaps', async () => {
    const steps = await readSteps({
      steps: hourly(at, '2026-12-24T14', (_, index) => (index === 3 ? { TTT: 273.15 } : {})),
    });
    expect(steps.map(({ temperatureC }) => temperatureC)).toEqual([
      undefined,
      undefined,
      undefined,
      0,
      undefined,
    ]);
  });
});

describe('the head of a file', () => {
  const steps = hourly('2026-12-24T10', '2026-12-24T12', () => ({ TTT: 280.15 }));

  it('may have a name with umlauts in Latin-1', async () => {
    const forecast = await read(forecastAnswer({ name: 'MÜLLHEIM-HÜGELHEIM', steps }));
    expect(forecast.steps).toHaveLength(3);
  });

  it('gives a point in the south and west, below the sea', async () => {
    const forecast = await read(forecastAnswer({ coordinates: '-54.80,-2.42,-3.5', steps }));
    expect(forecast).toMatchObject({
      elevationM: -3.5,
      point: { latitude: -2.42, longitude: -54.8 },
    });
  });
});

describe('a damaged file', () => {
  const xml = forecastXml({
    steps: hourly('2026-12-24T10', '2026-12-24T13', () => ({ RR1c: 0.5, TTT: 280.15 })),
  });
  const replaced = (from: string | RegExp, to: string): string => {
    const text = xml.replace(from, to);
    if (text === xml) throw new Error(`Nothing was replaced for ${from}`);
    return text;
  };
  const upTo = (part: string) => xml.slice(0, xml.indexOf(part));
  /** The text of the element `RR1c`, four values. */
  const RAIN = '       0.50       0.50       0.50       0.50';
  const SECOND = '<dwd:TimeStep>2026-12-24T11:00:00.000Z';

  it.each([
    ['one value too few', replaced(RAIN, RAIN.slice(11)), 'RR1c has 3 values for 4 steps.'],
    ['one value too many', replaced(RAIN, `${RAIN}  0.50`), 'RR1c has 5 values for 4 steps.'],
    ['no value at all', replaced(RAIN, ''), 'RR1c has 1 values for 4 steps.'],
    [
      'an element missing',
      replaced('dwd:elementName="Rd02"', 'dwd:elementName="Rd03"'),
      'the element Rd02 is missing.',
    ],
    [
      'RRS1c missing',
      replaced('dwd:elementName="RRS1c"', 'dwd:elementName="RRS3c"'),
      'the element RRS1c is missing.',
    ],
    [
      'T5cm missing',
      replaced('dwd:elementName="T5cm"', 'dwd:elementName="T10cm"'),
      'the element T5cm is missing.',
    ],
    [
      'Rad1h missing',
      replaced('dwd:elementName="Rad1h"', 'dwd:elementName="Rad3h"'),
      'the element Rad1h is missing.',
    ],
    [
      'an element in another letter case',
      replaced('dwd:elementName="Td"', 'dwd:elementName="TD"'),
      'the element Td is missing.',
    ],
    [
      'RRS1c with wrong value count',
      replaced(
        '<dwd:Forecast dwd:elementName="RRS1c">\n                    <dwd:value>          -          -          -          -</dwd:value>',
        '<dwd:Forecast dwd:elementName="RRS1c">\n                    <dwd:value>          -          -          -</dwd:value>',
      ),
      'RRS1c has 3 values for 4 steps.',
    ],
    [
      'T5cm with a non-number value',
      replaced(
        '<dwd:Forecast dwd:elementName="T5cm">\n                    <dwd:value>          -          -          -          -</dwd:value>',
        '<dwd:Forecast dwd:elementName="T5cm">\n                    <dwd:value>          -      abc          -          -</dwd:value>',
      ),
      'a value of T5cm is not a number.',
    ],
    [
      'a word for a value',
      replaced(RAIN, RAIN.replace('0.50', ' NaN')),
      'a value of RR1c is not a number.',
    ],
    [
      'a decimal comma',
      replaced(RAIN, RAIN.replace('0.50', '0,50')),
      'a value of RR1c is not a number.',
    ],
    [
      'two steps swapped',
      replaced(SECOND, '<dwd:TimeStep>2026-12-24T14:00:00.000Z'),
      'the forecast steps are not in order of time.',
    ],
    [
      'a step twice',
      replaced(SECOND, '<dwd:TimeStep>2026-12-24T10:00:00.000Z'),
      'the forecast steps are not in order of time.',
    ],
    [
      'a step without a zone',
      replaced(SECOND, '<dwd:TimeStep>2026-12-24T11:00:00.000'),
      'a forecast step cannot be read.',
    ],
    [
      'a step on no date',
      replaced(SECOND, '<dwd:TimeStep>2026-13-24T11:00:00.000Z'),
      'a forecast step cannot be read.',
    ],
    ['no time of issue', replaced('dwd:IssueTime', 'dwd:Issued'), undefined],
    [
      'an empty time of issue',
      replaced('<dwd:IssueTime>2026-12-24T03:00:00.000Z', '<dwd:IssueTime>'),
      'the time of issue cannot be read.',
    ],
    [
      'the forecast of another point',
      replaced('<kml:name>10803', '<kml:name>10805'),
      'the file is for 10805, not for 10803.',
    ],
    [
      'no position',
      replaced('7.83,48.02,236.0', '7.83,,236.0'),
      'the position of mosmix:10803 cannot be read.',
    ],
    [
      'no height',
      replaced('7.83,48.02,236.0', '7.83,48.02'),
      'the elevation of mosmix:10803 cannot be read.',
    ],
    [
      'latitude and longitude outside their range',
      replaced('7.83,48.02,236.0', '48.02,107.83,236.0'),
      'the position of mosmix:10803 cannot be read.',
    ],
    ['its end missing after the last value', upTo('            <kml:Point>'), undefined],
    ['its end missing inside a value', upTo('0.50       0.50</dwd:value>'), undefined],
    ['only the last tag missing', upTo('</kml:kml>'), undefined],
  ])('with %s fails as a changed layout', async (_, damaged, sentence) => {
    await expect(read(forecastAnswer(damaged))).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
      ...(sentence && { message: expect.stringContaining(sentence) }),
    });
  });

  it('without steps fails as a changed layout', async () => {
    await expect(read(forecastAnswer({ steps: [] }))).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
    });
  });

  it.each([
    ['cut in the middle', () => forecastKmz(xml).slice(0, 700)],
    ['without its last byte', () => forecastKmz(xml).slice(0, -1)],
    ['that holds no file', () => zipFile([])],
  ])('in an archive %s fails as a changed layout', async (_, archive) => {
    await expect(read(new Response(archive()))).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
    });
  });
});

describe('the file of a point', () => {
  const input = { steps: hourly('2026-12-24T10', '2026-12-24T11', () => ({ TTT: 280.15 })) };
  const readAgain = () => getPointForecast('mosmix:10803', startCall().deadline);
  const MINUTE_MS = 60_000;

  it('is looked for under the code without the prefix', async () => {
    dwd.answer(forecastAddress('E897'), forecastAnswer({ ...input, code: 'E897' }));
    const forecast = await getPointForecast('mosmix:E897', startCall().deadline);
    expect(forecast?.steps).toHaveLength(2);
  });

  it('is no error when DWD has none', async () => {
    dwd.answer(FREIBURG, htmlPage(404, '404 Not Found'));
    expect(await readAgain()).toBeUndefined();
  });

  it('is read again after 30 minutes', async () => {
    await read(forecastAnswer(input));
    await pass(30 * MINUTE_MS - 1);
    await readAgain();
    expect(dwd.sent).toHaveLength(1);

    await pass(1);
    const later = { ...input, issuedAt: '2026-12-24T09:00:00.000Z' };
    expect((await read(forecastAnswer(later))).issuedAt).toEqual(new Date('2026-12-24T09:00:00Z'));
  });

  it('stands in for up to 6 hours when DWD fails', async () => {
    await read(forecastAnswer(input));
    await pass(6 * 60 * MINUTE_MS - 1);
    dwd.answer(FREIBURG, htmlPage(504), htmlPage(504));
    expect((await readAgain())?.steps).toHaveLength(2);

    await pass(1);
    await expect(readAgain()).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });
});
