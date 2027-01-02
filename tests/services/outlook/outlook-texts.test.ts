/**
 * @fileoverview The forecasters' texts as the service reads them: every line as DWD wrote it, a national overview split
 * at its dashes, the time a bulletin was issued, and the sections of a state's outlook (docs/design.md, tool 4).
 * @module tests/services/outlook/outlook-texts.test
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BulletinScope, OutlookLanguage } from '@/services/outlook/outlook-texts.js';
import { GERMAN_STATES } from '@/services/places/regions.js';
import { htmlPage } from '../../helpers/dwd-answers.js';
import { useFakeDwd } from '../../helpers/fake-dwd.js';
import {
  BERLIN_SECTIONS,
  BULLETIN_FILES,
  type FileFacts,
  MEDIUM_RANGE_DETAILS,
  MEDIUM_RANGE_HEADLINE,
  overview,
  reportAnswer,
  SEA_WARNING_LINES,
  type SectionInput,
  SHORT_RANGE_DETAILS,
  SHORT_RANGE_HEADLINE,
  type StateReportInput,
  seaForecastLines,
  stateFile,
  stateReport,
  textAnswer,
  transmission,
} from '../../helpers/outlook-files.js';
import { startCall } from '../../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../../helpers/tracked-call.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

let texts: typeof import('@/services/outlook/outlook-texts.js');
beforeEach(async () => {
  vi.resetModules();
  texts = await import('@/services/outlook/outlook-texts.js');
});

const LIMITS = { requestMs: 20_000, totalMs: 30_000 };
const readBulletin = (scope: BulletinScope, language: OutlookLanguage = 'en') =>
  texts.readBulletin(scope, language, startCall(LIMITS).deadline);

/** The warnings at sea with this text in place of DWD's. */
const readText = (text: string, facts?: FileFacts) => {
  dwd.answer(BULLETIN_FILES.seaWarnings, textAnswer(text, facts));
  return readBulletin('sea_warnings');
};

const stateOf = (code: string) => {
  const state = GERMAN_STATES.find((each) => each.code === code);
  if (!state) throw new Error(`No state has the code ${code}.`);
  return state;
};
const readStates = (code: string) =>
  texts.readStateOutlooks(stateOf(code), startCall(LIMITS).deadline);

/** Berlin's outlook with these fields in place of DWD's. */
async function readBerlin(report?: StateReportInput) {
  dwd.answer(stateFile('Berlin'), reportAnswer(stateReport(report)));
  const { outlooks } = await readStates('BE');
  const [outlook] = outlooks;
  if (!outlook) throw new Error('No outlook came back.');
  return outlook;
}

