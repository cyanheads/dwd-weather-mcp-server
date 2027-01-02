/**
 * @fileoverview `dwd_get_weather`: the current report, the forecast for up to 10 days and the number of official
 * warnings for a place in Germany, or the forecast for coordinates anywhere DWD has a forecast point.
 * @module mcp-server/tools/definitions/get-weather.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { type Deadline, startDeadline } from '@/services/dwd/deadline.js';
import {
  hasReason,
  isUpstreamFailure,
  locationOrStationMissing,
  stationNotFound,
} from '@/services/dwd/dwd-errors.js';
import { findCurrentReport } from '@/services/forecast/current-report.js';
import { RAIN_CHANCE_WINDOW, summarizeDays } from '@/services/forecast/daily-summary.js';
import { calendarAt } from '@/services/forecast/day-calendar.js';
import { type FireDangerResult, findFireDanger } from '@/services/forecast/fire-danger.js';
import { missingHours, readWindow, selectHours } from '@/services/forecast/hourly-window.js';
import {
  type ChosenForecast,
  FARTHEST_KM,
  findNearestForecast,
  getRequestedForecast,
} from '@/services/forecast/nearest-forecast.js';
import { distanceKm } from '@/services/places/geo-point.js';
import {
  type LocationQuery,
  type PointAnywhere,
  resolvePointAnywhere,
} from '@/services/places/resolve-location.js';
import { type ChoicePlace, roundKm } from '@/services/stations/choose-station.js';
import { type ForecastPlace, findForecastPlace } from '@/services/stations/find-station.js';
import type { ForecastPoint } from '@/services/stations/forecast-points.js';
import type { ClimateStation } from '@/services/stations/station-index.js';
import { toBerlinIso } from '@/services/time/berlin-time.js';
import { parseDateRange } from '@/services/time/date-input.js';
import { getWarningSummary, type WarningSummary } from '@/services/warnings/warning-summary.js';
import { fact, factList, inline, joinBlocks, renderTable } from '../render/markdown.js';
import { addNotice, noticeTrailer, refreshNotice, refreshNotices } from '../render/notice.js';
import { renderAttribution, renderResolved } from '../render/result-blocks.js';
import { attributionOutput, dataAttribution } from '../schemas/attribution.js';
import { elevation } from '../schemas/climate-output.js';
import { applyLimit, limitInput } from '../schemas/limit-input.js';
import { locationInput, readLocation, stationIdInput } from '../schemas/location-input.js';
import { resolvedOutput } from '../schemas/resolved-output.js';
import { enumText, optionalText } from '../schemas/text-input.js';

const NAME = 'dwd_get_weather';
const MOST_DAYS = 10;
/** A forecast point this far above or below a place gets a notice. */
const NOTABLE_METRES = 300;

const DETAILS = ['daily', 'hourly'] as const;
const INCLUDES = ['fire_danger'] as const;

/** A value DWD does not always give. */
const value = (description: string) => z.number().optional().describe(description);
const fireDangerLevel = (description: string) =>
  z.literal([1, 2, 3, 4, 5]).optional().describe(description);

const forecastConditions = z
  .object({
    code: z
      .number()
      .describe(
        "Code of the forecast's own table (WMO 4677), listed by dwd_list_reference with topic weather_codes.",
      ),
    text: z.string().describe('The weather in words. Without rain, snow or fog, how cloudy it is.'),
  })
  .optional();

const currentOutput = z
  .object({
    station: z
      .object({
        id: z.string().describe('Station id, such as mosmix:10803.'),
        name: z.string().describe('Station name as DWD writes it.'),
        distance_km: z.number().describe('Distance from the place in kilometres.'),
        elevation_m: elevation,
      })
      .describe('The station that sent the report.'),
    observed_at: z.string().describe('Time of the report, ISO 8601.'),
    age_minutes: z.number().describe('Minutes since the report.'),
    temperature_c: z.number().describe('Air temperature in °C.'),
    dew_point_c: value('Dew point in °C.'),
    humidity_pct: value('Relative humidity in %.'),
    wind_speed_kmh: value('Mean wind of the last 10 minutes in km/h.'),
    wind_gust_kmh: value('Strongest gust of the last hour in km/h.'),
    wind_direction_deg: value('Direction the wind comes from, in degrees: 90 is east.'),
    precipitation_1h_mm: value('Rain and melted snow of the last hour in mm.'),
    pressure_msl_hpa: value('Air pressure reduced to sea level, in hPa.'),
    cloud_cover_pct: value('Share of the sky covered by clouds, in %. Absent in fog.'),
    visibility_km: value('Visibility in km.'),
    snow_depth_cm: value('Snow on the ground in cm.'),
    sunshine_1h_min: value('Sunshine of the last hour in minutes.'),
    conditions: z
      .object({
        code: z
          .number()
          .describe(
            "Code of the reports' own table, 1 to 31, listed by dwd_list_reference with topic weather_codes.",
          ),
        text: z.string().describe('The weather in words.'),
      })
      .optional()
      .describe('Weather at the time of the report.'),
  })
  .nullable()
  .describe(
    'The latest report of the nearest station that has sent a temperature in the last 2 hours, or of one up to 10 km farther away when only that one says what the weather is. null when none of the 3 stations tried within 60 km has one.',
  );

