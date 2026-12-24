/**
 * @fileoverview DWD's four health files for tests, and what the map server says about the areas and towns they are for.
 * Fields, names and their order are those of the files of 23 and 24 December 2026, which had pollen and the UV index at
 * 0 almost everywhere, so a test sets the values it needs.
 * @module tests/helpers/health-server
 */

import { csvAnswer, htmlPage, wfsRefusal } from './dwd-answers.js';
import type { Answer } from './fake-dwd.js';
import { type CellsAtPoint, cellsAnswer } from './fake-map.js';

const FOLDER = 'opendata.dwd.de/climate_environment/health/alerts/';
export const HEALTH_FILES = {
  bioweather: `${FOLDER}biowetter.json`,
  pollen: `${FOLDER}s31fg.json`,
  thermal_stress: `${FOLDER}gt.json`,
  uv: `${FOLDER}uvi.json`,
} as const;
export type HealthProduct = keyof typeof HEALTH_FILES;

export interface FileHeaders {
  readonly etag?: string;
  /** As HTTP writes it: `Wed, 23 Dec 2026 09:58:04 GMT`. */
  readonly lastModified?: string;
}

/** A file as `opendata.dwd.de` sends it. */
export const fileAnswer = (file: unknown, { etag, lastModified }: FileHeaders = {}): Response =>
  new Response(typeof file === 'string' ? file : JSON.stringify(file), {
    headers: {
      'Content-Type': 'application/json',
      ...(etag && { ETag: etag }),
      ...(lastModified && { 'Last-Modified': lastModified }),
    },
  });

export const unchanged = (): Response => new Response(null, { status: 304 });

/** Values as they stand in a file. They are not typed, because a test may put anything there. */
export type ThreeDays = readonly [today: unknown, tomorrow: unknown, dayAfter: unknown];

const threeDays = ([today, tomorrow, dayafter_to]: ThreeDays) => ({ dayafter_to, today, tomorrow });

const SENDER = 'Deutscher Wetterdienst - Medizin-Meteorologie';

/** `region_id`, `partregion_id`, `region_name`, `partregion_name` of all 27 regions. */
export const POLLEN_REGIONS = [
  [10, 11, 'Schleswig-Holstein und Hamburg', 'Inseln und Marschen'],
  [10, 12, 'Schleswig-Holstein und Hamburg', 'Geest,Schleswig-Holstein und Hamburg'],
  [20, -1, 'Mecklenburg-Vorpommern', ''],
  [30, 31, 'Niedersachsen und Bremen', 'Westl. Niedersachsen/Bremen'],
  [30, 32, 'Niedersachsen und Bremen', 'Östl. Niedersachsen'],
  [40, 41, 'Nordrhein-Westfalen', 'Rhein.-Westfäl. Tiefland'],
  [40, 42, 'Nordrhein-Westfalen', 'Ostwestfalen'],
  [40, 43, 'Nordrhein-Westfalen', 'Mittelgebirge NRW'],
  [50, -1, 'Brandenburg und Berlin', ''],
  [60, 61, 'Sachsen-Anhalt', 'Tiefland Sachsen-Anhalt'],
  [60, 62, 'Sachsen-Anhalt', 'Harz'],
  [70, 71, 'Thüringen', 'Tiefland Thüringen'],
  [70, 72, 'Thüringen', 'Mittelgebirge Thüringen'],
  [80, 81, 'Sachsen', 'Tiefland Sachsen'],
  [80, 82, 'Sachsen', 'Mittelgebirge Sachsen'],
  [90, 91, 'Hessen', 'Nordhessen und hess. Mittelgebirge'],
  [90, 92, 'Hessen', 'Rhein-Main'],
  [100, 101, 'Rheinland-Pfalz und Saarland', 'Rhein, Pfalz, Nahe und Mosel'],
  [100, 102, 'Rheinland-Pfalz und Saarland', 'Mittelgebirgsbereich Rheinland-Pfalz'],
  [100, 103, 'Rheinland-Pfalz und Saarland', 'Saarland'],
  [110, 111, 'Baden-Württemberg', 'Oberrhein und unteres Neckartal'],
  [110, 112, 'Baden-Württemberg', 'Hohenlohe/mittlerer Neckar/Oberschwaben'],
  [110, 113, 'Baden-Württemberg', 'Mittelgebirge Baden-Württemberg'],
  [120, 121, 'Bayern', 'Allgäu/Oberbayern/Bay. Wald'],
  [120, 122, 'Bayern', 'Donauniederungen'],
  [120, 123, 'Bayern', 'Bayern nördl. der Donau, o. Bayr. Wald, o. Mainfranken'],
  [120, 124, 'Bayern', 'Mainfranken'],
] as const;

