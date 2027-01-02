/**
 * @fileoverview Output blocks shared by the station climate tools: the station used, how complete its record is, doubtful
 * values, station moves and what counts as a day.
 * @module mcp-server/tools/schemas/climate-output
 */

import { z } from '@cyanheads/mcp-ts-core';

/** A position and height, as every tool that lists stations or points gives them. */
export const latitude = z.number().describe('Latitude, decimal degrees.');
export const longitude = z.number().describe('Longitude, decimal degrees.');
export const elevation = z.number().describe('Height above sea level in metres.');

/** DWD's rating of a value in a ranking. */
export const rankedQualityFields = {
  quality_flag: z
    .number()
    .optional()
    .describe(
      'DWD quality flag, such as 3 for confirmed; dwd_list_reference with topic quality explains them. Absent when DWD gave none.',
    ),
  quality_level: z
    .number()
    .optional()
    .describe(
      'DWD control level, 1 (formal check only) to 10 (finished). Values up to 1980 reach 5 at best. Absent when DWD gave none.',
    ),
};

const baseAlternativeFields = {
  id: z.string().describe('Station id with its prefix.'),
  name: z.string().describe('Station name as DWD writes it.'),
  distance_km: z.number().describe('Distance in kilometres.'),
  elevation_m: elevation,
};

const baseStationFields = {
  id: z.string().describe('Station id with its prefix, such as cdc:1443.'),
  name: z.string().describe('Station name as DWD writes it.'),
  state: z.string().optional().describe('Federal state, in German.'),
  latitude,
  longitude,
  elevation_m: elevation,
  distance_km: z
    .number()
    .optional()
    .describe('Distance from the place or coordinates sent, in kilometres.'),
  chosen_because: z.string().describe('Why this station was used.'),
};

/** The station the values come from. */
export const stationOutput = z
  .object({
    ...baseStationFields,
    alternatives: z
      .array(
        z
          .object({
            ...baseAlternativeFields,
            first: z.string().describe('First date of its record of the element.'),
            last: z.string().describe('Last date of its record of the element.'),
          })
          .describe('Another station that has the element.'),
      )
      .describe('Other stations to pass as station_id, empty when none.'),
  })
  .describe('The station used, and others that could serve instead.');

/**
 * The station block for `dwd_get_observations`, where dateless station lists (modelled daily soil)
 * omit `first` and `last` on alternatives.
 */
export const observationStationOutput = z
  .object({
    ...baseStationFields,
    alternatives: z
      .array(
        z
          .object({
            ...baseAlternativeFields,
            first: z
              .string()
              .optional()
              .describe(
                'First date of its record of the element. Absent when DWD lists stations without dates.',
              ),
            last: z
              .string()
              .optional()
              .describe(
                'Last date of its record of the element. Absent when DWD lists stations without dates.',
              ),
          })
          .describe('Another station that has the element.'),
      )
      .describe('Other stations to pass as station_id, empty when none.'),
  })
  .describe('The station used, and others that could serve instead.');

/** How much of a period a record fills. */
export const coverageOutput = z
  .object({
    first: z.string().describe('First date or time with a value.'),
    last: z.string().describe('Last date or time with a value.'),
    expected: z
      .number()
      .describe(
        'Values a complete record would have. Of hourly sunshine only the hours that end at 03:00 to 20:00 UTC count, here and in present and missing.',
      ),
    present: z.number().describe('Values the record has.'),
    gap_count: z.number().describe('Number of gaps, those not listed included.'),
    gaps: z
      .array(
        z
          .object({
            from: z.string().describe('First missing date or time.'),
            to: z.string().describe('Last missing date or time.'),
            missing: z.number().describe('Number of missing values.'),
          })
          .describe('One run of missing values.'),
      )
      .describe('The 20 longest gaps, in time order.'),
  })
  .describe('How complete the record is over the period.');

/** One value DWD objected to. A tool that covers many stations extends it with the station. */
export const doubtfulValueOutput = z
  .object({
    date: z.string().describe('Date of the value.'),
    value: z.number().describe('The doubtful value, in the unit of the result.'),
    quality_flag: z
      .number()
      .describe('DWD quality flag: 5 is objected to, 7 is formally objected to.'),
    quality_level: z
      .number()
      .optional()
      .describe('DWD control level, 1 (formal check only) to 10 (finished).'),
  })
  .describe('A value left out of the ranking because DWD objected to it.');

export const doubtfulCountOutput = z
  .number()
  .describe('Number of doubtful values that would rank on this page. At most 20 are listed.');

/** Codes on one value. The page explains them in quality_legend. */
export const qualityOutput = z
  .object({
    flag: z.number().optional().describe('DWD quality flag. Absent when DWD gave none.'),
    level: z.number().optional().describe('DWD control level. Absent when DWD gave none.'),
  })
  .describe('How DWD rates the value.');

const qualityCode = z
  .object({
    code: z.number().describe('Code shown on a value.'),
    text: z.string().describe('Meaning of the code, or “not explained by DWD”.'),
  })
  .describe('One DWD code and its meaning.');

/** Flags and levels can use the same number with different meanings. */
export const qualityLegendOutput = z
  .object({
    flags: z.array(qualityCode).describe('Quality flags on this page, empty if none.'),
    levels: z.array(qualityCode).describe('Control levels on this page, empty if none.'),
  })
  .optional()
  .describe('Meanings of the codes in quality. Absent when no codes are shown on this page.');

/** Where the station stood, for a request that spans more than one location. */
export const relocationsOutput = z
  .array(
    z
      .object({
        from: z.string().describe('First day at this location.'),
        to: z.string().describe('Last day at this location.'),
        latitude,
        longitude,
        elevation_m: elevation,
      })
      .describe('One location of the station.'),
  )
  .describe('Locations of the station within the period, empty when it did not move.');

/** What a daily value covers. */
export const dayDefinitionsOutput = z
  .array(
    z
      .object({
        from: z.string().describe('First date the definition holds.'),
        to: z.string().describe('Last date the definition holds.'),
        text: z
          .string()
          .describe('The definition in German, as DWD gives it. FT is the day after.'),
        covers: z
          .string()
          .optional()
          .describe('The same in English. Absent when the German text has an unknown form.'),
      })
      .describe('One definition of a day.'),
  )
  .describe('Which hours a daily value covers, by period.');