const pointOutput = z
  .object({
    id: z.string().describe('Id of the forecast point, such as mosmix:10803.'),
    name: z.string().describe('Name of the forecast point as DWD writes it.'),
    distance_km: z
      .number()
      .optional()
      .describe(
        'Distance in kilometres from the place, or from the climate station sent as station_id. Absent when only a forecast point was sent.',
      ),
    elevation_m: elevation,
    chosen_because: z.string().describe('Why this point was used.'),
    alternatives: z
      .array(
        z
          .object({
            id: z.string().describe('Id of the forecast point.'),
            name: z.string().describe('Name of the forecast point as DWD writes it.'),
            distance_km: z.number().describe('Distance in kilometres.'),
            elevation_m: elevation,
          })
          .describe('Another forecast point nearby.'),
      )
      .describe('Other points to pass as station_id, empty when none.'),
  })
  .describe('The point the forecast is made for.');

const dayOutput = z
  .object({
    date: z.string().describe('Calendar day in timezone, YYYY-MM-DD.'),
    hours_covered: z.number().describe('Hours of the day the forecast has.'),
    hours_in_day: z.number().describe('Hours the day has: 23 or 25 when the clocks change.'),
    temperature_max_c: value(
      'Highest temperature in °C, for 06:00 to 18:00 UTC. Far from Germany, the highest hourly value of the day.',
    ),
    temperature_min_c: value(
      'Lowest temperature in °C, for 18:00 UTC the day before to 06:00 UTC. Far from Germany, the lowest hourly value of the day.',
    ),
    ground_temperature_min_c: value(
      'Lowest hourly temperature 5 cm above the ground across the hours covered of the calendar day, in °C; unlike temperature_min_c, this covers the calendar day rather than 18:00 to 06:00 UTC.',
    ),
    precipitation_mm: value('Rain and melted snow of the hours covered, in mm.'),
    snow_mm: value(
      'Share of precipitation_mm falling as snow, as water equivalent in mm (not snow depth in cm).',
    ),
    precipitation_probability_pct: value(
      'Chance of rain or snow in %, for the hours and amount in precipitation_probability_window.',
    ),
    wind_speed_max_kmh: value('Strongest hourly wind in km/h.'),
    wind_gust_max_kmh: value('Strongest gust in km/h.'),
    sunshine_hours: value('Hours of sunshine.'),
    global_radiation_wh_m2: value('Global solar radiation of the hours covered, in Wh/m².'),
    cloud_cover_mean_pct: value('Mean cloud cover in %.'),
    conditions: forecastConditions.describe('The most important weather of the day.'),
  })
  .describe('One day. A field is absent when DWD has no value for part of the day.');

const hourOutput = z
  .object({
    time: z
      .string()
      .describe('ISO 8601. Sums, gusts, sunshine and chances cover the hour that ends here.'),
    temperature_c: value('Air temperature in °C.'),
    ground_temperature_c: value('Temperature 5 cm above the ground in °C.'),
    dew_point_c: value('Dew point in °C.'),
    precipitation_mm: value('Rain and melted snow in mm.'),
    snow_mm: value(
      'Share of precipitation_mm falling as snow, as water equivalent in mm (not snow depth in cm).',
    ),
    precipitation_probability_pct: value('Chance of more than 0.1 mm, in %.'),
    wind_speed_kmh: value('Wind in km/h.'),
    wind_gust_kmh: value('Strongest gust in km/h.'),
    wind_direction_deg: value('Direction the wind comes from, in degrees: 90 is east.'),
    cloud_cover_pct: value('Cloud cover in %.'),
    sunshine_min: value('Sunshine in minutes.'),
    global_radiation_wh_m2: value('Global solar radiation in Wh/m².'),
    pressure_msl_hpa: value('Air pressure reduced to sea level, in hPa.'),
    visibility_km: value('Visibility in km.'),
    conditions: forecastConditions.describe('Weather at this time.'),
  })
  .describe('One hour. A field is absent when DWD has no value.');

