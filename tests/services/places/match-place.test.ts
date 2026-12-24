/**
 * @fileoverview Which place a text names: the ways of reading it, the rules for a name that several places share, and
 * the names offered back. The package's own lists are the fixture; numbers of inhabitants in the comments are the cell
 * layer's. All names of the index at once are in `tests/integration/place-names.int.test.ts`.
 * @module tests/services/places/match-place.test
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  findStations,
  type MatchResult,
  matchPlace,
  matchStations,
  nameToSend,
  suggestNames,
} from '@/services/places/match-place.js';
import { shortName } from '@/services/places/normalize-name.js';
import { getPlaceIndex, type Place, type PlaceIndex } from '@/services/places/place-index.js';
import type { SynopticStation } from '@/services/stations/synoptic-stations.js';
import { cpuGrowth, IN_STEP } from '../../helpers/cpu-growth.js';
import { indexOf, placesOf, type TownInput } from '../../helpers/place-rows.js';

let index: PlaceIndex;
beforeAll(async () => {
  index = await getPlaceIndex();
});

/** A result in words: `name: Kiel`, `several: …`, `nothing: Kiel is not in Bayern`. */
function describeMatch(places: PlaceIndex, match: MatchResult): string {
  const send = (place: Place) => nameToSend(places, place);
  switch (match.found) {
    case 'place':
      return [`${match.by}: ${send(match.place)}`, ...match.others.map(send)].join(' | ');
    case 'several':
      return `several: ${match.candidates.map(send).join(' | ')}`;
    case 'merged':
      return `merged: ${match.municipality.name}`;
    default:
      return match.misfit
        ? `nothing: ${match.misfit.name} is not in ${match.misfit.part}`
        : 'nothing';
  }
}
const read = (text: string): string => describeMatch(index, matchPlace(index, text));

/** The place alone, as it would be sent, without how it was found and what else has the name. */
function placeRead(text: string): string {
  const match = matchPlace(index, text);
  return match.found === 'place' ? nameToSend(index, match.place) : match.found;
}

describe('reading the whole text as a name', () => {
  it.each([
    ['Halle, Westf.', 'name: Halle (Westf.)'],
    ['Frankfurt, Oder', 'name: Frankfurt (Oder)'],
    ['Landau, Pfalz', 'name: Landau in der Pfalz'],
    ['Kempten', 'short_name: Kempten (Allgäu)'],
    ['Hamelin', 'alias: Hameln'],
    ['Köln Mülheim', 'name: Köln-Mülheim'],
    ['Berlin, Mitte', 'name: Berlin-Mitte'],
    ['Steinhuder Meer', 'name: Steinhuder Meer'],
    ['German Bight', 'alias: Deutsche Bucht'],
    ['Lake Constance', 'alias: Lake Constance'],
  ])('%s', (text, result) => {
    expect(read(text)).toBe(result);
  });
});

