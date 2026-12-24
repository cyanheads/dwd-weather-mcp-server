/**
 * @fileoverview The reader of one CAP document: every field, the words unchanged, heights in metres, cells by number,
 * and an error for whatever a document lacks. A gap that passed for an answer would hide a warning.
 * @module tests/services/warnings/cap-parser.test
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseWarning } from '@/services/warnings/cap-parser.js';
import { type CapInput, capDocument } from '../../helpers/cap-file.js';

const bytesOf = (xml: string): Uint8Array => new TextEncoder().encode(xml);
const parse = (warning: CapInput = {}, language = 'en') =>
  parseWarning(bytesOf(capDocument(warning)), language);

function failureOf(run: () => unknown): { message: string; reason: unknown } {
  try {
    run();
  } catch (error) {
    const { data, message } = error as { data?: { reason?: unknown }; message: string };
    return { message, reason: data?.reason };
  }
  throw new Error('No error was thrown.');
}

/** Served on 24 December 2026. In the one for rain the spaces at line ends are gone, which editors remove from a file. */
describe('a document that DWD wrote', () => {
  const read = (file: string) =>
    parseWarning(readFileSync(new URL(`../../fixtures/dwd/${file}`, import.meta.url)), 'de');

  it('gives every field of a warning for land', () => {
    expect(read('CAP_20261224_persistent_rain.DEU.xml')).toEqual({
      areas: new Map([['805962004', { cellId: '805962004', name: 'Stadt Altena' }]]),
      description:
        'Es tritt Dauerregen wechselnder Intensität auf. Dabei werden Niederschlagsmengen zwischen 40 l/m² und 50 l/m² erwartet. In Staulagen werden Mengen um 60 l/m² erreicht.',
      event: 'DAUERREGEN',
      eventCode: '63',
      expires: '2026-12-25T06:00:00+01:00',
      groups: ['RAIN'],
      headline: 'Amtliche WARNUNG vor DAUERREGEN',
      id: '2.49.0.0.276.0.DWD.PVW.1798089120000.f396f03b-d4eb-4474-80cf-7672fb2ad2a2',
      instruction:
        'Gefahr durch: vereinzelte Überflutungen von Straßen/Unterführungen.\nHandlungsempfehlungen:\nVerhalten im Straßenverkehr anpassen; überflutete Abschnitte meiden',
      messageType: 'Alert',
      onset: '2026-12-24T06:12:00+01:00',
      parameters: [
        { name: 'precipitation', value: '40-50 [l/m²]' },
        { name: 'in windward areas', value: '~60 [l/m²]' },
      ],
      responseType: 'Prepare',
      senderName: 'Deutscher Wetterdienst',
      sent: '2026-12-24T06:12:00+01:00',
      severity: 'Moderate',
      status: 'Actual',
      urgency: 'Immediate',
      web: 'https://dwd.de/warnungen',
    });
  });

  it('gives a warning for a coast without an end and without an instruction', () => {
    const warning = read('CAP_20261224_coast_gusts.DEU.xml');
    expect(warning).toEqual({
      areas: new Map([['501000006', { cellId: '501000006', name: 'Flensburg bis Fehmarn' }]]),
      description: 'Böen von 7 Beaufort aus West.',
      event: 'BÖEN',
      eventCode: '11',
      groups: ['WIND'],
      headline: 'Amtliche Warnung des Seewetterdienstes Hamburg vor BÖEN',
      id: '2.49.0.0.276.0.DWD.PVW.1798097100000.a77e1e72-b8cd-45d8-904b-46a649ab82a7',
      messageType: 'Update',
      onset: '2026-12-24T08:25:30+01:00',
      parameters: [],
      responseType: 'Prepare',
      senderName: 'DWD / Seewetterdienst Hamburg',
      sent: '2026-12-24T08:25:00+01:00',
      severity: 'Minor',
      status: 'Actual',
      urgency: 'Immediate',
      web: 'https://dwd.de/warnungen',
    });
    // An absent end is an absent field, not one that holds `undefined`.
    expect(warning).not.toHaveProperty('expires');
    expect(warning).not.toHaveProperty('instruction');
  });
});