const fireDangerOutput = z
  .object({
    station: z
      .object({
        id: z.string().describe('Climate station id, such as cdc:3015.'),
        name: z.string().describe('Station name as DWD writes it.'),
        distance_km: z.number().describe('Distance from the place in kilometres.'),
        elevation_m: elevation,
      })
      .describe('The DWD fire-danger station the forecast is for.'),
    issued_at: z
      .string()
      .describe(
        'When DWD issued the forecast, ISO 8601 in Europe/Berlin time (the earlier time when woodland and grassland differ).',
      ),
    days: z
      .array(
        z
          .object({
            date: z.string().describe('Calendar day in Europe/Berlin, YYYY-MM-DD.'),
            woodland: fireDangerLevel(
              'Forest fire danger level (WBI): 1 very low, 2 low, 3 moderate, 4 high, 5 very high. Meteorological danger potential, not a forest-entry ban. Absent when DWD gives no value or woodland could not be read.',
            ),
            grassland: fireDangerLevel(
              'Grassland fire danger level (GLFI): 1 very low, 2 low, 3 moderate, 4 high, 5 very high. Meteorological danger potential for dry open grassland, not a fire ban. Absent when DWD gives no value or grassland could not be read.',
            ),
          })
          .describe('One day of fire danger levels.'),
      )
      .describe('One row per calendar day from today, up to 7 days from issue and sliced to days.'),
  })
  .optional()
  .describe(
    'Forest and grassland fire danger forecast in Germany (levels 1 very low to 5 very high; meteorological potential, not a forest-entry ban). Only with include fire_danger; absent outside Germany or when unavailable.',
  );

const outputSchema = z.object({
  resolved: resolvedOutput,
  current: currentOutput,
  current_unavailable_reason: z
    .string()
    .optional()
    .describe('Why current is null. Absent otherwise.'),
  forecast: z
    .object({
      point: pointOutput,
      issued_at: z.string().describe('When DWD made the forecast, ISO 8601.'),
      valid_until: z.string().describe('Last hour of the forecast, ISO 8601.'),
      timezone: z
        .string()
        .describe(
          'Time zone of the days and of all times: Europe/Berlin, or for points far from Germany an offset such as UTC+09:00.',
        ),
      precipitation_probability_window: z
        .string()
        .describe('Hours and amount that the chance of rain of a day stands for.'),
      daily: z.array(dayOutput).describe('One row per calendar day, from today.'),
      hourly: z.array(hourOutput).describe('One row per hour. Empty with detail daily.'),
    })
    .describe("DWD's forecast (MOSMIX)."),
  fire_danger: fireDangerOutput,
  warnings: z
    .object({
      count: z
        .number()
        .describe(
          'Warnings in force, among them those already issued that begin later. 0 means that there is none.',
        ),
      highest_level: value(
        'Highest level in force, 1 to 4. Absent when none is in force or DWD gave no level.',
      ),
      snapshot_time: z.string().describe('When DWD wrote the warnings this counts, ISO 8601.'),
    })
    .nullable()
    .describe(
      'Official warnings for the place. dwd_get_warnings has their text. null when they are not known.',
    ),
  warnings_unavailable_reason: z
    .string()
    .optional()
    .describe('Why warnings is null. Absent otherwise.'),
  attribution: attributionOutput,
});
type Output = z.infer<typeof outputSchema>;