describe('reading what follows a comma or stands in brackets', () => {
  /** With 1302 and 1324 inhabitants, both in that district. */
  const RIEDEN_IN_OSTALLGAEU = 'name: Rieden, Ostallgäu | Rieden am Forggensee';

  it.each([
    ['a district', 'Neuenkirchen, Steinfurt', 'name: Neuenkirchen, Steinfurt'],
    ['a district by its long name', 'Rieden, Landkreis Ostallgäu', RIEDEN_IN_OSTALLGAEU],
    ['a district in English', 'Rieden, Mayen-Koblenz district', 'name: Rieden, Mayen-Koblenz'],
    ['a state', 'Friedberg, Hessen', 'name: Friedberg (Hessen)'],
    ['a state by its code', 'Friedberg, HE', 'short_name: Friedberg (Hessen)'],
    ['a state in English', 'Frankfurt, Hesse', 'short_name: Frankfurt am Main'],
    ['a state by an abbreviation', 'Halle, NRW', 'short_name: Halle (Westf.)'],
    ['the city of a quarter', 'Mülheim, Köln', 'name: Köln-Mülheim'],
    ['the city of a quarter in English', 'Kalk, Cologne', 'name: Köln-Kalk'],
    ['the state of a quarter', 'Neustadt, Dresden, Sachsen', 'name: Dresden-Neustadt'],
    ['Germany', 'Kiel, Germany', 'name: Kiel'],
    ['Deutschland', 'Ulm, Deutschland', 'name: Ulm'],
    ['DE', 'Ulm, DE', 'name: Ulm'],
    ['several at once', 'Neuenkirchen, Steinfurt, NRW, Germany', 'name: Neuenkirchen, Steinfurt'],
    ['a district in brackets', 'Neuenkirchen (Steinfurt)', 'name: Neuenkirchen, Steinfurt'],
    ['a state in brackets', 'Friedberg (Bayern)', 'name: Friedberg'],
    ['the city in brackets', 'Mülheim (Köln)', 'name: Köln-Mülheim'],
    ['brackets and a comma', 'Halle (Saale), Germany', 'name: Halle (Saale)'],
    ['a state after a long name', 'Weiden i.d. OPf., Bayern', 'name: Weiden i.d. OPf.'],
  ])('takes %s', (_, text, result) => {
    expect(read(text)).toBe(result);
  });

  it.each([
    ['a country', 'Freiburg, Schweiz', 'nothing: Freiburg is not in Schweiz'],
    ['another country', 'Hof, Österreich', 'nothing: Hof is not in Österreich'],
    ['a state it is not in', 'Kiel, Bayern', 'nothing: Kiel is not in Bayern'],
    ['a state without that name', 'Friedberg, Sachsen', 'nothing: Friedberg is not in Sachsen'],
    ['the second of two', 'Kiel, Germany, Europa', 'nothing: Kiel is not in Europa'],
    ['a country in brackets', 'Freiburg (Schweiz)', 'nothing: Freiburg is not in Schweiz'],
    ['a district without that name', 'Halle, Steinfurt', 'nothing: Halle is not in Steinfurt'],
  ])('finds nothing when %s follows', (_, text, result) => {
    expect(read(text)).toBe(result);
  });

  it('never takes the larger town when the part fits another one of the name', () => {
    expect(read('Frankfurt, Brandenburg')).toBe('short_name: Frankfurt (Oder)');
    expect(read('Münster, Bayern')).toBe('name: Münster, Donau-Ries');
    expect(read('Hof, Rheinland-Pfalz')).toBe('name: Hof, Westerwaldkreis');
  });

  it('puts a full name before a longer one when the district is given', () => {
    expect(read('Rieden, Ostallgäu')).toBe(RIEDEN_IN_OSTALLGAEU);
    expect(read('Neukirch, Bautzen')).toBe('name: Neukirch, Bautzen | Neukirch/Lausitz');
    expect(read('Bermersheim, Alzey-Worms')).toBe(
      'name: Bermersheim, Alzey-Worms | Bermersheim vor der Höhe',
    );
  });

  it.each(['Ulm,', 'Ulm, ', 'Ulm, ,', ',Ulm', 'Ulm ()'])('reads %j as Ulm', (text) => {
    expect(read(text)).toBe('name: Ulm');
  });
});