describe('the words of a warning', () => {
  it.each([
    ['spaces at both ends', '  Gusts tonight.  '],
    ['line breaks, a space before one, and an empty line', 'First. \nSecond.\n\n  Third.\n'],
    ['a tab and a no-break space', 'Gusts\tup to 70\u00a0km/h'],
    ['umlauts and raised digits', 'Böen über Straßen, 40 l/m²'],
    ['an accent as a mark of its own', 'Rafales de force tempe\u0302te'],
    ['characters that XML writes as entities', 'gusts <95 [km/h] & "rain" > 5\''],
    ['text that looks like an entity', '&amp; stays &lt;so&gt;'],
    ['a character outside the basic plane', 'Hitze \u{1f321}'],
  ])('keep %s', (_what, text) => {
    expect(
      parse({
        description: text,
        event: text,
        headline: text,
        instruction: text,
        parameters: [['gusts', text]],
        senderName: text,
      }),
    ).toMatchObject({
      description: text,
      event: text,
      headline: text,
      instruction: text,
      parameters: [{ name: 'gusts', value: text }],
      senderName: text,
    });
  });

  it('come out whole when they are longer than what the XML reader holds at once', () => {
    const description = Array.from({ length: 40_000 }, (_, index) => `${index}ü `).join('');
    expect(parse({ description }).description).toBe(description);
  });

  it('are read from a CDATA section and across a comment', () => {
    const xml = capDocument({ description: 'PLACEHOLDER' }).replace(
      'PLACEHOLDER',
      'Gusts <![CDATA[< 95 & more ]]><!-- not part of it -->end',
    );
    expect(parseWarning(bytesOf(xml), 'en').description).toBe('Gusts < 95 & more end');
  });

  it('are read from character references', () => {
    const xml = capDocument({ description: 'PLACEHOLDER' }).replace(
      'PLACEHOLDER',
      'B&#246;en &#x2013; 40 l/m&#xB2;',
    );
    expect(parseWarning(bytesOf(xml), 'en').description).toBe('Böen – 40 l/m²');
  });

  it('keep the parameters in their order, repeated names included', () => {
    const parameters = [
      ['wind direction', 'south-west'],
      ['gusts', '70-85 [km/h]'],
      ['wind direction', 'west'],
    ] as const;
    expect(parse({ parameters }).parameters).toEqual([
      { name: 'wind direction', value: 'south-west' },
      { name: 'gusts', value: '70-85 [km/h]' },
      { name: 'wind direction', value: 'west' },
    ]);
  });

  it('keep a parameter without a value', () => {
    expect(parse({ parameters: [['gusts', '']] }).parameters).toEqual([
      { name: 'gusts', value: '' },
    ]);
  });
});

describe('codes and id', () => {
  it('gives every group, and the id from among the other marks', () => {
    expect(parse({ groups: ['SNOWDRIFT', 'WIND'], id: 'a:b' })).toMatchObject({
      eventCode: '52',
      groups: ['SNOWDRIFT', 'WIND'],
      id: 'a:b',
    });
  });

  it('reads a warning without event code and group', () => {
    const warning = parse({ eventCode: null, groups: [] });
    expect(warning.groups).toEqual([]);
    expect(warning).not.toHaveProperty('eventCode');
  });

  it.each([
    ['messageType', 'Cancel'],
    ['responseType', 'AllClear'],
    ['severity', 'Unknown'],
    ['status', 'Exercise'],
    ['urgency', 'Expected'],
  ] as const)('passes %s on as it stands', (field, value) => {
    expect(parse({ [field]: value })[field]).toBe(value);
  });

  it.each([
    ['en', 'en'],
    ['de', 'de-DE'],
    ['en', 'en-GB'],
    ['es', 'es'],
    ['fr', 'fr'],
  ])('takes a document for %s that calls its language %s', (wanted, language) => {
    expect(parse({ language }, wanted).event).toBe('gale-force gusts');
  });
});

describe('areas', () => {
  it('are one for each cell number, and outlines without one are left out', () => {
    const { areas } = parse({
      areas: [
        { cells: [] },
        { cells: ['708311001'], name: 'Freiburg-West' },
        { altitude: '3280.8399', cells: ['708311002', '805962004'], name: 'Two cells' },
        { cells: [] },
      ],
    });
    expect([...areas]).toEqual([
      ['708311001', { cellId: '708311001', name: 'Freiburg-West' }],
      ['708311002', { altitudeMinM: 1000, cellId: '708311002', name: 'Two cells' }],
      ['805962004', { altitudeMinM: 1000, cellId: '805962004', name: 'Two cells' }],
    ]);
  });

  // 1 foot is 0.3048 m. The first four rows are heights DWD has written.
  it.each([
    ['0.0', '9842.5197', {}],
    ['1968.50394', '9842.5197', { altitudeMinM: 600 }],
    ['2624.67192', '9842.5197', { altitudeMinM: 800 }],
    ['3280.8399', '9842.5197', { altitudeMinM: 1000 }],
    ['0', '9842', {}],
    ['0.0', '2624.67192', { altitudeMaxM: 800 }],
    ['1312.33596', '3280.8399', { altitudeMaxM: 1000, altitudeMinM: 400 }],
    // 1 m, 2,999 m and 3,001 m: next to the values that stand for no limit.
    ['3.2808', '9839.2388', { altitudeMaxM: 2999, altitudeMinM: 1 }],
    ['0.0', '9845.8005', { altitudeMaxM: 3001 }],
    [null, null, {}],
  ])('from %s to %s feet are %o in metres', (altitude, ceiling, heights) => {
    const { areas } = parse({ areas: [{ altitude, ceiling, cells: ['708311001'] }] });
    expect(areas.get('708311001')).toEqual({
      cellId: '708311001',
      name: 'Freiburg-West',
      ...heights,
    });
  });
});

