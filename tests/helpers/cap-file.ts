/**
 * @fileoverview DWD's warnings for tests of the warnings themselves: CAP documents in which every element can be chosen
 * or left out, laid out like those of 24 December 2026, the zips they come in, and the addresses they are read from.
 * `warning-file.ts` has the short form for tests that only need some warning to be in force.
 * @module tests/helpers/cap-file
 */

import { zipFile } from './zip-file.js';

export interface CapAreaInput {
  /** In feet, as in the file. `0.0` when left out: no lower limit. `null` for an area without the element. */
  readonly altitude?: string | null;
  /** In feet. `9842.5197` when left out: 3,000 m, no upper limit. `null` for an area without the element. */
  readonly ceiling?: string | null;
  /** `WARNCELLID`, one or several. An area without any is an outline of the whole. */
  readonly cells: readonly string[];
  readonly name?: string;
}

/** What a test says about a warning. The rest is a warning of gale-force gusts for Freiburg-West until 20:00. */
export interface CapInput {
  readonly areas?: readonly CapAreaInput[];
  readonly description?: string;
  readonly event?: string;
  /** `II`. `null` for a warning without one. */
  readonly eventCode?: string | null;
  /** `null` for a warning without an end. */
  readonly expires?: string | null;
  /** Every `GROUP`. */
  readonly groups?: readonly string[];
  readonly headline?: string;
  /** Without the `id:` in front. */
  readonly id?: string;
  /** `null` for the empty element that DWD writes when there is none. */
  readonly instruction?: string | null;
  readonly language?: string;
  readonly messageType?: string;
  readonly onset?: string;
  readonly parameters?: readonly (readonly [name: string, value: string])[];
  readonly responseType?: string;
  readonly senderName?: string;
  readonly sent?: string;
  readonly severity?: string;
  readonly status?: string;
  readonly urgency?: string;
  /** Names of elements to leave out of the document. */
  readonly without?: readonly string[];
}

const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const pair = (element: string, name: string, value: string, indent = '    '): string =>
  `${indent}<${element}>
${indent}  <valueName>${escapeXml(name)}</valueName>
${indent}  <value>${escapeXml(value)}</value>
${indent}</${element}>\n`;

const OUTLINE = `      <polygon>47.9,7.7 47.9,7.9 48.1,7.9 48.1,7.7 47.9,7.7 </polygon>
${pair('geocode', 'EXCLUDE_POLYGON', '48.0,7.8 48.0,7.81 48.01,7.8 48.0,7.8 ', '      ')}`;

function areaXml({
  altitude = '0.0',
  ceiling = '9842.5197',
  cells,
  name = cells.length > 0 ? 'Freiburg-West' : 'polygonal event area',
}: CapAreaInput): string {
  const geocodes = cells.map((cell) => pair('geocode', 'WARNCELLID', cell, '      ')).join('');
  const heights = [
    altitude === null ? '' : `      <altitude>${altitude}</altitude>\n`,
    ceiling === null ? '' : `      <ceiling>${ceiling}</ceiling>\n`,
  ].join('');
  return `    <area>
      <areaDesc>${escapeXml(name)}</areaDesc>
${geocodes || OUTLINE}${heights}    </area>\n`;
}