const PLANTS_AS_SENT = [
  'Roggen',
  'Graeser',
  'Ambrosia',
  'Beifuss',
  'Esche',
  'Erle',
  'Hasel',
  'Birke',
] as const;
export type PlantKey = (typeof PLANTS_AS_SENT)[number];
export type PlantLevels = Partial<Record<PlantKey, ThreeDays>>;

interface FileTimes {
  readonly lastUpdate?: string;
  readonly nextUpdate?: string;
}

/** `levels` by the number a region has on the map. A plant that is left out has 0 on all three days. */
export const pollenFile = ({
  lastUpdate = '2026-12-23 11:00 Uhr',
  levels = {},
  nextUpdate = '2026-12-24 11:00 Uhr',
}: FileTimes & { readonly levels?: Readonly<Record<number, PlantLevels>> } = {}) => ({
  next_update: nextUpdate,
  content: POLLEN_REGIONS.map(([region_id, partregion_id, region_name, partregion_name]) => {
    const own = levels[partregion_id === -1 ? region_id : partregion_id];
    return {
      region_name,
      Pollen: Object.fromEntries(
        PLANTS_AS_SENT.map((plant) => [plant, threeDays(own?.[plant] ?? ['0', '0', '0'])]),
      ),
      partregion_name,
      region_id,
      partregion_id,
    };
  }),
  name: 'Pollenflug-Gefahrenindex für Deutschland ausgegeben vom Deutschen Wetterdienst',
  legend: { id1: '0', id1_desc: 'keine Belastung', id2: '0-1', id2_desc: 'keine bis geringe' },
  last_update: lastUpdate,
  sender: SENDER,
});

interface TownFileInput<Values> extends FileTimes {
  readonly forecastDay?: string;
  /** Every town of the file. */
  readonly towns?: Readonly<Record<string, Values>>;
}

const townFile = (
  name: string,
  towns: Readonly<Record<string, unknown>>,
  {
    forecastDay = '2026-12-24',
    lastUpdate = '2026-12-24T07:30:00',
    nextUpdate = '2026-12-25T07:30:00',
  }: TownFileInput<unknown>,
) => ({
  name,
  last_update: lastUpdate,
  content: Object.entries(towns).map(([city, forecast]) => ({ forecast, city })),
  forecast_day: forecastDay,
  next_update: nextUpdate,
  sender: SENDER,
});

const everywhere = <T>(names: readonly string[], values: T): Record<string, T> =>
  Object.fromEntries(names.map((name) => [name, values]));

/** All 38 towns with a UV index, each at 0. */
export const UV_TOWNS = everywhere<ThreeDays>(
  [
    'Großer Arber',
    'Weinbiet',
    'Rostock',
    'Seehausen',
    'Weimar',
    'Leipzig',
    'Magdeburg',
    'Kassel',
    'Ulm',
    'Bremen',
    'Regensburg',
    'Nürnberg',
    'Norderney',
    'Sankt Peter-Ording',
    'Frankfurt/Main',
    'Bonn',
    'Düsseldorf',
    'Hamburg',
    'München',
    'Kahler Asten',
    'Berlin',
    'Neubrandenburg',
    'List auf Sylt',
    'Arkona',
    'Kiel',
    'Freiburg',
    'Hannover',
    'Wernigerode',
    'Hahn',
    'Dresden',
    'Würzburg',
    'Konstanz',
    'Osnabrück',
    'Cottbus',
    'Stuttgart',
    'Zugspitze',
    'Waren',
    'Marienleuchte',
  ],
  [0, 0, 0],
);

