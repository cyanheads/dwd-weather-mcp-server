/**
 * @fileoverview `dwd_get_health_forecast` through its whole contract, with DWD's servers as the only fake. Notices,
 * errors and limits are those of docs/design.md, tool 5; dates are counted by hand and distances worked out apart from
 * the server. The text of a result is read back with an independent Markdown parser.
 * @module tests/tools/get-health-forecast.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { htmlPage } from '../helpers/dwd-answers.js';
import { type Answer, delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { BACKUP_MAPS, MAPS } from '../helpers/fake-map.js';
import {
  bioweatherFile,
  fileAnswer,
  HEALTH_FILES,
  type HealthMap,
  type HealthProduct,
  healthMapAnswer,
  pollenFile,
  STRESS_TOWNS,
  stressFile,
  stressTimes,
  type ThreeDays,
  UV_TOWNS,
  uvFile,
} from '../helpers/health-server.js';
import { northOf } from '../helpers/points-around.js';
import { type ReadBlock, readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import { times } from '../helpers/station-server.js';
import { startCall } from '../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

/** 10:00 in Germany: UV and stress are of today, pollen and bioweather still of yesterday. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

type GetHealth =
  typeof import('@/mcp-server/tools/definitions/get-health-forecast.tool.js')['getHealthForecast'];
type Input = Parameters<typeof runToolContract<GetHealth>>[1];

beforeAll(async () => {
  const [index, regions] = await Promise.all([
    import('@/services/places/place-index.js'),
    import('@/services/places/regions.js'),
  ]);
  await index.getPlaceIndex();
  // The real modules, kept for every start of the tool: reading the lists of places takes longer than a test.
  vi.doMock('@/services/places/place-index.js', () => ({ ...index }));
  vi.doMock('@/services/places/regions.js', () => ({ ...regions }));
});

/** The tool of a process that has just started and has read nothing from DWD yet. */
let tool: GetHealth;
beforeEach(async () => {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-health-forecast.tool.js'))
    .getHealthForecast;
});
afterEach(async () => {
  const { abortSharedLoads } = await import('@/services/dwd/shared-load.js');
  await abortSharedLoads();
  await pass(0);
});

const PRODUCTS = ['pollen', 'uv', 'thermal_stress', 'bioweather'] as const;
const ALL = [...PRODUCTS];
const FREIBURG = { place: 'Freiburg im Breisgau' };

type Answers = Answer | readonly Answer[];
interface Served extends Partial<Record<HealthProduct, Answers>> {
  readonly map?: HealthMap;
}

/** Registers answers for all that a call may read. An answer that nothing asks for does no harm. */
function serve({
  bioweather = fileAnswer(bioweatherFile()),
  map = {},
  pollen = fileAnswer(pollenFile()),
  thermal_stress = fileAnswer(stressFile()),
  uv = fileAnswer(uvFile()),
}: Served = {}): void {
  const answers = { bioweather, pollen, thermal_stress, uv };
  for (const product of PRODUCTS) {
    dwd.answer(HEALTH_FILES[product], ...([answers[product]].flat() as Answer[]));
  }
  dwd.answer(MAPS, ...times(4, healthMapAnswer(map)));
  dwd.answer(STATION_LIST, stationListAnswer());
}

async function run(input: Input, signal?: AbortSignal) {
  const result = await runToolContract(tool, input, signal && { context: { signal } });
  const [text = '', trailer = ''] = result.content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  const data = result.structuredContent as Record<string, any>;
  return { data, isError: result.isError === true, text, trailer };
}

/** A call that has to succeed. */
async function ask(input: Input, served?: Served) {
  serve(served);
  const answer = await run(input);
  expect(answer.isError, answer.text).toBe(false);
  return answer.data;
}