export const getWeather = tool(NAME, {
  description:
    "Get current measured conditions and DWD's forecast for up to 10 days for a place in Germany, or for coordinates anywhere DWD has a forecast point. Returns the latest station report, one row per calendar day (with snow share, 5 cm ground temperature and global radiation where DWD provides them), with detail hourly also one per hour, how many official warnings are in force (dwd_get_warnings has their text), and optionally 7-day forest and grassland fire danger levels in Germany with include fire_danger. Station and forecast point are named with distance and elevation. For rain in the next two hours use dwd_get_rain_radar, for the weather of past days dwd_get_observations.",
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  input: z.object({
    ...locationInput,
    station_id: stationIdInput.describe(
      'Chooses the forecast point: its own id, listed under alternatives (mosmix:10803), or the id of a climate station from dwd_find_stations (cdc:1443) for the point that goes with it. The current report still comes from a reporting station near the place, or near this one when no place is sent.',
    ),
    days: limitInput({
      cap: MOST_DAYS,
      defaultValue: 5,
      description: 'Calendar days to forecast, today included.',
    }),
    detail: z
      .preprocess(enumText(DETAILS), z.enum(DETAILS).default('daily'))
      .describe(
        'hourly adds one row per available hour ending in the next 24 hours or from start to end. The notice lists missing hours.',
      ),
    include: z
      .array(
        z
          .preprocess(enumText(INCLUDES), z.enum(INCLUDES))
          .describe(
            'fire_danger: 7-day forest (woodland) and grassland fire danger levels (1 very low to 5 very high) from the nearest active DWD fire-danger station in Germany.',
          ),
      )
      .default([])
      .describe('Extra forecasts to include. Default: none.'),
    start: optionalText.describe(
      'First hour wanted, only with detail hourly: today, tomorrow, a date, or a date and time such as 2026-07-01T15:00. A date is a day at the forecast point, a time without an offset German time. Default: now.',
    ),
    end: optionalText.describe(
      'Last hour wanted, only with detail hourly, in the same forms as start. A date includes the whole day. Default: 24 hours after start, or the end of a month or year sent as start.',
    ),
  }),

  output: outputSchema,

  enrichment: {
    notice: z.string().optional().describe('What to know about this result.'),
  },
  enrichmentTrailer: noticeTrailer,

  errors: [
    {
      reason: 'no_forecast_point',
      code: JsonRpcErrorCode.NotFound,
      when: 'None of the nearest forecast points within 50 km of the coordinates has a forecast.',
      recovery:
        'DWD has no forecast point near these coordinates. Try coordinates of a larger town nearby, or name a place in Germany.',
    },
    {
      reason: 'window_outside_forecast',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The forecast has no hour between start and end.',
      recovery:
        'Choose start and end between the first and last forecast time named in the message, or use dwd_get_observations for past values.',
    },
    {
      reason: 'location_missing',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Neither a place, coordinates nor a station were sent.',
      recovery:
        'Repeat the call with place (a German town or city quarter), with both latitude and longitude, or with station_id.',
      thrownBy: 'service',
    },
    {
      reason: 'location_conflict',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Place and coordinates were sent together, or one coordinate alone.',
      recovery: 'Repeat the call with either place alone or latitude and longitude together.',
      thrownBy: 'service',
    },
    {
      reason: 'place_ambiguous',
      code: JsonRpcErrorCode.ValidationError,
      when: 'Several places have the name.',
      recovery:
        'Repeat the call with one of the listed names exactly as written, including the part after the comma.',
      thrownBy: 'service',
    },
    {
      reason: 'place_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'Nothing has the name, or a qualifier fits nothing.',
      recovery:
        'Check the spelling, name the municipality the place belongs to, or send latitude and longitude. Postcodes are not accepted. dwd_list_reference with topic regions lists states, coasts, seas and lakes.',
      thrownBy: 'service',
    },
    {
      reason: 'place_too_broad',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The place is a district, a state or Germany.',
      recovery:
        'Name one town in the area, such as one of those listed. For the stations of a state use dwd_compare_stations or dwd_rank_stations with state, for warnings, outlook or averages dwd_get_warnings, dwd_get_outlook or dwd_get_regional_climate.',
      thrownBy: 'service',
    },
    {
      reason: 'station_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'No station has the id, or the forecast point has no forecast.',
      recovery:
        'Find the station with dwd_find_stations and pass its id exactly as returned, for example cdc:1443.',
      thrownBy: 'service',
    },
    {
      reason: 'station_id_ambiguous',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A number without prefix is a climate station and another forecast point.',
      recovery:
        'Repeat the call with cdc: in front for the climate station or mosmix: for the forecast point.',
      thrownBy: 'service',
    },
    {
      reason: 'invalid_date',
      code: JsonRpcErrorCode.ValidationError,
      when: 'start or end is no date that exists, or start is after end.',
      recovery:
        'Correct the date as the message says. Dates are YYYY-MM-DD, YYYY-MM or YYYY; a time such as 2026-07-01T17:00 is German time, and 2026-07-01T15:00Z is UTC.',
      thrownBy: 'service',
    },
    {
      reason: 'limit_too_large',
      code: JsonRpcErrorCode.ValidationError,
      when: 'days is above the maximum while clamping is off.',
      recovery: 'Repeat the call with a value at or below the maximum named in the message.',
      thrownBy: 'service',
    },
    {
      reason: 'upstream_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'DWD could not be reached or gave no usable answer.',
      recovery:
        "DWD's server did not answer usably. Wait a minute and repeat the same call. dwd_list_reference with topic data_status shows when each source last answered.",
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_timeout',
      code: JsonRpcErrorCode.Timeout,
      when: 'The time limit of the call ran out before the forecast arrived.',
      recovery:
        'The time limit ran out while DWD was still answering. Repeat the same call: finished parts are kept, and a load already running continues for a short while.',
      retryable: true,
      thrownBy: 'service',
    },
    {
      reason: 'upstream_changed',
      code: JsonRpcErrorCode.SerializationError,
      when: "DWD's answer had another layout than expected.",
      recovery:
        "DWD's answer did not have the expected layout, so nothing was returned. Repeating will not help; dwd_list_reference with topic data_status shows which sources still read correctly.",
      retryable: false,
      thrownBy: 'service',
    },
    {
      reason: 'server_busy',
      code: JsonRpcErrorCode.RateLimited,
      when: 'Too many calls are waiting for DWD.',
      recovery:
        'Many calls are waiting for DWD. Wait the number of seconds in retryAfter and repeat the call.',
      retryable: true,
      thrownBy: 'service',
    },
  ],

  async handler(input, ctx) {
    const deadline = startDeadline(NAME, ctx);
    const now = new Date();
    const limit = applyLimit(
      { cap: MOST_DAYS, name: 'days', requested: input.days, tool: NAME },
      ctx,
    );
    const query = readLocation(input);
    const isHourly = input.detail === 'hourly';
    if (isHourly) {
      // Fails before anything is read. Which day `today` is follows from the forecast point.
      parseDateRange({ start: input.start }, now);
      parseDateRange({ end: input.end }, now);
    }

    const include = new Set(input.include);
    const target = await findTarget(query, input.station_id, deadline);
    // Chain optional fire-danger reads after MOSMIX resolves so they never compete ahead of the
    // required forecast on opendata.dwd.de's 2-slot pacer, and send nothing if the forecast fails.
    const forecastPromise = findForecast(target, deadline);
    const fireDangerPromise = include.has('fire_danger')
      ? forecastPromise.then((chosen) =>
          chosen ? findFireDangerForTarget(target, limit.value, now, deadline) : undefined,
        )
      : undefined;
    const [chosen, current, location, warnings, fireDanger] = await Promise.all([
      forecastPromise,
      findCurrentReport(target.place, deadline),
      target.location,
      findWarnings(target.location, deadline),
      fireDangerPromise,
    ]);
    if (!chosen) {
      const { latitude, longitude } = target.place.point;
      throw ctx.fail(
        'no_forecast_point',
        `DWD has no forecast for a point within ${FARTHEST_KM} km of ${latitude}, ${longitude}.`,
        { latitude, longitude },
      );
    }

    const { choice, forecast } = chosen;
    const { station: point } = choice;
    const { steps } = forecast;
    const calendar = calendarAt(point.point.longitude);
    const firstTime = calendar.toIso(steps[0].at);
    const lastTime = calendar.toIso((steps.at(-1) ?? steps[0]).at);
    const today = calendar.dateOf(now);
    const daily = summarizeDays(steps, calendar)
      .filter(({ date }) => date >= today)
      .slice(0, limit.value);
    const range = isHourly ? parseDateRange(input, now, today) : {};
    const window = readWindow(range, calendar, now);
    const hourly = isHourly ? selectHours(steps, window, calendar) : [];
    if (isHourly && hourly.length === 0) {
      const reason =
        !range.start && window.to < now
          ? `end ${input.end} is before now, where the hours begin when start is left out.`
          : window.from > window.to
            ? 'The requested window contains no hour ending. Include at least one whole clock hour such as 15:00.'
            : `No forecast hour falls between ${calendar.toIso(window.from)} and ${calendar.toIso(window.to)}.`;
      throw ctx.fail(
        'window_outside_forecast',
        `${reason} The forecast runs from ${firstTime} to ${lastTime}.`,
        { first_time: firstTime, last_time: lastTime },
      );
    }

    const fireDangerBlock =
      fireDanger && 'forecast' in fireDanger ? fireDanger.forecast : undefined;
    const missingFireDangerSources = fireDanger
      ? 'forecast' in fireDanger
        ? fireDanger.forecast.unavailableSources
        : fireDanger.unavailableSources
      : [];
    const { lowestGroundM, resolved } = location;
    const metresAbove =
      lowestGroundM === undefined ? 0 : Math.round(point.elevationM - lowestGroundM);
    addNotice(ctx, [
      refreshNotice('forecasts', forecast.fallbackReadAt),
      refreshNotice('reports', 'missing' in current ? undefined : current.fallbackReadAt),
      ...refreshNotices(deadline, missingFireDangerSources),
      limit.notice?.(daily.length),
      isHourly ? missingHours(steps, window, calendar) : undefined,
      ...daily
        .filter((day) => day.hours_covered !== day.hours_in_day)
        .map((day) => `${day.date} covers ${day.hours_covered} of ${day.hours_in_day} hours.`),
      ...(fireDanger
        ? 'forecast' in fireDanger
          ? fireDanger.forecast.notices
          : [fireDanger.notice]
        : []),
      'isOld' in warnings && warnings.isOld
        ? `The warnings are those in DWD's file from ${calendar.toIso(warnings.snapshotTime)}. One issued after that is not counted.`
        : undefined,
      location.cells?.length === 0
        ? 'These coordinates are in no German municipality, so no warnings are checked.'
        : undefined,
      ...location.notices,
      calendar.isGerman
        ? undefined
        : `Days are cut at ${calendar.timezone}, taken from the longitude, not from the legal time of the place.`,
      Math.abs(metresAbove) > NOTABLE_METRES
        ? `The forecast point is ${Math.abs(metresAbove)} m ${metresAbove > 0 ? 'above' : 'below'} the lowest ground of ${resolved.name}; temperatures there can differ.`
        : undefined,
      !isHourly && (input.start !== undefined || input.end !== undefined)
        ? 'start and end were not used: they choose hours, with detail hourly.'
        : undefined,
    ]);

    return {
      resolved,
      ...('missing' in current
        ? { current: null, current_unavailable_reason: current.missing }
        : {
            current: {
              station: {
                id: current.station.id,
                name: current.station.name,
                distance_km: roundKm(current.distanceKm),
                elevation_m: current.station.elevationM,
              },
              observed_at: calendar.toIso(current.observedAt),
              age_minutes: Math.round((now.getTime() - current.observedAt.getTime()) / 60_000),
              ...current.measured,
            },
          }),
      forecast: {
        point: {
          id: point.id,
          name: point.name,
          ...(choice.distanceKm !== undefined && { distance_km: roundKm(choice.distanceKm) }),
          elevation_m: point.elevationM,
          chosen_because: choice.because,
          alternatives: choice.alternatives.map(({ distanceKm: km, station }) => ({
            id: station.id,
            name: station.name,
            distance_km: roundKm(km),
            elevation_m: station.elevationM,
          })),
        },
        issued_at: calendar.toIso(forecast.issuedAt),
        valid_until: lastTime,
        timezone: calendar.timezone,
        precipitation_probability_window: RAIN_CHANCE_WINDOW,
        daily,
        hourly,
      },
      ...(fireDangerBlock && {
        fire_danger: {
          station: {
            id: fireDangerBlock.station.id,
            name: fireDangerBlock.station.name,
            distance_km: roundKm(fireDangerBlock.station.distanceKm),
            elevation_m: fireDangerBlock.station.elevationM,
          },
          issued_at: toBerlinIso(fireDangerBlock.issuedAt),
          days: [...fireDangerBlock.days],
        },
      }),
      ...('missing' in warnings
        ? { warnings: null, warnings_unavailable_reason: warnings.missing }
        : {
            warnings: {
              count: warnings.count,
              ...(warnings.highestLevel !== undefined && { highest_level: warnings.highestLevel }),
              snapshot_time: calendar.toIso(warnings.snapshotTime),
            },
          }),
      attribution: dataAttribution({ place: location }),
    };
  },

  format(result) {
    const { attribution, resolved } = result;
    const text = joinBlocks([
      `## Weather for ${inline(resolved.name)}`,
      renderResolved(resolved),
      renderCurrent(result),
      ...renderForecast(result.forecast),
      result.fire_danger && renderFireDanger(result.fire_danger),
      renderWarnings(result),
      renderAttribution(attribution),
    ]);
    return [{ type: 'text', text }];
  },
});