export const uvFile = ({ towns = UV_TOWNS, ...times }: TownFileInput<ThreeDays> = {}) =>
  townFile(
    'UV-Gefahrenindex',
    Object.fromEntries(Object.entries(towns).map(([city, days]) => [city, threeDays(days)])),
    times,
  );

/** The 13 times of the stress file, from the first to the last. */
export const STRESS_KEYS = [
  'today_03MEZ',
  'today_09MEZ',
  'today_15MEZ',
  'today_21MEZ',
  'tomorrow_03MEZ',
  'tomorrow_09MEZ',
  'tomorrow_15MEZ',
  'tomorrow_21MEZ',
  'dayafter_to_03MEZ',
  'dayafter_to_09MEZ',
  'dayafter_to_15MEZ',
  'dayafter_to_21MEZ',
  'after_threedays_03MEZ',
] as const;
type StressKey = (typeof STRESS_KEYS)[number];

/** The order in which they came for München. */
const STRESS_KEYS_AS_SENT: readonly StressKey[] = [
  'today_09MEZ',
  'dayafter_to_09MEZ',
  'tomorrow_15MEZ',
  'dayafter_to_15MEZ',
  'tomorrow_21MEZ',
  'tomorrow_09MEZ',
  'today_15MEZ',
  'today_03MEZ',
  'after_threedays_03MEZ',
  'dayafter_to_03MEZ',
  'dayafter_to_21MEZ',
  'today_21MEZ',
  'tomorrow_03MEZ',
];

/** The times of one town. `words` go from the first time to the last, and `keine` stands for the rest. */
export const stressTimes = (words: readonly unknown[] = []): Record<string, unknown> =>
  Object.fromEntries(
    STRESS_KEYS_AS_SENT.map((key) => {
      const at = STRESS_KEYS.indexOf(key);
      return [key, at < words.length ? words[at] : 'keine'];
    }),
  );

/** All 34 towns with a stress forecast, each without stress. */
export const STRESS_TOWNS = everywhere(
  [
    'München',
    'Konstanz',
    'Waren',
    'Osnabrück',
    'Bremen',
    'Hamburg',
    'Köln',
    'Leipzig',
    'Saarbrücken',
    'Würzburg',
    'Cottbus',
    'Kiel',
    'Arkona',
    'Magdeburg',
    'Hannover',
    'Kassel',
    'Mannheim',
    'Schwerin',
    'Ulm',
    'Frankfurt',
    'Weimar',
    'Rostock',
    'Düsseldorf',
    'Sankt Peter-Ording',
    'List',
    'Berlin',
    'Regensburg',
    'Wernigerode',
    'Dresden',
    'Norderney',
    'Stuttgart',
    'Erfurt',
    'Freiburg',
    'Nürnberg',
  ],
  stressTimes(),
);

export const stressFile = ({
  towns = STRESS_TOWNS,
  ...times
}: TownFileInput<Record<string, unknown>> = {}) =>
  townFile('Thermischer Gefahrenindex', towns, times);

/** Letter and name of the bioweather zones in the file. */
export const ZONES = [
  ['A', 'Schleswig-Holstein, Hamburg, nördl. Niedersachsen, Bremen'],
  ['B', 'Mecklenburg-Vorpommern'],
  ['C', 'Südwestliches Niedersachsen, Nordrhein-Westfalen'],
  ['D', 'Östliches und südliches Niedersachsen'],
  ['E', 'Berlin, Brandenburg und im nördlichen Sachsen-Anhalt'],
  ['G', 'südl. Sachsen-Anhalt, Thüringen, Sachsen'],
  ['F', 'Hessen, Rheinland-Pfalz, Saarland'],
  ['H', 'Baden'],
  ['I', 'Württemberg, Franken ohne östl. Oberfranken'],
  ['J', 'Niederbayern, Oberpfalz, östl. Oberfranken'],
  ['K', 'Schwaben, Oberbayern'],
] as const;

