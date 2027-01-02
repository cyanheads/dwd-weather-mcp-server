/**
 * @fileoverview `dwd_get_outlook` through its whole contract, with DWD's servers as the only fake. The text of every
 * result is read back with an independent Markdown parser and has to hold each field of the structured content, the
 * forecasters' words to the last space. Notices, errors and limits are those of docs/design.md, tool 4.
 * @module tests/tools/get-outlook.tool.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { csvAnswer, htmlPage, redirectTo } from '../helpers/dwd-answers.js';
import { delayed, never, useFakeDwd } from '../helpers/fake-dwd.js';
import { askedPoints, BACKUP_MAPS, cellsAnswer, MAPS } from '../helpers/fake-map.js';
import { keepPlaceIndex } from '../helpers/keep-place-index.js';
import {
  BERLIN_SECTIONS,
  BULLETIN_FILES,
  type FileFacts,
  MEDIUM_RANGE_DETAILS,
  MEDIUM_RANGE_HEADLINE,
  NO_SEA_WARNING_LINES,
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
} from '../helpers/outlook-files.js';
import { publishedInput } from '../helpers/published-schema.js';
import { readMarkdown } from '../helpers/read-markdown.js';
import { STATION_LIST, stationListAnswer } from '../helpers/station-list.js';
import { startCall } from '../helpers/test-deadline.js';
import { pass, track, useFakeClock } from '../helpers/tracked-call.js';

/** 10:00 in Germany. */
useFakeClock('2026-12-24T09:00:00Z');
const dwd = useFakeDwd();

type GetOutlook = typeof import('@/mcp-server/tools/definitions/get-outlook.tool.js')['getOutlook'];
type Input = Parameters<typeof runToolContract<GetOutlook>>[1];
type Row = Record<string, any>;

await keepPlaceIndex();

/** The tool of a process that has just started and has read nothing from DWD yet. */
let tool: GetOutlook;
beforeEach(async () => {
  vi.resetModules();
  tool = (await import('@/mcp-server/tools/definitions/get-outlook.tool.js')).getOutlook;
});
afterEach(async () => {
  const { abortSharedLoads } = await import('@/services/dwd/shared-load.js');
  await abortSharedLoads();
  await pass(0);
});

async function run(input: Input, signal?: AbortSignal) {
  const result = await runToolContract(tool, input, signal && { context: { signal } });
  const [text = '', trailer = ''] = result.content.map((block) =>
    block.type === 'text' ? block.text : '',
  );
  return {
    data: result.structuredContent as Row,
    isError: result.isError === true,
    text,
    trailer,
  };
}

/** A result, not an error. Its text has been compared with its structured content. */
async function ask(input: Input): Promise<Row> {
  const { data, isError, text, trailer } = await run(input);
  expect(isError, text).toBe(false);
  expect(readBack(text, trailer)).toEqual(data);
  return data;
}

