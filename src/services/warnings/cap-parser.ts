/**
 * @fileoverview Reader for DWD's warnings, one CAP 1.2 document each. Texts come out exactly as they stand in the file,
 * white space included, because DWD's licence takes the credit away from an altered warning. Anything the "CAP DWD
 * Profile" promises and a document lacks is an error, never a gap that could pass for "no warning".
 * @module services/warnings/cap-parser
 */

import { SAXParser } from 'sax';
import { upstreamChanged } from '@/services/dwd/dwd-errors.js';
import type { WarningCodes } from './warning-codes.js';

/** One warning cell a warning covers. */
export interface CapArea {
  /** Upper limit in whole metres. Absent when the warning has none. */
  readonly altitudeMaxM?: number;
  /** Lower limit in whole metres. Absent when the warning reaches down to sea level. */
  readonly altitudeMinM?: number;
  /** `WARNCELLID`. */
  readonly cellId: string;
  readonly name: string;
}

/** One warning in one language. Times are ISO 8601 with the German offset, as in the file. */
export interface CapWarning extends WarningCodes {
  /** One entry for each cell. Outlines of the whole area, which have no cell, are left out. */
  readonly areas: ReadonlyMap<string, CapArea>;
  readonly description: string;
  readonly event: string;
  /** Absent when the forecasters set no end. */
  readonly expires?: string;
  readonly headline: string;
  /** The same in every language, without the `id:` before it. */
  readonly id: string;
  readonly instruction?: string;
  readonly onset: string;
  readonly parameters: readonly { readonly name: string; readonly value: string }[];
  readonly responseType?: string;
  readonly senderName: string;
  readonly sent: string;
  readonly web?: string;
}

interface XmlElement {
  readonly children: XmlElement[];
  readonly name: string;
  text: string;
}

/** Outlines make up most of a file and are not used. */
const OUTLINE = 'polygon';

/**
 * @param language the two letters of the language the file is for
 * @throws McpError `upstream_changed` for a document that is not laid out as a warning of DWD in that language
 */
export function parseWarning(xml: Uint8Array, language: string): CapWarning {
  const alert = readElements(xml);
  const infos = alert.children.filter(({ name }) => name === 'info');
  const [info] = infos;
  if (!info || infos.length > 1) {
    throw upstreamChanged(`a warning has ${infos.length} texts instead of one.`);
  }
  // German is `de-DE`, the others are two letters.
  if (required(info, 'language').slice(0, 2) !== language) {
    throw upstreamChanged(`a warning is not in the language ${language}.`);
  }
  const codes = readPairs(info, 'eventCode');
  const [eventCode] = valuesOf(codes, 'II');
  const expires = optional(info, 'expires');
  const instruction = optional(info, 'instruction');
  const responseType = optional(info, 'responseType');
  const web = optional(info, 'web');
  return {
    areas: readAreas(info),
    description: required(info, 'description'),
    event: required(info, 'event'),
    groups: valuesOf(codes, 'GROUP'),
    headline: required(info, 'headline'),
    id: readId(alert),
    messageType: required(alert, 'msgType'),
    onset: checkTime(required(info, 'onset')),
    parameters: readPairs(info, 'parameter'),
    senderName: required(info, 'senderName'),
    sent: checkTime(required(alert, 'sent')),
    severity: required(info, 'severity'),
    status: required(alert, 'status'),
    urgency: required(info, 'urgency'),
    ...(eventCode !== undefined && { eventCode }),
    ...(expires !== undefined && { expires: checkTime(expires) }),
    ...(instruction !== undefined && { instruction }),
    ...(responseType !== undefined && { responseType }),
    ...(web !== undefined && { web }),
  };
}

/** Throws on bytes that are not UTF-8, in place of which the words would come out changed. */
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Goes through the XML once. Strict mode throws for a document that is damaged or ends early. */
function readElements(xml: Uint8Array): XmlElement {
  const document: XmlElement = { children: [], name: '', text: '' };
  const open = [document];
  const append = (part: string) => {
    const element = open.at(-1);
    if (element && element.name !== OUTLINE) element.text += part;
  };
  const parser = new SAXParser(true, { position: false });
  parser.onopentag = ({ name }) => {
    const element: XmlElement = { children: [], name, text: '' };
    open.at(-1)?.children.push(element);
    open.push(element);
  };
  parser.ontext = append;
  parser.oncdata = append;
  parser.onclosetag = () => {
    open.pop();
  };
  parser.write(utf8.decode(xml)).close();

  const [alert] = document.children;
  if (alert?.name !== 'alert') throw upstreamChanged('a file is not a warning.');
  return alert;
}

/** The text of a child element. An empty element counts as absent. */
const optional = ({ children }: XmlElement, name: string): string | undefined =>
  children.find((child) => child.name === name)?.text || undefined;

function required(element: XmlElement, name: string): string {
  const text = optional(element, name);
  if (text === undefined) throw upstreamChanged(`a warning has no ${name}.`);
  return text;
}

/** The `valueName` and `value` that CAP uses for everything it has no element for. */
const readPairs = ({ children }: XmlElement, name: string): { name: string; value: string }[] =>
  children
    .filter((child) => child.name === name)
    .map((pair) => ({
      name: required(pair, 'valueName'),
      value: optional(pair, 'value') ?? '',
    }));

const valuesOf = (pairs: readonly { name: string; value: string }[], wanted: string): string[] =>
  pairs.filter(({ name }) => name === wanted).map(({ value }) => value);

const ID_PREFIX = 'id:';

/** `code` also carries marks such as `SILENT_UPDATE`. */
function readId({ children }: XmlElement): string {
  const code = children.find(({ name, text }) => name === 'code' && text.startsWith(ID_PREFIX));
  if (!code) throw upstreamChanged('a warning has no id.');
  return code.text.slice(ID_PREFIX.length);
}

function readAreas(info: XmlElement): Map<string, CapArea> {
  const areas = new Map<string, CapArea>();
  for (const area of info.children.filter(({ name }) => name === 'area')) {
    const cellIds = valuesOf(readPairs(area, 'geocode'), 'WARNCELLID');
    if (cellIds.length === 0) continue;
    const name = required(area, 'areaDesc');
    const altitudeMinM = readMetres(area, 'altitude');
    const altitudeMaxM = readMetres(area, 'ceiling');
    for (const cellId of cellIds) {
      areas.set(cellId, {
        cellId,
        name,
        ...(altitudeMinM !== undefined && altitudeMinM !== LOWEST_M && { altitudeMinM }),
        ...(altitudeMaxM !== undefined && altitudeMaxM !== HIGHEST_M && { altitudeMaxM }),
      });
    }
  }
  if (areas.size === 0) throw upstreamChanged('a warning names no warning cell.');
  return areas;
}

const METRES_PER_FOOT = 0.3048;
/** What DWD writes for "no lower limit" and "no upper limit". */
const LOWEST_M = 0;
const HIGHEST_M = 3000;
const FEET = /^\d+(?:\.\d+)?$/;

function readMetres(area: XmlElement, name: 'altitude' | 'ceiling'): number | undefined {
  const feet = optional(area, name);
  if (feet === undefined) return;
  if (!FEET.test(feet)) throw upstreamChanged(`the ${name} of a warning is not a height.`);
  return Math.round(Number(feet) * METRES_PER_FOOT);
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;

function checkTime(text: string): string {
  if (!TIME.test(text) || Number.isNaN(Date.parse(text))) {
    throw upstreamChanged(`a time of a warning cannot be read: ${JSON.stringify(text)}.`);
  }
  return text;
}
