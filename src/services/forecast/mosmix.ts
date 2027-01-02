/**
 * @fileoverview DWD's forecast for one point (MOSMIX_L): about 247 hourly steps from a zipped XML file.
 * @module services/forecast/mosmix
 */

import { SAXParser } from 'sax';
import type { Deadline } from '@/services/dwd/deadline.js';
import { fetchDwdIfPresent } from '@/services/dwd/dwd-client.js';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import { freshFor, SharedLoad } from '@/services/dwd/shared-load.js';
import { readZip } from '@/services/dwd/zip.js';
import { type GeoPoint, parseDecimalPoint } from '@/services/places/geo-point.js';
import { readElevation, readPosition } from '@/services/stations/site-values.js';
import { stationCode } from '@/services/stations/station-ids.js';

/**
 * One step, in the units of the output and not rounded. Sums, gusts and chances cover the hour that ends at the step
 * unless they say otherwise. A value DWD leaves out is `undefined`.
 */
export interface ForecastStep {
  readonly at: Date;
  readonly cloudCoverPct: number | undefined;
  readonly dewPointC: number | undefined;
  /** Global solar radiation of the hour that ends here, in Wh/m². */
  readonly globalRadiationWhM2: number | undefined;
  /** Temperature 5 cm above the ground. */
  readonly groundTemperatureC: number | undefined;
  /** Highest temperature of the 12 hours that end here, at two steps of a day only. */
  readonly highC: number | undefined;
  /** Lowest temperature of the 12 hours that end here, at two steps of a day only. */
  readonly lowC: number | undefined;
  readonly precipitationMm: number | undefined;
  readonly pressureMslHpa: number | undefined;
  /** Chance of more than 0.2 mm in the 24 hours that end here. */
  readonly rainChanceDayPct: number | undefined;
  /** Chance of more than 0.1 mm. */
  readonly rainChanceHourPct: number | undefined;
  /** Snow share of precipitation, as mm of water equivalent. */
  readonly snowMm: number | undefined;
  readonly sunshineMin: number | undefined;
  readonly temperatureC: number | undefined;
  readonly visibilityKm: number | undefined;
  readonly weatherCode: number | undefined;
  readonly windDirectionDeg: number | undefined;
  readonly windGustKmh: number | undefined;
  readonly windSpeedKmh: number | undefined;
}

export interface PointForecast {
  /** Height the forecast is made for, in metres. */
  readonly elevationM: number;
  /** A search can read several files. Only report a failed refresh on the chosen one. */
  readonly fallbackReadAt?: Date;
  readonly issuedAt: Date;
  /** To two decimals, which is closer than the whole minutes of the catalogue. */
  readonly point: GeoPoint;
  /** At least one, in order of time. */
  readonly steps: readonly [ForecastStep, ...ForecastStep[]];
}

/** The elements read, out of about 115. A file names all of them, also those without a value at its point. */
const ELEMENTS = [
  'DD',
  'FF',
  'FX1',
  'N',
  'Neff',
  'PPPP',
  'R101',
  'RR1c',
  'RRS1c',
  'Rad1h',
  'Rd02',
  'SunD1',
  'T5cm',
  'TN',
  'TTT',
  'TX',
  'Td',
  'VV',
  'ww',
] as const;
type Element = (typeof ELEMENTS)[number];

const ELEMENTS_BY_NAME: ReadonlyMap<string | undefined, Element> = new Map(
  ELEMENTS.map((element) => [element, element]),
);

/** The texts of a file that are used, still as they stand there. */
interface ForecastTexts {
  coordinates: string;
  issuedAt: string;
  station: string;
  readonly times: string[];
  readonly values: Map<Element, string>;
}

/** Goes through the XML once. Strict mode throws for a document that is damaged or ends early. */
function readTexts(xml: Uint8Array): ForecastTexts {
  const texts: ForecastTexts = {
    coordinates: '',
    issuedAt: '',
    station: '',
    times: [],
    values: new Map(),
  };
  let element: Element | undefined;
  let text = '';
  // Bytes are decoded by the encoding the XML declares, ISO-8859-1.
  const parser = new SAXParser(true, { position: false });
  parser.onopentag = ({ attributes, name }) => {
    if (name === 'dwd:Forecast') element = ELEMENTS_BY_NAME.get(attributes['dwd:elementName']);
    text = '';
  };
  parser.ontext = (part) => {
    text += part;
  };
  parser.onclosetag = (name) => {
    switch (name) {
      case 'dwd:IssueTime':
        texts.issuedAt = text;
        break;
      case 'dwd:TimeStep':
        texts.times.push(text);
        break;
      case 'dwd:value':
        if (element) texts.values.set(element, text);
        break;
      case 'kml:coordinates':
        texts.coordinates = text;
        break;
      case 'kml:name':
        texts.station = text;
        break;
    }
  };
  parser.write(xml).close();
  return texts;
}

const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/;

