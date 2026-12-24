/**
 * @fileoverview The texts of DWD's forecasters for tests, as `opendata.dwd.de` sends them. Wording, layout, spaces at
 * the end of lines and headers are those of the files of 23 and 24 December 2026, cut down. The bytes are made here,
 * because git would change the line ends.
 * @module tests/helpers/outlook-files
 */

const FORECASTS = 'opendata.dwd.de/weather/text_forecasts';
const MARITIME = 'opendata.dwd.de/weather/maritime/forecast';

export const BULLETIN_FILES = {
  coastEnglish: `${MARITIME}/english/FQEN71_EDZW_LATEST`,
  coastGerman: `${MARITIME}/german/FQEN51_EDZW_LATEST`,
  mediumRange: `${FORECASTS}/txt/SXDL33_DWAV_LATEST`,
  seaEnglish: `${MARITIME}/english/FQEN70_EDZW_LATEST`,
  seaGerman: `${MARITIME}/german/FQEN50_EDZW_LATEST`,
  seaWarnings: `${MARITIME}/german/WODL45_EDZW_LATEST`,
  shortRange: `${FORECASTS}/txt/SXDL31_DWAV_LATEST`,
} as const;

/** @param region as in DWD's folder, such as `Baden-Wuerttemberg` and `Suedbayern` */
export const stateFile = (region: string): string =>
  `${FORECASTS}/json/VHDL01_${region}_latest.json`;

export interface FileFacts {
  readonly etag?: string;
  /** As HTTP writes it: `Thu, 24 Dec 2026 05:45:41 GMT`. `null` for an answer without the header. */
  readonly lastModified?: string | null;
}

const headersOf = ({ etag, lastModified }: FileFacts): Record<string, string> => ({
  ...(etag && { ETag: etag }),
  ...(lastModified && { 'Last-Modified': lastModified }),
});

/** A text file in ISO-8859-1. DWD names no encoding. */
export const textAnswer = (text: string, facts: FileFacts = {}): Response =>
  new Response(Buffer.from(text, 'latin1'), {
    headers: {
      'Content-Type': 'text/plain',
      ...headersOf({ lastModified: 'Thu, 24 Dec 2026 05:45:41 GMT', ...facts }),
    },
  });

/** What DWD answers when the file still has the ETag that was sent. */
export const notModified = (): Response => new Response(null, { status: 304 });

/** Lines as the marine service sends them: a start mark, two carriage returns to a line, and an end mark. */
export const transmission = (lines: readonly string[]): string =>
  `\u0001\r\r\n${lines.map((line) => `${line}\r\r\n`).join('')}\r\r\n\u0003`;

/** Lines as the national overviews have them. */
export const overview = (lines: readonly string[]): string =>
  lines.map((line) => `${line}\r\n`).join('');

/** The warnings at sea of 23 December, 18 UTC, with one in force. */
export const SEA_WARNING_LINES = [
  'WODL45 DWHA 231800',
  '',
  'STRONG WIND, GALE AND STORM WARNINGS FOR SEA AREAS:',
  'GERMAN BIGHT, WESTERN AND SOUTHERN BALTIC.',
  '',
  'GERMAN BIGHT:',
  'SW to W 7 imminent, ceasing soon. ',
  '',
  'WESTERN BALTIC:',
  'no warning. ',
  '',
  'SOUTHERN BALTIC:',
  'no warning. ',
  '',
  'COASTAL AREA WARNINGS:',
  'STARKWIND-, STURM- UND ORKANWARNUNGEN FUER DEUTSCHE KUESTEN.',
  '',
  'NR. 636',
  'Amtliche STARKWIND-Warnung des Seewetterdienstes Hamburg',
  'fuer die deutsche Nordseekueste',
  'herausgegeben am Mittwoch, den 23.12.2026 um 18:05 Uhr GZ',
  '',
  'Ostfriesische Kueste:',
  'West bis Nordwest 6 bis 7, dabei Boeen von 9 Beaufort.',
  '',
  '',
  '',
  'Seewetterdienst Hamburg',
] as const;