/** The error of a call, which has to say the same on both surfaces. */
async function errorOf(input: Input) {
  const { data, isError, text } = await run(input);
  expect(isError, text).toBe(true);
  const { code, data: details = {}, message } = data.error;
  const plain = text.replace(/\\(?=[^\w\\ ]|\n)|`/g, '');
  expect(plain).toContain(message);
  if (details.recovery) expect(plain).toContain(details.recovery.hint);
  return { code, details, message, reason: details.reason, recovery: details.recovery?.hint };
}

/** Labels in the text, and the fields they stand for. */
const PLACE_FACTS: Readonly<Record<string, string>> = {
  'Also matches': 'also_matches',
  District: 'district',
  Kind: 'kind',
  Latitude: 'latitude',
  Longitude: 'longitude',
  'Matched by': 'matched_by',
  'Merged into': 'merged_into',
  Name: 'name',
  Sent: 'input',
  State: 'state',
};
const OUTLOOK_FACTS: Readonly<Record<string, string>> = {
  Issued: 'issued_at',
  Language: 'language',
  Office: 'office',
  'Sections available': 'sections_available',
  'Valid from': 'valid_from',
  'Valid to': 'valid_to',
};
const SECTION_FACTS: Readonly<Record<string, string>> = {
  "DWD's id": 'source_id',
  From: 'from',
  Section: 'id',
  To: 'to',
};

function readFacts(
  items: readonly { label?: string; text: string }[],
  names: Readonly<Record<string, string>>,
): Row {
  return Object.fromEntries(
    items
      .filter(({ text }) => text !== 'not available')
      .map(({ label = '', text }) => {
        const name = names[label];
        if (name === undefined) throw new Error(`The text has a fact of its own: ${label}.`);
        if (name === 'also_matches') return [name, text === 'nothing else' ? [] : text.split('; ')];
        if (name === 'sections_available') return [name, text === '' ? [] : text.split(', ')];
        return [name, name === 'latitude' || name === 'longitude' ? Number(text) : text];
      }),
  );
}

/** The result that the text says. */
function readBack(text: string, trailer: string): Row {
  const [blocks = [], [quote] = []] = readMarkdown([text, /^>.*$/m.exec(trailer)?.[0] ?? '']);
  const outlooks: Row[] = [];
  const result: Row = { outlooks };
  let part: 'credits' | 'outlook' | 'place' | 'section' | 'title' = 'title';
  for (const block of blocks) {
    const outlook = outlooks.at(-1);
    const section = outlook?.sections.at(-1);
    if (block.kind === 'heading') {
      if (block.level === 2) expect(block.text).toBe("Text of DWD's forecasters");
      else if (block.level === 4) {
        part = 'section';
        outlook?.sections.push({ title: block.text });
      } else if (block.text === 'Place') part = 'place';
      else if (block.text === 'Credits') part = 'credits';
      else {
        part = 'outlook';
        outlooks.push({ region: block.text, sections: [] });
      }
    } else if (block.kind === 'list') {
      if (part === 'credits') result.attribution = block.items.map((item) => item.text);
      else if (part === 'place') result.resolved = readFacts(block.items, PLACE_FACTS);
      else {
        const [target, names] =
          part === 'outlook' ? [outlook, OUTLOOK_FACTS] : [section, SECTION_FACTS];
        Object.assign(target, readFacts(block.items, names));
      }
    } else if (block.kind === 'code') section.text = block.text;
    else {
      expect(block).toEqual({
        kind: 'paragraph',
        text: 'None of the sections asked for is in this text.',
      });
      expect(outlook?.sections).toEqual([]);
    }
  }
  if (quote?.kind === 'quote') result.notice = quote.text;
  return result;
}

const serveState = (region: string, report?: StateReportInput, facts?: FileFacts): void =>
  dwd.answer(stateFile(region), reportAnswer(stateReport(report), facts));
const serveBulletin = (file: keyof typeof BULLETIN_FILES, text: string, facts?: FileFacts): void =>
  dwd.answer(BULLETIN_FILES[file], textAnswer(text, facts));
const serveShortRange = (): void =>
  serveBulletin('shortRange', overview([...SHORT_RANGE_HEADLINE, '', ...SHORT_RANGE_DETAILS]));
const serveMediumRange = (): void =>
  serveBulletin('mediumRange', overview([...MEDIUM_RANGE_HEADLINE, '', ...MEDIUM_RANGE_DETAILS]), {
    lastModified: 'Wed, 23 Dec 2026 10:33:20 GMT',
  });

/** The names of the files asked for so far. */
const filesAsked = () => dwd.sent.map(({ url }) => url.pathname.split('/').at(-1));
const sourceIds = ({ outlooks }: Row, at = 0): string[] =>
  outlooks[at].sections.map(({ source_id }: Row) => source_id);

const TEXT_CREDIT = 'Source: Deutscher Wetterdienst (CC BY 4.0)';
const PLACES_CREDIT = 'Places and warning areas: © GeoBasis-DE / BKG (data modified)';

const ALL_SECTIONS = ['headline', 'pattern', 'hazards', 'forecast', 'road', 'details'] as const;

describe('the outlook for a state', () => {
  it('comes for a town in it, with every field and the three sections of the default', async () => {
    serveState('Schleswig-Holstein', { name: 'Schleswig-Holstein', office: 'DWD Hamburg' });
    expect(await ask({ place: 'Flensburg' })).toEqual({
      attribution: [TEXT_CREDIT, PLACES_CREDIT],
      outlooks: [
        {
          issued_at: '2026-12-24T08:13:34+01:00',
          language: 'de',
          office: 'DWD Hamburg',
          region: 'Schleswig-Holstein',
          sections: [
            {
              from: '2026-12-24T08:13:34+01:00',
              id: 'headline',
              source_id: 'HEADER',
              text: 'Wechselhaft und mild mit teils böigem Wind ',
              title: 'Beschreibung der Schlagzeile',
              to: '2026-12-25T08:13:34+01:00',
            },
            {
              from: '2026-12-24T08:13:34+01:00',
              id: 'pattern',
              source_id: 'SYNOPTIC',
              text: 'Ein Tief zieht von Dänemark nach Polen. Es führt milde Meeresluft heran. ',
              title: 'Beschreibung der synoptischen Wetterlage',
              to: '2026-12-25T08:13:34+01:00',
            },
            {
              from: '2026-12-24T08:13:34+01:00',
              id: 'hazards',
              source_id: 'WARND1',
              text: 'WIND: Heute (Heiligabend) einzelne Windböen um 55 km/h (Bft 7) um West.  GEWITTER: Vereinzelt nicht ausgeschlossen. ',
              title: 'Warnlage Kurzfrist bis 48 Stunden',
              to: '2026-12-26T08:13:34+01:00',
            },
            {
              from: '2026-12-26T08:13:34+01:00',
              id: 'hazards',
              source_id: 'WARND3',
              text: 'WIND: In der Nacht zum Montag einzelne Windböen um 55 km/h (Bft 7) aus Südwest. ',
              title: 'Warnlage Mittelfrist',
              to: '2026-12-28T08:13:34+01:00',
            },
          ],
          sections_available: ['headline', 'pattern', 'hazards', 'forecast'],
          valid_from: '2026-12-24T08:00:00+01:00',
          valid_to: '2026-12-25T08:00:00+01:00',
        },
      ],
      resolved: {
        also_matches: [],
        district: 'Flensburg',
        input: 'Flensburg',
        kind: 'municipality',
        matched_by: 'name',
        name: 'Flensburg',
        state: 'Schleswig-Holstein',
      },
    });
  });

  /** A place, DWD's name of the file for its state, and what the place is read as. */
  it.each([
    ['Wannsee', 'Berlin', 'quarter', 'Berlin'],
    ['Köln–Porz', 'Nordrhein-Westfalen', 'quarter', 'Nordrhein-Westfalen'],
    ['Landkreis Harz', 'Sachsen-Anhalt', 'district', 'Sachsen-Anhalt'],
    ['NRW', 'Nordrhein-Westfalen', 'state', 'Nordrhein-Westfalen'],
    ['Thuringia', 'Thueringen', 'state', 'Thüringen'],
    ['„Baden-Wu\u0308rttemberg“', 'Baden-Wuerttemberg', 'state', 'Baden-Württemberg'],
    ['Berlin', 'Berlin', 'state', 'Berlin'],
    ['Hamburg', 'Hamburg', 'state', 'Hamburg'],
    ['Bremen', 'Bremen', 'state', 'Bremen'],
    ['Bremerhaven', 'Bremen', 'municipality', 'Bremen'],
    ['Neuenkirchen, Steinfurt', 'Nordrhein-Westfalen', 'municipality', 'Nordrhein-Westfalen'],
    // DWD assigns each lake to a state.
    ['Müritz', 'Mecklenburg-Vorpommern', 'lake', 'Mecklenburg-Vorpommern'],
  ])('for %s is the file %s', async (place, region, kind, state) => {
    serveState(region, { name: region });
    const { outlooks, resolved } = await ask({ place });
    expect(resolved).toMatchObject({ input: place, kind, state });
    expect(outlooks).toHaveLength(1);
    expect(filesAsked()).toEqual([`VHDL01_${region}_latest.json`]);
  });

  it('comes for coordinates, with the credit of the quarter they lie in', async () => {
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['708311002,Freiburg-Ost mit Schwarzwald'] }));
    serveState('Baden-Wuerttemberg', { name: 'Baden-Württemberg' });
    const { attribution, outlooks, resolved } = await ask({ latitude: 47.995, longitude: 7.85 });
    expect(askedPoints(dwd)).toEqual(['Gemeinden 47.995 7.85']);
    expect(resolved).toMatchObject({
      latitude: 47.995,
      longitude: 7.85,
      matched_by: 'coordinates',
      state: 'Baden-Württemberg',
    });
    expect(outlooks[0].region).toBe('Baden-Württemberg');
    expect(attribution).toEqual([
      TEXT_CREDIT,
      PLACES_CREDIT,
      '© Stadt Freiburg, geoportal.freiburg.de (2021; Daten modifiziert)',
    ]);
  });

  // The state is read from the package's list of places alone, so the cell that DWD gives is reported as no municipality.
  it('comes for coordinates in a municipality formed after that list was made', async () => {
    // The digits after the 8 are the official key, and 16 is Thuringia.
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['816099001,Stadt Neustadt am Test'] }));
    serveState('Thueringen', { name: 'Thüringen' });
    const { outlooks } = await ask({ latitude: 50.7, longitude: 11.6 });
    expect(outlooks[0].region).toBe('Thüringen');
  });

  it('comes for a mountain that is a weather station and no town', async () => {
    dwd.answer(STATION_LIST, stationListAnswer());
    dwd.answer(MAPS, cellsAnswer({ Gemeinden: ['809180117,Gemeinde Garmisch-Partenkirchen'] }));
    serveState('Nordbayern', { name: 'Nordbayern' });
    serveState('Suedbayern', { name: 'Südbayern' });
    const { outlooks, resolved } = await ask({ place: 'Zugspitze' });
    expect(resolved).toMatchObject({
      kind: 'station',
      matched_by: 'station_name',
      state: 'Bayern',
    });
    expect(outlooks).toHaveLength(2);
  });

  it('says which town of the name was meant', async () => {
    serveState('Hessen', { name: 'Hessen' });
    const { notice, resolved } = await ask({ place: 'Frankfurt' });
    expect(notice).toBe(
      'Read as Frankfurt am Main (Hessen). Other towns it could mean: Frankfurt (Oder).',
    );
    expect(resolved.also_matches).toEqual(['Frankfurt (Oder)']);
  });

  it('leaves out an office that DWD does not name', async () => {
    serveState('Berlin', { office: null });
    const { outlooks } = await ask({ place: 'Berlin' });
    expect(outlooks[0]).not.toHaveProperty('office');
  });

  it('keeps every word whatever it looks like', async () => {
    const words = [
      '  WIND:   Böen  8 Bft\n\n\n# Kein Titel\n---\n| Ort | mm |\n|:--|--:|\nHarz\t60 ',
      'Drei ``` und fünf ````` Striche\n```\nZeile\n~~~\n> Zitat',
      '<b>Straße</b> &amp; <!-- Öl --> $\\alpha$ [x](y) *a*\n\n',
      '\n\nNR. 636\n___________________________\n1. Größe ½ °C – „ab“ ‚hier‘ \u00a0ﬁ',
    ];
    serveState('Berlin', {
      name: 'Berlin *Mitte*',
      office: 'DWD_Potsdam #1',
      sections: words.map((text, at) => ({
        id: `WARND${at}`,
        text,
        title: `Warnlage\n# ${at} | \`Tag\` <b>`,
      })),
    });
    const { outlooks } = await ask({ place: 'Berlin', sections: ['hazards'] });
    expect(outlooks[0]).toMatchObject({ office: 'DWD_Potsdam #1', region: 'Berlin' });
    expect(outlooks[0].sections.map(({ text }: Row) => text)).toEqual(words);
    expect(outlooks[0].sections[1].title).toBe('Warnlage\n# 1 | `Tag` <b>');
  });
});