/** Where the caller asked for, as far as it is known before DWD's map server has answered. */
interface Target {
  /** Only a place or coordinates give the forecast point a distance. A station alone is that point. */
  readonly hasPlace: boolean;
  readonly location: Promise<PointAnywhere>;
  readonly place: ChoicePlace;
  /** What `station_id` names. */
  readonly requested: ForecastPlace | undefined;
}

/** The municipality of coordinates takes some seconds to find, so it stays a promise that nothing here waits for. */
async function findTarget(
  query: LocationQuery | undefined,
  stationId: string | undefined,
  deadline: Deadline,
): Promise<Target> {
  const [named, requested] = await Promise.all([
    query?.by === 'place' ? resolvePointAnywhere(query, deadline) : undefined,
    stationId === undefined ? undefined : findForecastPlace(stationId, deadline),
  ]);
  if (named) {
    return { hasPlace: true, location: Promise.resolve(named), place: named, requested };
  }
  if (query?.by === 'point') {
    const { point } = query;
    const location = resolvePointAnywhere(query, deadline);
    return { hasPlace: true, location, place: { point }, requested };
  }
  if (stationId === undefined || !requested) throw locationOrStationMissing();
  const { name, point } = requested.kind === 'forecast_point' ? requested.point : requested.station;
  const location = resolvePointAnywhere({ by: 'point', point }, deadline).then((around) => ({
    ...around,
    resolved: {
      ...around.resolved,
      input: stationId,
      kind: 'station' as const,
      // A position in whole minutes has endless decimals. Four of them are about 10 m.
      latitude: Number(point.latitude.toFixed(4)),
      longitude: Number(point.longitude.toFixed(4)),
      matched_by: 'station_id' as const,
      name,
    },
  }));
  return { hasPlace: false, location, place: { point }, requested };
}