describe('leaving out what stands in front', () => {
  it.each([
    ['79098 Freiburg im Breisgau', 'Freiburg im Breisgau'],
    ['79098 Freiburg', 'Freiburg im Breisgau'],
    ['D-10115 Berlin', 'Berlin'],
    ['D 24103 Kiel', 'Kiel'],
    ['24103, Kiel', 'Kiel'],
    ['18055 Hansestadt Rostock', 'Rostock'],
    ['Stadt Köln', 'Köln'],
    ['Hansestadt Lübeck', 'Lübeck'],
    ['Lutherstadt Wittenberg', 'Wittenberg'],
    ['Landeshauptstadt Stuttgart', 'Stuttgart'],
    ['Universitätsstadt Marburg', 'Marburg'],
    ['Bundesstadt Bonn', 'Bonn'],
    ['Kreisstadt Olpe', 'Olpe'],
    ['Große Kreisstadt Freital', 'Freital'],
    ['Grosse Kreisstadt Freital', 'Freital'],
    ['Gemeinde Gauting', 'Gauting'],
    ['Markt Murnau', 'Murnau a. Staffelsee'],
    ['Flecken Bovenden', 'Bovenden'],
    ['Seebad Ahlbeck', 'Ahlbeck'],
    ['Ostseebad Binz', 'Binz'],
    ['Nordseebad Norderney', 'Norderney'],
    ['HANSESTADT STRALSUND', 'Stralsund'],
    ['Universitätsstadt Tübingen, Germany', 'Tübingen'],
  ])('%s is %s', (text, place) => {
    expect(placeRead(text)).toBe(place);
  });

  it('keeps a word that belongs to the name', () => {
    expect(read('Markt Schwaben')).toBe('name: Markt Schwaben');
    expect(read('Stadt Wehlen')).toBe('name: Stadt Wehlen');
    expect(read('Markt Indersdorf')).toBe('name: Markt Indersdorf');
    expect(read('Gemeinde Markt Schwaben')).toBe('name: Markt Schwaben');
  });

  // The first two would be other towns without the word, in Altötting and in Heilbronn.
  it.each([
    '91459 Markt Erlbach',
    '91478 Markt Nordheim',
    '85570 Markt Schwaben',
    '01829 Stadt Wehlen',
  ])('keeps it behind a postcode too: %s', (text) => {
    expect(read(text)).toBe(`name: ${text.slice(6)}`);
  });
});

describe('umlauts written as the bare vowel', () => {
  it.each([
    ['Munchen', 'München'],
    ['Dusseldorf', 'Düsseldorf'],
    ['Saarbrucken', 'Saarbrücken'],
    ['Koln-Porz', 'Köln-Porz'],
    ['Muritz', 'Müritz'],
    ['Dusseldorf, NRW', 'Düsseldorf'],
  ])('%s is %s', (text, place) => {
    const match = matchPlace(index, text);
    expect(match).toMatchObject({ by: 'spelling', found: 'place' });
    expect(placeRead(text)).toBe(place);
  });

  it('are not looked for when the text is a name as it stands, which points to the larger town', () => {
    // 15,160 and 315,293 inhabitants.
    expect(read('Munster')).toBe('name: Munster | Münster');
  });

  it('are listed beside the towns of the name when it is open', () => {
    // Fürth 128,497 and 10,568, Furth im Wald 9084, Furth 3586.
    expect(read('Furth')).toBe(
      'several: Fürth | Fürth, Bergstraße | Furth im Wald | Furth, Landshut',
    );
  });
});

describe('a municipality merged away', () => {
  it.each([
    ['Bomlitz', 'Bomlitz'],
    ['Heidesheim am Rhein', 'Heidesheim am Rhein'],
    ['55262 Heidesheim/Rhein', 'Heidesheim am Rhein'],
    ['Georgenthal, Thür. Wald', 'Georgenthal/Thür. Wald'],
    ['MOENCHENHOLZHAUSEN', 'Mönchenholzhausen'],
  ])('is still known: %s', (text, name) => {
    expect(read(text)).toBe(`merged: ${name}`);
  });

  it.each([
    ['Heidesheim', 'Heidesheim am Rhein'],
    ['Monchenholzhausen', 'Mönchenholzhausen'],
  ])('is still known: %s', (text, name) => {
    expect(read(text)).toBe(`merged: ${name}`);
  });

  it('is told from others by its state', () => {
    expect(read('Schlotheim, Thüringen')).toBe('merged: Schlotheim');
    expect(read('Schlotheim, Bayern')).toBe('nothing');
  });

  it('does not come before a municipality that has the name today', () => {
    // Karlsburg took in the old Karlsburg.
    expect(read('Karlsburg')).toBe('name: Karlsburg');
  });
});