describe('sections', () => {
  const FULL: readonly SectionInput[] = [
    ...BERLIN_SECTIONS,
    { id: 'OUTLOOK' },
    { id: 'ROADD0' },
    { id: 'COASTD0' },
  ];

  it.each([
    ['left out', undefined],
    ['an empty list', []],
  ])('%s are headline, pattern and hazards of a state', async (_what, sections) => {
    serveState('Berlin', { sections: FULL });
    const { notice, outlooks } = await ask({ place: 'Berlin', sections });
    expect(sourceIds({ outlooks })).toEqual(['HEADER', 'SYNOPTIC', 'WARND1', 'WARND3']);
    expect(outlooks[0].sections_available).toEqual([...ALL_SECTIONS]);
    expect(notice).toBeUndefined();
  });

  it('come in the order of the file, not that of the call', async () => {
    serveState('Berlin', { sections: FULL });
    const { outlooks } = await ask({ place: 'Berlin', sections: ALL_SECTIONS.toReversed() });
    expect(sourceIds({ outlooks })).toEqual(FULL.map(({ id }) => id));
  });

  it.each([
    ['forecast', ['FORECASTD0', 'FORECASTD1', 'OUTLOOK']],
    ['road', ['ROADD0']],
    ['details', ['COASTD0']],
  ] as const)('can be %s alone', async (id, expected) => {
    serveState('Berlin', { sections: FULL });
    expect(sourceIds(await ask({ place: 'Berlin', sections: [id] }))).toEqual(expected);
  });

  it('are read whatever their case and spaces, and each once when asked for twice', async () => {
    serveState('Berlin', { sections: FULL });
    const input = { place: 'Berlin', sections: ['Road', ' ROAD ', 'headline', 'road'] } as Input;
    expect(sourceIds(await ask(input))).toEqual(['HEADER', 'ROADD0']);
  });

  it('that the text lacks are named with those it has, each once', async () => {
    serveState('Berlin');
    const { notice, outlooks } = await ask({
      place: 'Berlin',
      sections: ['road', 'headline', 'road', 'details'],
    });
    expect(sourceIds({ outlooks })).toEqual(['HEADER']);
    expect(notice).toBe(
      "DWD's text has no road section today; available: headline, pattern, hazards, forecast. State outlooks normally have no details section. The usual sections are headline, pattern, hazards, forecast and road.",
    );
  });

  it('that are all missing leave the outlook without any, and the text says so', async () => {
    serveState('Berlin');
    const { notice, outlooks } = await ask({ place: 'Berlin', sections: ['road'] });
    expect(outlooks[0].sections).toEqual([]);
    expect(notice).toBe(
      "DWD's text has no road section today; available: headline, pattern, hazards, forecast.",
    );
  });

  it('that DWD left blank count as missing', async () => {
    serveState('Berlin', {
      sections: [{ id: 'HEADER' }, { id: 'SYNOPTIC' }, { id: 'WARND1', text: ' ' }],
    });
    const { notice, outlooks } = await ask({ place: 'Berlin' });
    expect(outlooks[0].sections_available).toEqual(['headline', 'pattern']);
    expect(notice).toBe("DWD's text has no hazards section today; available: headline, pattern.");
  });

  it('can all be blank', async () => {
    serveState('Berlin', { sections: [{ id: 'HEADER', text: ' ' }] });
    const { notice, outlooks } = await ask({ place: 'Berlin', sections: ['headline'] });
    expect(outlooks[0]).toMatchObject({ sections: [], sections_available: [] });
    expect(notice).toBe("DWD's text has no headline section today.");
  });

  it('accepts repeated sections beyond the number of choices', async () => {
    serveState('Berlin');
    await ask({ place: 'Berlin', sections: Array.from({ length: 6 }, () => 'headline' as const) });
    const result = await ask({
      place: 'Berlin',
      sections: Array.from({ length: 7 }, () => 'headline' as const),
    });
    expect(sourceIds(result)).toEqual(['HEADER']);
  });

  it('are the kinds of the list and no other', async () => {
    const { code } = await errorOf({ place: 'Berlin', sections: ['weather'] } as unknown as Input);
    expect(code).toBe(JsonRpcErrorCode.InvalidParams);
    expect(dwd.sent).toEqual([]);
  });
});