async function findForecast(
  { hasPlace, place, requested }: Target,
  deadline: Deadline,
): Promise<ChosenForecast | undefined> {
  if (!requested) return findNearestForecast(place, deadline);
  if (requested.kind === 'forecast_point') {
    const { point } = requested;
    const chosen = await getRequestedForecast(point, hasPlace ? place : undefined, deadline);
    if (chosen) return chosen;
    const without = `DWD has no forecast file for ${point.name} (${point.id})`;
    if (!requested.station) throw stationNotFound(point.id, `${without}.`);
    const { id, name } = requested.station;
    return findForecastNear(
      requested.station,
      `${without}, the point it pairs with ${name} (${id}), so this is the one nearest to that station.`,
      place,
      deadline,
    );
  }
  const { arePairsKnown, station } = requested;
  const named = `${station.name} (${station.id})`;
  return findForecastNear(
    station,
    arePairsKnown
      ? `DWD pairs ${named} with no forecast point, so this is the one nearest to it.`
      : `DWD's list of paired stations could not be read, so this is the forecast point nearest to ${named}.`,
    place,
    deadline,
  );
}

/** The forecast of the point nearest to a climate station. Its distances are those from the place asked for. */
async function findForecastNear(
  station: ClimateStation,
  because: string,
  place: ChoicePlace,
  deadline: Deadline,
): Promise<ChosenForecast | undefined> {
  const nearest = await findNearestForecast({ point: station.point }, deadline);
  if (!nearest) return;
  const fromPlace = (other: ForecastPoint) => ({
    distanceKm: distanceKm(place.point, other.point),
    station: other,
  });
  return {
    ...nearest,
    choice: {
      ...fromPlace(nearest.choice.station),
      alternatives: nearest.choice.alternatives
        .map((other) => fromPlace(other.station))
        .sort((a, b) => a.distanceKm - b.distanceKm),
      because,
    },
  };
}