/** One document as it stands in the zip. */
export function capDocument({
  areas = [{ cells: ['708311001'] }],
  description = 'There is a risk of gale-force gusts.',
  event = 'gale-force gusts',
  eventCode = '52',
  expires = '2026-12-24T20:00:00+01:00',
  groups = ['WIND'],
  headline = 'Official WARNING of GALE-FORCE GUSTS',
  id = '2.49.0.0.276.0.DWD.PVW.1.gusts',
  instruction = 'NOTE: Be aware of the following possible dangers: falling branches.',
  language = 'en',
  messageType = 'Alert',
  onset = '2026-12-24T08:00:00+01:00',
  parameters = [],
  responseType = 'Prepare',
  senderName = 'Deutscher Wetterdienst',
  sent = '2026-12-24T07:40:00+01:00',
  severity = 'Moderate',
  status = 'Actual',
  urgency = 'Immediate',
  without = [],
}: CapInput = {}): string {
  const line = (name: string, text: string, indent = '    '): string =>
    without.includes(name) ? '' : `${indent}<${name}>${escapeXml(text)}</${name}>\n`;
  const eventCodes: [name: string, value: string][] = [
    ['PROFILE_VERSION', '2.1.14'],
    ['LICENSE', '© GeoBasis-DE / BKG 2021 (Daten modifiziert)'],
    ...(eventCode === null ? [] : [['II', eventCode] satisfies [string, string]]),
    ...groups.map((group): [string, string] => ['GROUP', group]),
    ['AREA_COLOR', '251 140 0'],
  ];
  const info = [
    line('language', language),
    line('category', 'Met'),
    line('event', event),
    line('responseType', responseType),
    line('urgency', urgency),
    line('severity', severity),
    line('certainty', 'Likely'),
    ...eventCodes.map(([name, value]) => pair('eventCode', name, value)),
    line('effective', sent),
    line('onset', onset),
    expires === null ? '' : line('expires', expires),
    line('senderName', senderName),
    line('headline', headline),
    line('description', description),
    instruction === null ? '    <instruction/>\n' : line('instruction', instruction),
    line('web', 'https://dwd.de/warnungen'),
    line('contact', 'Deutscher Wetterdienst'),
    ...parameters.map(([name, value]) => pair('parameter', name, value)),
    ...areas.map(areaXml),
  ].join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <identifier>${escapeXml(id)}.ENG</identifier>
  <sender>opendata@dwd.de</sender>
${line('sent', sent, '  ')}${line('status', status, '  ')}${line('msgType', messageType, '  ')}  <source>PVW</source>
  <scope>Public</scope>
  <code>SILENT_UPDATE</code>
${line('code', `id:${id}`, '  ')}  <info>
${info}  </info>
</alert>
`;
}

/** The folder with all files, as an address for `FakeDwd.answer`. */
export const CAP_FOLDER = 'opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_STAT/';

/** @param time UTC as `20261224081500`, or `LATEST` */
export const capFileName = (time: string, language = 'EN'): string =>
  `Z_CAP_C_EDZW_${time}_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_${language}.zip`;

/** Address of the file DWD wrote at a time, given in UTC as `20261224081500`, or of the newest one. */
export const capAddress = (language = 'EN', time = 'LATEST'): string =>
  `${CAP_FOLDER}${capFileName(time, language)}`;

/** The zip of these documents, in the layout DWD writes. */
export const capZip = (documents: readonly string[]): Uint8Array<ArrayBuffer> =>
  zipFile(
    documents.map((content, index) => ({
      content,
      name: `2.49.0.0.276.0.DWD.PVW.${index}.ENG.xml`,
    })),
    { streamed: true },
  );

export interface CapFileFacts {
  readonly etag?: string;
  /** Five minutes before the usual clock of the tests when left out. `null` for an answer without the header. */
  readonly writtenAt?: string | null;
}

/** An answer with any body from the address of a warning file. */
export const capBodyAnswer = (
  body: string | Uint8Array<ArrayBuffer>,
  { etag, writtenAt = '2026-12-24T08:55:00Z' }: CapFileFacts = {},
): Response =>
  new Response(body, {
    headers: {
      'Content-Type': 'application/zip',
      ...(etag !== undefined && { ETag: etag }),
      ...(writtenAt !== null && { 'Last-Modified': new Date(writtenAt).toUTCString() }),
    },
  });

/** A warning file with these warnings. */
export const capAnswer = (warnings: readonly CapInput[], facts?: CapFileFacts): Response =>
  capBodyAnswer(capZip(warnings.map(capDocument)), facts);
