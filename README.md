<div align="center">
  <h1>@cyanheads/dwd-weather-mcp-server</h1>
  <p><b>Get current weather, forecasts, official warnings, rain radar and climate records from Germany's national weather service (DWD) via MCP. STDIO or Streamable HTTP.</b>
  <div>15 Tools (+1 opt-in)</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.2.0-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/dwd-weather-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.6.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/dwd-weather-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/dwd-weather-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.5.0-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/dwd-weather-mcp-server/releases/latest/download/dwd-weather-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22dwd-weather-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fdwd-weather-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://dwd-weather.caseyjhand.com/mcp](https://dwd-weather.caseyjhand.com/mcp)

</div>

---

## Overview

Weather, official warnings and climate records from Deutscher Wetterdienst (DWD), Germany's national weather service. Get the forecast and the next two hours of rain for a German town, or ask whether yesterday's high set a record there. No API key needed.

### Tools

| Tool | Description |
|:---|:---|
| `dwd_get_weather` | Get the current station report, a forecast for up to 10 days by day or by hour, optional fire danger, and the number of official warnings in force |
| `dwd_get_rain_radar` | Get radar rain at one point every 5 minutes: the last hour and the next two, or the hours around a moment in the last 72 hours |
| `dwd_get_warnings` | Get official warnings for a town, district, state, coast or lake, or all of Germany, now or at a moment in the last 48 hours |
| `dwd_get_outlook` | Read the forecasters' own texts for a state, for Germany, and for sea and coast, including warnings for the open sea |
| `dwd_get_health_forecast` | Get pollen, UV index, heat or cold stress and bioweather for the day of issue and the two days after |
| `dwd_find_stations` | Find climate stations near a place, by name or in a state, with what they measure and since when |
| `dwd_get_observations` | Get measured values (and modelled daily soil) at one station, from 10-minute steps to years, with gaps, station moves and doubtful values |
| `dwd_compare_stations` | Compare one element at every station of an area over the same period, naming the stations with missing values |
| `dwd_get_station_climate` | Rank a value in one station's whole record and compare it with DWD's normals |
| `dwd_rank_stations` | List the highest or lowest values across Germany or one state, on a date, over a period or in the whole record |
| `dwd_get_regional_climate` | Get area averages for Germany and the states since 1881, with rank and difference from reference periods |
| `dwd_get_rain_return_periods` | Get heavy rainfall return periods (1 to 100 years) and tolerances for a location from KOSTRA-DWD-2020, or bracket a rainfall amount |
| `dwd_list_reference` | Look up elements, codes, regions, station ids and credit lines, and when each DWD source was last read |
| `dwd_dataframe_describe` | Show the columns, units, row count and expiry of a staged SQL table |
| `dwd_dataframe_query` | Run a read-only SQL SELECT over staged tables |
| `dwd_dataframe_drop` | Remove one staged SQL table; not listed unless `DWD_DATAFRAME_DROP_ENABLED=true` |

Ships the [`dwd-weather-guide`](./skills/dwd-weather-guide/SKILL.md) agent skill (`skill://dwd-weather-guide/SKILL.md`): checks before calling a value a record, station choice, and SQL recipes.

## Capability reference

### `dwd_get_weather` <sub>tool</sub>