describe('a name that several places have', () => {
  it.each([
    // Full name with more inhabitants than any that has it as its short name.
    ['Friedberg', 'name: Friedberg | Friedberg (Hessen)'],
    ['Essen', 'name: Essen | Essen (Oldenburg)'],
    ['Homburg', 'name: Homburg'],
    // A state.
    ['Brandenburg', 'name: Brandenburg | Brandenburg an der Havel'],
    ['Sachsen', 'name: Sachsen | Sachsen b. Ansbach'],
    ['Bavaria', 'alias: Bayern'],
    ['SH', 'alias: Schleswig-Holstein'],
    // One place of any kind.
    ['Wannsee', 'name: Berlin-Wannsee'],
    ['Harz', 'name: Landkreis Harz'],
    ['Porz', 'name: Köln-Porz'],
    ['Uckermark', 'name: Landkreis Uckermark'],
    // One far larger than all others.
    ['Frankfurt', 'short_name: Frankfurt am Main | Frankfurt (Oder)'],
    ['Freiburg', 'short_name: Freiburg im Breisgau | Freiburg (Elbe)'],
    [
      'Halle',
      'short_name: Halle (Saale) | Halle (Westf.) | Halle, Holzminden | Halle, Grafschaft Bentheim',
    ],
    ['Münster', 'name: Münster | Münster (Hessen) | Münster, Donau-Ries'],
    ['Schwerin', 'name: Schwerin | Schwerin, Dahme-Spreewald'],
    ['Weiden', 'short_name: Weiden i.d. OPf. | Weiden, Birkenfeld'],
    ['Hamm', 'name: Hamm | Hamm (Sieg) | Hamm am Rhein | Hamm, Eifelkreis Bitburg-Prüm'],
    // The word before the name says which.
    ['Würzburg', 'name: Würzburg | Landkreis Würzburg'],
    ['Landkreis Würzburg', 'name: Landkreis Würzburg'],
    ['Kreis Kleve', 'name: Landkreis Kleve'],
    ['Bremen', 'name: Bremen | Land Bremen'],
    ['Land Bremen', 'alias: Land Bremen'],
    ['Bundesland Hamburg', 'alias: Land Hamburg'],
    // A town and the water it lies on.
    ['Chiemsee', 'name: Chiemsee | Lake Chiemsee'],
    ['Tegernsee', 'name: Tegernsee | Lake Tegernsee'],
    ['Helgoland', 'name: Helgoland | Seegebiet Helgoland'],
  ])('%s is settled', (text, result) => {
    expect(read(text)).toBe(result);
  });

  it.each([
    // The largest town first, although it has 210,000 inhabitants, and the quarter of Augsburg last.
    [
      'Oberhausen',
      'several: Oberhausen, Oberhausen | Oberhausen, Neuburg-Schrobenhausen | Oberhausen, Weilheim-Schongau | Oberhausen bei Kirn | Oberhausen, Südliche Weinstraße | Oberhausen an der Nahe | Oberhausen an der Appel | Augsburg-Oberhausen',
    ],
    ['Mülheim', 'several: Mülheim an der Ruhr | Mülheim an der Mosel | Köln-Mülheim'],
    ['Plauen', 'several: Plauen, Vogtlandkreis | Dresden-Plauen'],
    ['Landau', 'several: Landau in der Pfalz | Landau a.d. Isar'],
    ['Bodensee', 'several: Bodensee, Göttingen | Lake Constance'],
    ['Heringsdorf', 'several: Heringsdorf, Vorpommern-Greifswald | Heringsdorf, Ostholstein'],
    ['Rothenburg', 'several: Rothenburg ob der Tauber | Rothenburg/O.L.'],
    [
      'Sankt Johann',
      'several: St. Johann, Reutlingen | Sankt Johann, Mayen-Koblenz | Sankt Johann, Mainz-Bingen',
    ],
    [
      'Neuenkirchen, Vorpommern-Greifswald',
      'several: Neuenkirchen bei Greifswald | Neuenkirchen bei Anklam',
    ],
    ['Mitte, Sachsen', 'several: Chemnitz-Mitte | Leipzig-Mitte'],
  ])('%s is never settled silently', (text, result) => {
    expect(read(text)).toBe(result);
  });

  it('Neustadt lists its 17 places, the largest town first and the quarter of Dresden last', () => {
    const match = matchPlace(index, 'Neustadt');
    if (match.found !== 'several') throw new Error(match.found);
    const names = match.candidates.map((place) => nameToSend(index, place));
    expect(names).toHaveLength(17);
    expect(names.slice(0, 3)).toEqual([
      'Neustadt an der Weinstraße',
      'Neustadt am Rübenberge',
      'Neustadt b. Coburg',
    ]);
    expect(names.at(-1)).toBe('Dresden-Neustadt');
  });

  it('is what 34 of the 517 towns with more than 25,000 inhabitants have for their usual name', () => {
    const towns = [...placesOf(index)].filter(
      ({ kind, population }) => kind === 'municipality' && population > 25_000,
    );
    expect(towns).toHaveLength(517);
    const open = towns.filter((town) => {
      const match = matchPlace(index, shortName(town.name) ?? town.name);
      return !(match.found === 'place' && match.place === town);
    });
    expect(open).toHaveLength(34);
  });
});