describe('the overview for Germany', () => {
  it('is the headline by default, for the next three days', async () => {
    serveShortRange();
    expect(await ask({ scope: 'germany_short_range' })).toEqual({
      attribution: [TEXT_CREDIT],
      outlooks: [
        {
          issued_at: '2026-12-23T19:10:00+01:00',
          language: 'de',
          region: 'Deutschland',
          sections: [
            {
              id: 'headline',
              source_id: 'SXDL31',
              text: SHORT_RANGE_HEADLINE.join('\n'),
              title: expect.any(String),
            },
          ],
          sections_available: ['headline', 'details'],
        },
      ],
    });
  });

  it('has the long part when asked for, for the days after', async () => {
    serveMediumRange();
    const { notice, outlooks } = await ask({
      scope: 'germany_medium_range',
      sections: ['details', 'headline'],
    });
    expect(outlooks[0].issued_at).toBe('2026-12-23T11:33:20+01:00');
    expect(outlooks[0].sections.map(({ id, text }: Row) => [id, text])).toEqual([
      ['headline', MEDIUM_RANGE_HEADLINE.join('\n')],
      ['details', MEDIUM_RANGE_DETAILS.join('\n')],
    ]);
    expect(notice).toBeUndefined();
  });

  it('names what only the text for a state has', async () => {
    serveShortRange();
    const { notice, outlooks } = await ask({
      scope: 'germany_short_range',
      sections: ['hazards', 'headline'],
    });
    expect(outlooks[0].sections).toHaveLength(1);
    expect(notice).toBe(
      'National outlooks support only headline and details. Unsupported sections: hazards.',
    );
  });

  it('groups impossible requests without promising them on a later day', async () => {
    serveMediumRange();
    const { notice, outlooks } = await ask({
      scope: 'germany_medium_range',
      sections: ['road', 'pattern', 'road', 'hazards', 'forecast', 'details'],
    });
    expect(outlooks[0].sections.map(({ id }: Row) => id)).toEqual(['details']);
    expect(notice).toBe(
      'National outlooks support only headline and details. Unsupported sections: road, pattern, hazards, forecast.',
    );
  });

  it('is the headline for an empty list, and in German whatever the language', async () => {
    serveShortRange();
    const { outlooks } = await ask({
      language: 'en',
      scope: 'germany_short_range',
      sections: [],
    });
    expect(outlooks[0].language).toBe('de');
    expect(outlooks[0].sections.map(({ id }: Row) => id)).toEqual(['headline']);
  });
});

