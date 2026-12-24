/**
 * @fileoverview Files of current reports, with the columns, units and German names of one that DWD served on 24 December
 * 2026 for Hamburg airport.
 * @module tests/helpers/report-file
 */

/** Where the current reports of a point lie. Short codes are filled up with `_`. */
export const reportAddress = (code: string): string =>
  `opendata.dwd.de/weather/weather_reports/poi/${code.padEnd(5, '_')}-BEOB.csv`;

const COLUMNS = [
  ['cloud_cover_total', '%', 'Wolkenbedeckung'],
  ['daily_mean_of_temperature_previous_day', 'Grad C', 'mittlere Temperatur (vergangener Tag, 2m)'],
  ['depth_of_new_snow', 'cm', 'Neuschneehoehe'],
  ['dew_point_temperature_at_2_meter_above_ground', 'Grad C', 'Taupunkttemperatur (2m)'],
  ['diffuse_solar_radiation_last_hour', 'W/m2', 'Diffuse Strahlung (letzte Stunde)'],
  ['direct_solar_radiation_last_24_hours', 'W/m2', 'Direkte Strahlung (vergangene 24 Stunden)'],
  ['direct_solar_radiation_last_hour', 'W/m2', 'Direkte Strahlung (letzte Stunde)'],
  ['dry_bulb_temperature_at_2_meter_above_ground', 'Grad C', 'Temperatur (2m)'],
  ['evaporation/evapotranspiration_last_24_hours', 'mm', 'Evaporation (vergangene 24 Stunden)'],
  ['global_radiation_last_hour', 'W/m2', 'Globalstrahlung (letzte Stunde)'],
  ['global_radiation_past_24_hours', 'W/m2', 'Globalstrahlung (vergangene 24 Stunden)'],
  ['height_of_base_of_lowest_cloud_above_station', 'm', 'Wolkenuntergrenze'],
  ['horizontal_visibility', 'km', 'Sichtweite'],
  [
    'maximum_of_10_minutes_mean_of_wind_speed_for_previous_day',
    'km/h',
    'Maximalwind (vergangener Tag)',
  ],
  ['maximum_of_temperature_for_previous_day', 'Grad C', 'Maximumtemperatur (vergangener Tag, 2m)'],
  [
    'maximum_temperature_last_12_hours_2_meters_above_ground',
    'Grad C',
    'Maximumtemperatur (letzte 12 Stunden, 2m)',
  ],
  ['maximum_wind_speed_as_10_minutes_mean_during_last_hour', 'km/h', 'Maximalwind (letzte Stunde)'],
  ['maximum_wind_speed_during_last_6_hours', 'km/h', 'Windboen (letzte 6 Stunden)'],
  ['maximum_wind_speed_for_previous_day', 'km/h', 'Windboen (vergangener Tag)'],
  ['maximum_wind_speed_last_hour', 'km/h', 'Windboen (letzte Stunde)'],
  ['mean_wind_direction_during_last_10 min_at_10_meters_above_ground', 'Grad', 'Windrichtung'],
  ['mean_wind_speed_during last_10_min_at_10_meters_above_ground', 'km/h', 'Windgeschwindigkeit'],
  [
    'minimum_of_temperature_at_5_cm_above_ground_for_previous_day',
    'Grad C',
    'Minimumtemperatur (vergangener Tag, 5cm)',
  ],
  ['minimum_of_temperature_for_previous_day', 'Grad C', 'Minimumtemperatur (vergangener Tag, 2m)'],
  [
    'minimum_temperature_last_12_hours_2_meters_above_ground',
    'Grad C',
    'Minimumtemperatur (letzte 12 Stunden, 2m)',
  ],
  [
    'minimum_temperature_last_12_hours_5_cm_above_ground',
    'Grad C',
    'Minimumtemperatur (letzte 12 Stunden, 5cm)',
  ],
  ['past_weather_1', 'CODE_TABLE', 'vergangenes Wetter 1'],
  ['past_weather_2', 'CODE_TABLE', 'vergangenes Wetter 2'],
  ['precipitation_amount_last_24_hours', 'mm', 'Niederschlag (letzte 24 Stunden)'],
  ['precipitation_amount_last_3_hours', 'mm', 'Niederschlag (letzte 3 Stunden)'],
  ['precipitation_amount_last_6_hours', 'mm', 'Niederschlag (letzte 6 Stunden)'],
  ['precipitation_amount_last_hour', 'mm', 'Niederschlag (letzte Stunde)'],
  ['precipitation_last_12_hours', 'mm', 'Niederschlag (letzte 12 Stunden)'],
  ['present_weather', 'CODE_TABLE', 'aktuelles Wetter'],
  ['pressure_reduced_to_mean_sea_level', 'hPa', 'Druck (auf Meereshoehe)'],
  ['relative_humidity', '%', 'Relative Feuchte'],
  ['sea/water_temperature', 'Grad C', 'Wassertemperatur'],
  ['temperature_at_5_cm_above_ground', 'Grad C', 'Temperatur (5cm)'],
  ['total_snow_depth', 'cm', 'Schneehoehe'],
  ['total_time_of_sunshine_during_last_hour', 'min', 'Sonnenscheindauer (letzte Stunde)'],
  ['total_time_of_sunshine_past_day', 'h', 'Sonnenscheindauer (vergangener Tag)'],
] as const;

