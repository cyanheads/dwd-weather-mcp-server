/**
 * @fileoverview What the codes in DWD's warnings mean: levels, hazards, and the events with their German and English
 * names. Names and groups are those of the "CAP DWD Profile" 2.1.14 (2023-10-17), chapters 3.1 and 3.3; levels are those
 * of DWD's list "Warnungen (WW/WU)" of event codes (2024-02-01).
 * @module services/warnings/warning-codes
 */

/** What a warning can be about, as a filter and in results. */
export const HAZARDS = [
  'wind',
  'thunderstorm',
  'rain',
  'hail',
  'snow',
  'ice',
  'frost',
  'fog',
  'thaw',
  'heat',
  'uv',
  'tornado',
] as const;
export type Hazard = (typeof HAZARDS)[number];

export type WarningLevel = 1 | 2 | 3 | 4;

/** The four levels, by the `severity` that stands for each in the file. */
export const WARNING_LEVELS = [
  { english: 'weather warning', german: 'Wetterwarnung', level: 1, severity: 'Minor' },
  {
    english: 'marked weather warning',
    german: 'Markante Wetterwarnung',
    level: 2,
    severity: 'Moderate',
  },
  { english: 'severe weather warning', german: 'Unwetterwarnung', level: 3, severity: 'Severe' },
  {
    english: 'extreme weather warning',
    german: 'Extreme Unwetterwarnung',
    level: 4,
    severity: 'Extreme',
  },
] as const satisfies readonly {
  english: string;
  german: string;
  level: WarningLevel;
  severity: string;
}[];

const LEVELS_BY_SEVERITY = new Map<string, WarningLevel>(
  WARNING_LEVELS.map(({ level, severity }) => [severity, level]),
);

/** `undefined` for a severity DWD's profile does not have. */
export const levelOf = (severity: string): WarningLevel | undefined =>
  LEVELS_BY_SEVERITY.get(severity);

const HAZARDS_BY_GROUP = new Map<string, Hazard>([
  ['BLACK_ICE', 'ice'],
  ['FOG', 'fog'],
  ['FROST', 'frost'],
  ['HAIL', 'hail'],
  ['HEAT', 'heat'],
  ['RAIN', 'rain'],
  ['RIME_ICE', 'ice'],
  ['SLIPPERINESS', 'ice'],
  ['SNOWDRIFT', 'snow'],
  ['SNOWFALL', 'snow'],
  ['THAW', 'thaw'],
  ['THUNDERSTORM', 'thunderstorm'],
  ['TORNADO', 'tornado'],
  ['UV', 'uv'],
  ['WIND', 'wind'],
]);

/** Whose warning it is, which decides how it is written and whether it has an end. */
export type WarningIssuer = 'coast' | 'health' | 'lake' | 'sea' | 'weather';

export interface WarningEvent {
  /** `II` in the file. DWD reserves the right to use other text than numbers. */
  readonly code: string;
  readonly english: string;
  readonly german: string;
  /** The hazards every warning of this kind has. The file can add accompanying ones. */
  readonly hazards: readonly Hazard[];
  readonly issuer: WarningIssuer;
  /** Absent where DWD names none. */
  readonly level?: WarningLevel;
}

const events = (
  issuer: WarningIssuer,
  rows: readonly (readonly [
    code: number,
    level: WarningLevel | undefined,
    hazards: readonly Hazard[],
    german: string,
    english: string,
  ])[],
): WarningEvent[] =>
  rows.map(([code, level, hazards, german, english]) => ({
    code: String(code),
    english,
    german,
    hazards,
    issuer,
    ...(level !== undefined && { level }),
  }));

