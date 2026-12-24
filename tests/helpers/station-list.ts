/**
 * @fileoverview DWD's list of synoptic stations for tests: some of its rows as served on 23 December 2026.
 * @module tests/helpers/station-list
 */

export const STATION_LIST =
  'opendata.dwd.de/weather/weather_reports/stationlist_synoptic_germany.csv';

const HEADER =
  '#ID;wigosIdentifier;Kennung;Stationsname;Geraetetyp;Messnetz;von_Datum;Geog_Breite;Geog_Laenge;Stationshoehe;pressureLevel;pressureRefLevel;barometerLevel;barometerHeight;airtemp200Height;airtemp005Height;humidityHeight;watertempHeight;rainHeight;visibilityHeight;snowHeight;windHeight;sunHeight;radiationHeight;hasPyrano;cloudHeight';

/**
 * Three stations whose name is that of a town far away, three that are no town, and one with a row for each of its two
 * sets of instruments.
 */
export const STATION_ROWS = [
  '954;0-20000-0-10007;10007;UFS Deutsche Bucht;AWst Typ V (MILOS 500);15;24.08.1945;54.179583;7.458717;0.0;0;;0;0;;0.05;8;0.5;;8;;15;;;0;',
  '3015;0-20000-0-10393;10393;Lindenberg;AMDA II;15,320,526;01.04.1906;52.208489;14.118032;97.69;103.8;;103.8;6.11;2;0.05;2;;1;2.5;2.3;10.4;;12.8;657;1.55',
  '722;0-20000-0-10453;10453;Brocken;AMDA II;15,16,320,526;01.01.1836;51.798615;10.61828;1134.68;1151.68;850.0;1151.68;17;22.8;0.05;22.8;;2;23;2.3;27;;;0;23',
  '1358;0-20000-0-10578;10578;Fichtelberg;AMDA II;15,16,320,526;01.08.1890;50.428295;12.953583;1213.0;1213.44;850.0;1213.44;0.44;2;0.05;2;;2;2.5;2.3;29;;21;657;1.55',
  '4887;0-20000-0-10836;10836;Stötten;MODES H;15,320;01.10.1945;48.665587;9.864791;733.76;734.68;;734.68;0.92;2;0.05;2;;1.5;2.5;2.3;12;;;0;1.55',
  '5792;0-20000-0-10961;10961;Zugspitze;AMDA II;15,320;19.07.1900;47.421037;10.984761;2956.0;2960.2;700.0;2960.2;4.2;10.13;0.05;10.13;;;10;;15.45;9.77;10.25;0;10.05',
  '5792;0-20000-0-10961;10961;Zugspitze;AMDA II;15,320;19.07.1900;47.421037;10.984761;2956.0;2960.2;700.0;2960.2;4.2;10.13;0.05;10.13;;;10;;15.45;9.77;9.76;0;10.05',
] as const;

/** The list with these rows, or with all of {@link STATION_ROWS}. */
export const stationListAnswer = (rows: readonly string[] = STATION_ROWS): Response =>
  new Response(`${[HEADER, ...rows].join('\n')}\n`, { headers: { 'Content-Type': 'text/csv' } });

/** A row for a station that DWD does not have. */
export const stationRow = ({
  id = '99999',
  latitude,
  longitude,
  name,
}: {
  readonly id?: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly name: string;
}): string =>
  `${Number(id)};0-20000-0-${id};${id};${name};AMDA II;15;01.01.1990;${latitude};${longitude};500.0;500;;500;0;2;0.05;2;;1;2.5;2.3;10;;;0;1.55`;
