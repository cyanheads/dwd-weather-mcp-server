/**
 * @fileoverview Villages, quarters and sites that DWD's lists of places lack and its climate stations are named after:
 * `Westerland`, `Rostock-Warnemünde`, `Todtnau-Todtnauberg`. The list of stations is no gazetteer: it knows a name only
 * where a station stands or once stood.
 * @module services/places/local-names
 */

import type { ClimateStation } from '@/services/stations/station-index.js';
import { distanceKm } from './geo-point.js';
import { MOST_WORDS, type Reading, readText } from './match-place.js';
import { bareVowelKey, placeKey, shortName } from './normalize-name.js';

type ClimateStations = ReadonlyMap<string, ClimateStation>;
/** One station for each place of a name, by the key of the name, or by its bare vowels where no name is written so. */
type LocalNames = ReadonlyMap<string, readonly ClimateStation[]>;

/** Kilometres up to which stations of one name stand in one place. Namesakes lie at least 16 km apart. */
const ONE_PLACE_KM = 10;

const localNames = new WeakMap<ClimateStations, LocalNames>();

/** Worked out once for each list DWD writes, which takes a tenth of a second. */
function namesIn(stations: ClimateStations): LocalNames {
  let names = localNames.get(stations);
  if (!names) {
    names = readNames(stations);
    localNames.set(stations, names);
  }
  return names;
}

function readNames(stations: ClimateStations): LocalNames {
  const written = new Map<string, Set<ClimateStation>>();
  const bare = new Map<string, Set<ClimateStation>>();
  for (const station of stations.values()) {
    for (const name of namesOf(station)) {
      addTo(written, placeKey(name), station);
      addTo(bare, bareVowelKey(name), station);
    }
  }
  // `Buchenbach` is not Büchenbach while a place is written so.
  const byKey = new Map<string, readonly ClimateStation[]>();
  for (const [key, sharing] of written) byKey.set(key, toPlaces(sharing));
  for (const [key, sharing] of bare) {
    if (!byKey.has(key)) byKey.set(key, toPlaces(sharing));
  }
  return byKey;
}

function addTo<V>(sets: Map<string, Set<V>>, key: string, value: V): void {
  const set = sets.get(key);
  if (set) set.add(value);
  else sets.set(key, new Set([value]));
}

/** What stands between the name of a town and a hyphen that belongs to another: `Marlow b. Ribnitz-Damgarten`. */
const NAMES_ANOTHER = / (?:b\.|bei |Kr\.|Kreis )/;

/** The names a station gives to where it stands: its own, and each part behind a hyphen, also without a river. */
function namesOf({ name }: ClimateStation): ReadonlySet<string> {
  // What DWD adds in brackets tells the stations of one place apart: ` (Ph)`, ` (AGRAR)`.
  const bracket = name.endsWith(')') ? name.lastIndexOf('(') : -1;
  const plain = bracket > 0 ? name.slice(0, bracket).trimEnd() : name;
  const names = [plain];
  for (let at = plain.indexOf('-'); at > 0; at = plain.indexOf('-', at + 1)) {
    if (NAMES_ANOTHER.test(plain.slice(0, at))) break;
    names.push(plain.slice(at + 1));
  }
  return new Set([name, ...names.flatMap((form) => [form, shortName(form) ?? form])]);
}

/** One station for each place: the one with the newest site, then the one with the shorter name. */
function toPlaces(stations: Iterable<ClimateStation>): ClimateStation[] {
  const places: [ClimateStation, ...ClimateStation[]][] = [];
  for (const station of stations) {
    const place = places.find(([first]) => distanceKm(first.point, station.point) <= ONE_PLACE_KM);
    if (place) place.push(station);
    else places.push([station]);
  }
  return places.map((place) =>
    place.reduce((best, station) => (isBetterKnown(station, best) ? station : best)),
  );
}

const lastDay = ({ sites }: ClimateStation): string =>
  sites
    .map(({ to }) => to)
    .sort()
    .at(-1) ?? '';

function isBetterKnown(station: ClimateStation, best: ClimateStation): boolean {
  const [last, bestLast] = [lastDay(station), lastDay(best)];
  return last === bestLast ? station.name.length < best.name.length : last > bestLast;
}

/**
 * The names, by `placeKey`, of municipalities with fewer than 5,000 inhabitants that a climate station far away has as
 * well: `Norddeich` is a village in Dithmarschen and the ferry port of Norden. Only these need the list of climate
 * stations to answer for a municipality, and a name missing here costs no more than the remark about the other place.
 */