/** The error of a call as a client gets it, which has to say the same in both places. */
function errorIn({ data, isError, text }: Awaited<ReturnType<typeof run>>) {
  expect(isError, JSON.stringify(data).slice(0, 300)).toBe(true);
  const { code, data: details, message } = data.error;
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)|`/g, '');
  expect(plain).toContain(message);
  if (details?.recovery) expect(plain).toContain(details.recovery.hint);
  return { code, details, hint: details?.recovery?.hint, message, reason: details?.reason };
}

const pathsSent = () =>
  dwd.sent.map(({ url }) =>
    url.pathname.endsWith('/ows')
      ? String(url.searchParams.get('typeNames'))
      : String(url.pathname.split('/').at(-1)),
  );

const DATA_CREDIT =
  'Based on data from Deutscher Wetterdienst (CC BY 4.0); units converted and values selected or summarised by this server.';
const PLACE_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';

/** Every kind of value there is: all levels of pollen, a plant without any, all words for stress and an unknown one. */
const VARIED: Served = {
  pollen: fileAnswerOf(
    pollenFile({
      levels: {
        111: {
          Erle: ['2', '2-3', '3'],
          Esche: ['-1', '-1', '-1'],
          Graeser: ['0', '-1', '0'],
          Hasel: ['0-1', '1', '1-2'],
        },
      },
    }),
  ),
  thermal_stress: fileAnswerOf(
    stressFile({
      towns: {
        ...STRESS_TOWNS,
        Freiburg: stressTimes([
          'keine',
          'gering',
          'mittel',
          'hoch',
          'stark',
          'sehr hoch',
          'extrem',
          '-1',
        ]),
      },
    }),
  ),
  uv: fileAnswerOf(uvFile({ towns: { ...UV_TOWNS, Freiburg: [1, 0, -1] } })),
};
/** A file that can be served any number of times. */
function fileAnswerOf(file: unknown): Answer {
  return () => fileAnswer(file);
}

const BADEN_HALF_DAY = {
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
  recommendations: [
    { name: 'Wettereinfluss auf das allgemeine Befinden', value: 'Bewegung im Freien' },
    {
      name: 'Wettereinfluss auf das Herz- und Kreislaufgeschehen',
      value: 'schonendes Verhalten, Vermeidung ungewohnter  Aktivitäten',
    },
  ],
};

describe('a result', () => {
  it('has all four forecasts, each with its area, its times and the day of every value', async () => {
    const none = [
      { date: '2026-12-23', level: '0', text: 'none' },
      { date: '2026-12-24', level: '0', text: 'none' },
      { date: '2026-12-25', level: '0', text: 'none' },
    ];
    expect(await ask({ ...FREIBURG, products: ALL }, VARIED)).toEqual({
      attribution: [DATA_CREDIT, PLACE_CREDIT],
      bioweather: {
        issued_at: '2026-12-23T11:00:00+01:00',
        language: 'de',
        next_update: '2026-12-24T11:00:00+01:00',
        out_of_date: false,
        periods: [
          { ...BADEN_HALF_DAY, date: '2026-12-23', half_day: 'afternoon' },
          { ...BADEN_HALF_DAY, date: '2026-12-24', half_day: 'morning' },
          { ...BADEN_HALF_DAY, date: '2026-12-24', half_day: 'afternoon' },
          { ...BADEN_HALF_DAY, date: '2026-12-25', half_day: 'morning' },
          { ...BADEN_HALF_DAY, date: '2026-12-25', half_day: 'afternoon' },
        ],
        zone: 'Baden',
      },
      notice:
        'The pollen values start on 2026-12-23, the day DWD issued them. The bioweather values start on 2026-12-23, the day DWD issued them. Pollen is forecast for the region Oberrhein und unteres Neckartal, not for Freiburg im Breisgau alone.',
      pollen: {
        issued_at: '2026-12-23T11:00:00+01:00',
        next_update: '2026-12-24T11:00:00+01:00',
        out_of_date: false,
        plants: [
          {
            days: [
              { date: '2026-12-23', level: '0-1', text: 'none to low' },
              { date: '2026-12-24', level: '1', text: 'low' },
              { date: '2026-12-25', level: '1-2', text: 'low to medium' },
            ],
            name: 'hazel',
            name_de: 'Hasel',
          },
          {
            days: [
              { date: '2026-12-23', level: '2', text: 'medium' },
              { date: '2026-12-24', level: '2-3', text: 'medium to high' },
              { date: '2026-12-25', level: '3', text: 'high' },
            ],
            name: 'alder',
            name_de: 'Erle',
          },
          {
            days: [{ date: '2026-12-23' }, { date: '2026-12-24' }, { date: '2026-12-25' }],
            name: 'ash',
            name_de: 'Esche',
          },
          { days: none, name: 'birch', name_de: 'Birke' },
          {
            days: [none[0], { date: '2026-12-24' }, none[2]],
            name: 'grasses',
            name_de: 'Gräser',
          },
          { days: none, name: 'rye', name_de: 'Roggen' },
          { days: none, name: 'mugwort', name_de: 'Beifuß' },
          { days: none, name: 'ragweed', name_de: 'Ambrosia' },
        ],
        region: 'Oberrhein und unteres Neckartal',
      },
      products_unavailable: [],
      resolved: {
        also_matches: [],
        district: 'Freiburg im Breisgau',
        input: 'Freiburg im Breisgau',
        kind: 'municipality',
        latitude: 47.9948,
        longitude: 7.8499,
        matched_by: 'name',
        name: 'Freiburg im Breisgau',
        state: 'Baden-Württemberg',
      },
      thermal_stress: {
        days: [
          { date: '2026-12-24', hour_cet: 3, stress: 'none', stress_de: 'keine' },
          { date: '2026-12-24', hour_cet: 9, stress: 'low', stress_de: 'gering' },
          { date: '2026-12-24', hour_cet: 15, stress: 'medium', stress_de: 'mittel' },
          { date: '2026-12-24', hour_cet: 21, stress: 'high', stress_de: 'hoch' },
          { date: '2026-12-25', hour_cet: 3, stress: 'high', stress_de: 'stark' },
          { date: '2026-12-25', hour_cet: 9, stress: 'very high', stress_de: 'sehr hoch' },
          { date: '2026-12-25', hour_cet: 15, stress_de: 'extrem' },
          { date: '2026-12-25', hour_cet: 21 },
          { date: '2026-12-26', hour_cet: 3, stress: 'none', stress_de: 'keine' },
          { date: '2026-12-26', hour_cet: 9, stress: 'none', stress_de: 'keine' },
          { date: '2026-12-26', hour_cet: 15, stress: 'none', stress_de: 'keine' },
          { date: '2026-12-26', hour_cet: 21, stress: 'none', stress_de: 'keine' },
          { date: '2026-12-27', hour_cet: 3, stress: 'none', stress_de: 'keine' },
        ],
        distance_km: 0.8,
        issued_at: '2026-12-24T07:30:00+01:00',
        next_update: '2026-12-25T07:30:00+01:00',
        out_of_date: false,
        town: 'Freiburg',
        town_elevation_m: 269,
      },
      uv: {
        days: [
          { date: '2026-12-24', index: 1 },
          { date: '2026-12-25', index: 0 },
          { date: '2026-12-26' },
        ],
        distance_km: 0.8,
        issued_at: '2026-12-24T07:30:00+01:00',
        next_update: '2026-12-25T07:30:00+01:00',
        out_of_date: false,
        town: 'Freiburg',
        town_elevation_m: 269,
      },
    });
  });

  it.each<[string, Input]>([
    ['nothing said about products', FREIBURG],
    ['an empty list of products', { ...FREIBURG, products: [] }],
  ])('has pollen and the UV index with %s', async (_what, input) => {
    const data = await ask(input);
    expect(PRODUCTS.filter((product) => product in data)).toEqual(['pollen', 'uv']);
    expect(data.products_unavailable).toEqual([]);
    expect(pathsSent().sort()).toEqual([
      'dwd:Pollenfluggebiete',
      'dwd:Uv_Stationen',
      's31fg.json',
      'uvi.json',
    ]);
  });

  it.each(PRODUCTS)('has %s alone when nothing else is asked for', async (product) => {
    const data = await ask({ ...FREIBURG, products: [product, product] });
    expect(PRODUCTS.filter((name) => name in data)).toEqual([product]);
    expect(data.products_unavailable).toEqual([]);
  });

  it('is in summer time in summer, but for the hours of the stress forecast', async () => {
    vi.setSystemTime('2026-07-01T08:00:00Z');
    const town = {
      forecastDay: '2026-07-01',
      lastUpdate: '2026-07-01T07:30:00',
      nextUpdate: '2026-07-02T07:30:00',
    };
    const data = await ask(
      { ...FREIBURG, products: ALL },
      {
        bioweather: fileAnswer(
          bioweatherFile({
            dates: ['2026-06-30', '2026-07-01', '2026-07-02'],
            lastUpdate: '2026-06-30 11:00',
            nextUpdate: '2026-07-01 11:00',
          }),
        ),
        pollen: fileAnswer(
          pollenFile({
            lastUpdate: '2026-06-30 11:00 Uhr',
            levels: { 111: { Graeser: ['3', '3', '2'] } },
            nextUpdate: '2026-07-01 11:00 Uhr',
          }),
        ),
        thermal_stress: fileAnswer(
          stressFile({
            ...town,
            towns: { ...STRESS_TOWNS, Freiburg: stressTimes(['keine', 'mittel', 'sehr hoch']) },
          }),
        ),
        uv: fileAnswer(uvFile({ ...town, towns: { ...UV_TOWNS, Freiburg: [9, 8, 10] } })),
      },
    );
    expect(data.uv).toMatchObject({
      days: [
        { date: '2026-07-01', index: 9 },
        { date: '2026-07-02', index: 8 },
        { date: '2026-07-03', index: 10 },
      ],
      issued_at: '2026-07-01T07:30:00+02:00',
      next_update: '2026-07-02T07:30:00+02:00',
    });
    expect(data.thermal_stress.days[2]).toEqual({
      date: '2026-07-01',
      hour_cet: 15,
      stress: 'very high',
      stress_de: 'sehr hoch',
    });
    expect(data.pollen).toMatchObject({
      issued_at: '2026-06-30T11:00:00+02:00',
      next_update: '2026-07-01T11:00:00+02:00',
      out_of_date: false,
    });
    expect(data.bioweather.next_update).toBe('2026-07-01T11:00:00+02:00');
  });
});

describe('the place', () => {
  it.each([
    ['„Garmisch–Partenkirchen“', 'Garmisch-Partenkirchen'],
    ['  Frankfurt a.M. ', 'Frankfurt am Main'],
    // The umlaut as a letter and a mark.
    ['Mu\u0308nchen', 'München'],
    ['Munich', 'München'],
  ])('is found as %s', async (place, name) => {
    expect((await ask({ place, products: ['uv'] })).resolved).toMatchObject({ name });
  });

  it.each<[string, Input, string, number, number, object]>([
    ['a valley town', { place: 'Garmisch-Partenkirchen' }, 'München', 515, 82.2, {}],
    [
      'the station on the summit',
      { place: 'Zugspitze' },
      'Zugspitze',
      2960,
      0.2,
      { kind: 'station', matched_by: 'station_name' },
    ],
    [
      'coordinates in the valley',
      { latitude: 47.4917, longitude: 11.0955 },
      'Zugspitze',
      2960,
      11.3,
      { latitude: 47.4917, longitude: 11.0955, matched_by: 'coordinates' },
    ],
  ])(
    'that is %s gets the UV index of its town',
    async (_what, input, town, height, km, resolved) => {
      // The station and the point lie in this municipality or beside it. A town is not looked up.
      const cells = { Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] };
      const towns = { ...UV_TOWNS, München: [1, 1, 1], Zugspitze: [2, 2, 2] } as const;
      const data = await ask(
        { ...input, products: ['uv'] },
        { map: { cells }, uv: fileAnswer(uvFile({ towns })) },
      );
      expect(data.uv).toMatchObject({ distance_km: km, town, town_elevation_m: height });
      expect(data.uv.days[0].index).toBe(town === 'München' ? 1 : 2);
      expect(data.resolved).toMatchObject(resolved);
    },
  );
});

describe('notice', () => {
  const REGION =
    'Pollen is forecast for the region Oberrhein und unteres Neckartal, not for Freiburg im Breisgau alone.';
  const NO_LOAD = 'No pollen load is forecast for these days.';
  /** Without a load the notice would have one more sentence. */
  const LOAD = pollenFile({ levels: { 111: { Hasel: ['0', '0', '0-1'] } } });

  it.each([
    ['2026-12-24T09:59:59Z', false],
    ['2026-12-24T10:00:00Z', false],
    ['2026-12-24T10:00:01Z', true],
  ])('at %s calls a file that was due at 11:00 out of date: %s', async (now, isOld) => {
    vi.setSystemTime(now);
    const data = await ask({ ...FREIBURG, products: ['pollen'] }, { pollen: fileAnswer(LOAD) });
    expect(data.pollen.out_of_date).toBe(isOld);
    const age = isOld
      ? "DWD's pollen file should have been replaced at 2026-12-24T11:00:00+01:00; these values are from 2026-12-23."
      : 'The pollen values start on 2026-12-23, the day DWD issued them.';
    expect(data.notice).toBe(`${age} ${REGION}`);
  });

  it('names each file that is out of date', async () => {
    vi.setSystemTime('2026-12-25T07:00:00Z');
    const { notice } = await ask({ ...FREIBURG, products: ['bioweather', 'thermal_stress', 'uv'] });
    expect(notice).toBe(
      "DWD's UV index file should have been replaced at 2026-12-25T07:30:00+01:00; these values are from 2026-12-24. DWD's thermal stress file should have been replaced at 2026-12-25T07:30:00+01:00; these values are from 2026-12-24. DWD's bioweather file should have been replaced at 2026-12-24T11:00:00+01:00; these values are from 2026-12-23.",
    );
  });

  it.each([
    ['2026-12-23T22:59:59Z', undefined],
    [
      '2026-12-23T23:00:00Z',
      'The UV index values start on 2026-12-23, the day DWD issued them. The thermal stress values start on 2026-12-23, the day DWD issued them.',
    ],
  ])('at %s knows the date in Germany', async (now, notice) => {
    vi.setSystemTime(now);
    const issued = {
      forecastDay: '2026-12-23',
      lastUpdate: '2026-12-23T07:30:00',
      nextUpdate: '2026-12-24T07:30:00',
    };
    const data = await ask(
      { ...FREIBURG, products: ['uv', 'thermal_stress'] },
      { thermal_stress: fileAnswer(stressFile(issued)), uv: fileAnswer(uvFile(issued)) },
    );
    expect(data.notice).toBe(notice);
  });

  describe('that there is no pollen load', () => {
    const noticeFor = async (hazel: ThreeDays) => {
      const file = pollenFile({
        lastUpdate: '2026-12-24 11:00 Uhr',
        levels: { 111: { Hasel: hazel } },
        nextUpdate: '2026-12-25 11:00 Uhr',
      });
      const input = { ...FREIBURG, products: ['pollen'] };
      return (await ask(input, { pollen: fileAnswer(file) })).notice;
    };
    it('is given when every value is 0', async () => {
      expect(await noticeFor(['0', '0', '0'])).toBe(`${NO_LOAD} ${REGION}`);
    });
    it.each<[string, ThreeDays]>([
      ['a load on the last day', ['0', '0', '0-1']],
      ['a value missing', ['0', '-1', '0']],
      ['a plant without values', ['-1', '-1', '-1']],
    ])('is not given with %s', async (_what, hazel) => {
      expect(await noticeFor(hazel)).toBe(REGION);
    });
  });

  describe('on the town', () => {
    const CENTRE = { latitude: 47.4924, longitude: 11.0861 };
    /** For Garmisch-Partenkirchen, whose lowest ground is 674 m, with only these towns in file and list. */
    const noticeFor = async (...towns: readonly [name: string, metres: number, km: number][]) => {
      const uvTowns = towns.map(([name, metres, km]) => {
        const { latitude, longitude } = northOf(CENTRE, km);
        return `${name},${metres},${latitude},${longitude}`;
      });
      const file = uvFile({
        towns: Object.fromEntries(towns.map(([name]) => [name, [0, 0, 0] as const])),
      });
      const input = { place: 'Garmisch-Partenkirchen', products: ['uv'] };
      return (await ask(input, { map: { uvTowns }, uv: fileAnswer(file) })).notice;
    };

    it.each<[string, number, number, string | undefined]>([
      ['50 km away', 674, 49.999, undefined],
      ['more than 50 km away', 674, 50.06, '50.1 km away at 674 m.'],
      ['400 m lower', 274, 1, undefined],
      ['401 m lower', 273, 1, '1 km away at 273 m.'],
      ['400 m higher', 1074, 1, undefined],
      ['401 m higher', 1075, 1, '1 km away at 1075 m.'],
    ])('%s', async (_what, metres, km, end) => {
      expect(await noticeFor(['Ulm', metres, km])).toBe(
        end && `The nearest UV index forecast is for Ulm, ${end}`,
      );
    });

    it('says that a nearer one was passed over for its height, when it says anything', async () => {
      expect(await noticeFor(['Ulm', 1275, 10], ['Kiel', 700, 60])).toBe(
        'The nearest UV index forecast at a similar height is for Kiel, 60 km away at 700 m.',
      );
    });
    it('says nothing about a nearer one when the chosen one is near enough', async () => {
      expect(await noticeFor(['Ulm', 1275, 10], ['Kiel', 700, 20])).toBeUndefined();
    });
  });

  it.each<[string, Input, string | undefined]>([
    [
      'a valley town',
      { place: 'Garmisch-Partenkirchen' },
      'The nearest UV index forecast at a similar height is for München, 82.2 km away at 515 m. The nearest thermal stress forecast is for München, 82.2 km away at 515 m.',
    ],
    [
      'the Brocken',
      { place: 'Brocken' },
      'The nearest UV index forecast is for Wernigerode, 11.8 km away at 234 m. The nearest thermal stress forecast is for Wernigerode, 11.8 km away at 234 m.',
    ],
    [
      'coordinates below the Zugspitze',
      { latitude: 47.4917, longitude: 11.0955 },
      'The nearest UV index forecast is for Zugspitze, 11.3 km away at 2960 m. The nearest thermal stress forecast is for München, 81.9 km away at 515 m.',
    ],
  ])('for %s names the towns', async (_what, input, notice) => {
    const data = await ask(
      { ...input, products: ['uv', 'thermal_stress'] },
      { map: { cells: { Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] } } },
    );
    expect(data.notice).toBe(notice);
  });

  it('gives its sentences in the order of the design, after what the place needs', async () => {
    vi.setSystemTime('2026-12-24T10:30:00Z');
    const { notice } = await ask(
      { place: 'Freiburg', products: ['thermal_stress', 'uv', 'pollen'] },
      {
        thermal_stress: fileAnswer(stressFile({ towns: { Ulm: stressTimes() } })),
        uv: fileAnswer(uvFile({ forecastDay: '2026-12-23', towns: { Ulm: [0, 0, 0] } })),
      },
    );
    expect(notice).toBe(
      [
        'Read as Freiburg im Breisgau (Baden-Württemberg). Other towns it could mean: Freiburg (Elbe).',
        "DWD's pollen file should have been replaced at 2026-12-24T11:00:00+01:00; these values are from 2026-12-23.",
        'The UV index values start on 2026-12-23, the day DWD issued them.',
        NO_LOAD,
        'The nearest UV index forecast is for Ulm, 161.9 km away at 571 m.',
        'The nearest thermal stress forecast is for Ulm, 161.9 km away at 571 m.',
        REGION,
      ].join(' '),
    );
  });
});

describe('a product that is missing', () => {
  const NAMES = {
    bioweather: 'bioweather',
    pollen: 'pollen',
    thermal_stress: 'thermal stress',
    uv: 'UV index',
  };
  const othersThan = (product: HealthProduct) => PRODUCTS.filter((name) => name !== product);

  /** All others are there with their values, and only this one is named as missing. */
  function expectOnly(data: Record<string, any>, product: HealthProduct, reason: string) {
    expect(data.products_unavailable).toEqual([{ product, reason }]);
    expect(PRODUCTS.filter((name) => name in data)).toEqual(othersThan(product));
    if (product !== 'pollen') expect(data.pollen.plants).toHaveLength(8);
    if (product !== 'uv') expect(data.uv.days).toHaveLength(3);
    if (product !== 'thermal_stress') expect(data.thermal_stress.days).toHaveLength(13);
    if (product !== 'bioweather') expect(data.bioweather.periods).toHaveLength(5);
  }

  describe.each(PRODUCTS)('%s', (product) => {
    it('because its file could not be read leaves the others', async () => {
      expectOnly(
        await ask({ ...FREIBURG, products: ALL }, { [product]: htmlPage(504) }),
        product,
        `DWD's ${NAMES[product]} forecast could not be read. Wait a minute and repeat the call.`,
      );
    });

    it('because its file has another layout leaves the others', async () => {
      expectOnly(
        await ask({ ...FREIBURG, products: ALL }, { [product]: fileAnswer({}) }),
        product,
        `DWD's ${NAMES[product]} forecast did not have the expected layout. Repeating the call will not help.`,
      );
    });

    it('because its file did not come within 20 s leaves the others', async () => {
      serve({ [product]: [never, never] });
      const call = track(run({ ...FREIBURG, products: ALL }));
      await pass(19_999);
      expect(call.status).toBe('pending');
      await pass(1);
      expect(call.settledAtMs).toBe(20_000);
      expectOnly(
        call.value?.data ?? {},
        product,
        `DWD's ${NAMES[product]} forecast did not arrive in time. Repeat the call to try again.`,
      );
    });
  });

  it.each([
    ['Pollenfluggebiete', 'pollen'],
    ['Biowettergebiete', 'bioweather'],
  ] as const)('because the map %s is down leaves the others', async (layer, product) => {
    expectOnly(
      await ask({ ...FREIBURG, products: ALL }, { map: { down: [layer] } }),
      product,
      `DWD's ${NAMES[product]} forecast could not be read. Wait a minute and repeat the call.`,
    );
  });

  it('takes the other one with it when it is the list of towns that fails', async () => {
    const data = await ask({ ...FREIBURG, products: ALL }, { map: { down: ['Uv_Stationen'] } });
    expect(PRODUCTS.filter((name) => name in data)).toEqual(['pollen', 'bioweather']);
    expect(data.products_unavailable.map((row: { product: string }) => row.product)).toEqual([
      'uv',
      'thermal_stress',
    ]);
  });

  it('because its zone has a new name leaves the others', async () => {
    expectOnly(
      await ask({ ...FREIBURG, products: ALL }, { map: { bioweatherAreas: ['Sachsen'] } }),
      'bioweather',
      "DWD's bioweather forecast did not have the expected layout. Repeating the call will not help.",
    );
  });

  it('for want of an area at the point says so, even when nothing else was asked for', async () => {
    const served = { map: { bioweatherAreas: [], pollenAreas: [] } };
    const data = await ask(
      { place: 'Büsingen am Hochrhein', products: ['bioweather', 'pollen'] },
      served,
    );
    expect(PRODUCTS.filter((name) => name in data)).toEqual([]);
    expect(data.products_unavailable).toEqual([
      {
        product: 'pollen',
        reason: "DWD's pollen forecast has no area at this point. Name a town nearby.",
      },
      {
        product: 'bioweather',
        reason: "DWD's bioweather forecast has no area at this point. Name a town nearby.",
      },
    ]);
    expect(data.notice).toBeUndefined();
  });

  it('for want of an area beside one that failed is still a result', async () => {
    const data = await ask(
      { ...FREIBURG, products: ['pollen', 'uv'] },
      { map: { pollenAreas: [] }, uv: htmlPage(504) },
    );
    expect(data.products_unavailable).toEqual([
      {
        product: 'pollen',
        reason: "DWD's pollen forecast has no area at this point. Name a town nearby.",
      },
      {
        product: 'uv',
        reason: "DWD's UV index forecast could not be read. Wait a minute and repeat the call.",
      },
    ]);
  });

  it('does not hold up the files behind it, although two hang at once', async () => {
    serve({ pollen: [never, never], uv: [never, never] });
    const call = track(run({ ...FREIBURG, products: ALL }));
    await pass(20_000);
    const { data } = call.value ?? { data: {} };
    expect(PRODUCTS.filter((name) => name in data)).toEqual(['thermal_stress', 'bioweather']);
  });

  it('because too many calls wait for DWD leaves one that was read before', async () => {
    await ask({ ...FREIBURG, products: ['pollen'] });
    const others = await fillQueue();
    const { data } = await run({ ...FREIBURG, products: ['pollen', 'uv'] });
    expect(data.pollen.plants).toHaveLength(8);
    expect(data.products_unavailable).toEqual([
      {
        product: 'uv',
        reason:
          "DWD's UV index forecast was not read, because too many calls are waiting for DWD. Repeat the call in a minute.",
      },
    ]);
    await others.end();
  });

  it('is read by the next call', async () => {
    serve({ uv: [htmlPage(504), fileAnswer(uvFile())] });
    expect((await run(FREIBURG)).data.products_unavailable).toHaveLength(1);
    const { data } = await run(FREIBURG);
    expect(data.products_unavailable).toEqual([]);
    expect(data.uv.days).toHaveLength(3);
  });

  it('is replaced by the last copy, which says that it is out of date', async () => {
    vi.setSystemTime('2026-12-24T09:55:00Z');
    serve({ pollen: [fileAnswer(pollenFile()), htmlPage(504)] });
    const { data: before } = await run({ ...FREIBURG, products: ['pollen'] });
    expect(before.pollen.out_of_date).toBe(false);
    await pass(10 * 60_000);
    const { data: after } = await run({ ...FREIBURG, products: ['pollen'] });
    expect(after.products_unavailable).toEqual([]);
    expect(after.pollen).toEqual({ ...before.pollen, out_of_date: true });
    expect(after.notice).toContain(
      "DWD's pollen file should have been replaced at 2026-12-24T11:00:00+01:00; these values are from 2026-12-23.",
    );
  });
});