/** Short names for the columns that tests fill. */
const SHORT = {
  clouds: 'cloud_cover_total',
  dewPoint: 'dew_point_temperature_at_2_meter_above_ground',
  gust: 'maximum_wind_speed_last_hour',
  humidity: 'relative_humidity',
  pressure: 'pressure_reduced_to_mean_sea_level',
  rain: 'precipitation_amount_last_hour',
  snow: 'total_snow_depth',
  sunshine: 'total_time_of_sunshine_during_last_hour',
  temperature: 'dry_bulb_temperature_at_2_meter_above_ground',
  visibility: 'horizontal_visibility',
  weather: 'present_weather',
  wind: 'mean_wind_speed_during last_10_min_at_10_meters_above_ground',
  windFrom: 'mean_wind_direction_during_last_10 min_at_10_meters_above_ground',
} as const satisfies Record<string, (typeof COLUMNS)[number][0]>;

/** Values as the file has them, with decimal commas. One left out is `---`. */
export type ReportValues = Partial<Record<keyof typeof SHORT, string>>;

export interface Report extends ReportValues {
  /** Date and time in UTC, `2026-12-24T08:00`. */
  readonly at: string;
}

function toLine({ at, ...values }: Report): string {
  const [date = '', time = ''] = at.split('T');
  const [year = '', month = '', day = ''] = date.split('-');
  const byColumn = new Map(
    Object.entries(values).map(([name, value]) => [SHORT[name as keyof typeof SHORT], value]),
  );
  const fields = COLUMNS.map(([column]) => byColumn.get(column as never) ?? '---');
  return [`${day}.${month}.${year.slice(2)}`, time, ...fields].join(';');
}

/** A file. Reports are written in the order given, one as text as it stands. */
export function reportCsv(code: string, reports: readonly (Report | string)[]): string {
  const lines = [
    ['surface observations', 'Parameter description', ...COLUMNS.map(([name]) => name)].join(';'),
    [code.padEnd(5, '_'), 'Unit', ...COLUMNS.map(([, unit]) => unit)].join(';'),
    ['Datum', 'Uhrzeit (UTC)', ...COLUMNS.map(([, , german]) => german)].join(';'),
    ...reports.map((report) => (typeof report === 'string' ? report : toLine(report))),
  ];
  return `${lines.join('\n')}\n`;
}

export const reportAnswer = (code: string, ...reports: readonly (Report | string)[]): Response =>
  new Response(reportCsv(code, reports), { headers: { 'Content-Type': 'text/csv' } });