describe('the limits of the rule for one much larger town', () => {
  const town = (population: number, more: Partial<TownInput> = {}): TownInput => ({
    key: '09274126',
    name: 'Neuhausen',
    population,
    ...more,
  });
  const other = (population: number, more: Partial<TownInput> = {}): TownInput =>
    town(population, { district: 'Kelheim', key: '09273126', ...more });
  const third = (population: number, more: Partial<TownInput> = {}): TownInput =>
    town(population, { district: 'Cham', key: '09372126', ...more });

  /** The number of inhabitants of the place taken, or how it was left open. */
  const taken = (...towns: readonly TownInput[]): number | string => {
    const match = matchPlace(indexOf(...towns), 'Neuhausen');
    return match.found === 'place' ? match.place.population : match.found;
  };

  it.each<[string, readonly TownInput[], number | string]>([
    ['20,000 and a tenth', [town(20_000), other(2000)], 20_000],
    ['19,999 and hardly any', [town(19_999), other(1)], 'several'],
    ['20,000 and one more than a tenth', [town(20_000), other(2001)], 'several'],
    ['nine times', [town(90_000), other(10_000)], 'several'],
    ['ten times', [town(100_000), other(10_000)], 100_000],
    ['ten times one of two', [town(100_000), other(10_000), third(10_001)], 'several'],
    ['ten times both', [town(100_000), other(10_000), third(1)], 100_000],
    ['two of the same size', [town(50_000), other(50_000)], 'several'],
    ['no inhabitants in either', [town(0), other(0)], 'several'],
    [
      'a town known by its short name and a village of the full name',
      [town(20_000, { name: 'Neuhausen auf den Fildern' }), other(2000)],
      20_000,
    ],
    [
      'the same at nine times',
      [town(90_000, { name: 'Neuhausen auf den Fildern' }), other(10_000)],
      'several',
    ],
    [
      'a full name one inhabitant ahead of a short one',
      [town(1001), other(1000, { name: 'Neuhausen ob Eck' })],
      1001,
    ],
    [
      'a full name level with a short one',
      [town(1000), other(1000, { name: 'Neuhausen ob Eck' })],
      'several',
    ],
    [
      'two short names',
      [town(9000, { name: 'Neuhausen ob Eck' }), other(1, { name: 'Neuhausen am Rheinfall' })],
      'several',
    ],
    [
      'a quarter of another city, however large the town',
      [town(500_000), other(300_000, { name: 'Kelheim', quarters: ['Kelheim-Neuhausen'] })],
      'several',
    ],
    [
      'a quarter of its own',
      [town(900, { quarters: ['Neuhausen-Neuhausen', 'Neuhausen-Nord'] })],
      900,
    ],
  ])('%s', (_, towns, result) => {
    expect(taken(...towns)).toBe(result);
    expect(taken(...towns.toReversed())).toBe(result);
  });

  it('leaves a name open that a lake far away has, and settles it for a lake beside the town', () => {
    const settled = (key: string, name: string) =>
      matchPlace(indexOf(town(100_000, { key, name })), name).found;
    // Forggensee and Müritz are in Bavaria and Mecklenburg.
    expect(settled('09274126', 'Forggensee')).toBe('place');
    expect(settled('13071126', 'Forggensee')).toBe('several');
    expect(settled('13071126', 'Müritz')).toBe('place');
  });

  it('names all the others when it settles one', () => {
    const small = indexOf(town(300_000), other(100), third(30_000, { name: 'Neuhausen ob Eck' }));
    expect(describeMatch(small, matchPlace(small, 'Neuhausen'))).toBe(
      'name: Neuhausen | Neuhausen ob Eck | Neuhausen, Kelheim',
    );
  });
});