/** Two requests to the file server that never end, and 30 behind them, which is as many as may wait. */
async function fillQueue() {
  const { fetchDwd } = await import('@/services/dwd/dwd-client.js');
  const waiting = startCall();
  dwd.answer('opendata.dwd.de/busy', never, never);
  const others = Array.from({ length: 32 }, () =>
    track(
      fetchDwd(
        { limit: 'hourly_zip', parse: () => '', path: '/busy', source: 'warnings' },
        waiting.deadline,
      ),
    ),
  );
  await pass(0);
  return {
    async end() {
      waiting.cancel();
      await pass(0);
      expect(others.every(({ status }) => status === 'rejected')).toBe(true);
    },
  };
}

describe('several calls', () => {
  it('at once share their requests', async () => {
    const slow = (file: unknown) => delayed(1000, fileAnswer(file));
    serve({
      bioweather: slow(bioweatherFile()),
      pollen: slow(pollenFile()),
      thermal_stress: slow(stressFile()),
      uv: slow(uvFile()),
    });
    const one = track(run({ ...FREIBURG, products: ALL }));
    const other = track(run({ ...FREIBURG, products: ALL }));
    await pass(2000);
    expect(one.value?.isError).toBe(false);
    expect(other.value?.data).toEqual(one.value?.data);
    expect(pathsSent().sort()).toEqual([
      'biowetter.json',
      'dwd:Biowettergebiete',
      'dwd:Pollenfluggebiete',
      'dwd:Uv_Stationen',
      'gt.json',
      's31fg.json',
      'uvi.json',
    ]);
  });

  it('within 10 minutes send nothing more', async () => {
    const first = await ask({ ...FREIBURG, products: ALL });
    const sent = dwd.sent.length;
    await pass(10 * 60_000 - 1);
    expect((await run({ ...FREIBURG, products: ALL })).data).toEqual(first);
    expect(dwd.sent).toHaveLength(sent);
  });
});