export type TextInput = readonly [name: string, value: unknown];
export interface HalfDayInput {
  readonly effects?: readonly (readonly [
    name: string,
    value: unknown,
    parts?: readonly TextInput[],
  ])[];
  readonly recommendations?: readonly TextInput[];
}

/** Two groups of complaints with parts and one without, and two recommendations, as sent for Baden. */
export const ORDINARY_HALF_DAY = {
  effects: [
    [
      'Wettereinfluss auf das allgemeine Befinden',
      'geringe Gefährdung',
      [
        ['Kopfschmerz- bzw. Migräneanfälligkeit', 'geringe Gefährdung'],
        ['Schlafqualität', 'kein Einfluss'],
      ],
    ],
    [
      'Wettereinfluss auf Herz- und Kreislaufgeschehen (hypotone Form)',
      'kein Einfluss',
      [['Anfälligkeit für Kreislaufbeschwerden (Mattigkeit, Schwindel)', 'kein Einfluss']],
    ],
    ['Thermische Belastung', 'schwache Kältereize'],
  ],
  recommendations: [
    ['Wettereinfluss auf das allgemeine Befinden', 'Bewegung im Freien'],
    [
      'Wettereinfluss auf das Herz- und Kreislaufgeschehen',
      'schonendes Verhalten, Vermeidung ungewohnter  Aktivitäten',
    ],
  ],
} as const satisfies HalfDayInput;

const HALF_DAYS_AS_SENT = [
  ['tomorrow_morning', 1, '1. Tageshälfte'],
  ['dayafter_to_morning', 2, '1. Tageshälfte'],
  ['tomorrow_afternoon', 1, '2. Tageshälfte'],
  ['dayafter_to_afternoon', 2, '2. Tageshälfte'],
  ['today_afternoon', 0, '2. Tageshälfte'],
] as const;
export type HalfDayKey = (typeof HALF_DAYS_AS_SENT)[number][0];

const named = ([name, value]: TextInput) => ({ value, name });

const halfDay = (date: string, name: string, { effects, recommendations }: HalfDayInput) => ({
  effect: (effects ?? ORDINARY_HALF_DAY.effects).map(([effectName, value, parts]) => ({
    ...named([effectName, value]),
    ...(parts && { subeffect: parts.map(named) }),
  })),
  date,
  value: '3-1-00',
  recomms: (recommendations ?? ORDINARY_HALF_DAY.recommendations).map(named),
  name,
});

export const bioweatherFile = ({
  dates = ['2026-12-23', '2026-12-24', '2026-12-25'],
  halfDays = {},
  lastUpdate = '2026-12-23 11:00',
  nextUpdate = '2026-12-24 11:00',
}: FileTimes & {
  readonly dates?: readonly [string, string, string];
  /** By the letter of a zone. A half day that is left out is {@link ORDINARY_HALF_DAY}. */
  readonly halfDays?: Readonly<Record<string, Partial<Record<HalfDayKey, HalfDayInput>>>>;
} = {}) => ({
  author: 'Medizin-Meteorologie',
  last_update: lastUpdate,
  zone: ZONES.map(([id, name]) => ({
    id,
    ...Object.fromEntries(
      HALF_DAYS_AS_SENT.map(([key, day, half]) => [
        key,
        halfDay(dates[day], half, halfDays[id]?.[key] ?? {}),
      ]),
    ),
    name,
  })),
  name: 'dwd_healthweather',
  next_update: nextUpdate,
});