/** Gates optional fire-danger reads on Germany (`location.cells`) before making any upstream request. */
async function findFireDangerForTarget(
  target: Target,
  requestedDays: number,
  now: Date,
  deadline: Deadline,
): Promise<FireDangerResult> {
  const { cells } = await target.location;
  if (!cells) {
    return {
      notice:
        "Without DWD's map server it is not known whether this point is in Germany, so fire danger forecasts were not read.",
      unavailableSources: [],
    };
  }
  if (cells.length === 0) {
    return {
      notice: 'Fire danger forecasts cover Germany only, and this point is outside Germany.',
      unavailableSources: [],
    };
  }
  return findFireDanger(target.place, requestedDays, now, deadline);
}

/** The warnings of the municipality, or a sentence on why they are not known. */
async function findWarnings(
  location: Promise<PointAnywhere>,
  deadline: Deadline,
): Promise<WarningSummary | { readonly missing: string }> {
  const { cells } = await location;
  if (!cells) {
    return {
      missing: "Without DWD's map server it is not known which municipality's warnings apply.",
    };
  }
  if (cells.length === 0) {
    return { missing: 'DWD warns by municipality, and there is none in Germany at this point.' };
  }
  try {
    return await getWarningSummary(cells, deadline);
  } catch (error) {
    if (hasReason(error, 'warnings_out_of_date')) {
      return { missing: "DWD's newest warnings are too old to say what is in force now." };
    }
    if (hasReason(error, 'upstream_timeout')) {
      return { missing: "DWD's warnings did not arrive in time. Repeat the call to try again." };
    }
    if (isUpstreamFailure(error)) return { missing: "DWD's warnings could not be read." };
    throw error;
  }
}

function renderCurrent({ current, current_unavailable_reason: reason }: Output): string {
  return joinBlocks([
    '### Now',
    factList([
      ...(current ? reportFacts(current) : [fact('Current report', undefined)]),
      reason === undefined ? undefined : fact('Reason', reason),
    ]),
  ]);
}

function reportFacts(current: NonNullable<Output['current']>): string[] {
  const { conditions, station } = current;
  return [
    fact('Conditions', conditions?.text),
    fact('Conditions code', conditions?.code),
    fact('Temperature', current.temperature_c, '°C'),
    fact('Dew point', current.dew_point_c, '°C'),
    fact('Humidity', current.humidity_pct, '%'),
    fact('Wind', current.wind_speed_kmh, 'km/h'),
    fact('Gusts, last hour', current.wind_gust_kmh, 'km/h'),
    fact('Wind from', current.wind_direction_deg, '°'),
    fact('Precipitation, last hour', current.precipitation_1h_mm, 'mm'),
    fact('Pressure at sea level', current.pressure_msl_hpa, 'hPa'),
    fact('Cloud cover', current.cloud_cover_pct, '%'),
    fact('Visibility', current.visibility_km, 'km'),
    fact('Snow depth', current.snow_depth_cm, 'cm'),
    fact('Sunshine, last hour', current.sunshine_1h_min, 'min'),
    fact('Observed at', current.observed_at),
    fact('Age', current.age_minutes, 'min'),
    fact('Station', station.name),
    fact('Station id', station.id),
    fact('Station distance', station.distance_km, 'km'),
    fact('Station elevation', station.elevation_m, 'm'),
  ];
}

