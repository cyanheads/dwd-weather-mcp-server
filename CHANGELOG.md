# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2027-01-02

Add KOSTRA-DWD-2020 heavy rain return periods, opt-in fire danger forecasts, global radiation, modelled daily soil elements, 10-minute station comparisons, and provisional daily rankings.

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-12-27 · ⚠️ Breaking

Station comparisons follow location changes, observation and comparison pages explain quality codes once, and hourly forecasts identify missing hours.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-12-24

dwd_get_observations without end no longer passes over a nearby station that is a few days behind, and its summary leaves hourly cloud cover codes out of its figures.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-12-24

Fixes 12x rain-radar rate scaling, adds archive-backed hourly gusts and vapour pressure, surfaces ended station records, and adds observation summaries, regional year-so-far comparisons, and village lookup.

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-12-24

First release: current weather, forecasts, rain radar, official warnings, pollen and UV for places in Germany, plus station and regional climate records from Deutscher Wetterdienst (DWD) open data, with SQL over staged rows. Places by name, no API key, STDIO or Streamable HTTP.