/** Name, height, latitude and longitude of the towns that DWD's worldwide list has in Germany, 43 with some unused. */
export const UV_TOWN_ROWS = [
  'Arkona,42,54.6817,13.4367',
  'Berlin,36,52.5656,13.3108',
  'Bonn,158,50.7,7.0333',
  'Cottbus,69,51.7686,14.3169',
  'Dresden,227,51.1292,13.7561',
  'Frankfurt/Main,112,50.0464,8.5986',
  'Freiburg,269,48.0017,7.8461',
  'Hamburg,11,53.635,9.99',
  'Hannover,59,52.4658,9.6797',
  'Kahler Asten,839,51.1814,8.4897',
  'Kiel,27,54.3778,10.1447',
  'Konstanz,443,47.6781,9.1911',
  'List auf Sylt,26,55.0125,8.4125',
  'Lüdenscheid,387,51.2467,7.6433',
  'Magdeburg,76,52.1033,11.5844',
  'Marienleuchte,5,54.5,11.2333',
  'Meppen,19,52.7333,7.3333',
  'München,515,48.1642,11.5442',
  'Norderney,11,53.7139,7.1525',
  'Nürburg-Barweiler,485,50.3611,6.8703',
  'Nürnberg,314,49.5044,11.0569',
  'Regensburg,366,49.0428,12.1044',
  'Rostock,4,54.1817,12.0822',
  'Sankt Peter-Ording,5,54.3297,8.6028',
  'Stuttgart,311,48.8294,9.2011',
  'Ulm,571,48.3847,9.9539',
  'Weimar,264,50.9756,11.3094',
  'Weinbiet,553,49.3769,8.1225',
  'Würzburg,268,49.7717,9.9586',
  'Zugspitze,2960,47.4222,10.9867',
  'Bremen,5,53.0464,8.7994',
  'Düsseldorf,37,51.2972,6.77',
  'Großer Arber,1436,49.1139,13.1353',
  'Kassel,231,51.2978,9.4436',
  'Leipzig,141,51.4358,12.2408',
  'Neubrandenburg,81,53.5483,13.1931',
  'Osnabrück,95,52.2572,8.0544',
  'Seehausen,21,52.8928,11.7306',
  'Hahn,497,49.9475,7.2647',
  'Waren,70,53.5228,12.6669',
  'Wernigerode,234,51.8478,10.7697',
] as const;

export interface HealthMap {
  /** Names of the bioweather zones at the point. Two only on a boundary, none at sea. */
  readonly bioweatherAreas?: readonly string[];
  readonly cells?: CellsAtPoint;
  /** Layers that answer as DWD's gateway does when the server behind it is down. */
  readonly down?: readonly ('Biowettergebiete' | 'Pollenfluggebiete' | 'Uv_Stationen')[];
  /** Numbers of the pollen regions at the point. */
  readonly pollenAreas?: readonly number[];
  readonly uvTowns?: readonly string[];
}

/** One answer of the map server, to whichever layer is asked for. The town list is refused without its filter. */
export const healthMapAnswer =
  ({
    bioweatherAreas = ['Baden'],
    cells = {},
    down = [],
    pollenAreas = [111],
    uvTowns = UV_TOWN_ROWS,
  }: HealthMap = {}): Answer =>
  (request) => {
    const { searchParams } = new URL(request.url);
    const layer = searchParams.get('typeNames');
    // The client does not repeat a request after a 504, so a test needs one answer for it.
    if (down.some((name) => layer === `dwd:${name}`)) return htmlPage(504);
    switch (layer) {
      case 'dwd:Pollenfluggebiete':
        return csvAnswer(
          'FID,GF',
          ...pollenAreas.map((number, index) => `Pollenfluggebiete.fid-${index},${number}`),
        );
      case 'dwd:Biowettergebiete':
        return csvAnswer(
          'FID,GEN',
          ...bioweatherAreas.map((name, index) => `Biowettergebiete.fid-${index},"${name}"`),
        );
      case 'dwd:Uv_Stationen':
        return searchParams.get('CQL_FILTER') === "ALPHA3_COD='DEU'"
          ? csvAnswer(
              'FID,ALIASNAME,STATIONSHOEHE,GEOGR_BREITE,GEOGR_LAENGE,ALPHA3_COD',
              ...uvTowns.map((row, index) => `Uv_Stationen.fid-${index},${row},DEU`),
            )
          : wfsRefusal({ text: 'The list of towns was asked for without its filter.' });
      default: {
        const answer = cellsAnswer(cells);
        return typeof answer === 'function' ? answer(request) : answer;
      }
    }
  };