describe('a bulletin', () => {
  it.each([
    ['sea', 'en', BULLETIN_FILES.seaEnglish, 'FQEN70', 'FQDL70 DWHA 240500', 'en'],
    ['sea', 'de', BULLETIN_FILES.seaGerman, 'FQEN50', 'FQDL50 DWHA 240500', 'de'],
    ['coast', 'en', BULLETIN_FILES.coastEnglish, 'FQEN71', 'FQDL71 DWHA 240500', 'en'],
    ['coast', 'de', BULLETIN_FILES.coastGerman, 'FQEN51', 'FQDL51 DWHA 240500', 'de'],
  ] as const)(
    'for the %s in %s is read whole from its own file',
    async (scope, language, address, name, header, written) => {
      const lines = seaForecastLines(header);
      dwd.answer(address, textAnswer(transmission(lines)));
      const { issuedAt, sections, ...outlook } = await readBulletin(scope, language);
      expect(outlook).toEqual({ language: written, region: expect.any(String), stale: false });
      expect(issuedAt).toEqual(new Date('2026-12-24T05:00:00Z'));
      expect(sections).toEqual([
        { id: 'bulletin', sourceId: name, text: lines.join('\n'), title: expect.any(String) },
      ]);
    },
  );

  it.each(['en', 'de'] as const)(
    'of warnings at sea is the one file with both languages when asked for in %s',
    async (language) => {
      dwd.answer(BULLETIN_FILES.seaWarnings, textAnswer(transmission(SEA_WARNING_LINES)));
      const outlook = await readBulletin('sea_warnings', language);
      expect(outlook.language).toBe('en, de');
      expect(outlook.sections).toEqual([
        expect.objectContaining({
          id: 'bulletin',
          sourceId: 'WODL45',
          text: SEA_WARNING_LINES.join('\n'),
        }),
      ]);
    },
  );

  it('keeps blank lines, columns of spaces, tabs, umlauts and what looks like Markdown', async () => {
    const lines = [
      'WODL45 DWHA 240600',
      '',
      '',
      '# GERMAN BIGHT',
      '   W  7   |  Böen 9 ',
      '\tGrüße, Straße, 5 °C, ½ m, Ä Ö Ü ß',
      '```',
      '* no warning. *  <b>&amp;</b>',
      '___________________________',
      '',
      '----------------------------',
      'Seewetterdienst Hamburg',
    ];
    const { sections } = await readText(transmission(lines));
    // Dashes split the national overviews only.
    expect(sections.map(({ text }) => text)).toEqual([lines.join('\n')]);
  });

  // `trim()` takes them along with the blank lines around the text.
  it('keeps the spaces at the very start and end', async () => {
    // The last line is that of the short-range overview of 23 December, 08 UTC.
    const lines = ['   S E E W E T T E R   ', '', 'Dipl. Met. Martin Jonas '];
    const { sections } = await readText(lines.join('\r\n'));
    expect(sections[0]?.text).toBe(lines.join('\n'));
  });

  it.each([
    ['an empty file', ''],
    ['nothing but transmission marks and blank lines', '\u0001\r\r\n \r\r\n\r\r\n\u0003'],
    ['a header and nothing below it', '\u0001\r\r\nWODL45 DWHA 240600\r\r\n \r\r\n\u0003'],
    ['a transmission without its end', '\u0001\r\r\nWODL45 DWHA 240600\r\r\n\r\r\nGerman'],
  ])('is refused as changed for %s', async (_what, body) => {
    await expect(readText(body)).rejects.toMatchObject({
      data: { reason: 'upstream_changed', retryable: false },
    });
  });
});