describe('the bulletins for sea and coast', () => {
  it.each([
    ['sea', undefined, 'seaEnglish', 'FQDL70 DWHA 240500', 'en'],
    ['sea', 'de', 'seaGerman', 'FQDL50 DWHA 240500', 'de'],
    ['coast', undefined, 'coastEnglish', 'FQDL71 DWHA 240500', 'en'],
    ['coast', 'DE', 'coastGerman', 'FQDL51 DWHA 240500', 'de'],
  ] as const)(
    '%s with language %s is whole, sections or not',
    async (scope, language, file, header, written) => {
      const lines = seaForecastLines(header);
      serveBulletin(file, transmission(lines));
      const input = { language, scope, sections: ['hazards', 'road'] } as Input;
      expect(await ask(input)).toEqual({
        attribution: [TEXT_CREDIT],
        outlooks: [
          {
            issued_at: '2026-12-24T06:00:00+01:00',
            language: written,
            region: expect.any(String),
            sections: [
              {
                id: 'bulletin',
                source_id: BULLETIN_FILES[file].slice(-18, -12),
                text: lines.join('\n'),
                title: expect.any(String),
              },
            ],
            sections_available: ['bulletin'],
          },
        ],
      });
    },
  );

  it.each(['Sea Warnings', 'sea-warnings', 'SEA_WARNINGS'])('read %s as well', async (scope) => {
    serveBulletin('seaWarnings', transmission(NO_SEA_WARNING_LINES));
    expect(sourceIds(await ask({ scope } as unknown as Input))).toEqual(['WODL45']);
  });
});

describe('the warnings at sea', () => {
  const askAt = async (time: string, lines: readonly string[]) => {
    vi.setSystemTime(new Date(time));
    serveBulletin('seaWarnings', transmission(lines), { lastModified: null });
    return ask({ scope: 'sea_warnings' });
  };

  it.each(['en', 'de'] as const)('are the same text in both languages for %s', async (language) => {
    serveBulletin('seaWarnings', transmission(SEA_WARNING_LINES), {
      lastModified: 'Wed, 23 Dec 2026 17:45:41 GMT',
    });
    vi.setSystemTime(new Date('2026-12-23T19:00:00Z'));
    expect(await ask({ language, scope: 'sea_warnings' })).toEqual({
      attribution: [TEXT_CREDIT],
      outlooks: [
        {
          issued_at: '2026-12-23T19:00:00+01:00',
          language: 'en, de',
          region: 'German Bight, Western and Southern Baltic, German coasts',
          sections: [
            {
              id: 'bulletin',
              source_id: 'WODL45',
              text: SEA_WARNING_LINES.join('\n'),
              title: expect.any(String),
            },
          ],
          sections_available: ['bulletin'],
        },
      ],
    });
  });

  /** The bulletin is of 06:00 UTC, and DWD writes one every three hours. */
  it.each([
    ['06:00', undefined],
    ['11:00', undefined],
    ['11:59', undefined],
    ['12:00', 'This text was issued 6 hours ago.'],
    ['13:59', 'This text was issued 7 hours ago.'],
  ])('say how old they are from 6 hours on: at %s UTC', async (time, notice) => {
    const result = await askAt(`2026-12-24T${time}:00Z`, NO_SEA_WARNING_LINES);
    expect(result.outlooks[0].sections[0].text).toBe(NO_SEA_WARNING_LINES.join('\n'));
    expect(result.notice).toBe(notice);
  });

  it('issued a little after the file was written are not old', async () => {
    const { notice, outlooks } = await askAt('2026-12-24T05:50:00Z', NO_SEA_WARNING_LINES);
    expect(outlooks[0].issued_at).toBe('2026-12-24T07:00:00+01:00');
    expect(notice).toBeUndefined();
  });

  it.each([
    ['an empty file', ''],
    ['one with nothing but transmission marks', transmission([])],
  ])('are an error for %s, never "no warning"', async (_what, text) => {
    serveBulletin('seaWarnings', text);
    expect(await errorOf({ scope: 'sea_warnings' })).toMatchObject({
      code: JsonRpcErrorCode.SerializationError,
      reason: 'upstream_changed',
      recovery:
        "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
    });
  });

  // Only a file without any words is refused, so the header line alone comes back as today's bulletin, without a notice.
  it('are an error for a file that ends after its header line', async () => {
    serveBulletin('seaWarnings', transmission(['WODL45 DWHA 240600']));
    expect((await errorOf({ scope: 'sea_warnings' })).reason).toBe('upstream_changed');
  });

  it('say so when DWD could not be read again, and are an error an hour after they were read', async () => {
    serveBulletin('seaWarnings', transmission(NO_SEA_WARNING_LINES), { etag: '"a"' });
    dwd.answer(BULLETIN_FILES.seaWarnings, htmlPage(504), htmlPage(504));
    expect((await ask({ scope: 'sea_warnings' })).notice).toBeUndefined();
    await pass(60 * 60_000 - 1);
    const { notice, outlooks } = await ask({ scope: 'sea_warnings' });
    expect(notice).toBe('DWD could not be read again just now, so there may be a newer text.');
    expect(outlooks[0].sections[0].text).toBe(NO_SEA_WARNING_LINES.join('\n'));
    await pass(1);
    expect((await errorOf({ scope: 'sea_warnings' })).reason).toBe('upstream_unavailable');
  });
});