/** Every event code except the test codes 98 and 99, which are never shown. */
export const WARNING_EVENTS: readonly WarningEvent[] = [
  ...events('coast', [
    [11, 1, ['wind'], 'BÖEN', 'near gale'],
    [12, 2, ['wind'], 'WIND', 'gale'],
    [13, 3, ['wind'], 'STURM', 'storm'],
  ]),
  // The profile lists no group for the open sea. All three codes are wind.
  ...events('sea', [
    [14, 1, ['wind'], 'Starkwind', 'minor gusts (sea)'],
    [15, 2, ['wind'], 'Sturm', 'moderate gusts (sea)'],
    [16, 3, ['wind'], 'schwerer Sturm', 'severe gusts (sea)'],
  ]),
  ...events('weather', [
    [22, 1, ['frost'], 'FROST', 'frost'],
    [31, 1, ['thunderstorm'], 'GEWITTER', 'thunderstorms'],
    [
      33,
      2,
      ['thunderstorm', 'wind'],
      'STARKES GEWITTER',
      'heavy thunderstorms with gale- or storm-force gusts',
    ],
    [34, 2, ['thunderstorm', 'rain'], 'STARKES GEWITTER', 'heavy thunderstorms with heavy rain'],
    [
      36,
      2,
      ['thunderstorm', 'wind', 'rain'],
      'STARKES GEWITTER',
      'heavy thunderstorms with gale- or storm-force gusts and heavy rain',
    ],
    [
      38,
      2,
      ['thunderstorm', 'wind', 'rain', 'hail'],
      'STARKES GEWITTER',
      'heavy thunderstorms with gale- or storm-force gusts, heavy rain and hail',
    ],
    [
      40,
      3,
      ['thunderstorm', 'wind'],
      'SCHWERES GEWITTER mit ORKANBÖEN',
      'severe thunderstorms with violent storm or hurricane-force gusts',
    ],
    [
      41,
      4,
      ['thunderstorm', 'wind'],
      'SCHWERES GEWITTER mit EXTREMEN ORKANBÖEN',
      'extreme thunderstorms with extreme hurricane-force gusts',
    ],
    [
      42,
      3,
      ['thunderstorm', 'rain'],
      'SCHWERES GEWITTER mit HEFTIGEM STARKREGEN',
      'heavy thunderstorms with gale- or storm-force gusts and very heavy rain',
    ],
    [
      44,
      3,
      ['thunderstorm', 'wind', 'rain'],
      'SCHWERES GEWITTER mit ORKANBÖEN und HEFTIGEM STARKREGEN',
      'severe thunderstorms with violent storm or hurricane-force gusts and very heavy rain',
    ],
    [
      45,
      4,
      ['thunderstorm', 'wind', 'rain'],
      'SCHWERES GEWITTER mit EXTREMEN ORKANBÖEN und HEFTIGEM STARKREGEN',
      'extreme thunderstorms with extreme hurricane-force gusts and very heavy rain',
    ],
    [
      46,
      3,
      ['thunderstorm', 'rain', 'hail'],
      'SCHWERES GEWITTER mit HEFTIGEM STARKREGEN und HAGEL',
      'severe thunderstorms with gale- or storm-force gusts, very heavy rain and hail',
    ],
    [
      48,
      3,
      ['thunderstorm', 'wind', 'rain', 'hail'],
      'SCHWERES GEWITTER mit ORKANBÖEN, HEFTIGEM STARKREGEN und HAGEL',
      'severe thunderstorms with violent storm or hurricane-force gusts, very heavy rain and hail',
    ],
    [
      49,
      4,
      ['thunderstorm', 'wind', 'rain', 'hail'],
      'SCHWERES GEWITTER mit EXTREMEN ORKANBÖEN, HEFTIGEM STARKREGEN und HAGEL',
      'extreme thunderstorms with extreme hurricane-force gusts, very heavy rain and hail',
    ],
    [51, 1, ['wind'], 'WINDBÖEN', 'wind gusts'],
    [52, 2, ['wind'], 'STURMBÖEN', 'gale-force gusts'],
    [53, 2, ['wind'], 'SCHWERE STURMBÖEN', 'storm-force gusts'],
    [54, 3, ['wind'], 'ORKANARTIGE BÖEN', 'violent storm gusts'],
    [55, 3, ['wind'], 'ORKANBÖEN', 'hurricane-force gusts'],
    [56, 4, ['wind'], 'EXTREME ORKANBÖEN', 'extreme hurricane-force gusts'],
  ]),
  ...events('lake', [
    [57, 1, ['wind'], 'STARKWIND', 'strong wind'],
    [58, 2, ['wind'], 'STURM', 'storm'],
  ]),
  ...events('weather', [
    [59, 1, ['fog'], 'NEBEL', 'fog'],
    [61, 2, ['rain'], 'STARKREGEN', 'heavy rain'],
    [62, 3, ['rain'], 'HEFTIGER STARKREGEN', 'very heavy rain'],
    [63, 2, ['rain'], 'DAUERREGEN', 'persistent rain'],
    [64, 3, ['rain'], 'ERGIEBIGER DAUERREGEN', 'heavy persistent rain'],
    [65, 4, ['rain'], 'EXTREM ERGIEBIGER DAUERREGEN', 'extremely persistent rain'],
    [66, 4, ['rain'], 'EXTREM HEFTIGER STARKREGEN', 'extremely heavy rain'],
    [70, 1, ['snow'], 'LEICHTER SCHNEEFALL', 'light snowfall'],
    [71, 2, ['snow'], 'SCHNEEFALL', 'snowfall'],
    [72, 3, ['snow'], 'STARKER SCHNEEFALL', 'heavy snowfall'],
    [73, 4, ['snow'], 'EXTREM STARKER SCHNEEFALL', 'extremely heavy snowfall'],
    [74, 2, ['snow', 'wind'], 'SCHNEEVERWEHUNG', 'snow drifts'],
    [75, 3, ['snow', 'wind'], 'STARKE SCHNEEVERWEHUNG', 'heavy snow drifts'],
    [76, 4, ['snow', 'wind'], 'EXTREM STARKE SCHNEEVERWEHUNG', 'extremely heavy snow drifts'],
    // Neither a level nor a hazard of its own, and by DWD's list not part of the open data.
    [79, undefined, [], 'LEITERSEILSCHWINGUNGEN', 'powerline vibrations'],
    [82, 2, ['frost'], 'STRENGER FROST', 'severe frost'],
    [84, 1, ['ice'], 'GLÄTTE', 'icy surfaces'],
    [85, 3, ['ice'], 'GLATTEIS', 'black ice'],
    [86, 4, ['ice'], 'EXTREMES GLATTEIS', 'extreme black ice'],
    [87, 2, ['ice'], 'MARKANTE GLÄTTE', 'significant icy surfaces'],
    [88, 2, ['thaw', 'rain'], 'TAUWETTER', 'thaw'],
    [89, 3, ['thaw', 'rain'], 'STARKES TAUWETTER', 'heavy thaw'],
    [90, 1, ['thunderstorm'], 'GEWITTER', 'thunderstorms'],
    [91, 2, ['thunderstorm'], 'STARKES GEWITTER', 'heavy thunderstorms'],
    [92, 3, ['thunderstorm'], 'SCHWERES GEWITTER', 'severe thunderstorms'],
    [93, 4, ['thunderstorm'], 'EXTREMES GEWITTER', 'extreme thunderstorms'],
    [
      95,
      4,
      ['thunderstorm', 'rain', 'hail'],
      'SCHWERES GEWITTER mit EXTREM HEFTIGEM STARKREGEN und HAGEL',
      'extreme thunderstorms with gale- or storm-force gusts, extremely heavy rain and hail',
    ],
    [
      96,
      4,
      ['thunderstorm', 'wind', 'rain', 'hail'],
      'SCHWERES GEWITTER mit ORKANBÖEN, EXTREM HEFTIGEM STARKREGEN und HAGEL',
      'extreme thunderstorms with hurricane-force gusts, extremely heavy rain and hail',
    ],
  ]),
  ...events('health', [
    [246, 1, ['uv'], 'UV-INDEX', 'high UV Index'],
    [247, 1, ['heat'], 'STARKE HITZE', 'strong heat'],
    [248, 3, ['heat'], 'EXTREME HITZE', 'extreme heat'],
  ]),
];