- A `place`, `latitude` with `longitude`, or a `station_id`. Set `days` from 1 to 10 (default 5). `detail: "hourly"` adds available hourly rows for the next 24 hours, or from `start` to `end`. A `notice` names any missing hour endings in that window.
- Returns `current` (a nearby station's report, at most 2 hours old), `forecast` with the point it comes from (including `snow_mm` water equivalent, 5 cm `ground_temperature_c` / `ground_temperature_min_c` and `global_radiation_wh_m2` where DWD provides them), and `warnings` with the count and highest level
- `include: ["fire_danger"]` adds 7-day forest (`woodland`) and `grassland` fire danger levels (1 very low to 5 very high) for Germany from the nearest active fire-danger station, sliced to `days`
- `current` and `warnings` can be `null`; `current_unavailable_reason` and `warnings_unavailable_reason` say why
- Coordinates outside Germany work where DWD has a forecast point within 50 km

---

### `dwd_get_rain_radar` <sub>tool</sub>

- A place or coordinates, read as a 1 km cell; a town is read at its centre. `past_time` returns the hour before and after a moment in the last 72 hours
- `status` is `rain`, `dry`, `outside_radar_area` or `no_radar_coverage`; the last two mean the radar has no data there
- `summary` says when rain starts and stops, and each step is marked `measured` or `forecast`

---

### `dwd_get_warnings` <sub>tool</sub>

- A town, district, state, coast or lake, coordinates, or nothing for all of Germany. `past_time` reaches back 48 hours, and `limit` goes up to 100 warnings (default 10)
- `min_level` (1 to 4) and `hazard` (such as `wind`, `thunderstorm` or `ice`) narrow the list; `status` (`warnings_active` or `no_active_warnings`) and `counts` ignore them
- A warning counts from the moment it is issued, so read `onset` for when it begins. `coverage` says whether it applies to the whole place or part of it
- `language` is `en` (default), `de`, `es` or `fr`. DWD writes watches, and warnings for coasts, lakes, heat and UV, in German; other languages carry a standard text
- For the open sea use `dwd_get_outlook` with `scope: "sea_warnings"`

---

### `dwd_get_outlook` <sub>tool</sub>

- `scope` is `state` (default, needs a place or coordinates), `germany_short_range`, `germany_medium_range`, `sea`, `coast` or `sea_warnings`
- National overviews offer `headline` and `details`. For a state, choose `headline`, `pattern`, `hazards`, `forecast` or `road`. Other state sections appear under `details`.
- State and national texts are in German only. `sea` and `coast` come in English (default) or German; `sea_warnings` has the open sea in English and the coasts in German

---

### `dwd_get_health_forecast` <sub>tool</sub>

- A place or coordinates and up to four `products`: `pollen`, `uv`, `thermal_stress`, `bioweather` (default: `pollen` and `uv`)
- Pollen (eight plants) and bioweather (German text) are regional; UV and thermal stress come from the nearest listed town, named with its distance and elevation
- `products_unavailable` lists what could not be served, with the reason

---

### `dwd_find_stations` <sub>tool</sub>

- Needs a `place`, coordinates, `query` (words of a station name), `state` or `station_id`; `radius_km` 1 to 300 (default 30), `limit` up to 200 (default 10)
- With `station_id`, a place or coordinates give the distance even outside `radius_km`. Name and state filters still apply.
- Narrow with `element` (including `global_radiation`), `interval` (default `day`), `data_before`, `data_after` and `active_only`. Modelled daily soil elements have no dated station list and are refused here; call `dwd_get_observations` directly by place or coordinates
- Rows give the `cdc:` id, position, elevation, and the first and last value per element, which do not show gaps
- `include` can add `inventory`, `history` or both. Detail pages for multiple matches return up to five stations. Follow `next_offset` for more.

---

### `dwd_get_observations` <sub>tool</sub>

- A place, coordinates or `station_id`, `elements` (25 measured elements plus the four modelled daily soil elements `soil_moisture`, `soil_moisture_sand`, `potential_evapotranspiration` and `frost_depth`), and `interval` `10min`, `hour`, `day` (default), `month` or `year`. `limit` up to 1,000 rows (default 50)
- Send up to 100 entries. The server reads the first six distinct elements in order, skips blanks and names any extras in `notice`.
- Daily values end yesterday or the day before. `10min` reaches today and covers at most 31 days per call; daily `global_radiation` reads DWD's daily solar files and aggregates at most 31 WFS-backed days per call, while modelled daily soil reads DWD's recent AMBETI file first and fetches historical data when `start` precedes it
- `summary` gives each element's total, mean, highest and lowest value over the whole period, and counts such as hot days or days with rain, without doubtful values
- Each element has a `status`, such as `complete`, `has_gaps`, `not_measured` or `not_published_yet`, and doubtful values carry DWD's quality flag. Use `quality_legend` on that page to look up each flag and control level.
- `relocations` lists sites when a station moved in the period; notices count real moves separately from overlapping DWD location records and name the clipped overlap dates
- `stage: true` also puts every row of the period in a [SQL table](#features). Each element has a flag and a control level column. Ten-minute rows also carry `preliminary`.

---

### `dwd_compare_stations` <sub>tool</sub>

- One `element` from `start` to `end`, for a place or coordinates with `radius_km` (1 to 150, default 30), a `state`, or `station_ids`
- Send up to 1,000 IDs. The server skips blanks, stops at 100 distinct stations and lists unchecked inputs in `notice`.
- `interval` is `day` (default, up to 92 days), `10min` (24 hours), `hour` (7 days), `month` (120 months) or `year` (150 years); `limit` up to 100 stations (default 25). Per-station-only elements (`global_radiation`, the four modelled daily soil elements, and archive-only hourly `wind_gust_max` and `vapor_pressure`) are served only in `dwd_get_observations`
- One value per station and time. `null` is missing, never zero, and `gaps` says how long each station was silent. Read `quality_legend` for the codes on this page.
- If a station moved, `relocations` lists its sites. A site inside the circle or state during the period qualifies the station. The result keeps its readings from outside the area and names those dates.
- `stage: true` also puts all selected stations in a [SQL table](#features) with the site for each date. When DWD lists overlapping locations, the result flags the overlap and SQL leaves conflicting site fields NULL.

---

### `dwd_get_station_climate` <sub>tool</sub>

- A place, coordinates or `station_id`; `element` (default `temperature_max`); `period` `day` (default), `month` or `year`; `limit` up to 100 ranking rows (default 10)
- `target` ranks a date, also within its calendar month, and `value` tests a number of your own. `month` limits the ranking to one calendar month, such as every July
- `normals` are for `reference_period` `1991-2020` (default), `1981-2010`, `1971-2000` or `1961-1990`. `anomaly` compares a month or year of `temperature`, `precipitation` or `sunshine` with them
- `coverage`, `relocations` and `doubtful` show missing years, station moves, and values DWD objected to, which are never ranked
- `provisional` ranks today, or a `target` DWD has not published yet, for `temperature_max`, `temperature_min`, `wind_gust_max` and `precipitation`

---

### `dwd_rank_stations` <sub>tool</sub>

- One `element` on a `date` (a day, month or year), from `start` to `end` (up to 366 days), or over the whole record with `all_time`. Without any of these, the latest day with values
- An explicit unpublished day (such as `today` or `yesterday` before the morning update) ranks provisionally from unchecked 10-minute values for `temperature_max`, `temperature_min`, `wind_gust_max` and `precipitation`, returning `provisional` (`as_of`, `is_day_over`) and per-station `missing` counts
- Narrow with `state`. `order` is `highest` (default) or `lowest`, and `limit` goes up to 100 rows (default 10), one per station unless `repeat_stations` is set
- For a range with `repeat_stations`, follow `next_offset` while present. DWD reads stop at 5,000 source rows. `complete_down_to` gives the cutoff when the list is bounded.
- `all_time` covers the highest and lowest `temperature`, `temperature_max` and `temperature_min`, and the highest `precipitation`, `wind_gust_max` and `snow_depth`. Add `month` for one calendar month, such as every January

---

### `dwd_get_regional_climate` <sub>tool</sub>

- `region` is Germany (default), a state, or `all`; `period` is `year`, `season`, `month` or `year_so_far`, and `year` defaults to the latest complete one
- `year_so_far` compares January to the last completed month (or `month`) with the same months of every year, for `temperature`, `precipitation` and `sunshine`. Sending only `year` when DWD has no yearly value for it yet selects `year_so_far` automatically
- `temperature` and `precipitation` start in 1881, `sunshine` in 1951. Yearly counts of ice, frost, summer and hot days, tropical nights, and wet days also start in 1951
- Each region has its value, rank and difference from the `reference_periods`; a single region also returns a `ranking` of all years (`limit` up to 200, default 10)
- Berlin is published with Brandenburg, and Hamburg and Bremen with Lower Saxony
- `stage: true` also puts every region and year in a [SQL table](#features)

---

### `dwd_get_rain_return_periods` <sub>tool</sub>

- A `place` or coordinates in Germany (or along its immediate border), mapped to a 5 × 5 km cell of DWD's KOSTRA-DWD-2020 grid; a town is read at its centre
- `duration_minutes` chooses from 22 durations between 5 minutes and 7 days (default `[60, 1440]`, 1 h and 24 h), returning depths (`amount_mm`) and per-period tolerances (`tolerance_pct`) for return periods of 1, 2, 3, 5, 10, 20, 30, 50 and 100 years
- Send `rain_mm` with a single duration to bracket an observed or planned amount (`below_1_year`, `exact`, `between` or `above_100_years`) without extrapolating beyond 1–100 years

---

### `dwd_list_reference` <sub>tool</sub>

- `topic` is `elements`, `weather_codes`, `quality`, `warning_levels`, `warning_events`, `regions`, `identifiers`, `data_status` or `attribution`. `filter` keeps entries that have all of its words. A nonblank `filter` or station `query` needs at least one searchable letter or digit.
- `data_status` reports live reads and failures. The `places` entry also dates the packaged lists in `details.lists_extracted_on`.

---

### `dwd_dataframe_describe` <sub>tool</sub>

- Takes the `table_name` that a `stage: true` call returned as `table.name`; no tool lists tables
- Returns columns with types and units, the row count, the expiry and a sample query

---

### `dwd_dataframe_query` <sub>tool</sub>

- One read-only `SELECT` or `WITH` statement (DuckDB) of at most 10,000 characters can join several tables. `limit` goes up to 1,000 rows (default 100). A query has 20 seconds.
- 64-bit integers, decimals and dates come back as text, so cast `count(*)` to `INTEGER`

---

### `dwd_dataframe_drop` <sub>tool</sub>

- Removes one staged table by `table_name` and returns the row count it had
- Needs `DWD_DATAFRAME_DROP_ENABLED=true`; tables also expire on their own

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

DWD-specific:

- Places by name: towns, city quarters, districts, states, coasts, lakes, and stations such as `Zugspitze`. Postcodes are not accepted. An ambiguous name fails with the names to send back, such as `Neuenkirchen, Steinfurt`
- 25 measured elements (including temperature, precipitation, snow depth, sunshine, global radiation, gusts, humidity, pressure and soil temperature) and 4 modelled daily soil elements (soil moisture for loamy silt and sand, potential evapotranspiration and frost depth). `dwd_list_reference` lists the intervals each one has
- Station ids carry a prefix: `cdc:1443` for a climate station, `mosmix:10803` for a forecast point
- SQL tables: `stage: true` keeps up to 300,000 rows in a DuckDB table for an hour after its last query and six hours at most. When space runs out, a table idle for 10 minutes can expire early. Stage the data again if that happens.
- DWD can be slow. A call that reads DWD stops after 30 to 52 seconds, depending on the tool; repeat it after a timeout, because what was already read is kept

Agent-friendly output:

- `resolved` states what a place or coordinates were taken to mean, and results name the station or forecast point used
- Gaps, unpublished days, elements a station never measured, station moves and doubtful values are reported as such, so an empty result says why
- When a refresh fails and a result uses older weather or climate data, `notice` gives the read time of the cached copy.
- Failures carry a recovery step and a stable `reason`, such as `place_ambiguous`, `upstream_timeout` or `server_busy`

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http dwd-weather-mcp-server https://dwd-weather.caseyjhand.com/mcp
```

Or run it locally. Add it to Claude Code:

```sh
claude mcp add dwd-weather-mcp-server -- npx -y @cyanheads/dwd-weather-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "dwd-weather-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/dwd-weather-mcp-server"]
    }
  }
}
```

The `.mcpb` bundle for Claude Desktop runs without SQL tables: `stage` has no effect there, and the `dwd_dataframe_*` tools are not listed. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `DWD_CLAMP_LIMITS` | Serve a `limit` or `days` value above a tool's maximum at that maximum, with a notice. `false` makes such a call fail. | `true` |
| `DWD_DATAFRAME_DROP_ENABLED` | Set to `true` to list `dwd_dataframe_drop`. | `false` |
| `CANVAS_PROVIDER_TYPE` | SQL tables and the `dwd_dataframe_*` tools. `none` turns them off. | `duckdb` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode: `stateless`, `stateful`, or `auto`. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). A relative path resolves against the application root, which for an installed server is the server package's own directory. | `<app-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.5.0](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/dwd-weather-mcp-server.git
  cd dwd-weather-mcp-server && bun install
  cp .env.example .env   # optional overrides
  ```

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/dwd-weather-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/dwd-weather-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/dwd-weather-mcp-server:latest"]`. To build locally, `docker build -t dwd-weather-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

## Project structure

| Directory | Purpose |
|:----------|:--------|
| `src/index.ts` | `createApp()` entry point — registers the tools and sets up the SQL tables. |
| `src/config` | Server-specific environment variable parsing and validation with Zod. |
| `src/mcp-server/tools` | Tool definitions (`*.tool.ts`), shared input and output schemas, and text rendering. |
| `src/services` | DWD client and domain services, from places and stations to radar, climate series and SQL tables. |
| `data/` | Lists of municipalities and warning areas the server reads, written by `scripts/update-places.ts`. |
| `skills/` | The published `dwd-weather-guide` agent skill. |
| `tests/` | Unit and integration tests, mirroring the `src/` structure. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools via the barrel in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

This project is licensed under the Apache 2.0 License. See the [LICENSE](./LICENSE) file for details.

DWD's data is licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). When you pass it on, keep the credit lines in `attribution` and say what you changed. Places and warning areas are © GeoBasis-DE / BKG (data modified); city quarters also credit their city or OpenStreetMap contributors.

This project is not affiliated with or endorsed by Deutscher Wetterdienst.