describe('the age of the other texts', () => {
  it.each([
    ['23:59', '2026-12-24T18:09:59Z', undefined],
    ['24:01', '2026-12-24T18:11:00Z', 'This text was issued 24 hours ago.'],
    ['71:50', '2026-12-26T18:00:00Z', 'This text was issued 71 hours ago.'],
  ])('is said from 24 hours on: %s', async (_age, now, notice) => {
    // Issued on the 23rd at 18:10 UTC.
    vi.setSystemTime(new Date(now));
    serveBulletin('shortRange', overview(SHORT_RANGE_HEADLINE), {
      lastModified: 'Wed, 23 Dec 2026 17:47:59 GMT',
    });
    expect((await ask({ scope: 'germany_short_range' })).notice).toBe(notice);
  });

  it.each([
    ['up to its end', '2026-12-25T07:00:00Z', undefined],
    ['past its end', '2026-12-25T07:00:01Z', 'This outlook has expired.'],
    [
      'past its end and a day old',
      '2026-12-25T07:14:00Z',
      'This text was issued 24 hours ago. This outlook has expired.',
    ],
  ])("is said of a state's outlook %s", async (_when, now, notice) => {
    vi.setSystemTime(new Date(now));
    serveState('Berlin');
    expect((await ask({ place: 'Berlin' })).notice).toBe(notice);
  });

  it('corrects New Year ISO week-year dates on state outlooks with no false expiry or age notice', async () => {
    vi.setSystemTime(new Date('2027-01-02T04:37:00Z'));
    serveState(
      'Berlin',
      {
        issued: '2026-01-02T02:58:46Z',
        sections: [
          {
            from: '2026-01-02T02:58:46Z',
            id: 'HEADER',
            text: 'Regional Windböen. ',
            to: '2026-01-03T02:58:46Z',
          },
          {
            from: '2026-01-02T02:58:46Z',
            id: 'WARND1',
            text: 'WIND: Böen.',
            to: '2027-01-04T02:58:46Z',
          },
        ],
        validFrom: '2026-01-02T02:00:00Z',
        validTo: '2026-01-03T02:00:00Z',
      },
      { lastModified: 'Sat, 02 Jan 2027 03:00:48 GMT' },
    );
    const jan2 = await ask({ place: 'Berlin', sections: ['headline', 'hazards'] });
    expect(jan2.notice).toBeUndefined();
    expect(jan2.outlooks[0]).toMatchObject({
      issued_at: '2027-01-02T03:58:46+01:00',
      valid_from: '2027-01-02T03:00:00+01:00',
      valid_to: '2027-01-03T03:00:00+01:00',
      sections: [
        {
          from: '2027-01-02T03:58:46+01:00',
          id: 'headline',
          text: 'Regional Windböen. ',
          to: '2027-01-03T03:58:46+01:00',
        },
        {
          from: '2027-01-02T03:58:46+01:00',
          id: 'hazards',
          text: 'WIND: Böen.',
          to: '2027-01-04T03:58:46+01:00',
        },
      ],
    });

    vi.resetModules();
    tool = (await import('@/mcp-server/tools/definitions/get-outlook.tool.js')).getOutlook;
    vi.setSystemTime(new Date('2026-12-31T03:00:00Z'));
    serveState(
      'Berlin',
      {
        issued: '2026-12-31T02:32:54Z',
        sections: [{ from: '2026-12-31T02:32:54Z', id: 'HEADER', to: '2026-01-01T02:32:54Z' }],
        validFrom: '2026-12-31T02:00:00Z',
        validTo: '2026-01-01T02:00:00Z',
      },
      { lastModified: 'Thu, 31 Dec 2026 02:33:00 GMT' },
    );
    const dec31 = await ask({ place: 'Berlin', sections: ['headline'] });
    expect(dec31.notice).toBeUndefined();
    expect(dec31.outlooks[0]).toMatchObject({
      issued_at: '2026-12-31T03:32:54+01:00',
      valid_to: '2027-01-01T03:00:00+01:00',
    });
  });
});

describe('Bavaria', () => {
  const NORTH = { name: 'Nordbayern', office: 'DWD München' };
  const SOUTH = { name: 'Südbayern', office: 'DWD München' };
  const regions = ({ outlooks }: Row) => outlooks.map(({ region }: Row) => region);

  it.each(['Bavaria', 'München', 'Mu\u0308nchen'])('has both texts for %s', async (place) => {
    serveState('Nordbayern', NORTH);
    serveState('Suedbayern', SOUTH);
    const result = await ask({ place });
    expect(regions(result)).toEqual(['Nordbayern', 'Südbayern']);
    expect(result.resolved.state).toBe('Bayern');
    expect(result.notice).toBeUndefined();
  });

  it('has each notice with the region it is about', async () => {
    serveState('Nordbayern', { ...NORTH, sections: [{ id: 'HEADER' }] });
    serveState('Suedbayern', {
      ...SOUTH,
      issued: '2026-12-23T07:40:32Z',
      sections: [{ id: 'HEADER' }, { id: 'ROADD0' }],
      validTo: '2026-12-24T07:00:00Z',
    });
    const { notice, outlooks } = await ask({ place: 'Bavaria', sections: ['road'] });
    expect(sourceIds({ outlooks }, 0)).toEqual([]);
    expect(sourceIds({ outlooks }, 1)).toEqual(['ROADD0']);
    expect(notice).toBe(
      "DWD's text for Nordbayern has no road section today; available: headline. The text for Südbayern was issued 25 hours ago. The outlook for Südbayern has expired.",
    );
  });

  it('names the half that may be out of date', async () => {
    serveState('Nordbayern', NORTH, { etag: '"n"' });
    serveState('Suedbayern', SOUTH);
    await ask({ place: 'Bavaria' });
    await pass(2 * 60_000);
    dwd.answer(stateFile('Nordbayern'), new Response(null, { status: 304 }));
    dwd.answer(stateFile('Suedbayern'), htmlPage(504));
    expect((await ask({ place: 'Bavaria' })).notice).toBe(
      'DWD could not be read again just now, so there may be a newer text for Südbayern.',
    );
  });

  it.each([
    ['Nordbayern', 'Suedbayern', SOUTH, 'Nordbayern'],
    ['Suedbayern', 'Nordbayern', NORTH, 'Südbayern'],
  ])('has the other text alone when %s cannot be read', async (broken, whole, report, missing) => {
    dwd.answer(stateFile(broken), htmlPage(504));
    serveState(whole, { ...report, sections: [{ id: 'HEADER' }] });
    const result = await ask({ place: 'Bavaria', sections: ['headline', 'road'] });
    expect(regions(result)).toEqual([report.name]);
    expect(result.notice).toBe(
      `DWD's text has no road section today; available: headline. DWD's outlook for ${missing} could not be read just now, so only the other half of Bayern is here.`,
    );
  });

  it('has the other text when one is no longer what it was', async () => {
    dwd.answer(stateFile('Nordbayern'), reportAnswer('{"sections": []}'));
    serveState('Suedbayern', SOUTH);
    const result = await ask({ place: 'Bavaria' });
    expect(regions(result)).toEqual(['Südbayern']);
    expect(result.notice).toBe(
      "DWD's outlook for Nordbayern could not be read just now, so only the other half of Bayern is here.",
    );
  });

  it('is an error when neither can be read', async () => {
    dwd.answer(stateFile('Nordbayern'), htmlPage(504));
    dwd.answer(stateFile('Suedbayern'), htmlPage(504));
    expect(await errorOf({ place: 'Bavaria' })).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      reason: 'upstream_unavailable',
    });
  });

  it('has the half that arrived when the other takes more than 20 s', async () => {
    serveState('Nordbayern', NORTH);
    dwd.answer(stateFile('Suedbayern'), never, never);
    const call = track(run({ place: 'Bavaria' }));
    await pass(20_000 - 1);
    expect(call.status).toBe('pending');
    await pass(1);
    const { data } = call.value ?? {};
    expect(regions(data ?? { outlooks: [] })).toEqual(['Nordbayern']);
    expect(data?.notice).toBe(
      "DWD's outlook for Südbayern could not be read just now, so only the other half of Bayern is here.",
    );
  });
});