describe('a document that is not a whole warning', () => {
  it.each([
    'description',
    'event',
    'headline',
    'language',
    'msgType',
    'onset',
    'senderName',
    'sent',
    'severity',
    'status',
    'urgency',
  ])('fails without %s, and the message names it', (name) => {
    expect(failureOf(() => parse({ without: [name] }))).toEqual({
      message: expect.stringContaining(`a warning has no ${name}.`),
      reason: 'upstream_changed',
    });
  });

  it.each([
    ['has no id', { without: ['code'] }, 'a warning has no id.'],
    ['names no cell', { areas: [{ cells: [] }] }, 'a warning names no warning cell.'],
    ['has no area', { areas: [] }, 'a warning names no warning cell.'],
    ['is in German', { language: 'de-DE' }, 'a warning is not in the language en.'],
    [
      'has a height with a unit',
      { areas: [{ altitude: '1000 m', cells: ['708311001'] }] },
      'the altitude of a warning is not a height.',
    ],
    [
      'has a height below 0',
      { areas: [{ ceiling: '-1.0', cells: ['708311001'] }] },
      'the ceiling of a warning is not a height.',
    ],
    [
      'begins at a time without an offset',
      { onset: '2026-12-24T08:00:00' },
      'a time of a warning cannot be read: "2026-12-24T08:00:00".',
    ],
    [
      'ends at a time that does not exist',
      { expires: '2026-12-24T25:00:00+01:00' },
      'a time of a warning cannot be read: "2026-12-24T25:00:00+01:00".',
    ],
    [
      'was sent at something that is no time',
      { sent: 'today' },
      'a time of a warning cannot be read: "today".',
    ],
  ] satisfies [string, CapInput, string][])('fails when it %s', (_what, warning, message) => {
    expect(failureOf(() => parse(warning))).toEqual({
      message: expect.stringContaining(message),
      reason: 'upstream_changed',
    });
  });

  it('fails when it holds texts in two languages, or none', () => {
    const info = /<info>.*<\/info>/s;
    const xml = capDocument();
    const twice = xml.replace(info, (text) => `${text}${text}`);
    expect(failureOf(() => parseWarning(bytesOf(twice), 'en')).message).toContain(
      'a warning has 2 texts instead of one.',
    );
    const none = xml.replace(info, '');
    expect(failureOf(() => parseWarning(bytesOf(none), 'en')).message).toContain(
      'a warning has 0 texts instead of one.',
    );
  });

  it('fails for XML that is not a warning', () => {
    const xml = '<?xml version="1.0"?><kml><Document/></kml>';
    expect(failureOf(() => parseWarning(bytesOf(xml), 'en'))).toEqual({
      message: expect.stringContaining('a file is not a warning.'),
      reason: 'upstream_changed',
    });
  });

  const xml = capDocument();
  it.each([
    ['nothing', ''],
    ['white space', ' \n'],
    ['text', 'No warnings.'],
    ['a document cut off inside a text', xml.slice(0, xml.indexOf('risk of'))],
    ['a document cut off inside a tag', xml.slice(0, xml.indexOf('</areaDesc>') + 5)],
    ['a document without its last tag', xml.slice(0, xml.lastIndexOf('</alert>'))],
    ['tags in the wrong order', xml.replace('</event>', '</headline>')],
    ['an entity that nobody has defined', xml.replace('risk of', 'risk &gusts; of')],
    ['a bare ampersand', xml.replace('risk of', 'risk & of')],
  ])('throws for %s', (_what, text) => {
    expect(() => parseWarning(bytesOf(text), 'en')).toThrow();
  });

  // Each such byte comes out as U+FFFD: `B\ufffden f\ufffdr` for `Böen für`.
  it('throws for bytes that are not UTF-8, which would reach the reader as other words', () => {
    // `ü` in Latin-1 is the single byte 0xFC.
    const bytes = Uint8Array.from(Buffer.from(capDocument({ description: 'Böen für' }), 'latin1'));
    expect(() => parseWarning(bytes, 'en')).toThrow();
  });
});
