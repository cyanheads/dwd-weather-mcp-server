/**
 * @fileoverview Which forecast point stands for a place. The catalogue can be a kilometre off, so the position in a
 * point's own file has the last word, and a point without a file gives way to the next. The points stand due north of
 * Freiburg at chosen distances.
 * @module tests/services/forecast/nearest-forecast.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChosenForecast } from '@/services/forecast/nearest-forecast.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import { forecastAddress, forecastAnswer, hourly } from '../../helpers/forecast-file.js';
import { answerPointLists, type PointInput } from '../../helpers/points-around.js';
import { startCall } from '../../helpers/test-deadline.js';

const dwd = useFakeDwd();

/** Each test starts with nothing kept. */
let services: typeof import('@/services/forecast/nearest-forecast.js');
beforeEach(async () => {
  vi.resetModules();
  services = await import('@/services/forecast/nearest-forecast.js');
});

const PLACE = { point: { latitude: 48, longitude: 7.85 } };
const GUNDELFINGEN = { code: '10803', name: 'Gundelfingen', northKm: 5 } satisfies PointInput;
const DENZLINGEN = { code: '10805', name: 'Denzlingen', northKm: 9 } satisfies PointInput;
const EMMENDINGEN = { code: 'E123', name: 'Emmendingen', northKm: 13 } satisfies PointInput;
const KENZINGEN = { code: '10807', name: 'Kenzingen', northKm: 24 } satisfies PointInput;
const SCHAUINSLAND = {
  code: 'K2360',
  elevationM: 1205,
  name: 'Schauinsland',
  northKm: 2,
} satisfies PointInput;

/** The file of a point, at a latitude of two decimals. 0.01 degrees are 1.11195 km. */
const file = (code: string, latitude: number, elevationM = 250) =>
  forecastAnswer({
    code,
    coordinates: `7.85,${latitude.toFixed(2)},${elevationM.toFixed(1)}`,
    steps: hourly('2026-12-24T10', '2026-12-24T12'),
  });
const noFile = () => htmlPage(404, '404 Not Found');

const answerFiles = (files: Readonly<Record<string, Response>>) => {
  for (const [code, answer] of Object.entries(files)) dwd.answer(forecastAddress(code), answer);
};

async function nearest(
  points: readonly PointInput[],
  files: Readonly<Record<string, Response>>,
  place: Parameters<typeof services.findNearestForecast>[0] = PLACE,
) {
  answerPointLists(dwd, PLACE.point, points);
  answerFiles(files);
  return services.findNearestForecast(place, startCall().deadline);
}
/** Name and distance in tenths of a kilometre. */
const inShort = (chosen: ChosenForecast | undefined) => {
  if (!chosen) return;
  const { alternatives, distanceKm, station } = chosen.choice;
  return {
    alternatives: alternatives.map((other) => [
      other.station.name,
      Number(other.distanceKm.toFixed(1)),
    ]),
    chosen: [station.name, distanceKm === undefined ? undefined : Number(distanceKm.toFixed(1))],
  };
};

describe('the nearest forecast', () => {
  it('has position, height and distance of its own file', async () => {
    const chosen = await nearest([GUNDELFINGEN], { '10803': file('10803', 48.06, 261) });
    expect(chosen?.choice).toMatchObject({
      because: 'Nearest forecast point, 6.7 km away.',
      distanceKm: expect.closeTo(6.672, 2),
      station: {
        elevationM: 261,
        id: 'mosmix:10803',
        name: 'Gundelfingen',
        point: { latitude: 48.06, longitude: 7.85 },
      },
    });
    expect(chosen?.forecast.steps).toHaveLength(3);
  });

  it('is that of another point when its file puts the first one farther away', async () => {
    const bischofslinde = { ...DENZLINGEN, name: 'Bischofslinde', northKm: 6 };
    const chosen = await nearest([GUNDELFINGEN, bischofslinde], {
      '10803': file('10803', 48.07),
      '10805': file('10805', 48.05),
    });
    expect(inShort(chosen)).toEqual({
      alternatives: [['Gundelfingen', 7.8]],
      chosen: ['Bischofslinde', 5.6],
    });
  });

  it('stays the first when the other file is no nearer', async () => {
    const bischofslinde = { ...DENZLINGEN, name: 'Bischofslinde', northKm: 6 };
    const chosen = await nearest([GUNDELFINGEN, bischofslinde], {
      '10803': file('10803', 48.07),
      '10805': file('10805', 48.08),
    });
    expect(inShort(chosen)?.chosen).toEqual(['Gundelfingen', 7.8]);
  });

  it('names at most three others, nearest first', async () => {
    const lahr = { code: '10809', name: 'Lahr', northKm: 38 };
    const points = [lahr, KENZINGEN, DENZLINGEN, EMMENDINGEN, GUNDELFINGEN];
    const chosen = await nearest(points, { '10803': file('10803', 48.04) });
    expect(inShort(chosen)).toEqual({
      alternatives: [
        ['Denzlingen', 9],
        ['Emmendingen', 13],
        ['Kenzingen', 24],
      ],
      chosen: ['Gundelfingen', 4.4],
    });
  });
});