describe('a place', () => {
  const NO_STATE =
    'For all of Germany repeat the call with scope germany_short_range or germany_medium_range, for the sea or a coast with scope sea, coast or sea_warnings, each without a place.';

  it.each([
    ['Germany', 'the whole country'],
    ['Deutschland', 'the whole country'],
    ['Deutsche Bucht', 'a sea area'],
    ['Nordfriesische Küste', 'a coast area'],
  ])('%s has no state', async (place, what) => {
    const error = await errorOf({ place });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'place_has_no_state',
      recovery: NO_STATE,
    });
    expect(error.message).toContain(what);
    expect(dwd.sent).toEqual([]);
  });

  it('without a state finds each text that the advice names', async () => {
    serveShortRange();
    serveMediumRange();
    serveBulletin('seaEnglish', transmission(seaForecastLines('FQDL70 DWHA 240500')));
    serveBulletin('coastEnglish', transmission(seaForecastLines('FQDL71 DWHA 240500')));
    serveBulletin('seaWarnings', transmission(NO_SEA_WARNING_LINES));
    const [, scopes = ''] = /^(.*), each without a place\.$/.exec(NO_STATE) ?? [];
    const named = scopes.match(/germany_\w+|sea_warnings|\bsea(?=,)|\bcoast(?= or)/g) ?? [];
    const ids = [];
    for (const scope of named) ids.push(...sourceIds(await ask({ scope } as Input)));
    expect(ids).toEqual(['SXDL31', 'SXDL33', 'FQEN70', 'FQEN71', 'WODL45']);
  });

  it.each([
    ['germany_short_range', { place: 'Berlin' }],
    ['germany_medium_range', { place: 'Germany' }],
    ['sea', { latitude: 54.18, longitude: 7.46 }],
    ['coast', { place: 'Nordfriesische Küste' }],
    ['sea_warnings', { latitude: 54.18 }],
  ] as const)('is refused with scope %s, before DWD is asked', async (scope, place) => {
    expect(await errorOf({ scope, ...place })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      reason: 'place_not_used',
      recovery: 'Remove the place, or use scope state to get the outlook for the state it is in.',
    });
    expect(dwd.sent).toEqual([]);
  });

  it('that is blank is none', async () => {
    serveBulletin('seaWarnings', transmission(NO_SEA_WARNING_LINES));
    expect(sourceIds(await ask({ place: ' \n', scope: 'sea_warnings' }))).toEqual(['WODL45']);
    expect(await errorOf({ place: ' \n' })).toMatchObject({
      reason: 'location_missing',
      recovery:
        'Repeat the call with place (a German state, town or city quarter) or with both latitude and longitude. The other scopes need no place.',
    });
  });

  it.each([
    ['nothing', {}, 'location_missing', JsonRpcErrorCode.ValidationError],
    ['one coordinate', { latitude: 50 }, 'location_conflict', JsonRpcErrorCode.ValidationError],
    [
      'a name and a point',
      { latitude: 54, longitude: 10, place: 'Kiel' },
      'location_conflict',
      JsonRpcErrorCode.ValidationError,
    ],
    [
      'a name of many',
      { place: 'Neuenkirchen' },
      'place_ambiguous',
      JsonRpcErrorCode.ValidationError,
    ],
    ['no name', { place: 'Qwertzhausen' }, 'place_not_found', JsonRpcErrorCode.NotFound],
    ['a postcode', { place: '79098' }, 'place_not_found', JsonRpcErrorCode.NotFound],
    ['a town abroad', { place: 'Freiburg, Schweiz' }, 'place_not_found', JsonRpcErrorCode.NotFound],
  ])('that is %s is an error with what to do', async (_what, input, reason, code) => {
    dwd.answer(STATION_LIST, stationListAnswer());
    const error = await errorOf(input);
    expect(error).toMatchObject({ code, reason });
    expect(error.recovery).toBe(tool.errors?.find((row) => row.reason === reason)?.recovery);
  });

  it('that several share is found with a name from the error, sent back unchanged', async () => {
    const { details } = await errorOf({ place: 'Neuenkirchen' });
    const name = 'Neuenkirchen, Diepholz';
    expect(details.candidates.map((candidate: Row) => candidate.name)).toContain(name);
    serveState('Niedersachsen', { name: 'Niedersachsen' });
    expect((await ask({ place: name })).resolved.state).toBe('Niedersachsen');
  });

  it('abroad is outside Germany', async () => {
    dwd.answer(MAPS, cellsAnswer({}));
    expect(await errorOf({ latitude: 47.38, longitude: 8.54 })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      details: { latitude: 47.38, longitude: 8.54 },
      reason: 'outside_germany',
    });
  });
});