describe('a national overview', () => {
  const readOverview = (lines: readonly string[]) => {
    dwd.answer(BULLETIN_FILES.shortRange, textAnswer(overview(lines)));
    return readBulletin('germany_short_range');
  };
  const partsOf = ({ sections }: Awaited<ReturnType<typeof readBulletin>>) =>
    sections.map(({ id, text }) => [id, text]);

  it('is split above the heading of its dashes, for the next three days', async () => {
    const outlook = await readOverview([...SHORT_RANGE_HEADLINE, '', ...SHORT_RANGE_DETAILS]);
    expect(partsOf(outlook)).toEqual([
      ['headline', SHORT_RANGE_HEADLINE.join('\n')],
      ['details', SHORT_RANGE_DETAILS.join('\n')],
    ]);
    expect(outlook).toMatchObject({ language: 'de', region: 'Deutschland' });
    expect(outlook.issuedAt).toEqual(new Date('2026-12-23T18:10:00Z'));
    expect(outlook.sections.map(({ sourceId }) => sourceId)).toEqual(['SXDL31', 'SXDL31']);
  });

  it('is split there too for the days after, and not at the underscores further down', async () => {
    const lines = ['', ...MEDIUM_RANGE_HEADLINE, '', ...MEDIUM_RANGE_DETAILS, '', '', ''];
    dwd.answer(
      BULLETIN_FILES.mediumRange,
      textAnswer(overview(lines), { lastModified: 'Wed, 23 Dec 2026 10:33:20 GMT' }),
    );
    const outlook = await readBulletin('germany_medium_range');
    expect(partsOf(outlook)).toEqual([
      ['headline', MEDIUM_RANGE_HEADLINE.join('\n')],
      ['details', MEDIUM_RANGE_DETAILS.join('\n')],
    ]);
    // It has no header line, so this is when DWD wrote the file.
    expect(outlook.issuedAt).toEqual(new Date('2026-12-23T10:33:20Z'));
    expect(outlook).toMatchObject({ language: 'de', region: 'Deutschland' });
  });

  // `trimEnd()` takes it along with the blank line above the heading.
  it('keeps the space after the last word of its headline', async () => {
    const headline = ['Schlagzeile:', 'Zunächst mild, Mitte kommender Woche kühler. '];
    const outlook = await readOverview([...headline, '', ...SHORT_RANGE_DETAILS]);
    expect(outlook.sections[0]?.text).toBe(headline.join('\n'));
  });

  it('is one headline without dashes, underscores or not', async () => {
    const lines = [...SHORT_RANGE_HEADLINE, '', '___________________________', '', 'Fazit:', 'x'];
    expect(partsOf(await readOverview(lines))).toEqual([['headline', lines.join('\n')]]);
  });

  it.each([
    ['first', 0],
    ['second', 1],
  ])(
    'is one headline with the dashes in its %s line, where nothing is above their heading',
    async (_which, at) => {
      const lines: string[] = [...SHORT_RANGE_HEADLINE];
      lines.splice(at, 0, '------------------------------');
      expect(partsOf(await readOverview(lines))).toEqual([['headline', lines.join('\n')]]);
    },
  );

  it('is split at the first dashes when there are more', async () => {
    const details = [...SHORT_RANGE_DETAILS, '', 'Modelle', '--------------------', 'ICON'];
    expect(partsOf(await readOverview([...SHORT_RANGE_HEADLINE, '', ...details]))).toEqual([
      ['headline', SHORT_RANGE_HEADLINE.join('\n')],
      ['details', details.join('\n')],
    ]);
  });
});

describe('the time a bulletin was issued', () => {
  const issuedWith = async (header: string, lastModified: string | null) =>
    (
      await readText(transmission([header, '', 'GERMAN BIGHT:', 'no warning. ']), { lastModified })
    ).issuedAt.toISOString();

  /** Day, hour and minute of the header, when DWD wrote the file, and the time that follows by hand. */
  it.each([
    ['on the same day', '240300', 'Thu, 24 Dec 2026 03:05:00 GMT', '2026-12-24T03:00:00.000Z'],
    [
      'a little after the file was written',
      '240600',
      'Thu, 24 Dec 2026 05:45:41 GMT',
      '2026-12-24T06:00:00.000Z',
    ],
    [
      'on the last day of a month, written on the first of the next',
      '302350',
      'Thu, 01 Oct 2026 00:05:00 GMT',
      '2026-09-30T23:50:00.000Z',
    ],
    [
      'on 31 December, written on 1 January',
      '312350',
      'Fri, 01 Jan 2027 00:05:00 GMT',
      '2026-12-31T23:50:00.000Z',
    ],
    [
      'on 1 January, written on 31 December',
      '010010',
      'Thu, 31 Dec 2026 23:50:00 GMT',
      '2027-01-01T00:10:00.000Z',
    ],
    [
      'on 28 February, written on 1 March',
      '282350',
      'Mon, 01 Mar 2027 00:05:00 GMT',
      '2027-02-28T23:50:00.000Z',
    ],
    [
      'on 29 February, written on that day',
      '290600',
      'Tue, 29 Feb 2028 05:45:00 GMT',
      '2028-02-29T06:00:00.000Z',
    ],
    [
      'on 29 February, written on 1 March',
      '292350',
      'Wed, 01 Mar 2028 00:05:00 GMT',
      '2028-02-29T23:50:00.000Z',
    ],
    [
      'on a day that the month of the file lacks',
      '310600',
      'Thu, 15 Apr 2027 06:00:00 GMT',
      '2027-03-31T06:00:00.000Z',
    ],
    [
      'on the day the clocks change in Germany, which UTC does not know',
      '280130',
      'Sun, 28 Mar 2027 01:35:00 GMT',
      '2027-03-28T01:30:00.000Z',
    ],
  ])('is that of the header %s', async (_when, stamp, lastModified, issued) => {
    expect(await issuedWith(`WODL45 DWHA ${stamp}`, lastModified)).toBe(issued);
  });

  it('is the one nearest to now when DWD does not say when it wrote the file', async () => {
    expect(await issuedWith('WODL45 DWHA 240600', null)).toBe('2026-12-24T06:00:00.000Z');
    expect(dwd.sent).toHaveLength(1);
  });

  it.each([
    ['without a header', 'STRONG WIND, GALE AND STORM WARNINGS FOR SEA AREAS:'],
    ['with a day that no month has', 'WODL45 DWHA 990600'],
    ['with day 0', 'WODL45 DWHA 000600'],
    ['with an hour that no day has', 'WODL45 DWHA 242400'],
    ['with a minute that no hour has', 'WODL45 DWHA 240660'],
  ])('is when the file was written %s, and unknown without that', async (_what, header) => {
    expect(await issuedWith(header, 'Thu, 24 Dec 2026 05:45:41 GMT')).toBe(
      '2026-12-24T05:45:41.000Z',
    );
    // Past the hour for which the copy is kept.
    await pass(60 * 60_000);
    await expect(issuedWith(header, null)).rejects.toMatchObject({
      data: { reason: 'upstream_changed' },
    });
  });

  it('is not read from a line further down', async () => {
    const lines = ['STRONG WIND WARNINGS', 'WODL45 DWHA 010000', 'no warning. '];
    const { issuedAt } = await readText(transmission(lines));
    expect(issuedAt).toEqual(new Date('2026-12-24T05:45:41Z'));
  });
});