export const NAMES_SHARED_WITH_VILLAGES: ReadonlySet<string> = new Set(
  'adorf, albertshofen, allenbach, alsbach, alsleben, altenhagen, altenthann, althuette, anhausen, baek, baruth, beckedorf, berka, berkenbrueck, biberbach, biburg, biebrich, biendorf, binswangen, blankenbach, blumenthal, bockhorst, boesdorf, born, brand, brauweiler, bredenbek, breesen, breitenau, breitenbach, breitingen, bretzenheim, bruchhausen, brueck, brunnen, brunow, buchenberg, buchet, buchhorst, buedesheim, buelow, buergel, burgstall, butzow, cronenberg, dachsberg, dalldorf, dambeck, denklingen, diesdorf, dietersheim, dittersdorf, doernberg, dreis, egestorf, eich, eichen, eisenbach, elbingerode, eldena, ellingshausen, embsen, ensheim, enzen, erlau, erlbach, eschach, essel, falkenhagen, feldberg, forstwald, frankenstein, fredeburg, freienhagen, friedrichswalde, fuchsstadt, gablenz, garlstorf, garstedt, geismar, gemuend, gernrode, gersdorf, gladbach, goeldenitz, goellnitz, goettin, goldbeck, graben, graefendorf, grafenberg, granzin, grieben, grischow, grossnaundorf, gruenbach, grumbach, haina, hallenberg, halsbach, hambach, handorf, harscheid, harthausen, hartheim, haste, hattorf, heessen, heidmoor, heiligenstadt, helmstadt, helmstorf, heuchlingen, hintersee, hirschbach, hirzenhain, hoefen, hohenkirchen, hohenroth, hohn, hohndorf, hohne, hollenstedt, holzbach, holzdorf, holzen, holzhausen, hoppstaedten, horn, hornberg, hundelshausen, hundsbach, ingersleben, isenburg, jugenheim, kampen, kappel, karlsdorf, karsdorf, kemnitz, klausdorf, kobrow, krauthausen, krempel, kruemmel, kuehren, kummerow, laar, langendorf, langenhorn, langenthal, langscheid, lanze, lauter, lengfeld, lindach, list, luebberstedt, mackenrode, mark, markersdorf, merkendorf, mesenich, meyenburg, michelfeld, midlum, mittelstetten, moersbach, moosbach, muehlberg, nack, nassau, naundorf, nellingen, nenndorf, neuerburg, neuhaeusel, neundorf, norddeich, nussbach, oberau, oberheimbach, oberried, oberrieden, oberschwarzach, odernheim, oelsen, offingen, ollendorf, osterfeld, osterrade, osterwald, ostheim, ottenstein, otterbach, peissen, petersdorf, pfaffenhausen, rabenstein, raetzlingen, rauschenberg, rauschwitz, reher, rehlingen, reitzenhain, retzow, reute, rheinhausen, ried, roden, roebel, rommersheim, rosenau, rothenstein, roxheim, sandberg, schapen, scheid, scheuern, schlierbach, schoenbrunn, schoenermark, schoenhagen, schonach, schuby, schwanheim, schweighausen, seeburg, seehof, selbach, selbitz, soellingen, sonnenberg, spessart, stapel, steinhausen, steinhoefel, stemmen, strassberg, stromberg, stubben, sundhausen, tautenhain, techentin, thalhausen, thundorf, ulrichstein, vogelsang, volkerode, vorwerk, weidenthal, weitendorf, wellen, wendorf, werben, westerholt, westhofen, wieck, wiersdorf, wiesenfeld, wilhelmsburg, winkel, winningen, winterborn, wittorf, wolken, wollin, wueschheim, ziegenhain'.split(
    ', ',
  ),
);

/** The places called `name`, each by a climate station in it. DWD's lists of places may have some of them too. */
export const findLocalPlaces = (
  stations: ClimateStations,
  name: string,
): readonly ClimateStation[] => namesIn(stations).get(placeKey(name)) ?? [];

/**
 * The ways to read a text as a local name. After the usual ones, the municipality may stand in front of the name or
 * behind it without a comma: `Sylt-Westerland`, `Rostock Warnemünde`, `Keitum auf Sylt`.
 */
export function readLocalText(text: string): Reading[] {
  const readings = readText(text);
  return [...readings, ...readings.flatMap(splitMunicipality)];
}

function splitMunicipality({ name, qualifiers }: Reading): Reading[] {
  const gaps = Array.from(name.matchAll(/[\s/-]+/g), ({ 0: gap, index }) => ({
    behind: name.slice(index + gap.length),
    front: name.slice(0, index),
  }));
  if (gaps.length >= MOST_WORDS) return [];
  // As a part, so that `auf Sylt` is `Sylt`.
  const areaIn = (part: string): string => placeKey(part, 'part');
  return [
    ...gaps.map(({ behind, front }) => ({
      name: behind,
      qualifiers: [areaIn(front), ...qualifiers],
    })),
    ...gaps.map(({ behind, front }) => ({
      name: front,
      qualifiers: [areaIn(behind), ...qualifiers],
    })),
  ];
}