describe('written as people do', () => {
  it.each([
    ['Muenchen', 'München'],
    ['München', 'München'],
    ['Mu\u0308nchen', 'München'],
    ['Munich, Bavaria, Germany', 'München'],
    ['Köln–Porz', 'Köln-Porz'],
    ['St. Goar', 'Sankt Goar'],
    ['Frankfurt a.M.', 'Frankfurt am Main'],
    ['Frankfurt/Main', 'Frankfurt am Main'],
    ['Frankfurt an der Oder', 'Frankfurt (Oder)'],
    ['Weiden i.d.OPf.', 'Weiden i.d. OPf.'],
    ['Weiden in der Oberpfalz', 'Weiden i.d. OPf.'],
    ['Halle (Saale)', 'Halle (Saale)'],
    ['Halle/Saale', 'Halle (Saale)'],
    ['Garmisch Partenkirchen', 'Garmisch-Partenkirchen'],
    ['„Bad Tölz“', 'Bad Tölz'],
    ['"Bad Tölz"', 'Bad Tölz'],
    ['Muskau, Bad', 'Bad Muskau'],
    ['Kissingen, Bad, Bayern', 'Bad Kissingen'],
    ['Bad Homburg', 'Bad Homburg v.d. Höhe'],
    ['BAD HOMBURG VOR DER HÖHE', 'Bad Homburg v.d. Höhe'],
    ['GELSENKIRCHEN', 'Gelsenkirchen'],
    ['bad  nauheim', 'Bad Nauheim'],
    ['Kiel\n', 'Kiel'],
    ['Kiel\r\n', 'Kiel'],
    ['Königs\u00ADwinter', 'Königswinter'],
    ['Rothenburg o. d. Tauber', 'Rothenburg ob der Tauber'],
    ['Hannoversch Münden', 'Hann. Münden'],
  ])('%j is %s', (text, place) => {
    expect(placeRead(text)).toBe(place);
  });

  it.each([
    ['Bad Homburg v.d.H.', 'Bad Homburg v.d. Höhe'],
    ['Rothenburg o.d.T.', 'Rothenburg ob der Tauber'],
    ['Köln NRW', 'Köln'],
    ['Berlin Germany', 'Berlin'],
    ['Köln, Porz, Germany', 'Köln-Porz'],
    ['LK München', 'Landkreis München'],
    ['Lkr. Harz', 'Landkreis Harz'],
  ])('%j is %s', (text, place) => {
    expect(placeRead(text)).toBe(place);
  });

  it.each(['Wien', 'Zürich', '79098', '-', '', '   ', ',', '()', 'Atlantis', '.*', '%'])(
    '%j is no place',
    (text) => {
      expect(matchPlace(index, text)).toEqual({ found: 'nothing' });
    },
  );

  it.each(['__proto__', 'constructor', 'toString', 'Ulm, __proto__'])(
    '%j is no place either',
    (text) => {
      expect(matchPlace(index, text).found).toBe('nothing');
    },
  );
});