function renderForecast(forecast: Output['forecast']): (string | undefined)[] {
  const { daily, hourly, point } = forecast;
  return [
    '### Forecast',
    factList([
      fact('Forecast point', point.name),
      fact('Id', point.id),
      fact('Distance', point.distance_km, 'km'),
      fact('Elevation', point.elevation_m, 'm'),
      fact('Chosen because', point.chosen_because),
      fact('Issued at', forecast.issued_at),
      fact('Valid until', forecast.valid_until),
      fact('Time zone', forecast.timezone),
      fact('Chance of rain of a day covers', forecast.precipitation_probability_window),
      point.alternatives.length === 0 ? fact('Other forecast points', 'none') : undefined,
    ]),
    point.alternatives.length === 0
      ? undefined
      : joinBlocks([
          '**Other forecast points:**',
          renderTable(point.alternatives, [
            { heading: 'Id', show: ({ id }) => id },
            { heading: 'Name', show: ({ name }) => name },
            { heading: 'Distance (km)', show: ({ distance_km }) => distance_km },
            { heading: 'Elevation (m)', show: ({ elevation_m }) => elevation_m },
          ]),
        ]),
    '### By day',
    daily.length === 0
      ? 'No days.'
      : renderTable(daily, [
          { heading: 'Date', show: ({ date }) => date },
          { heading: 'Conditions', show: ({ conditions }) => conditions?.text },
          { heading: 'Code', show: ({ conditions }) => conditions?.code },
          { heading: 'Max (°C)', show: (day) => day.temperature_max_c },
          { heading: 'Min (°C)', show: (day) => day.temperature_min_c },
          { heading: 'Ground min (°C)', show: (day) => day.ground_temperature_min_c },
          { heading: 'Precipitation (mm)', show: (day) => day.precipitation_mm },
          { heading: 'Snow (mm)', show: (day) => day.snow_mm },
          { heading: 'Chance of rain (%)', show: (day) => day.precipitation_probability_pct },
          { heading: 'Wind (km/h)', show: (day) => day.wind_speed_max_kmh },
          { heading: 'Gusts (km/h)', show: (day) => day.wind_gust_max_kmh },
          { heading: 'Sunshine (h)', show: (day) => day.sunshine_hours },
          { heading: 'Global radiation (Wh/m²)', show: (day) => day.global_radiation_wh_m2 },
          { heading: 'Cloud cover (%)', show: (day) => day.cloud_cover_mean_pct },
          { heading: 'Hours covered', show: (day) => day.hours_covered },
          { heading: 'Hours in day', show: (day) => day.hours_in_day },
        ]),
    '### By hour',
    hourly.length === 0
      ? 'No hourly rows.'
      : renderTable(hourly, [
          { heading: 'Time', show: ({ time }) => time },
          { heading: 'Conditions', show: ({ conditions }) => conditions?.text },
          { heading: 'Code', show: ({ conditions }) => conditions?.code },
          { heading: 'Temperature (°C)', show: (hour) => hour.temperature_c },
          { heading: 'Ground (°C)', show: (hour) => hour.ground_temperature_c },
          { heading: 'Dew point (°C)', show: (hour) => hour.dew_point_c },
          { heading: 'Precipitation (mm)', show: (hour) => hour.precipitation_mm },
          { heading: 'Snow (mm)', show: (hour) => hour.snow_mm },
          { heading: 'Chance of rain (%)', show: (hour) => hour.precipitation_probability_pct },
          { heading: 'Wind (km/h)', show: (hour) => hour.wind_speed_kmh },
          { heading: 'Gusts (km/h)', show: (hour) => hour.wind_gust_kmh },
          { heading: 'Wind from (°)', show: (hour) => hour.wind_direction_deg },
          { heading: 'Cloud cover (%)', show: (hour) => hour.cloud_cover_pct },
          { heading: 'Sunshine (min)', show: (hour) => hour.sunshine_min },
          { heading: 'Global radiation (Wh/m²)', show: (hour) => hour.global_radiation_wh_m2 },
          { heading: 'Pressure (hPa)', show: (hour) => hour.pressure_msl_hpa },
          { heading: 'Visibility (km)', show: (hour) => hour.visibility_km },
        ]),
  ];
}

function renderFireDanger(fireDanger: NonNullable<Output['fire_danger']>): string {
  const { days, issued_at, station } = fireDanger;
  return joinBlocks([
    '### Fire danger',
    factList([
      fact('Station', station.name),
      fact('Station id', station.id),
      fact('Station distance', station.distance_km, 'km'),
      fact('Station elevation', station.elevation_m, 'm'),
      fact('Issued at', issued_at),
    ]),
    days.length === 0
      ? 'No fire danger days.'
      : renderTable(days, [
          { heading: 'Date', show: ({ date }) => date },
          { heading: 'Woodland (1-5)', show: ({ woodland }) => woodland },
          { heading: 'Grassland (1-5)', show: ({ grassland }) => grassland },
        ]),
  ]);
}

function renderWarnings({ warnings, warnings_unavailable_reason: reason }: Output): string {
  return joinBlocks([
    '### Official warnings',
    factList([
      fact('In force', warnings?.count),
      ...(warnings
        ? [
            fact('Highest level', warnings.count === 0 ? 'none' : warnings.highest_level),
            fact('As of', warnings.snapshot_time),
          ]
        : []),
      reason === undefined ? undefined : fact('Reason', reason),
    ]),
  ]);
}
