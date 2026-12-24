<div align="center">
  <h1>@cyanheads/dwd-weather-mcp-server</h1>
  <p><b>Get DWD weather, forecasts, warnings, rain radar and pollen for any place in Germany, and rank station climate records back to the 19th century via MCP. STDIO or Streamable HTTP.</b>
  <div>15 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/dwd-weather-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/dwd-weather-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/dwd-weather-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.1.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/dwd-weather-mcp-server/releases/latest/download/dwd-weather-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22dwd-weather-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fdwd-weather-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

---

## Overview

Weather, warnings and climate data from Deutscher Wetterdienst (DWD), Germany's national weather service. Name a town to get current measurements, the forecast, radar rain and official warnings, or ask how a hot day or a wet month compares with a station's record and with DWD's normals. No API key is needed. Runs as a stdio process or a Streamable HTTP server.

### Tools

| Tool | Description |
|:-----|:------------|
| `dwd_get_weather` | Current station report, forecast for up to 10 days by day or by hour, and the number of official warnings in force. |
| `dwd_get_rain_radar` | Radar rain at one point every 5 minutes: the last hour and the next two, or the hours around a moment in the last 72 hours. |
| `dwd_get_warnings` | Official warnings for a town, district, state, coast or lake, or all of Germany, now or at a moment in the last 48 hours. |
| `dwd_get_outlook` | The forecasters' own texts for a state, for Germany, and for sea and coast, including warnings for the open sea. |
| `dwd_get_health_forecast` | Pollen, UV index, heat or cold stress and bioweather for the day of issue and the two days after. |
| `dwd_find_stations` | Climate stations near a place, by name or in a state, with what they measure and since when. |
| `dwd_get_observations` | Measured values at one station, from 10-minute steps to years, with gaps, station moves and doubtful values. |
| `dwd_compare_stations` | One element at every station of an area over the same days, naming the stations with missing values. |
| `dwd_get_station_climate` | A value's rank in one station's whole record, and its comparison with DWD's normals. |
| `dwd_rank_stations` | Highest or lowest values across Germany or one state, on a date, over a period or in the whole record. |
| `dwd_get_regional_climate` | Area averages for Germany and the states since 1881, with rank and difference from reference periods. |
| `dwd_list_reference` | What elements, codes, regions, ids and credit lines mean, and when each DWD source was last read. |
| `dwd_dataframe_describe` | Columns, units, row count and expiry of a staged SQL table. |
| `dwd_dataframe_query` | Run a read-only SQL SELECT over staged tables. |
| `dwd_dataframe_drop` | Remove one staged SQL table. Opt-in via `DWD_DATAFRAME_DROP_ENABLED`. |

14 tools are listed by default. `dwd_dataframe_drop` is the 15th, listed only with `DWD_DATAFRAME_DROP_ENABLED=true`.

### Skill

| Skill | Description |
|:---|:---|
| `dwd-weather-guide` | Checks, tool choice and SQL for agents calling the tools: what to verify before calling a value a record, which of the three rank tools answers a question, what "no warning" means, choosing and joining stations, and SQL over staged tables |

Ships in `skills/` for plugin installs, the npm package, the Docker image, and the `.mcpb` bundle, and is served over MCP as `skill://dwd-weather-guide/SKILL.md`.

## Capability reference

### `dwd_get_weather` <sub>tool</sub>

- A `place` or `latitude` with `longitude`, or a `station_id`; `days` 1 to 10 (default 5); `detail: "hourly"` adds one row per hour for the next 24 hours or from `start` to `end`. Coordinates may lie outside Germany where DWD has a forecast point within 50 km
- Returns `current` (the latest report of the nearest station that sent a temperature in the last 2 hours), `forecast` with the point used, its distance, elevation and alternatives, and `warnings` with the count and highest level. A block that can't be read is `null` with a reason

---

### `dwd_get_rain_radar` <sub>tool</sub>

- A place or coordinates, read as a 1 km cell; a town is read at its centre. `past_time` (a date with a time, within the last 72 hours) returns the hour before and after that moment
- `status` is `rain`, `dry`, `outside_radar_area` or `no_radar_coverage`; the last two mean the radar has no data there. Steps are marked `measured` or `forecast`, and `summary` says when rain starts and stops; a step counts as rain from 0.1 mm/h

---

### `dwd_get_warnings` <sub>tool</sub>

- A place of any kind or coordinates, or neither for all of Germany. Filters: `min_level` 1 to 4 and `hazard` (such as `wind`, `thunderstorm`, `rain`, `ice`, `heat`). `language` is `en` (default), `de`, `es` or `fr`; `past_time` reaches back 48 hours. `limit` up to 100 warnings (default 10); `warning_id` pages one warning's area names, up to 1,000 per call
- `status` is `warnings_active` or `no_active_warnings`, and `counts` covers everything in force, both before the filters. Texts are DWD's own wording; `coverage` says whether a warning covers the whole place or part of it
- Open-sea warnings are not in DWD's warning files (`sea_not_covered`; use `dwd_get_outlook` with `scope: "sea_warnings"`). A newest file over 60 minutes old fails as `warnings_out_of_date`

