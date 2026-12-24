/**
 * @fileoverview Station ids as callers read and write them. DWD numbers its climate stations and its forecast points
 * separately, and the numbers overlap, so an id names its system: `cdc:1443`, `mosmix:10803`.
 * @module services/stations/station-ids
 */

/** `cdc` is the climate archive, `mosmix` the forecast and the current reports. */
export type StationSystem = 'cdc' | 'mosmix';

/** What an id from a caller says. `system` is absent for a number without a prefix, which may belong to either. */
export interface ParsedStationId {
  readonly code: string;
  readonly system?: StationSystem;
}

const STATION_ID = /^(?:(cdc|mosmix) ?: ?)?([a-z0-9]{1,5})$/;
const CLIMATE_NUMBER = /^\d{1,5}$/;

/** `cdc:1443` for `1443` and `01443`: DWD pads the number in file names only. */
export function climateStationId(number: number | string): string {
  return `cdc:${Number(number)}`;
}

/** `mosmix:10803`. Codes keep their leading zeros and may start with a letter. */
export function forecastPointId(code: string): string {
  return `mosmix:${code}`;
}

/** The part after the prefix: the number DWD's climate servers use, or the code in the names of forecast files. */
export function stationCode(id: string): string {
  return id.slice(id.indexOf(':') + 1);
}

/** The number of a climate station as the names of its data files have it, in five digits. */
export function fileNumber(id: string): string {
  return stationCode(id).padStart(5, '0');
}

/** A point's code as its current reports have it, filled up with `_` to five characters. */
export function reportCode(id: string): string {
  return stationCode(id).padEnd(5, '_');
}

/**
 * Reads an id in any case, with or without prefix and padding.
 * @returns `undefined` when the text has the form of neither system
 */
export function parseStationId(text: string): ParsedStationId | undefined {
  const match = STATION_ID.exec(text.trim().toLowerCase());
  const code = match?.[2]?.toUpperCase();
  if (!code) return;
  if (match?.[1] === 'mosmix') return { code, system: 'mosmix' };
  if (match?.[1] === 'cdc') return CLIMATE_NUMBER.test(code) ? { code, system: 'cdc' } : undefined;
  return { code };
}

/** Whether a code can be a climate station's number. */
export function isClimateNumber(code: string): boolean {
  return CLIMATE_NUMBER.test(code);
}