describe('suggestNames', () => {
  const suggest = (text: string, stations: readonly SynopticStation[] = []) =>
    suggestNames(index, stations, text);

  // DWD writes these towns without the river or region.
  it.each([
    ['Marburg an der Lahn', 'Marburg'],
    ['Hof/Saale', 'Hof'],
    ['Kehl am Rhein', 'Kehl'],
    ['Münster/Westf.', 'Münster'],
  ])('offers for %s the name without its river or region first', (text, name) => {
    expect(read(text)).toBe('nothing');
    expect(suggest(text)[0]).toBe(name);
  });

  it.each([
    ['Garmisch', ['Garmisch-Partenkirchen', 'Landkreis Garmisch-Partenkirchen']],
    ['Riem', ['München-Trudering-Riem']],
    ['Pasing', ['München-Pasing-Obermenzing']],
    ['Kissingen', ['Bad Kissingen', 'Landkreis Bad Kissingen']],
    // By the words, not by their order.
    ['Partenkirchen Garmisch', ['Garmisch-Partenkirchen', 'Landkreis Garmisch-Partenkirchen']],
  ])('offers for %s the names that contain it', (text, names) => {
    expect(suggest(text)).toEqual(names);
  });

  it('offers five at most, those that begin with the text first and the largest first among them', () => {
    // The five largest of all names in Bad.
    expect(suggest('Bad')).toEqual([
      'Bad Salzuflen',
      'Bad Homburg v.d. Höhe',
      'Bad Kreuznach',
      'Bad Oeynhausen',
      'Bad Vilbel',
    ]);
    // Rothenburg/O.L. has 4,600 inhabitants and Lahr/Schwarzwald 47,000.
    expect(suggest('Schwarzwald')[0]).toBe('Schwarzwald-Baar-Kreis');
    expect(suggest('Schwarzwald')).toHaveLength(5);
  });

  it('drops the part behind the comma when the whole finds none', () => {
    expect(suggest('Garmisch, Tirol')).toEqual([
      'Garmisch-Partenkirchen',
      'Landkreis Garmisch-Partenkirchen',
    ]);
  });

  it.each(['Wien', 'Garm', '', '---'])('offers nothing for %j', (text) => {
    expect(suggest(text)).toEqual([]);
  });

  it('adds stations that are no town', () => {
    const point = { latitude: 51.18, longitude: 8.49 };
    const stations = [
      { elevationM: 839, forecastId: 'mosmix:10427', name: 'Kahler Asten', point },
      { elevationM: 5, forecastId: 'mosmix:10046', name: 'Kiel', point },
    ];
    expect(suggest('Asten', stations)).toEqual(['Kahler Asten']);
    expect(suggest('Kiel', stations)).not.toContain('Kahler Asten');
  });
});

describe('names of stations', () => {
  /** Rows of `stationlist_synoptic_germany.csv`. */
  const stations: readonly SynopticStation[] = [
    ['Fichtelberg', '10578', 1213, 50.428295, 12.953583],
    ['Stötten', '10836', 733.76, 48.665587, 9.864791],
    ['Frankfurt/Main', '10637', 99.7, 50.025911, 8.521294],
    ['Sankt Peter-Ording', '10028', 4.88, 54.327907, 8.603056],
  ].map(([name, id, elevationM, latitude, longitude]) => ({
    elevationM: Number(elevationM),
    forecastId: `mosmix:${id}`,
    name: String(name),
    point: { latitude: Number(latitude), longitude: Number(longitude) },
  }));

  it.each([
    ['fichtelberg', 'Fichtelberg'],
    ['Stoetten', 'Stötten'],
    ['Stotten', 'Stötten'],
    ['Frankfurt am Main', 'Frankfurt/Main'],
    ['St. Peter Ording', 'Sankt Peter-Ording'],
  ])('%s finds %s', (text, name) => {
    expect(findStations(stations, text).map((station) => station.name)).toEqual([name]);
  });

  it('come with the parts of the text that the caller has to check', () => {
    expect(matchStations(stations, 'Fichtelberg, Sachsen')).toEqual({
      qualifiers: ['Sachsen'],
      stations: [stations[0]],
    });
    expect(matchStations(stations, 'Fichtelberg (Erzgebirge)')?.qualifiers).toEqual(['Erzgebirge']);
    expect(matchStations(stations, 'Fichtelberg')?.qualifiers).toEqual([]);
    expect(matchStations(stations, 'Fichtel')).toBeUndefined();
  });
});

describe('the cost of reading a text', () => {
  it.each<[string, (size: number) => string]>([
    ['text 1', (size) => 'Ulm,'.repeat(size / 4)],
    ['text 2', (size) => Array.from({ length: size / 8 }, (_, at) => `Ulm${at}`).join()],
    ['text 3', (size) => 'Ulm('.repeat(size / 4)],
    ['text 4', (size) => '7'.repeat(size)],
    ['text 5', (size) => `79098${' '.repeat(size)}`],
    ['text 6', (size) => 'Stadt '.repeat(size / 6)],
  ])('grows in step with the length of %s', (_, build) => {
    const small = indexOf({ key: '08421000', name: 'Ulm', population: 126_000 });
    expect(cpuGrowth((text) => void matchPlace(small, text), build)).toBeLessThan(IN_STEP);
  });
});