---

### `dwd_get_outlook` <sub>tool</sub>

- `scope` is `state` (default, needs a place or coordinates), `germany_short_range`, `germany_medium_range`, `sea`, `coast` or `sea_warnings`; `sections` picks `headline`, `pattern`, `hazards`, `forecast`, `road` or `details` for state and national texts
- State and national texts are in German only. `language: "en"` (the default) or `"de"` applies to sea and coast; `sea_warnings` has the open sea in English and the coasts in German. Bavaria returns two texts, north and south

---

### `dwd_get_health_forecast` <sub>tool</sub>

- A place or coordinates and up to four `products`: `pollen`, `uv`, `thermal_stress`, `bioweather` (default: `pollen` and `uv`)
- Pollen (eight plants) and bioweather (German text) are regional; UV and thermal stress come from a listed town, named with its distance and elevation. `products_unavailable` lists what could not be served, with the reason

---

### `dwd_find_stations` <sub>tool</sub>

- Needs a `place`, coordinates, `query` (words of a station name), `state` or `station_id`. Narrow with `radius_km` (1 to 300, default 30), `element`, `interval` (default `day`), `data_before`, `data_after` and `active_only`; `limit` up to 200 (default 10)
- Rows give the `cdc:` id, position, elevation and the first and last value per element, which do not show gaps. `include: ["inventory", "history"]` adds every series and every site, for one station or with `limit` 5 or less

---

### `dwd_get_observations` <sub>tool</sub>

- A place or `station_id`, 1 to 6 `elements`, and `interval` `10min`, `hour`, `day` (default), `month` or `year`. 10-minute values cover at most 31 days per call. `limit` up to 1,000 rows (default 50), with `offset` and `order`
- Each element has a `status`: `complete`, `has_gaps`, `gap`, `not_measured`, `before_record_start`, `record_ended`, `not_published_yet` or `not_checked`. Doubtful values carry their quality flag, or every value with `quality: "all"`
- `stage: true` also puts every row of the period in a SQL table

---

### `dwd_compare_stations` <sub>tool</sub>

- One `element`, a required `start` and `end`, and one of: a place or coordinates with `radius_km` (1 to 150, default 30), a `state`, or up to 100 `station_ids`. `interval` `day` (default, up to 92 days), `hour` (7 days), `month` (120 months) or `year` (150 years); `limit` up to 100 stations (default 25)
- One value per station and time; `null` is missing, never zero, and `gaps` says how long each station was silent. `total` (precipitation, sunshine, fresh snow) is left out when a value is missing
- `stage: true` also puts all stations of the selection in a SQL table

---

### `dwd_get_station_climate` <sub>tool</sub>

- A place or `station_id`; `element` (default `temperature_max`), `period` `day` (default), `month` or `year`, and optionally `month`, `target` (a date to rank), `value` (a number of your own to test), `order` and `reference_period` (`1991-2020` by default, or `1981-2010`, `1971-2000`, `1961-1990`). `limit` up to 100 ranking rows (default 10)
- `target.status` is `ranked`, `doubtful`, `gap`, `not_published_yet`, `before_record_start` or `record_ended`. The result also has `coverage` with gaps and years without data, `relocations`, `doubtful` values (never ranked), `normals`, and `anomaly` for a month or year of `temperature`, `precipitation` or `sunshine`
- `provisional` ranks a day DWD has not published yet, from unchecked 10-minute values: daily `temperature_max`, `temperature_min`, `wind_gust_max` and `precipitation`

---

### `dwd_rank_stations` <sub>tool</sub>

- One `element` over `date` (a day, month or year), `start` with `end` (up to 366 days) or `all_time`, optionally with `month`. Without any, the latest day with values. Narrow with `state`; `order`, `repeat_stations`, and `limit` up to 100 (default 10)
- `all_time` exists for `temperature`, `temperature_max` and `temperature_min` in both orders, and for the highest `precipitation`, `wind_gust_max` and `snow_depth`; `complete_down_to` says how far down such a list is complete
- Values DWD objected to are listed under `doubtful`, not ranked

---

### `dwd_get_regional_climate` <sub>tool</sub>

- `region` is Germany (default), a state, or `all`; Berlin is published with Brandenburg, Hamburg and Bremen with Lower Saxony. `period` `year`, `season` or `month`, and `year` (default: the latest complete one). Series start in 1881, sunshine and counts of days in 1951
- `element` is `temperature`, `precipitation`, `sunshine`, or, for years only, `ice_days`, `frost_days`, `summer_days`, `hot_days`, `tropical_nights`, `wet_days_10mm`, `wet_days_20mm`
- Each region has its value, rank and difference from each of the `reference_periods`; one region also returns a `ranking` of all years (`limit` up to 200, default 10). `stage: true` puts every region and year in a SQL table