function readInstant(text: string, what: string): Date {
  const instant = new Date(INSTANT.test(text) ? text : Number.NaN);
  if (Number.isNaN(instant.getTime())) throw upstreamChanged(`${what} cannot be read.`);
  return instant;
}

const NUMBER = /^-?\d+(?:\.\d+)?$/;
const MISSING = '-';

/** The values of an element, one for each step by position. */
function readValues(element: Element, { times, values }: ForecastTexts): (number | undefined)[] {
  const text = values.get(element);
  if (text === undefined) throw upstreamChanged(`the element ${element} is missing.`, { element });
  const row = text.trim().split(/\s+/);
  if (row.length !== times.length) {
    throw upstreamChanged(`${element} has ${row.length} values for ${times.length} steps.`, {
      element,
    });
  }
  return row.map((value) => {
    if (value !== MISSING && !NUMBER.test(value)) {
      throw upstreamChanged(`a value of ${element} is not a number.`, { element });
    }
    return value === MISSING ? undefined : Number(value);
  });
}

const kelvinToCelsius = (kelvin: number) => kelvin - 273.15;
const kilojoulesPerSqmToWhPerSqm = (kjPerM2: number) => kjPerM2 / 3.6;
const metresPerSecondToKmh = (speed: number) => speed * 3.6;

function parseForecast(id: string, archive: Uint8Array): PointForecast {
  const [file] = readZip(archive, 'forecast_kmz');
  if (!file) throw upstreamChanged('the archive is empty.');
  const texts = readTexts(file.bytes);
  if (texts.station !== stationCode(id)) {
    throw upstreamChanged(`the file is for ${texts.station}, not for ${stationCode(id)}.`);
  }
  const [longitude = '', latitude = '', elevation = ''] = texts.coordinates.split(',');

  const times = texts.times.map((text) => readInstant(text, 'a forecast step'));
  if (times.some((time, index) => time <= (times[index - 1] ?? 0))) {
    throw upstreamChanged('the forecast steps are not in order of time.');
  }
  const rows = new Map(ELEMENTS.map((element) => [element, readValues(element, texts)]));
  const steps = times.map((at, index): ForecastStep => {
    const read = (element: Element, convert = (value: number) => value) => {
      const value = rows.get(element)?.[index];
      return value === undefined ? undefined : convert(value);
    };
    return {
      at,
      cloudCoverPct: read('Neff') ?? read('N'),
      dewPointC: read('Td', kelvinToCelsius),
      globalRadiationWhM2: read('Rad1h', kilojoulesPerSqmToWhPerSqm),
      groundTemperatureC: read('T5cm', kelvinToCelsius),
      highC: read('TX', kelvinToCelsius),
      lowC: read('TN', kelvinToCelsius),
      precipitationMm: read('RR1c'),
      pressureMslHpa: read('PPPP', (pascal) => pascal / 100),
      rainChanceDayPct: read('Rd02'),
      rainChanceHourPct: read('R101'),
      snowMm: read('RRS1c'),
      sunshineMin: read('SunD1', (seconds) => seconds / 60),
      temperatureC: read('TTT', kelvinToCelsius),
      visibilityKm: read('VV', (metres) => metres / 1000),
      weatherCode: read('ww'),
      windDirectionDeg: read('DD'),
      windGustKmh: read('FX1', metresPerSecondToKmh),
      windSpeedKmh: read('FF', metresPerSecondToKmh),
    };
  });
  const [first, ...others] = steps;
  if (!first) throw upstreamChanged('the forecast has no steps.');
  return {
    elevationM: readElevation(elevation, id),
    issuedAt: readInstant(texts.issuedAt, 'the time of issue'),
    point: readPosition(parseDecimalPoint(latitude, longitude), id),
    steps: [first, ...others],
  };
}

const MINUTE_MS = 60_000;

const forecasts = new SharedLoad<PointForecast | undefined>({
  freshUntil: freshFor(30 * MINUTE_MS),
  // DWD writes a new run every 6 hours.
  keepOldForMs: 6 * 60 * MINUTE_MS,
  load: (id, deadline) => {
    const code = stationCode(id);
    return fetchDwdIfPresent(
      {
        limit: 'forecast_kmz',
        parse: ({ bytes }) => parseForecast(id, bytes),
        path: `/weather/local_forecasts/mos/MOSMIX_L/single_stations/${code}/kml/MOSMIX_L_LATEST_${code}.kmz`,
        source: 'forecasts',
      },
      deadline,
    );
  },
  maxEntries: 300,
  refresh: 'wait',
  source: 'forecasts',
});

/**
 * The newest forecast for a `mosmix:` id, kept for 30 minutes.
 * @returns `undefined` when DWD has no file for the point
 */
export async function getPointForecast(
  id: string,
  deadline: Deadline,
): Promise<PointForecast | undefined> {
  const { loadedAt, refreshFailed, value } = await forecasts.get(id, deadline);
  return value && refreshFailed ? { ...value, fallbackReadAt: loadedAt } : value;
}