const EVENTS_BY_CODE = new Map(WARNING_EVENTS.map((event) => [event.code, event]));

/** Codes DWD sends to test its own distribution. */
const TEST_CODES: ReadonlySet<string> = new Set(['98', '99']);
const TEST_GROUP = 'TEST';

export interface EventCodes {
  /** `II`. Absent when a warning has none, although the profile promises one. */
  readonly eventCode?: string;
  /** Every `GROUP`. */
  readonly groups: readonly string[];
}

export const isTestEvent = ({ eventCode, groups }: EventCodes): boolean =>
  groups.includes(TEST_GROUP) || (eventCode !== undefined && TEST_CODES.has(eventCode));

/** Groups of the profile that are no hazard of this server. */
const OTHER_GROUPS: ReadonlySet<string> = new Set(['POWERLINEVIBRATION']);

const eventOf = ({ eventCode }: EventCodes): WarningEvent | undefined =>
  eventCode === undefined ? undefined : EVENTS_BY_CODE.get(eventCode);

const isKnownGroup = (group: string): boolean =>
  HAZARDS_BY_GROUP.has(group) || OTHER_GROUPS.has(group);

/**
 * What a warning is about, by its groups, or by its code when it has no group. A group this server has no hazard for is
 * passed on as DWD writes it. Empty only when neither says anything.
 */