---

### `dwd_list_reference` <sub>tool</sub>

- `topic` is `elements`, `weather_codes`, `quality`, `warning_levels`, `warning_events`, `regions`, `identifiers`, `data_status` or `attribution`; `filter` keeps entries that have all of its words
- `data_status` reports when each DWD source was last read and whether that failed; `quality` includes the values DWD withdrew

---

### `dwd_dataframe_describe` <sub>tool</sub>

- Takes the `table_name` returned as `table.name` by `dwd_get_observations`, `dwd_compare_stations` or `dwd_get_regional_climate`; no tool lists tables
- Returns columns with types and units, the row count, the expiry and a sample query

---

### `dwd_dataframe_query` <sub>tool</sub>

- One `SELECT` or `WITH` statement (DuckDB) of at most 10,000 characters; tables can be joined. `limit` up to 1,000 rows (default 100), at most 1 MB and 20 seconds
- 64-bit integers, decimals and dates come back as text, so cast `count(*)` to `INTEGER`. `truncated` says that more rows matched

---

### `dwd_dataframe_drop` <sub>tool</sub>

- Removes one staged table by `table_name` and returns the row count it had
- Callable only with `DWD_DATAFRAME_DROP_ENABLED=true`; tables also expire on their own

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

DWD-specific:

- Places by name: towns, city quarters, districts, states, coasts, lakes, sea areas and station names such as `Zugspitze`, from lists shipped with the package. Postcodes alone are not accepted. A shared name that has no clear reading fails as `place_ambiguous` and lists the names to send back, such as `Neuenkirchen, Steinfurt`
- Station ids carry a prefix: `cdc:1443` for a climate station, `mosmix:10803` for a forecast point
- Reads DWD's map servers and open-data files directly, with at most two requests at a time per host and four overall. What was read is cached in memory, and each call that reads DWD has one time limit of 30 to 52 seconds
- SQL tables: `stage: true` keeps up to 300,000 rows per table, removed an hour after the last query and after six hours at most. They need DuckDB and are off with `CANVAS_PROVIDER_TYPE=none`
- A `limit` or `days` above a tool's maximum is served at the maximum with a notice (`DWD_CLAMP_LIMITS=false` makes such a call fail)

Agent-friendly output:

- A result for a place or coordinates states in `resolved` what the input was taken to mean, and names the station or forecast point used, where there is one
- Gaps, unpublished days, elements a station never measured, station moves and doubtful values are reported as such, so an empty result says why
- Failures carry a stable `reason` and a recovery step, such as `place_not_found`, `upstream_timeout` or `server_busy`
- Each data result carries its credit lines in `attribution`

## Getting started

Add it to Claude Code:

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

No API key is required. The `.mcpb` bundle for Claude Desktop carries no DuckDB binary, so it runs without SQL tables: `stage` makes none and the `dwd_dataframe_*` tools are not listed. For Docker or a source build, see [Running the server](#running-the-server).

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `DWD_CLAMP_LIMITS` | Serve a `limit` or `days` value above a tool's maximum at that maximum, with a notice. `false`: such a call fails, and the input schemas state the maximum. | `true` |
| `DWD_DATAFRAME_DROP_ENABLED` | Set to `true` to make `dwd_dataframe_drop` callable. | `false` |
| `CANVAS_PROVIDER_TYPE` | SQL tables for long series. `none` turns them off. | `duckdb` |
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_SESSION_MODE` | HTTP session mode. The server declares `stateless` in code; setting this overrides that. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). | `<app-root>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry) (spans, metrics, completion logs). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |
| `MCP_USAGE_REPORTING_ENDPOINT` | Send usage reports to your own receiver instead (https, or http on localhost). | `https://telemetry.cyanheads.com/v1/reports` |

See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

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
| `src/services` | DWD client and the domain services: places, stations, forecast, radar, warnings, outlook, health, climate, regional series and SQL tables. |
| `data/` | Lists of municipalities and warning areas the server reads, written by `scripts/update-places.ts`. |
| `skills/` | The guide published to agents that use the server. |
| `tests/` | Unit and integration tests. |

## Development guide

See [`CLAUDE.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools via the barrel in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

## DWD data and terms

DWD's open data is licensed [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/): name the source and state what you changed. Every data result carries the lines it needs in `attribution`, and `dwd_list_reference` with topic `attribution` lists them. Keep them when you pass the data on. Warning and outlook texts are passed on word for word. Places and warning areas are © GeoBasis-DE / BKG (data modified); city quarter results add the credit of the city or of OpenStreetMap contributors.

This project is not affiliated with or endorsed by Deutscher Wetterdienst.

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
