/**
 * @fileoverview Forecast files (MOSMIX_L) built from chosen steps, laid out like the one DWD wrote for Hamburg on 24
 * December 2026, which stands cut down in `tests/fixtures/dwd/`.
 * @module tests/helpers/forecast-file
 */

import { zipFile } from './zip-file.js';

/** Where the forecast of a point lies. */
export const forecastAddress = (code: string): string =>
  `opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations/${code}/kml/MOSMIX_L_LATEST_${code}.kmz`;

const ELEMENTS = [
  'PPPP',
  'TX',
  'TTT',
  'Td',
  'TN',
  'T5cm',
  'DD',
  'FF',
  'FX1',
  'N',
  'Neff',
  'VV',
  'ww',
  'RR1c',
  'RRS1c',
  'Rad1h',
  'R101',
  'Rd02',
  'SunD1',
] as const;
export type ElementName = (typeof ELEMENTS)[number];

/** In the units of the file: kelvin, metres per second, pascal, seconds, metres. One left out is `-` in the file. */
export type StepValues = Partial<Record<ElementName, number>>;

export interface Step extends StepValues {
  /** Date and hour in UTC, `2026-12-24T10`. */
  readonly at: string;
}

const HOUR_MS = 3_600_000;

/** One step for each hour from `first` to `last`, both included and written like {@link Step.at}. */
export function hourly(
  first: string,
  last: string,
  valuesAt: (at: string, index: number) => StepValues = () => ({}),
): Step[] {
  const from = Date.parse(`${first}:00Z`);
  const count = (Date.parse(`${last}:00Z`) - from) / HOUR_MS + 1;
  return Array.from({ length: count }, (_, index) => {
    const at = new Date(from + index * HOUR_MS).toISOString().slice(0, 13);
    return { at, ...valuesAt(at, index) };
  });
}

export interface ForecastInput {
  /** Without the `mosmix:` in front. */
  readonly code?: string;
  /** Longitude, latitude and height, as the file has them. */
  readonly coordinates?: string;
  readonly issuedAt?: string;
  readonly name?: string;
  readonly steps: readonly Step[];
}

/** The text of a file. Tests damage it before they pack it. */
export function forecastXml({
  code = '10803',
  coordinates = '7.83,48.02,236.0',
  issuedAt = '2026-12-24T03:00:00.000Z',
  name = 'FREIBURG',
  steps,
}: ForecastInput): string {
  const elements = ELEMENTS.map((element) => {
    const values = steps.map((step) => (step[element]?.toFixed(2) ?? '-').padStart(11)).join('');
    return `                <dwd:Forecast dwd:elementName="${element}">
                    <dwd:value>${values}</dwd:value>
                </dwd:Forecast>
`;
  });
  const times = steps.map(
    ({ at }) => `                    <dwd:TimeStep>${at}:00:00.000Z</dwd:TimeStep>\n`,
  );
  return `<?xml version="1.0" encoding="ISO-8859-1" standalone="yes"?>
<kml:kml xmlns:dwd="https://opendata.dwd.de/weather/lib/pointforecast_dwd_extension_V1_0.xsd" xmlns:gx="http://www.google.com/kml/ext/2.2" xmlns:xal="urn:oasis:names:tc:ciq:xsdschema:xAL:2.0" xmlns:kml="http://www.opengis.net/kml/2.2" xmlns:atom="http://www.w3.org/2005/Atom">
    <kml:Document>
        <kml:ExtendedData>
            <dwd:ProductDefinition>
                <dwd:Issuer>Deutscher Wetterdienst</dwd:Issuer>
                <dwd:ProductID>MOSMIX</dwd:ProductID>
                <dwd:GeneratingProcess>DWD MOSMIX hourly, Version 1.0</dwd:GeneratingProcess>
                <dwd:IssueTime>${issuedAt}</dwd:IssueTime>
                <dwd:ReferencedModel>
                    <dwd:Model dwd:name="ICON" dwd:referenceTime="2026-12-24T00:00:00Z"/>
                    <dwd:Model dwd:name="ECMWF/IFS" dwd:referenceTime="2026-12-23T12:00:00Z"/>
                </dwd:ReferencedModel>
                <dwd:ForecastTimeSteps>
${times.join('')}                </dwd:ForecastTimeSteps>
                <dwd:FormatCfg>
                    <dwd:DefaultUndefSign>-</dwd:DefaultUndefSign>
                </dwd:FormatCfg>
            </dwd:ProductDefinition>
        </kml:ExtendedData>
        <kml:Placemark>
            <kml:name>${code}</kml:name>
            <kml:description>${name}</kml:description>
            <kml:ExtendedData>
${elements.join('')}            </kml:ExtendedData>
            <kml:Point>
                <kml:coordinates>${coordinates}</kml:coordinates>
            </kml:Point>
        </kml:Placemark>
    </kml:Document>
</kml:kml>
`;
}

/** The zipped file, in the encoding its first line names. */
export const forecastKmz = (xml: string): Uint8Array<ArrayBuffer> =>
  zipFile([{ content: Buffer.from(xml, 'latin1'), name: 'MOSMIX_L_2026122403.kml' }], {
    streamed: true,
  });

/** The answer of `opendata.dwd.de` for a forecast, or for a text made with {@link forecastXml}. */
export const forecastAnswer = (forecast: ForecastInput | string): Response =>
  new Response(forecastKmz(typeof forecast === 'string' ? forecast : forecastXml(forecast)), {
    headers: { 'Content-Type': 'application/vnd.google-earth.kmz' },
  });