export function hazardsOf(codes: EventCodes): string[] {
  const named = codes.groups.map((group) => HAZARDS_BY_GROUP.get(group) ?? group);
  return [...new Set(named.length > 0 ? named : eventOf(codes)?.hazards)];
}

/** Whether a warning may be about any hazard, because it has a group, or for want of one a code, that is not known. */
export const isHazardUnclear = (codes: EventCodes): boolean =>
  codes.groups.length > 0 ? !codes.groups.every(isKnownGroup) : eventOf(codes) === undefined;

export type WarningKind = 'warning' | 'watch';

const KINDS_BY_URGENCY = new Map<string, WarningKind>([
  ['Future', 'watch'],
  ['Immediate', 'warning'],
]);

/** `undefined` for an urgency DWD's profile does not have. */
export const kindOf = (urgency: string): WarningKind | undefined => KINDS_BY_URGENCY.get(urgency);

/** Whether forecasters write the text by hand, in German, so that other languages carry a standard text. */
export function isWrittenInGermanOnly(codes: EventCodes & { readonly urgency: string }): boolean {
  const issuer = eventOf(codes)?.issuer;
  return kindOf(codes.urgency) === 'watch' || (issuer !== undefined && issuer !== 'weather');
}

/** The codes of a warning that decide how it is read, as they stand in the file. */
export interface WarningCodes extends EventCodes {
  readonly messageType: string;
  readonly severity: string;
  readonly status: string;
  readonly urgency: string;
}

const MESSAGE_TYPES: ReadonlySet<string> = new Set(['Alert', 'Update']);

/** The codes DWD's profile does not have, by the name they have in the file. */
export function unknownCodesOf(codes: WarningCodes): { name: string; value: string }[] {
  const { eventCode, groups, messageType, severity, status, urgency } = codes;
  return [
    ...(status === 'Actual' ? [] : [{ name: 'status', value: status }]),
    ...(MESSAGE_TYPES.has(messageType) ? [] : [{ name: 'msgType', value: messageType }]),
    ...(kindOf(urgency) ? [] : [{ name: 'urgency', value: urgency }]),
    ...(levelOf(severity) ? [] : [{ name: 'severity', value: severity }]),
    ...(eventCode === undefined || eventOf(codes) ? [] : [{ name: 'II', value: eventCode }]),
    ...groups.filter((group) => !isKnownGroup(group)).map((value) => ({ name: 'GROUP', value })),
  ];
}