describe("a state's outlook", () => {
  it('has each section as DWD wrote it, with its times', async () => {
    expect(await readBerlin()).toEqual({
      issuedAt: new Date('2026-12-24T07:13:34Z'),
      language: 'de',
      office: 'DWD Potsdam',
      region: 'Berlin',
      sections: [
        ['headline', '2026-12-24T07:13:34Z', '2026-12-25T07:13:34Z'],
        ['pattern', '2026-12-24T07:13:34Z', '2026-12-25T07:13:34Z'],
        ['hazards', '2026-12-24T07:13:34Z', '2026-12-26T07:13:34Z'],
        ['hazards', '2026-12-26T07:13:34Z', '2026-12-28T07:13:34Z'],
        ['forecast', '2026-12-24T07:13:34Z', '2026-12-25T05:59:59Z'],
        ['forecast', '2026-12-25T06:00:00Z', '2026-12-26T05:59:59Z'],
      ].map(([id, from = '', to = ''], at) => ({
        from: new Date(from),
        id,
        sourceId: BERLIN_SECTIONS[at]?.id,
        text: BERLIN_SECTIONS[at]?.text,
        title: BERLIN_SECTIONS[at]?.title,
        to: new Date(to),
      })),
      stale: false,
      validFrom: new Date('2026-12-24T07:00:00Z'),
      validTo: new Date('2026-12-25T07:00:00Z'),
    });
  });

  /** The ids are those in DWD's `DWDBerichte.V1.1.schema.json` of 22 September 2026. */
  it('counts every id of the schema to its kind, and any other to details', async () => {
    const kinds = {
      HEADER: 'headline',
      SYNOPTIC: 'pattern',
      WARND0: 'hazards',
      WARND1: 'hazards',
      WARND2: 'hazards',
      WARND3: 'hazards',
      WARND4: 'hazards',
      WARND5: 'hazards',
      FORECASTD0: 'forecast',
      FORECASTD1: 'forecast',
      FORECASTD2: 'forecast',
      FORECASTD3: 'forecast',
      FORECASTD4: 'forecast',
      FORECASTD5: 'forecast',
      FORECASTD6: 'forecast',
      FORECASTD7: 'forecast',
      FORECASTD8: 'forecast',
      FORECASTD9: 'forecast',
      FORECASTD10: 'forecast',
      OUTLOOK: 'forecast',
      ROADD0: 'road',
      ROADD1: 'road',
      ROADD2: 'road',
      COASTD0: 'details',
      header: 'details',
      '': 'details',
    };
    const { sections } = await readBerlin({ sections: Object.keys(kinds).map((id) => ({ id })) });
    expect(sections.map(({ id, sourceId }) => [sourceId, id])).toEqual(Object.entries(kinds));
  });

  it('keeps the order of the file, which is not that of the kinds', async () => {
    const ids = ['ROADD0', 'FORECASTD1', 'HEADER', 'WARND1', 'FORECASTD0', 'SYNOPTIC'];
    const { sections } = await readBerlin({ sections: ids.map((id) => ({ id })) });
    expect(sections.map(({ sourceId }) => sourceId)).toEqual(ids);
  });

  it('has a section that DWD splits by area and element as one text for each, told apart by its title', async () => {
    const split: SectionInput = {
      areas: [
        {
          name: 'Küste',
          texts: [
            ['Wind', 'Sturmböen.\nSpäter abflauend. '],
            ['Wetter', 'Regen.'],
          ],
        },
        { name: 'Binnenland', texts: [['Wetter', '']] },
        { name: 'Harz', texts: [['Wetter', 'Schnee.']] },
      ],
      id: 'FORECASTD0',
      title: 'Vorhersage heute',
    };
    const { sections } = await readBerlin({ sections: [split, { id: 'ROADD0' }] });
    expect(sections.map(({ id, text, title }) => [id, title, text])).toEqual([
      ['forecast', 'Vorhersage heute (Küste, Wind)', 'Sturmböen.\nSpäter abflauend. '],
      ['forecast', 'Vorhersage heute (Küste, Wetter)', 'Regen.'],
      ['forecast', 'Vorhersage heute (Harz, Wetter)', 'Schnee.'],
      ['road', 'Titel ROADD0', 'Text.'],
    ]);
  });

  it('says which area a text is for when the other areas are blank', async () => {
    const areas = [
      { name: 'Küste', texts: [['Wetter', 'Sturmböen.']] },
      { name: 'Binnenland', texts: [['Wetter', ' ']] },
    ] satisfies SectionInput['areas'];
    const { sections } = await readBerlin({
      sections: [{ areas, id: 'WARND1', title: 'Warnlage' }],
    });
    expect(sections.map(({ text, title }) => [title, text])).toEqual([
      ['Warnlage (Küste, Wetter)', 'Sturmböen.'],
    ]);
  });

  it('leaves a section without words out', async () => {
    const { sections } = await readBerlin({
      sections: [
        { id: 'HEADER', text: ' ' },
        { id: 'WARND1', text: '\n\r\n\u00a0' },
        { areas: [{ name: 'Berlin', texts: [] }], id: 'ROADD0' },
        { id: 'FORECASTD0' },
      ],
    });
    expect(sections.map(({ sourceId }) => sourceId)).toEqual(['FORECASTD0']);
  });

  // DWD's schema sets no least number of areas.
  it('leaves a section without areas out, and keeps the others', async () => {
    const { sections } = await readBerlin({
      sections: [{ id: 'HEADER' }, { areas: [], id: 'ROADD0' }, { id: 'WARND1' }],
    });
    expect(sections.map(({ sourceId }) => sourceId)).toEqual(['HEADER', 'WARND1']);
  });

  it('is for the state, not for the first of the areas that DWD splits it into', async () => {
    dwd.answer(
      stateFile('Hessen'),
      reportAnswer(
        stateReport({
          name: 'Hessen',
          sections: [
            {
              areas: ['Nordhessen', 'Südhessen'].map((name) => ({
                name,
                parent: 'Hessen',
                texts: [['Schlagzeile', `Text für ${name}.`]],
              })),
              id: 'HEADER',
            },
            { id: 'WARND1' },
          ],
        }),
      ),
    );
    const { outlooks } = await readStates('HE');
    expect(outlooks.map(({ region }) => region)).toEqual(['Hessen']);
  });

  it('needs neither an office nor titles', async () => {
    const outlook = await readBerlin({ office: null, sections: [{ id: 'WARND1', title: null }] });
    expect(outlook).not.toHaveProperty('office');
    expect(outlook.sections[0]).toMatchObject({ sourceId: 'WARND1', title: 'WARND1' });
  });

  /** Names of the files in DWD's folder on 24 December 2026. */
  it.each([
    ['BW', 'Baden-Wuerttemberg', 'Baden-Württemberg'],
    ['BE', 'Berlin', 'Berlin'],
    ['BB', 'Brandenburg', 'Brandenburg'],
    ['HB', 'Bremen', 'Bremen'],
    ['HH', 'Hamburg', 'Hamburg'],
    ['HE', 'Hessen', 'Hessen'],
    ['MV', 'Mecklenburg-Vorpommern', 'Mecklenburg-Vorpommern'],
    ['NI', 'Niedersachsen', 'Niedersachsen'],
    ['NW', 'Nordrhein-Westfalen', 'Nordrhein-Westfalen'],
    ['RP', 'Rheinland-Pfalz', 'Rheinland-Pfalz'],
    ['SL', 'Saarland', 'Saarland'],
    ['SN', 'Sachsen', 'Sachsen'],
    ['ST', 'Sachsen-Anhalt', 'Sachsen-Anhalt'],
    ['SH', 'Schleswig-Holstein', 'Schleswig-Holstein'],
    ['TH', 'Thueringen', 'Thüringen'],
  ])('for %s is read from the file %s', async (code, file, region) => {
    dwd.answer(stateFile(file), reportAnswer(stateReport({ name: region })));
    const { outlooks, unread } = await readStates(code);
    expect(outlooks.map((outlook) => outlook.region)).toEqual([region]);
    expect(unread).toEqual([]);
  });

  it.each([
    ['no JSON', 'Wartungsarbeiten'],
    ['JSON cut off', JSON.stringify(stateReport()).slice(0, -20)],
    ['no sections', stateReport({ sections: [] })],
    [
      'a section without its id',
      { ...stateReport(), sections: [{ ...stateReport().sections[0], id: undefined }] },
    ],
    ['no time of issue', { ...stateReport(), issued: undefined }],
    ['a time of issue without its offset', stateReport({ issued: '2026-12-24T07:13:34' })],
    ['a date that does not exist', stateReport({ issued: '2026-02-30T07:13:34Z' })],
    ['a non-leap 29 February', stateReport({ issued: '2027-02-29T07:13:34Z' })],
    ['no end of validity', { ...stateReport(), validTo: undefined }],
  ])('is refused as changed with %s', async (_what, report) => {
    dwd.answer(stateFile('Berlin'), reportAnswer(report));
    await expect(readStates('BE')).rejects.toMatchObject({
      data: { reason: 'upstream_changed', retryable: false },
    });
  });

  it('resolves New Year ISO week-year timestamps nearest to Last-Modified across all fields', async () => {
    const readWith = async (report: StateReportInput, facts: FileFacts) => {
      vi.resetModules();
      texts = await import('@/services/outlook/outlook-texts.js');
      dwd.answer(stateFile('Berlin'), reportAnswer(stateReport(report), facts));
      const { outlooks } = await readStates('BE');
      const [outlook] = outlooks;
      if (!outlook) throw new Error('No outlook came back.');
      return outlook;
    };

    // Live 2 January 2027 pattern: 1-3 Jan written with 2026, 4-6 Jan written with 2027.
    const jan2 = await readWith(
      {
        issued: '2026-01-02T02:58:46Z',
        sections: [
          { from: '2026-01-02T02:58:46Z', id: 'WARND1', to: '2027-01-04T02:58:46Z' },
          { from: '2026-01-03T06:00:00Z', id: 'FORECASTD1', to: '2027-01-04T05:59:59Z' },
          { from: '2027-01-04T06:00:00Z', id: 'FORECASTD2', to: '2027-01-05T05:59:59Z' },
        ],
        validFrom: '2026-01-02T02:00:00Z',
        validTo: '2026-01-03T02:00:00Z',
      },
      { lastModified: 'Sat, 02 Jan 2027 03:00:48 GMT' },
    );
    expect(jan2.issuedAt.toISOString()).toBe('2027-01-02T02:58:46.000Z');
    expect(jan2.validFrom?.toISOString()).toBe('2027-01-02T02:00:00.000Z');
    expect(jan2.validTo?.toISOString()).toBe('2027-01-03T02:00:00.000Z');
    expect(jan2.sections.map(({ from, to }) => [from?.toISOString(), to?.toISOString()])).toEqual([
      ['2027-01-02T02:58:46.000Z', '2027-01-04T02:58:46.000Z'],
      ['2027-01-03T06:00:00.000Z', '2027-01-04T05:59:59.000Z'],
      ['2027-01-04T06:00:00.000Z', '2027-01-05T05:59:59.000Z'],
    ]);

    // 31 December 2026: validTo 2026-01-01 resolves to 2027-01-01.
    const dec31 = await readWith(
      {
        issued: '2026-12-31T02:32:54Z',
        sections: [{ from: '2026-12-31T02:32:54Z', id: 'HEADER', to: '2026-01-01T02:32:54Z' }],
        validFrom: '2026-12-31T02:00:00Z',
        validTo: '2026-01-01T02:00:00Z',
      },
      { lastModified: 'Thu, 31 Dec 2026 02:33:00 GMT' },
    );
    expect(dec31.issuedAt.toISOString()).toBe('2026-12-31T02:32:54.000Z');
    expect(dec31.validTo?.toISOString()).toBe('2027-01-01T02:00:00.000Z');
    expect(dec31.sections[0]?.to?.toISOString()).toBe('2027-01-01T02:32:54.000Z');

    // Late-December ISO week 1 (31 Dec 2029 written as 2030-12-31).
    const dec2029 = await readWith(
      {
        issued: '2030-12-31T06:00:00Z',
        sections: [{ from: '2030-12-31T06:00:00Z', id: 'HEADER', to: '2030-01-01T06:00:00Z' }],
        validFrom: '2030-12-31T06:00:00Z',
        validTo: '2030-01-01T06:00:00Z',
      },
      { lastModified: 'Mon, 31 Dec 2029 06:05:00 GMT' },
    );
    expect(dec2029.issuedAt.toISOString()).toBe('2029-12-31T06:00:00.000Z');
    expect(dec2029.validTo?.toISOString()).toBe('2030-01-01T06:00:00.000Z');

    // Non-Z offset (+01:00) crossing UTC midnight on Dec 31 / Jan 1.
    const cetMidnight = await readWith(
      {
        issued: '2026-01-01T00:30:00+01:00',
        sections: [
          { from: '2026-01-01T00:30:00+01:00', id: 'HEADER', to: '2026-01-02T00:30:00+01:00' },
        ],
        validFrom: '2026-01-01T00:30:00+01:00',
        validTo: '2026-01-02T00:30:00+01:00',
      },
      { lastModified: 'Thu, 31 Dec 2026 23:35:00 GMT' },
    );
    expect(cetMidnight.issuedAt.toISOString()).toBe('2026-12-31T23:30:00.000Z');
    expect(cetMidnight.validTo?.toISOString()).toBe('2027-01-01T23:30:00.000Z');

    // Leap day 2028-02-29 stays unchanged and never rolls over into 2029-03-01.
    const leap = await readWith(
      {
        issued: '2028-02-29T06:00:00Z',
        sections: [{ from: '2028-02-29T06:00:00Z', id: 'HEADER', to: '2028-03-01T06:00:00Z' }],
        validFrom: '2028-02-29T06:00:00Z',
        validTo: '2028-03-01T06:00:00Z',
      },
      { lastModified: 'Tue, 29 Feb 2028 06:05:00 GMT' },
    );
    expect(leap.issuedAt.toISOString()).toBe('2028-02-29T06:00:00.000Z');
    const leapLater = await readWith(
      {
        issued: '2028-02-29T06:00:00Z',
        sections: [{ from: '2028-02-29T06:00:00Z', id: 'HEADER', to: '2028-03-01T06:00:00Z' }],
        validFrom: '2028-02-29T06:00:00Z',
        validTo: '2028-03-01T06:00:00Z',
      },
      { lastModified: 'Thu, 01 Mar 2029 06:05:00 GMT' },
    );
    expect(leapLater.issuedAt.toISOString()).toBe('2028-02-29T06:00:00.000Z');

    // Missing Last-Modified falls back to now.
    vi.setSystemTime(new Date('2027-01-02T04:00:00Z'));
    const noHeader = await readWith(
      {
        issued: '2026-01-02T02:58:46Z',
        sections: [{ from: '2026-01-02T02:58:46Z', id: 'HEADER', to: '2026-01-03T02:58:46Z' }],
        validFrom: '2026-01-02T02:00:00Z',
        validTo: '2026-01-03T02:00:00Z',
      },
      { lastModified: null },
    );
    expect(noHeader.issuedAt.toISOString()).toBe('2027-01-02T02:58:46.000Z');
    expect(noHeader.validTo?.toISOString()).toBe('2027-01-03T02:00:00.000Z');

    // Stale file with Last-Modified stays at its true old date, not pulled forward to now.
    const staleOld = await readWith(
      {
        issued: '2026-05-01T07:00:00Z',
        sections: [{ from: '2026-05-01T07:00:00Z', id: 'HEADER', to: '2026-05-02T07:00:00Z' }],
        validFrom: '2026-05-01T07:00:00Z',
        validTo: '2026-05-02T07:00:00Z',
      },
      { lastModified: 'Fri, 01 May 2026 07:05:00 GMT' },
    );
    expect(staleOld.issuedAt.toISOString()).toBe('2026-05-01T07:00:00.000Z');
  });
});