describe('the input', () => {
  it('takes products as people write them', async () => {
    const data = await ask({ ...FREIBURG, products: ['Thermal Stress', 'UV', 'BioWeather'] });
    expect(PRODUCTS.filter((name) => name in data)).toEqual(['uv', 'thermal_stress', 'bioweather']);
  });

  it.each<[string, Input]>([
    ['a product that there is not', { ...FREIBURG, products: ['ozone'] }],
    ['a fifth product', { ...FREIBURG, products: [...ALL, 'uv'] }],
    ['a latitude beyond the pole', { latitude: 90.1, longitude: 8 }],
  ])('refuses %s without asking DWD', async (_what, input) => {
    const { isError } = await run(input);
    expect(isError).toBe(true);
    expect(dwd.sent).toHaveLength(0);
  });
});

describe('an error', () => {
  /** Word for word as docs/design.md has them. */
  const RECOVERY = {
    location_conflict:
      'Repeat the call with either place alone or latitude and longitude together.',
    location_missing:
      'Repeat the call with place (a German town or city quarter) or with both latitude and longitude.',
    outside_germany:
      'No German municipality lies at these coordinates. Send a point on land in Germany or name a town. For a forecast at the same coordinates call dwd_get_weather, which uses DWD forecast points worldwide.',
    place_ambiguous:
      'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
    place_not_found:
      'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
    place_too_broad:
      'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
    server_busy:
      'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
    upstream_changed:
      "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    upstream_timeout:
      'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
    upstream_unavailable:
      "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
  };
  type Reason = keyof typeof RECOVERY;

  it('is one of those the design gives this tool', () => {
    const declared = tool.errors?.map(({ reason, recovery }) => [reason, recovery]) ?? [];
    expect(Object.fromEntries(declared)).toEqual(RECOVERY);
  });

  it.each<[Input, Reason, JsonRpcErrorCode]>([
    [{}, 'location_missing', JsonRpcErrorCode.ValidationError],
    [{ place: '  ' }, 'location_missing', JsonRpcErrorCode.ValidationError],
    [
      { ...FREIBURG, latitude: 48, longitude: 7.8 },
      'location_conflict',
      JsonRpcErrorCode.ValidationError,
    ],
    [{ latitude: 48 }, 'location_conflict', JsonRpcErrorCode.ValidationError],
    [{ place: 'Neustadt' }, 'place_ambiguous', JsonRpcErrorCode.ValidationError],
    [{ place: 'Freiburg, Schweiz' }, 'place_not_found', JsonRpcErrorCode.NotFound],
    [{ place: 'Bayern' }, 'place_too_broad', JsonRpcErrorCode.ValidationError],
    [{ latitude: 54.18, longitude: 7.4 }, 'outside_germany', JsonRpcErrorCode.ValidationError],
  ])('for the place in %j comes before any forecast is read', async (input, reason, code) => {
    serve();
    expect(errorIn(await run(input))).toMatchObject({ code, hint: RECOVERY[reason], reason });
    expect(pathsSent().filter((name) => name.endsWith('.json'))).toEqual([]);
  });

  it.each<[Reason, JsonRpcErrorCode, () => Response]>([
    ['upstream_unavailable', JsonRpcErrorCode.ServiceUnavailable, () => htmlPage(504)],
    ['upstream_changed', JsonRpcErrorCode.SerializationError, () => fileAnswer({})],
  ])('%s comes only when every product fails', async (reason, code, failure) => {
    serve({
      bioweather: failure(),
      pollen: failure(),
      thermal_stress: failure(),
      uv: failure(),
    });
    expect(errorIn(await run({ ...FREIBURG, products: ALL }))).toMatchObject({
      code,
      hint: RECOVERY[reason],
      reason,
    });
  });

  it('comes for the one product that was asked for', async () => {
    serve({ uv: htmlPage(504) });
    expect(errorIn(await run({ ...FREIBURG, products: ['uv', 'uv'] }))).toMatchObject({
      details: { source: 'uv' },
      reason: 'upstream_unavailable',
    });
  });

  it('upstream_timeout comes after 20 s without any file', async () => {
    serve({ pollen: [never, never], uv: [never, never] });
    const call = track(run(FREIBURG));
    await pass(19_999);
    expect(call.status).toBe('pending');
    await pass(1);
    if (!call.value) throw new Error('The call has not ended.');
    expect(errorIn(call.value)).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      hint: RECOVERY.upstream_timeout,
      reason: 'upstream_timeout',
    });
  });

  it('upstream_timeout comes after 30 s in all when the place took its share of them', async () => {
    const point = { latitude: 47.99, longitude: 7.8 };
    const cells = healthMapAnswer({ cells: { Gemeinden: ['708311001,Freiburg-West'] } });
    const late: Answer = (request) =>
      new Promise((resolve) => {
        setTimeout(() => resolve((cells as (request: Request) => Response)(request)), 15_000);
      });
    dwd.answer(MAPS, late, ...times(2, healthMapAnswer()));
    dwd.answer(BACKUP_MAPS, never);
    dwd.answer(HEALTH_FILES.pollen, never, never);
    const call = track(run({ ...point, products: ['pollen'] }));
    await pass(29_999);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value?.data.error.data.reason).toBe('upstream_timeout');
    expect(call.settledAtMs).toBe(30_000);
  });

  it('server_busy comes when the queue is full', async () => {
    const others = await fillQueue();
    serve();
    expect(errorIn(await run({ ...FREIBURG, products: ALL }))).toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
      details: { retryAfter: expect.any(Number), retryable: true },
      hint: RECOVERY.server_busy,
      reason: 'server_busy',
    });
    await others.end();
  });

  it('comes for a call that was cancelled, whose requests end with it', async () => {
    const controller = new AbortController();
    serve({
      bioweather: never,
      pollen: never,
      thermal_stress: never,
      uv: never,
    });
    const call = track(run({ ...FREIBURG, products: ALL }, controller.signal));
    await pass(1000);
    const files = () => dwd.sent.filter(({ url }) => url.pathname.endsWith('.json'));
    expect(files().map(({ request }) => request.signal.aborted)).toEqual([false, false]);
    controller.abort();
    await pass(0);
    expect(call.value?.isError).toBe(true);
    expect(call.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    await pass(30_000);
    expect(files().map(({ request }) => request.signal.aborted)).toEqual([true, true]);
  });

  it('comes for a call that was cancelled although one product had arrived', async () => {
    const controller = new AbortController();
    serve({ uv: never });
    // The handler by itself: around it, any answer to a cancelled call becomes this error.
    const context = createMockContext({ errors: tool.errors, signal: controller.signal });
    const call = track(Promise.resolve(tool.handler(tool.input.parse(FREIBURG), context)));
    await pass(1000);
    expect(pathsSent()).toContain('s31fg.json');
    expect(call.status).toBe('pending');
    controller.abort();
    await pass(0);
    expect(call.error).toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
  });
});