describe('a point without a file', () => {
  it('gives way to the next, which says so', async () => {
    const chosen = await nearest([GUNDELFINGEN, DENZLINGEN], {
      '10803': noFile(),
      '10805': file('10805', 48.08),
    });
    expect(inShort(chosen)).toEqual({ alternatives: [], chosen: ['Denzlingen', 8.9] });
    expect(chosen?.choice.because).toBe(
      'Nearest forecast point, 8.9 km away. DWD has no forecast file for Gundelfingen.',
    );
  });

  it('may be followed by a second one', async () => {
    const chosen = await nearest([GUNDELFINGEN, DENZLINGEN, EMMENDINGEN], {
      '10803': noFile(),
      '10805': noFile(),
      E123: file('E123', 48.12),
    });
    expect(inShort(chosen)?.chosen).toEqual(['Emmendingen', 13.3]);
    expect(chosen?.choice.because).toContain(
      'DWD has no forecast file for Gundelfingen and Denzlingen.',
    );
  });

  it('three times over ends the search, and no fourth is asked', async () => {
    const points = [GUNDELFINGEN, DENZLINGEN, EMMENDINGEN, KENZINGEN];
    const files = { '10803': noFile(), '10805': noFile(), E123: noFile() };
    expect(await nearest(points, files)).toBeUndefined();
  });
});

describe('the distance of a forecast point', () => {
  it('may be 49.9 km', async () => {
    const chosen = await nearest([{ ...GUNDELFINGEN, northKm: 49.9 }], {
      '10803': file('10803', 48.44),
    });
    expect(inShort(chosen)?.chosen).toEqual(['Gundelfingen', 48.9]);
  });

  it('may not be 50.1 km, and nothing is asked for', async () => {
    expect(await nearest([{ ...GUNDELFINGEN, northKm: 50.1 }], {})).toBeUndefined();
  });
});

describe('a point far above a named place', () => {
  const VALLEY = { ...PLACE, lowestGroundM: 200 };

  it('is passed over for one in the valley', async () => {
    const chosen = await nearest(
      [SCHAUINSLAND, GUNDELFINGEN],
      { '10803': file('10803', 48.04) },
      VALLEY,
    );
    expect(chosen?.choice).toMatchObject({
      because:
        'Nearest forecast point, 4.4 km away; Schauinsland is nearer, but more than 300 m above the lowest ground of the place.',
      station: { name: 'Gundelfingen' },
    });
    expect(inShort(chosen)?.alternatives).toEqual([['Schauinsland', 2]]);
  });

  it('is taken when the valley has none within 40 km', async () => {
    const chosen = await nearest(
      [SCHAUINSLAND, { ...GUNDELFINGEN, northKm: 40.1 }],
      { K2360: file('K2360', 48.02, 1205) },
      VALLEY,
    );
    expect(inShort(chosen)?.chosen).toEqual(['Schauinsland', 2.2]);
  });

  it('is judged by the height in its file, not that of the catalogue', async () => {
    // 501 m in the file, 301 m above the valley.
    const chosen = await nearest(
      [GUNDELFINGEN, DENZLINGEN],
      { '10803': file('10803', 48.04, 501), '10805': file('10805', 48.08, 500) },
      VALLEY,
    );
    expect(inShort(chosen)?.chosen).toEqual(['Denzlingen', 8.9]);
  });
});

describe('a failure', () => {
  it('of the nearest file fails, and no other point takes its place', async () => {
    await expect(
      nearest([GUNDELFINGEN, DENZLINGEN], { '10803': htmlPage(504) }),
    ).rejects.toMatchObject({ data: { reason: 'upstream_unavailable' } });
  });
});

describe('a requested point', () => {
  const POINT = {
    elevationM: 250,
    id: 'mosmix:10805',
    name: 'Denzlingen',
    point: { latitude: 48.0809, longitude: 7.85 },
  };
  const request = async (answer: Response, place?: typeof PLACE) => {
    answerPointLists(dwd, PLACE.point, [GUNDELFINGEN, DENZLINGEN, EMMENDINGEN]);
    dwd.answer(forecastAddress('10805'), answer);
    return services.getRequestedForecast(POINT, place, startCall().deadline);
  };

  it('is kept although another is nearer, with its distance from the place', async () => {
    const chosen = await request(file('10805', 48.08, 235), PLACE);
    expect(chosen?.choice).toMatchObject({
      because: 'This station was requested.',
      station: { elevationM: 235, id: 'mosmix:10805' },
    });
    expect(inShort(chosen)).toEqual({
      alternatives: [
        ['Gundelfingen', 5],
        ['Emmendingen', 13],
      ],
      chosen: ['Denzlingen', 8.9],
    });
  });

  it('has no distance without a place, and the others have theirs from it', async () => {
    const chosen = await request(file('10805', 48.08));
    expect(inShort(chosen)).toEqual({
      alternatives: [
        ['Gundelfingen', 3.9],
        ['Emmendingen', 4.1],
      ],
      chosen: ['Denzlingen', undefined],
    });
  });

  it('without a file gives nothing', async () => {
    expect(await request(noFile(), PLACE)).toBeUndefined();
  });
});