describe('the two outlooks for Bavaria', () => {
  const NORTH = stateReport({ name: 'Nordbayern', office: 'DWD München' });
  const SOUTH = stateReport({ name: 'Südbayern', office: 'DWD München' });

  it('come north first, whichever arrives first', async () => {
    let sendNorth = (_answer: Response): void => {};
    dwd.answer(
      stateFile('Nordbayern'),
      () =>
        new Promise((resolve) => {
          sendNorth = resolve;
        }),
    );
    dwd.answer(stateFile('Suedbayern'), reportAnswer(SOUTH));
    const call = track(readStates('BY'));
    await pass(1000);
    expect(call.status).toBe('pending');
    sendNorth(reportAnswer(NORTH));
    await pass(0);
    expect(call.value?.outlooks.map(({ region }) => region)).toEqual(['Nordbayern', 'Südbayern']);
    expect(call.value?.unread).toEqual([]);
  });

  it.each([
    ['Nordbayern', 'Suedbayern', SOUTH, 'Südbayern', 'Nordbayern'],
    ['Suedbayern', 'Nordbayern', NORTH, 'Nordbayern', 'Südbayern'],
  ])('are the other one when %s cannot be read', async (broken, whole, report, region, missing) => {
    dwd.answer(stateFile(broken), htmlPage(504));
    dwd.answer(stateFile(whole), reportAnswer(report));
    const { outlooks, unread } = await readStates('BY');
    expect(outlooks.map((outlook) => outlook.region)).toEqual([region]);
    expect(unread).toEqual([missing]);
  });

  it('are an error when neither can be read', async () => {
    dwd.answer(stateFile('Nordbayern'), htmlPage(504));
    dwd.answer(stateFile('Suedbayern'), htmlPage(504));
    await expect(readStates('BY')).rejects.toMatchObject({
      data: { reason: 'upstream_unavailable' },
    });
  });
});