describe('the text of a result', () => {
  const NOT_AVAILABLE = 'not available';
  const words = (text: string | undefined) => (text === NOT_AVAILABLE ? undefined : text);
  const number = (text: string | undefined) => {
    const plain = words(text)?.replace(/ (?:km|m)$/, '');
    return plain === undefined ? undefined : Number(plain);
  };
  /** `Schlafqualität: kein Einfluss` */
  const namedText = (line: string) => {
    const at = line.indexOf(': ');
    const value = words(line.slice(at + 2));
    return { name: line.slice(0, at), ...(value !== undefined && { value }) };
  };

  /** Everything a reader of the text can know, in the shape of the structured content. */
  function readBack(blocks: readonly ReadBlock[], trailer: readonly ReadBlock[]): unknown {
    const sections = new Map<string, ReadBlock[]>();
    for (const block of blocks) {
      if (block.kind === 'heading') sections.set(block.text, []);
      else [...sections.values()].at(-1)?.push(block);
    }
    const list = (heading: string) => {
      const found = sections.get(heading)?.find((block) => block.kind === 'list');
      return found?.kind === 'list' ? found.items : [];
    };
    const facts = (heading: string): Record<string, string> =>
      Object.fromEntries(list(heading).map(({ label = '', text }) => [label, text]));
    const table = (heading: string) => {
      const found = sections.get(heading)?.find((block) => block.kind === 'table');
      return found?.kind === 'table' ? found : { header: [], rows: [] };
    };
    const issue = (heading: string) => {
      const own = facts(heading);
      return {
        issued_at: own['Issued at'],
        next_update: own['Next update'],
        out_of_date: own['Out of date'] === 'true',
      };
    };
    const town = (heading: string) => {
      const own = facts(heading);
      return {
        ...issue(heading),
        distance_km: number(own['Town distance']),
        town: own.Town,
        town_elevation_m: number(own['Town elevation']),
      };
    };
    const present = (heading: string, read: () => object) =>
      sections.has(heading) ? read() : undefined;

    const pollen = () => {
      const { header, rows } = table('Pollen');
      const [, , ...dates] = header;
      return {
        ...issue('Pollen'),
        plants: rows.map(([name, name_de, ...cells]) => ({
          days: cells.map((cell, index) => {
            const [, level, text] = /^(\S+) \((.+)\)$/.exec(cell) ?? [];
            return { date: dates[index], level, text };
          }),
          name,
          name_de,
        })),
        region: facts('Pollen').Region,
      };
    };

    const bioweather = () => {
      const periods: any[] = [];
      const [, ...rest] = sections.get('Bioweather') ?? [];
      // A caption and its lines, for effects and then for recommendations of each half day.
      for (let at = 0; at < rest.length; at += 2) {
        const [above, body] = [rest[at], rest[at + 1]];
        const caption = above?.kind === 'paragraph' ? (above.label ?? '') : '';
        const [, date, half_day, what] = /^(\S+), (\w+): (\w+)$/.exec(caption) ?? [];
        const isNone = body?.kind === 'paragraph' && body.text === 'None.';
        const lines = body?.kind === 'code' ? body.text.split('\n') : [];
        expect(isNone || lines.length > 0).toBe(true);
        if (what === 'effects') {
          const effects: any[] = [];
          for (const line of lines) {
            if (line.startsWith('- ')) effects.at(-1).parts.push(namedText(line.slice(2)));
            else effects.push({ ...namedText(line), parts: [] });
          }
          periods.push({ date, effects, half_day });
        } else {
          expect([periods.at(-1).date, periods.at(-1).half_day, what]).toEqual([
            date,
            half_day,
            'recommendations',
          ]);
          periods.at(-1).recommendations = lines.map(namedText);
        }
      }
      const { Language: language, Zone: zone } = facts('Bioweather');
      return { ...issue('Bioweather'), language, periods, zone };
    };

    const place = facts('Place');
    const [notice] = trailer;
    return JSON.parse(
      JSON.stringify({
        attribution: list('Credits').map(({ text }) => text),
        bioweather: present('Bioweather', bioweather),
        notice: notice?.kind === 'quote' ? notice.text : undefined,
        pollen: present('Pollen', pollen),
        products_unavailable: list('Products not available').map(({ label, text }) => ({
          product: label,
          reason: text,
        })),
        resolved: {
          also_matches:
            place['Also matches'] === 'nothing else' ? [] : place['Also matches']?.split('; '),
          district: words(place.District),
          input: place.Sent,
          kind: place.Kind,
          latitude: number(place.Latitude),
          longitude: number(place.Longitude),
          matched_by: place['Matched by'],
          name: place.Name,
          state: words(place.State),
        },
        thermal_stress: present('Thermal stress', () => ({
          ...town('Thermal stress'),
          days: table('Thermal stress').rows.map(([date, hour, stress, stress_de]) => ({
            date,
            hour_cet: number(hour),
            stress: words(stress),
            stress_de: words(stress_de),
          })),
        })),
        uv: present('UV index', () => ({
          ...town('UV index'),
          days: table('UV index').rows.map(([date, index]) => ({ date, index: number(index) })),
        })),
      }),
    );
  }

  const ODD = 'Föhn *stark* | `x` <b>1</b> [a](b) \\ ``` & #1';
  const SPARSE_HALF_DAY = {
    effects: [
      ['Befinden', -1, [['Schlafqualität', '-1']]],
      ['Asthma', ODD, [['Reizbarkeit', ODD]]],
    ],
    recommendations: [],
  } as const;

  it.each<[string, Input, Served]>([
    ['all four forecasts', { ...FREIBURG, products: ALL }, VARIED],
    [
      'gaps, and texts with the signs of Markdown',
      { ...FREIBURG, products: ALL },
      {
        bioweather: fileAnswer(
          bioweatherFile({
            halfDays: {
              H: { today_afternoon: SPARSE_HALF_DAY, tomorrow_morning: SPARSE_HALF_DAY },
            },
          }),
        ),
        pollen: fileAnswer(
          JSON.stringify(pollenFile()).replaceAll(
            'Oberrhein und unteres Neckartal',
            'Oberrhein *und* <i>unteres</i> | Neckartal',
          ),
        ),
        thermal_stress: fileAnswer(
          stressFile({
            towns: { ...STRESS_TOWNS, Freiburg: stressTimes([ODD, -1, 'sehr\nhoch']) },
          }),
        ),
      },
    ],
    [
      'two that failed',
      { place: 'Freiburg', products: ALL },
      { pollen: htmlPage(504), uv: fileAnswer({}) },
    ],
    [
      'no area at the point',
      { place: 'Büsingen am Hochrhein', products: ['pollen', 'bioweather'] },
      { map: { bioweatherAreas: [], pollenAreas: [] } },
    ],
    [
      'coordinates',
      { latitude: 47.4917, longitude: 11.0955, products: ['uv'] },
      { map: { cells: { Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] } } },
    ],
  ])('with %s says all that the structured content does', async (_what, input, served) => {
    serve(served);
    const { data, isError, text, trailer } = await run(input);
    expect(isError, text).toBe(false);
    const [blocks = [], notice = []] = readMarkdown([text, trailer]);
    expect(readBack(blocks, notice)).toEqual(data);
  });

  it('gives a missing value as not available, never as 0 or −1', async () => {
    const own = <T>(towns: Record<string, T>, values: T) => ({ ...towns, Freiburg: values });
    serve({
      pollen: fileAnswer(pollenFile({ levels: { 111: { Hasel: ['-1', '-1', '-1'] } } })),
      thermal_stress: fileAnswer(
        stressFile({ towns: own(STRESS_TOWNS, stressTimes(Array(13).fill(-1))) }),
      ),
      uv: fileAnswer(uvFile({ towns: own<ThreeDays>(UV_TOWNS, [-1, -1, -1]) })),
    });
    const { data, text } = await run({ ...FREIBURG, products: ['pollen', 'uv', 'thermal_stress'] });
    expect(data.uv.days).toEqual([
      { date: '2026-12-24' },
      { date: '2026-12-25' },
      { date: '2026-12-26' },
    ]);
    for (const row of [
      '| hazel | Hasel | not available | not available | not available |',
      '| 2026-12-24 | not available |',
      '| 2026-12-25 | not available |',
      '| 2026-12-26 | not available |',
      '| 2026-12-24 | 3 | not available | not available |',
      '| 2026-12-27 | 3 | not available | not available |',
    ]) {
      expect(text.split('\n')).toContain(row);
    }
  });
});