/** The same with `no warning.` for all three sea areas and none for the coasts, issued on the 24th at 6 UTC. */
export const NO_SEA_WARNING_LINES = [
  'WODL45 DWHA 240600',
  '',
  'STRONG WIND, GALE AND STORM WARNINGS FOR SEA AREAS:',
  'GERMAN BIGHT, WESTERN AND SOUTHERN BALTIC.',
  '',
  'GERMAN BIGHT:',
  'no warning. ',
  '',
  'WESTERN BALTIC:',
  'no warning. ',
  '',
  'SOUTHERN BALTIC:',
  'no warning. ',
  '',
  'Seewetterdienst Hamburg',
] as const;

/** The start of a forecast for the sea or a coast, with the header it really has: `FQDL`, not `FQEN`. */
export const seaForecastLines = (header: string): readonly string[] => [
  header,
  ' ',
  'weather and sea bulletin for north- and baltic sea',
  'issued by marine weather service hamburg',
  '24.12.2026, 0500 UTC:',
  '',
  'general synoptic situation:\t',
  'A deep low 989 east of Iceland moves toward the Norwegian Sea and',
  'dissipates. A secondary low 999 Skagerrak moves toward southern ',
  '=',
  '',
  'Windforce in Beaufort, airpressure in Hektopascal',
];

/** The short-range overview up to the line above its dashes. */
export const SHORT_RANGE_HEADLINE = [
  'SXEU31 DWAV 231810',
  '',
  'S Y N O P T I S C H E   Ü B E R S I C H T    K U R Z F R I S T',
  'ausgegeben am Mittwoch, den 23.12.2026 um 18 UTC',
  '',
  'Schlagzeile:',
  'Gebietsweise steife, in höheren Lagen und an der Nordsee stürmische Böen. In ',
  'einigen Mittelgebirgen Dauerregen, an den Alpen auch unwetterartig. ',
  '',
  'GWL und markante Wettererscheinungen:',
  'Wz > Wa',
] as const;

export const SHORT_RANGE_DETAILS = [
  'Synoptische Entwicklung bis Samstag 06 UTC',
  '--------------------------------------------------------------',
  '',
  'Mittwoch, den 23.12.2026',
  '',
  '',
  'Tiefdruckeinfluss "hochgerechnet". Schwerpunkt mit 100 l/qm, in Staulagen ',
  'mehr:   Straße   -2 °C    < 800 m',
  '        Höhe     -5 °C    > 800 m',
  '',
  '___________________________',
  '',
  'Fazit:',
  'Ansteigende Schneefallgrenze.',
  '',
  'Vorhersage- und Beratungszentrale Offenbach',
  'Mag.rer.nat. Florian Bilgeri',
] as const;

/** The medium-range overview, which has no header line, up to the line above its dashes. */
export const MEDIUM_RANGE_HEADLINE = [
  'S Y N O P T I S C H E   Ü B E R S I C H T   M I T T E L F R I S T',
  'ausgegeben am Mittwoch, den 23.12.2026 um 10.30 UTC',
  '',
  'Schlagzeile:',
  'Sehr wechselhaft und windig, an den Küsten und auf den Bergen zeitweise ',
  'stürmisch. Zunächst mild, Mitte kommender Woche kühler. ',
  '',
  'Entwicklung der Großwetterlage:',
  'Zunächst dominieren überwiegend zyklonale Nordwest- bis Westlagen.',
] as const;

export const MEDIUM_RANGE_DETAILS = [
  'Synoptische Entwicklung und Warnkriterien bis Mittwoch, den 30.12.2026',
  '---------------------------------------------------------',
  '3. Folgetag (Samstag, den 26.12.2026)',
  '',
  'Entwicklung von Sonntag, 27.12.2026 bis  Mittwoch,30.12.2026 ',
  '________________________________________________________',
  '',
  'Am Sonntag zieht das Cut-Off-Tief in den westlichen Mittelmeerraum.',
  '_________________________________________________________',
  '',
  'Fazit:',
  'Zunächst dominieren Nordwest- bis Westlagen.',
] as const;

export interface AreaInput {
  readonly name: string;
  /** The larger area it belongs to, which DWD's schema calls `parentArea`. */
  readonly parent?: string;
  /** Weather elements and their texts. */
  readonly texts: readonly (readonly [element: string, text: string])[];
}

