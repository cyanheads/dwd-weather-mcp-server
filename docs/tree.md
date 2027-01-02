# dwd-weather-mcp-server - Directory Structure

Generated on: 2027-01-02 08:17:30

```text
dwd-weather-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.1.x/
│   ├── 0.2.x/
│   ├── 0.3.x/
│   └── template.md
├── data/
│   ├── centres.csv
│   ├── extracted-on.txt
│   ├── municipalities.csv
│   ├── README.md
│   └── warning-cells.csv
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── tree.ts
│   └── update-places.ts
├── skills/
│   └── dwd-weather-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── tools/
│   │   │   ├── definitions/
│   │   │   │   ├── compare-stations.tool.ts
│   │   │   │   ├── dataframe-describe.tool.ts
│   │   │   │   ├── dataframe-drop.tool.ts
│   │   │   │   ├── dataframe-query.tool.ts
│   │   │   │   ├── find-stations.tool.ts
│   │   │   │   ├── get-health-forecast.tool.ts
│   │   │   │   ├── get-observations.tool.ts
│   │   │   │   ├── get-outlook.tool.ts
│   │   │   │   ├── get-rain-radar.tool.ts
│   │   │   │   ├── get-rain-return-periods.tool.ts
│   │   │   │   ├── get-regional-climate.tool.ts
│   │   │   │   ├── get-station-climate.tool.ts
│   │   │   │   ├── get-warnings.tool.ts
│   │   │   │   ├── get-weather.tool.ts
│   │   │   │   ├── index.ts
│   │   │   │   ├── list-reference.tool.ts
│   │   │   │   └── rank-stations.tool.ts
│   │   │   ├── render/
│   │   │   │   ├── climate-blocks.ts
│   │   │   │   ├── markdown.ts
│   │   │   │   ├── notice.ts
│   │   │   │   └── result-blocks.ts
│   │   │   └── schemas/
│   │   │       ├── attribution.ts
│   │   │       ├── climate-output.ts
│   │   │       ├── element-input.ts
│   │   │       ├── limit-input.ts
│   │   │       ├── location-input.ts
│   │   │       ├── past-time-input.ts
│   │   │       ├── quality.ts
│   │   │       ├── resolved-output.ts
│   │   │       ├── state-input.ts
│   │   │       └── text-input.ts
│   │   └── server-instructions.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── canvas-accessor.ts
│   │   │   ├── result-size.ts
│   │   │   ├── sql-errors.ts
│   │   │   ├── sql-functions.ts
│   │   │   ├── sql-guard.ts
│   │   │   ├── sql-query.ts
│   │   │   ├── sql-text.ts
│   │   │   ├── sql-tree.ts
│   │   │   ├── stage-table.ts
│   │   │   ├── staged-tables.ts
│   │   │   ├── statement-size.ts
│   │   │   └── table-name.ts
│   │   ├── climate/
│   │   │   ├── absent-values.ts
│   │   │   ├── coverage.ts
│   │   │   ├── daily-solar-index.ts
│   │   │   ├── daily-solar.ts
│   │   │   ├── data-remarks.ts
│   │   │   ├── day-definitions.ts
│   │   │   ├── elements.ts
│   │   │   ├── hourly-archive-index.ts
│   │   │   ├── hourly-archive.ts
│   │   │   ├── join-records.ts
│   │   │   ├── missing-records.ts
│   │   │   ├── national-ranking.ts
│   │   │   ├── normals.ts
│   │   │   ├── observe-station.ts
│   │   │   ├── provisional-ranking.ts
│   │   │   ├── provisional.ts
│   │   │   ├── quality.ts
│   │   │   ├── ranking-parts.ts
│   │   │   ├── ranking.ts
│   │   │   ├── read-series.ts
│   │   │   ├── reference-periods.ts
│   │   │   ├── series-record.ts
│   │   │   ├── shared-definitions.ts
│   │   │   ├── slots.ts
│   │   │   ├── soil-daily.ts
│   │   │   ├── station-gaps.ts
│   │   │   ├── station-record.ts
│   │   │   ├── station-set.ts
│   │   │   ├── summarize-record.ts
│   │   │   ├── ten-minute.ts
│   │   │   ├── time-steps.ts
│   │   │   └── withdrawals.ts
│   │   ├── dwd/
│   │   │   ├── attribution.ts
│   │   │   ├── deadline.ts
│   │   │   ├── delimited-text.ts
│   │   │   ├── dwd-client.ts
│   │   │   ├── dwd-errors.ts
│   │   │   ├── if-readable.ts
│   │   │   ├── shared-load.ts
│   │   │   ├── source-status.ts
│   │   │   ├── turns.ts
│   │   │   ├── wfs.ts
│   │   │   └── zip.ts
│   │   ├── forecast/
│   │   │   ├── current-report.ts
│   │   │   ├── daily-summary.ts
│   │   │   ├── day-calendar.ts
│   │   │   ├── fire-danger.ts
│   │   │   ├── hourly-window.ts
│   │   │   ├── mosmix.ts
│   │   │   ├── nearest-forecast.ts
│   │   │   ├── row-values.ts
│   │   │   └── weather-codes.ts
│   │   ├── health/
│   │   │   ├── health-areas.ts
│   │   │   └── health-files.ts
│   │   ├── kostra/
│   │   │   ├── epsg3035.ts
│   │   │   ├── kostra-grid.ts
│   │   │   └── return-periods.ts
│   │   ├── outlook/
│   │   │   └── outlook-texts.ts
│   │   ├── places/
│   │   │   ├── cell-map.ts
│   │   │   ├── find-named.ts
│   │   │   ├── geo-point.ts
│   │   │   ├── local-names.ts
│   │   │   ├── match-place.ts
│   │   │   ├── normalize-name.ts
│   │   │   ├── place-aliases.ts
│   │   │   ├── place-index.ts
│   │   │   ├── regions.ts
│   │   │   ├── resolve-location.ts
│   │   │   └── resolved-place.ts
│   │   ├── radar/
│   │   │   └── rain-radar.ts
│   │   ├── reference/
│   │   │   ├── filter-entries.ts
│   │   │   ├── reference-topics.ts
│   │   │   └── source-entries.ts
│   │   ├── regional/
│   │   │   └── regional-series.ts
│   │   ├── stations/
│   │   │   ├── choose-station.ts
│   │   │   ├── climate-station-choice.ts
│   │   │   ├── closures.ts
│   │   │   ├── find-station.ts
│   │   │   ├── forecast-points.ts
│   │   │   ├── index-lifetimes.ts
│   │   │   ├── inventory.ts
│   │   │   ├── relocations.ts
│   │   │   ├── search-stations.ts
│   │   │   ├── site-values.ts
│   │   │   ├── state-outlines.ts
│   │   │   ├── station-ids.ts
│   │   │   ├── station-index.ts
│   │   │   ├── synoptic-stations.ts
│   │   │   └── unplaced-stations.ts
│   │   ├── text/
│   │   │   └── spelling-key.ts
│   │   ├── time/
│   │   │   ├── berlin-time.ts
│   │   │   ├── calendar-date.ts
│   │   │   └── date-input.ts
│   │   └── warnings/
│   │       ├── cap-parser.ts
│   │       ├── warning-areas.ts
│   │       ├── warning-codes.ts
│   │       ├── warning-feed.ts
│   │       ├── warning-match.ts
│   │       └── warning-summary.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   └── dwd/
│   │       ├── CAP_20261224_coast_gusts.DEU.xml
│   │       ├── CAP_20261224_persistent_rain.DEU.xml
│   │       ├── MOSMIX_L_2026122403_P0489.kml
│   │       └── regional_averages_rr_summer.txt
│   ├── fuzz/
│   │   └── tools.fuzz.test.ts
│   ├── helpers/
│   │   ├── cap-file.ts
│   │   ├── climate-files.ts
│   │   ├── cpu-growth.ts
│   │   ├── dwd-answers.ts
│   │   ├── fake-dwd.ts
│   │   ├── fake-map.ts
│   │   ├── forecast-file.ts
│   │   ├── health-server.ts
│   │   ├── keep-place-index.ts
│   │   ├── measurement-server.ts
│   │   ├── normals-files.ts
│   │   ├── outlook-files.ts
│   │   ├── place-rows.ts
│   │   ├── points-around.ts
│   │   ├── published-schema.ts
│   │   ├── radar-server.ts
│   │   ├── read-markdown.ts
│   │   ├── regional-files.ts
│   │   ├── report-file.ts
│   │   ├── sql-name-probes.ts
│   │   ├── sql-server.ts
│   │   ├── sql-tables.ts
│   │   ├── station-list.ts
│   │   ├── station-server.ts
│   │   ├── stdio-server.ts
│   │   ├── ten-minute-values.ts
│   │   ├── test-deadline.ts
│   │   ├── tracked-call.ts
│   │   ├── warning-file.ts
│   │   ├── watch-decoding.ts
│   │   └── zip-file.ts
│   ├── integration/
│   │   ├── cell-map.int.test.ts
│   │   ├── compare-stations.int.test.ts
│   │   ├── dwd-client.int.test.ts
│   │   ├── national-ranking.int.test.ts
│   │   ├── observations.int.test.ts
│   │   ├── outlook.int.test.ts
│   │   ├── place-names.int.test.ts
│   │   ├── regional-climate.int.test.ts
│   │   ├── server-start.int.test.ts
│   │   ├── sql-limits.int.test.ts
│   │   ├── sql-queries.int.test.ts
│   │   ├── sql-server.int.test.ts
│   │   ├── staged-rows.int.test.ts
│   │   ├── station-climate.int.test.ts
│   │   └── warnings.int.test.ts
│   ├── scripts/
│   │   └── update-places.test.ts
│   ├── services/
│   │   ├── canvas/
│   │   │   ├── canvas-accessor.test.ts
│   │   │   ├── result-size.test.ts
│   │   │   ├── sql-functions.test.ts
│   │   │   ├── sql-guard.test.ts
│   │   │   ├── staged-tables.test.ts
│   │   │   ├── statement-size.test.ts
│   │   │   └── table-name.test.ts
│   │   ├── climate/
│   │   │   ├── absent-values.test.ts
│   │   │   ├── coverage.test.ts
│   │   │   ├── daily-solar.test.ts
│   │   │   ├── data-remarks.test.ts
│   │   │   ├── day-definitions.test.ts
│   │   │   ├── elements.test.ts
│   │   │   ├── hourly-archive.test.ts
│   │   │   ├── national-ranking.test.ts
│   │   │   ├── normals.test.ts
│   │   │   ├── provisional-ranking.test.ts
│   │   │   ├── provisional.test.ts
│   │   │   ├── quality.test.ts
│   │   │   ├── ranking-parts.test.ts
│   │   │   ├── ranking.test.ts
│   │   │   ├── read-series.test.ts
│   │   │   ├── series-record.test.ts
│   │   │   ├── shared-definitions.test.ts
│   │   │   ├── slots.test.ts
│   │   │   ├── soil-daily.test.ts
│   │   │   ├── station-gaps.test.ts
│   │   │   ├── station-set.test.ts
│   │   │   ├── summarize-record.test.ts
│   │   │   ├── ten-minute.test.ts
│   │   │   ├── time-steps.test.ts
│   │   │   └── withdrawals.test.ts
│   │   ├── dwd/
│   │   │   ├── deadline.test.ts
│   │   │   ├── delimited-text.test.ts
│   │   │   ├── dwd-client-again.test.ts
│   │   │   ├── dwd-client-backup.test.ts
│   │   │   ├── dwd-client-shutdown.test.ts
│   │   │   ├── dwd-client-time.test.ts
│   │   │   ├── dwd-client.test.ts
│   │   │   ├── dwd-errors.test.ts
│   │   │   ├── shared-load.test.ts
│   │   │   ├── source-status.test.ts
│   │   │   ├── wfs.test.ts
│   │   │   └── zip.test.ts
│   │   ├── forecast/
│   │   │   ├── current-report.test.ts
│   │   │   ├── daily-summary.test.ts
│   │   │   ├── fire-danger.test.ts
│   │   │   ├── hourly-window.test.ts
│   │   │   ├── mosmix.test.ts
│   │   │   ├── nearest-forecast.test.ts
│   │   │   └── weather-codes.test.ts
│   │   ├── health/
│   │   │   ├── health-areas.test.ts
│   │   │   ├── health-files-cache.test.ts
│   │   │   └── health-files.test.ts
│   │   ├── kostra/
│   │   │   ├── epsg3035.test.ts
│   │   │   ├── kostra-fixture.ts
│   │   │   ├── kostra-grid.test.ts
│   │   │   └── return-periods.test.ts
│   │   ├── outlook/
│   │   │   ├── outlook-cache.test.ts
│   │   │   └── outlook-texts.test.ts
│   │   ├── places/
│   │   │   ├── cell-map.test.ts
│   │   │   ├── find-named.test.ts
│   │   │   ├── geo-point.test.ts
│   │   │   ├── local-names.test.ts
│   │   │   ├── match-place.test.ts
│   │   │   ├── normalize-name.test.ts
│   │   │   ├── place-files.test.ts
│   │   │   ├── place-index.test.ts
│   │   │   ├── regions.test.ts
│   │   │   └── resolve-location.test.ts
│   │   ├── radar/
│   │   │   └── rain-radar.test.ts
│   │   ├── reference/
│   │   │   ├── filter-entries.test.ts
│   │   │   ├── reference-topics.test.ts
│   │   │   └── source-entries.test.ts
│   │   ├── regional/
│   │   │   └── regional-series.test.ts
│   │   ├── stations/
│   │   │   ├── choose-station.test.ts
│   │   │   ├── climate-station-choice.test.ts
│   │   │   ├── closures.test.ts
│   │   │   ├── find-station.test.ts
│   │   │   ├── forecast-points.test.ts
│   │   │   ├── inventory.test.ts
│   │   │   ├── relocations.test.ts
│   │   │   ├── search-stations.test.ts
│   │   │   ├── state-outlines.test.ts
│   │   │   ├── station-ids.test.ts
│   │   │   └── station-index.test.ts
│   │   ├── text/
│   │   │   └── spelling-key.test.ts
│   │   ├── time/
│   │   │   ├── berlin-time.test.ts
│   │   │   ├── calendar-date.test.ts
│   │   │   └── date-input.test.ts
│   │   └── warnings/
│   │       ├── cap-parser.test.ts
│   │       ├── warning-areas.test.ts
│   │       ├── warning-codes.test.ts
│   │       ├── warning-feed.test.ts
│   │       ├── warning-match.test.ts
│   │       └── warning-summary.test.ts
│   ├── smoke/
│   │   └── definitions.smoke.test.ts
│   ├── tools/
│   │   ├── render/
│   │   │   ├── climate-blocks.test.ts
│   │   │   ├── markdown.test.ts
│   │   │   ├── notice.test.ts
│   │   │   └── result-blocks.test.ts
│   │   ├── schemas/
│   │   │   ├── element-input.test.ts
│   │   │   ├── limit-input.test.ts
│   │   │   ├── location-input.test.ts
│   │   │   ├── output-blocks.test.ts
│   │   │   └── text-input.test.ts
│   │   ├── compare-stations.tool.test.ts
│   │   ├── dataframe-tools.test.ts
│   │   ├── error-texts.test.ts
│   │   ├── find-stations.tool.test.ts
│   │   ├── get-health-forecast.tool.test.ts
│   │   ├── get-observations.tool.test.ts
│   │   ├── get-outlook.tool.test.ts
│   │   ├── get-rain-radar.tool.test.ts
│   │   ├── get-rain-return-periods.tool.test.ts
│   │   ├── get-regional-climate.tool.test.ts
│   │   ├── get-station-climate.tool.test.ts
│   │   ├── get-warnings.tool.test.ts
│   │   ├── get-weather.tool.test.ts
│   │   ├── interval-recovery.test.ts
│   │   ├── list-reference.tool.test.ts
│   │   ├── rank-stations.tool.test.ts
│   │   └── refresh-notices.test.ts
│   └── server-instructions.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