describe('when DWD', () => {
  const BERLIN = { place: 'Berlin' };

  it.each([
    ['answers with an error page', () => htmlPage(504)],
    ['has no such file', () => htmlPage(404, '404 Not Found')],
    ['sends the reader elsewhere', () => redirectTo('https://www.dwd.de/')],
  ])('%s, the call says it is unavailable', async (_what, answer) => {
    dwd.answer(stateFile('Berlin'), answer());
    expect(await errorOf(BERLIN)).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      details: { retryable: true },
      reason: 'upstream_unavailable',
    });
  });

  it('is too busy at first, the second answer after a second counts', async () => {
    dwd.answer(stateFile('Berlin'), htmlPage(503), reportAnswer());
    const call = track(ask(BERLIN));
    await pass(1000);
    expect(sourceIds(call.value ?? { outlooks: [{ sections: [] }] })).toHaveLength(4);
  });

  it('lets a request hang, the text comes from the one sent after 8 s', async () => {
    const answer = textAnswer(transmission(NO_SEA_WARNING_LINES));
    dwd.answer(BULLETIN_FILES.seaWarnings, never, delayed(2000, answer));
    const call = track(run({ scope: 'sea_warnings' }));
    await pass(10_000 - 1);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value?.data.outlooks[0].sections[0].text).toBe(NO_SEA_WARNING_LINES.join('\n'));
  });

  it('does not answer, the call ends after 20 s and says to repeat it', async () => {
    dwd.answer(stateFile('Berlin'), never, never);
    const call = track(run(BERLIN));
    await pass(20_000 - 1);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value?.data.error).toMatchObject({
      code: JsonRpcErrorCode.Timeout,
      data: { reason: 'upstream_timeout', retryable: true },
    });
  });

  it('is slow with the place as well, the whole call ends after 30 s', async () => {
    const row = 'Warngebiete_Gemeinden.708311002,708311002,Freiburg-Ost mit Schwarzwald';
    dwd.answer(MAPS, delayed(15_000, csvAnswer('FID,WARNCELLID,NAME', row)));
    dwd.answer(BACKUP_MAPS, never);
    dwd.answer(stateFile('Baden-Wuerttemberg'), never, never);
    const call = track(run({ latitude: 47.995, longitude: 7.85 }));
    await pass(30_000 - 1);
    expect(call.status).toBe('pending');
    await pass(1);
    expect(call.value?.data.error.data.reason).toBe('upstream_timeout');
  });

  it('has too many calls waiting for it, one more is told how long to wait', async () => {
    const { fetchDwd } = await import('@/services/dwd/dwd-client.js');
    const waiting = startCall();
    // Two requests at once and 30 in the queue.
    dwd.answer('opendata.dwd.de/busy', never, never);
    const others = Array.from({ length: 32 }, () =>
      track(
        fetchDwd(
          { limit: 'hourly_zip', parse: () => '', path: '/busy', source: 'outlooks' },
          waiting.deadline,
        ),
      ),
    );
    await pass(0);
    const error = await errorOf(BERLIN);
    expect(error).toMatchObject({ code: JsonRpcErrorCode.RateLimited, reason: 'server_busy' });
    expect(error.message).toContain(`${error.details.retryAfter} s`);
    waiting.cancel();
    await pass(0);
    expect(others.every(({ status }) => status === 'rejected')).toBe(true);
  });

  it('is still answering when the caller cancels, both requests end with the call', async () => {
    const controller = new AbortController();
    dwd.answer(stateFile('Nordbayern'), never);
    dwd.answer(stateFile('Suedbayern'), never);
    const call = track(run({ place: 'Bavaria' }, controller.signal));
    await pass(100);
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([false, false]);
    controller.abort();
    await pass(0);
    expect(call.value?.isError).toBe(true);
    expect(call.value?.data.error.code).toBe(JsonRpcErrorCode.RequestCancelled);
    expect(dwd.sent.map(({ request }) => request.signal.aborted)).toEqual([true, true]);
  });
});

describe('the published input', () => {
  it('lists the defaults and section names without a raw section count limit', () => {
    const { properties, required } = publishedInput(tool.input);
    expect(required ?? []).toEqual([]);
    expect(Object.keys(properties).toSorted()).toEqual([
      'language',
      'latitude',
      'longitude',
      'place',
      'scope',
      'sections',
    ]);
    expect(properties.scope).toMatchObject({
      default: 'state',
      enum: [
        'state',
        'germany_short_range',
        'germany_medium_range',
        'sea',
        'coast',
        'sea_warnings',
      ],
    });
    expect(properties.language).toMatchObject({ default: 'en', enum: ['en', 'de'] });
    expect(properties.sections).toMatchObject({
      items: { enum: [...ALL_SECTIONS] },
      type: 'array',
    });
    expect(properties.sections).not.toHaveProperty('maxItems');
  });
});