export interface SectionInput {
  /** One for all of the state when left out. */
  readonly areas?: readonly AreaInput[];
  readonly from?: string;
  readonly id: string;
  /** The single text of a section without `areas`. */
  readonly text?: string;
  /** `null` for a section without one. */
  readonly title?: string | null;
  readonly to?: string;
}

/** Sections as DWD wrote them for Berlin on 24 December. */
export const BERLIN_SECTIONS: readonly SectionInput[] = [
  {
    id: 'HEADER',
    text: 'Wechselhaft und mild mit teils böigem Wind ',
    title: 'Beschreibung der Schlagzeile',
  },
  {
    id: 'SYNOPTIC',
    text: 'Ein Tief zieht von Dänemark nach Polen. Es führt milde Meeresluft heran. ',
    title: 'Beschreibung der synoptischen Wetterlage',
  },
  {
    id: 'WARND1',
    text: 'WIND: Heute (Heiligabend) einzelne Windböen um 55 km/h (Bft 7) um West.  GEWITTER: Vereinzelt nicht ausgeschlossen. ',
    title: 'Warnlage Kurzfrist bis 48 Stunden',
    to: '2026-12-26T07:13:34Z',
  },
  {
    from: '2026-12-26T07:13:34Z',
    id: 'WARND3',
    text: 'WIND: In der Nacht zum Montag einzelne Windböen um 55 km/h (Bft 7) aus Südwest. ',
    title: 'Warnlage Mittelfrist',
    to: '2026-12-28T07:13:34Z',
  },
  {
    id: 'FORECASTD0',
    text: 'Am Donnerstag (Heiligabend) stark bewölkt. Höchsttemperatur 7 bis 11 Grad.',
    title: 'Vorhersage heute',
    to: '2026-12-25T05:59:59Z',
  },
  {
    from: '2026-12-25T06:00:00Z',
    id: 'FORECASTD1',
    text: 'Am Freitag (1. Weihnachtsfeiertag) bedeckt. Mäßiger Wind.',
    title: 'Vorhersage morgen',
    to: '2026-12-26T05:59:59Z',
  },
];

export interface StateReportInput {
  readonly issued?: string;
  readonly name?: string;
  /** `null` for a file that does not name one. */
  readonly office?: string | null;
  readonly sections?: readonly SectionInput[];
  readonly validFrom?: string;
  readonly validTo?: string;
}

/** The outlook for a state with every field DWD writes. Without input it is the one for Berlin of 24 December. */
export const stateReport = ({
  issued = '2026-12-24T07:13:34Z',
  name = 'Berlin',
  office = 'DWD Potsdam',
  sections = BERLIN_SECTIONS,
  validFrom = '2026-12-24T07:00:00Z',
  validTo = '2026-12-25T07:00:00Z',
}: StateReportInput = {}) => ({
  schemaVersion: '1.0',
  productId: 'VHDL01',
  productName: 'Warnentwicklung und Wettervorhersage',
  region: 'DWBE',
  contact: 'info@dwd.de',
  web: 'https://www.dwd.de',
  issuer: 'Deutscher Wetterdienst',
  language: 'de',
  category: 'Met',
  ...(office !== null && { office }),
  issued,
  validFrom,
  validTo,
  sections: sections.map(
    ({
      areas,
      from = '2026-12-24T07:13:34Z',
      id,
      text = 'Text.',
      title = `Titel ${id}`,
      to = '2026-12-25T07:13:34Z',
    }) => ({
      id,
      ...(title !== null && { title }),
      timeRange: { from, to },
      area: (areas ?? [{ name, texts: [['Wetter', text]] } satisfies AreaInput]).map((area) => ({
        name: area.name,
        ...(area.parent !== undefined && { parentArea: area.parent }),
        ags: '11000000',
        elements: area.texts.map(([element, words]) => ({ id: 'WW', element, text: words })),
      })),
    }),
  ),
});

/** A state file. Pass an object to change or break what {@link stateReport} writes. */
export const reportAnswer = (report: unknown = stateReport(), facts: FileFacts = {}): Response =>
  new Response(typeof report === 'string' ? report : JSON.stringify(report), {
    headers: {
      'Content-Type': 'application/json',
      ...headersOf({ lastModified: 'Thu, 24 Dec 2026 07:13:39 GMT', ...facts }),
    },
  });
