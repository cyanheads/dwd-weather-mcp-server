---
name: dwd-weather-guide
description: Checks, tool choice and SQL for the dwd_* tools (Deutscher Wetterdienst, Germany). Use before calling a value a record, assessing heavy rain return periods, comparing a month at a station, in a state and in Germany, saying that no warning covers a place, placing today or yesterday in the record, choosing or joining stations, filling in for a failed gauge, or writing SQL over staged DWD tables (hot days, dry spells, heating degree days, anomalies, states side by side).
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.5"
---

## Identifiers

| Identifier | Comes from | Goes to |
|:--|:--|:--|
| `cdc:` id of a closed station | `notice` when the place has a nearer ended long record, or dwd_find_stations. The `alternatives` of a result for a place without dates are stations that still report | `station_id` of the climate tools |
| `mosmix:` id of another forecast point | `forecast.point.alternatives` in dwd_get_weather | `station_id` of dwd_get_weather |
| SQL table name | Check that dwd_dataframe_query is listed. Send `stage: true` and use `table.name` if the result includes a table | dwd_dataframe_describe, dwd_dataframe_query. No tool lists tables, so keep each name |

## Before calling something a record

1. **`coverage`.** `years_without_data` names whole years; `gaps` has the exact dates. Ask whether a year that matters is missing: Rheinstetten, the station chosen for Karlsruhe, has no daily maxima from July 1985 to October 2008, so not the summer of 2003.
2. **Another period.** Daily, monthly and yearly records of one station cover different years. Freiburg has no daily maxima from 1922 to April 1949, but the monthly mean of them for every June since 1881. For "the hottest June" ask with `period` `month`.
3. **`doubtful`.** It lists only the values DWD objected to that would be on this page. `coverage.present` minus `of` is how many were left out of an unfiltered ranking: 515 at Freiburg.
4. **`relocations`.** Find the site of each top value by its date. Freiburg's 40.2 °C in 2003 and 39.7 °C in 2026 were measured 2.6 km apart. A comparison keeps readings from outside the circle if the station moved. Use the staged latitude, longitude and elevation for each date. NULL means DWD left that field unknown or its site records disagree.
5. **`quality_level` of the newest values.** Below 7 they are not fully checked, so call them preliminary. Old values keep a low level for good: up to 1980 the best is 5, and Freiburg's 40.2 °C of 2003 has 3.
6. **A longer record nearby.** Compare `first` in `alternatives`, then ask for that station, because `first` hides gaps. Closed stations are missing from `alternatives`, though `notice` names a nearer ended long record of the place when one starts earlier — for Karlsruhe, `cdc:2522` (1876 to 2008), which had 40.2 °C on 9 and 13 August 2003 — and dwd_find_stations lists the rest. For a synoptic weather station named as the place (Zugspitze, Brocken) whose own long record ended, dwd_get_station_climate uses that station directly unless `target` is after it ended.

Name the station and the years: "highest at DWD's Freiburg station since 1881, with no data from 1922 to April 1949", not "highest ever in Freiburg".

## Which rank or return-period tool

| Question | Tool | It does not say |
|:--|:--|:--|
| How unusual was it here? | dwd_get_station_climate | anything about the next town |
| Where was it most extreme? | dwd_rank_stations | whether that was unusual there |
| How unusual was it for a state or Germany? | dwd_get_regional_climate | what any one place had |
| How rare is a rainfall total here (1–100 y)? | dwd_get_rain_return_periods | what any gauge measured (5×5 km KOSTRA-DWD-2020 design cell with per-period ±tolerance_pct; rolling 24 h vs 06:00–06:00 UTC rain day; never extrapolates past 100 y) |

They disagree about the same month, and all are right. June 2026 was the second warmest in Germany since 1881, the warmest in Hessen, Rheinland-Pfalz and Saarland, the sixth warmest in Schleswig-Holstein, and the third warmest at Potsdam since 1893. The wettest place that month was Aschau-Stein with 214.4 mm, which is only 69th of its own 114 Junes, and Bavaria had 78 % of its usual rain. So follow "where" with the station's own rank before you call the place's value exceptional.

- **Highest reading in a month:** send dwd_rank_stations `start` and `end`. With `date` `2026-06`, `temperature_max` ranks means of the daily maxima (29.74 °C at Müllheim); the days of June 2026 give 41.8 °C at Möckern-Drewitz.
- **Wettest or warmest month ever at any station:** no tool has it. `all_time` with `month` ranks single days.
- **An all-time list holds DWD's daily data.** Some stations are older than their daily values, so a record that DWD names elsewhere can be missing. Read `notice`.

## Is there a warning, and what does "no" mean

1. Ask dwd_get_warnings for the town.
2. `coverage` `part_of_place`: read `area_names`, and ask again with that quarter or with coordinates. `altitude_min_m` applies to the spot, not the town: a gale warning above 1,000 m for Freiburg is about the Black Forest slopes, not the old town.
3. Compare `onset` with the time you were asked about, above all with `past_time`: a warning is in the list from its issue, hours before it begins. A `kind` of `watch` is not a warning yet.
4. On the water ask for the water. A shore town does not include it: while Lake Constance had strong wind warnings, Konstanz showed only its own. Send `Lake Constance`, or a coast such as `Nordfriesische Küste` beside `Sylt`.
5. Nothing in force: call dwd_get_outlook for the state. Its `hazards` section covers about two days in detail and the days after in brief, for the whole state and its landscapes, so check whether the town is in the area it names.

`no_active_warnings` says that DWD had no warning for these areas at `snapshot_time`. It does not say that none will come, that the weather is harmless, or that the sea is calm. With `min_level` or `hazard`, take the answer from `status` and `counts`, which ignore both filters.

## Today and yesterday against the record

- `provisional` in dwd_get_station_climate has today when `target` is left out, or the `target` that is not published yet. It exists for daily `temperature_max`, `temperature_min`, `wind_gust_max` and `precipitation`.
- `would_rank` counts all days of the year, so even a very mild December day ranks far down. For "a December record" send `month` 12 and the date as `target`.
- While `day_complete` (or `is_day_over` in dwd_rank_stations) is false, a maximum, gust or sum can only rise and a minimum only fall. "Already a record" is safe; "no record today" is not.
- Days follow UTC. A rain day begins at 06:00 UTC, so rain that fell between midnight and 06:00 UTC counts for the day before.
- For "where is it hottest/wettest today", call dwd_rank_stations with today or an unpublished day for those same four daily elements: it ranks provisionally from unchecked 10-minute WFS values (`provisional.as_of`, `is_day_over`, per-station `missing`; daily-only rain gauges are omitted). Published daily values arrive after 10:00 UTC the next day.

## Choosing a station by hand

**Height before distance in the mountains.** For a town, a station more than 300 m above its lowest ground is passed over. For coordinates the nearest one is taken at any height: a spot on the shore of the Eibsee, at about 1,000 m, gets the forecast and the climate record of the Zugspitze (2,960 m), while its village Grainau gets those of Garmisch-Partenkirchen (719 m). With coordinates in the Alps, Black Forest or Harz compare `elevation_m`, then name the town or send a `station_id`.

**Per-station elements and 10-minute comparisons.** `global_radiation` and the four modelled daily soil elements (`soil_moisture`, `soil_moisture_sand`, `potential_evapotranspiration`, `frost_depth`) live in dwd_get_observations only — not dwd_compare_stations, dwd_rank_stations or dwd_get_station_climate; modelled soil is also refused by dwd_find_stations because DWD's list has no dates. dwd_compare_stations supports `10min` up to 24 hours from WFS, which lags real time (use dwd_get_observations for the newest single-station readings).

**Joining two stations.** Stage both and compare the days they share:

```sql
SELECT count(*)::INTEGER AS days, min(time) AS first_day, max(time) AS last_day,
       round(avg(a.temperature_max - b.temperature_max), 2) AS mean_diff,
       round(stddev(a.temperature_max - b.temperature_max), 2) AS spread
FROM <station_a> a JOIN <station_b> b USING (time)
WHERE coalesce(a.temperature_max_flag, 0) NOT IN (5, 7) AND coalesce(b.temperature_max_flag, 0) NOT IN (5, 7) AND month(time) BETWEEN 6 AND 8
```

Join them only if they share years, the difference is small beside the margin you want to claim, and `relocations` shows that neither has moved since. Karlsruhe was 0.43 °C warmer than Rheinstetten in the summers of 1948 to 1985 (spread 0.91), and Rheinstetten has moved since, so a margin of a few tenths decides nothing. Without shared days (Lingen ended in 2016, Lingen-Baccum began in 2022) report two records.

**Filling in for a failed gauge.** Stage dwd_compare_stations for up to 92 days that end on the day in question. Rank the neighbours by how closely they followed the gauge on wet days, not by distance:

```sql
WITH good AS (SELECT * FROM <gauges> WHERE value IS NOT NULL AND coalesce(flag, 0) NOT IN (5, 7))
SELECT n.station_id, n.station_name, n.elevation_m, count(*)::INTEGER AS wet_days,
       round(avg(abs(n.value - f.value)), 1) AS mean_abs_diff, max(e.value) AS value_on_day
FROM good f JOIN good n ON n.time = f.time AND n.station_id <> f.station_id
LEFT JOIN good e ON e.station_id = n.station_id AND e.time = DATE '2021-07-14'
WHERE f.station_id = 'cdc:105' AND (f.value >= 1 OR n.value >= 1)
GROUP BY ALL ORDER BY mean_abs_diff
```

Leave out gauges that `notice` says DWD has a remark on: about 125 gave too little rain on some days from March to September 2021. DWD's remarks are shown for daily values only, so check the day before you use hours. Give the range of the best few as an estimate, never one number as the measurement. For Ahrbrück on 14 July 2021 the best three with a value, among the gauges within 30 km, had 62 to 82 mm; a wider circle changes them.

## SQL over staged tables

Set `stage` to true, take `table.name`, call dwd_dataframe_describe for the columns, then dwd_dataframe_query. Stage each further series in a call of its own and join the tables by name. If a table has expired, stage it again.

- **Doubtful values and codes** are in the tables. Leave out flags 5 and 7; a flag can be NULL, so write `coalesce(…_flag, 0) NOT IN (5, 7)`. `total` in dwd_compare_stations includes them, `summary` in dwd_get_observations does not, so the two can differ for one station. An hourly `cloud_cover` of -1, rarely 9, is a code and no amount, mostly for fog, though automatic stations often give it without fog: write `cloud_cover BETWEEN 0 AND 8` before taking a mean, which then holds for the other hours only. Interval `day` has the cloud cover of whole days, at most stations. An hourly `wind_direction` of 990 is a code for a light wind of changing direction, and 0 stands for calm: write `wind_direction BETWEEN 1 AND 360` before counting directions.
- **Archive hours can have a control level without a flag.** For hourly gusts, use `SELECT time, wind_gust_max, wind_gust_max_level FROM <table> WHERE wind_gust_max_flag IS NULL ORDER BY time`. For 10-minute observations, `WHERE preliminary` selects rows with unchecked readings. SQL keeps these columns whatever `quality` you chose for the inline page. Look up inline codes in that page’s `quality_legend`.
- **Missing days** look different by tool. dwd_get_observations has no row for a day without any value, and NULL where one of several elements is missing. dwd_compare_stations has a row with NULL.
- **Your own mean is not DWD's normal** where the station moved: DWD's normals of `temperature` are homogenised (`basis`). At Potsdam, which did not move, both agree (June 1991-2020: 17.4 °C). At Freiburg, which moved in 2006, the mean of the raw Junes is 18.9 °C and DWD's normal 18.3 °C, so June 2026 is 3.5 K or 4.1 K too warm. Quote `anomaly` from dwd_get_station_climate, or say which mean you used.

**Hot days per year** (`<daily>`: daily `temperature_max`). Show the missing days instead of dropping their years: 2003 had 55 at Freiburg but lacks three days in autumn. A count with missing days is a minimum, and the year under way isn't over.

```sql
SELECT year(time)::INTEGER AS year, count(*) FILTER (WHERE temperature_max >= 30)::INTEGER AS hot_days,
       (dayofyear(make_date(year(time), 12, 31)) - count(*))::INTEGER AS days_missing
FROM <daily> WHERE temperature_max IS NOT NULL AND coalesce(temperature_max_flag, 0) NOT IN (5, 7)
GROUP BY year(time) ORDER BY hot_days DESC, year
```

**Longest dry spells** (`<daily>`: daily `precipitation`; dry is below 1 mm). A missing or doubtful day ends a spell, so check the days around it.

```sql
WITH dry AS (SELECT time, time - row_number() OVER (ORDER BY time)::INTEGER AS run
  FROM <daily> WHERE precipitation < 1 AND coalesce(precipitation_flag, 0) NOT IN (5, 7))
SELECT min(time) AS first_day, max(time) AS last_day, count(*)::INTEGER AS days
FROM dry GROUP BY run ORDER BY days DESC, first_day LIMIT 5
```

**Heating degree days** (`<daily>`: daily `temperature`; VDI 3807: 20 °C indoors, days below 15 °C). A sum needs every day, so incomplete years are left out.

```sql
SELECT year(time)::INTEGER AS year, round(sum(CASE WHEN temperature < 15 THEN 20 - temperature ELSE 0 END), 1) AS degree_days
FROM <daily> WHERE temperature IS NOT NULL AND coalesce(temperature_flag, 0) NOT IN (5, 7)
GROUP BY year(time) HAVING count(*) = dayofyear(make_date(year(time), 12, 31)) ORDER BY year
```

**All months of a year against a reference period** (`<monthly>`: `interval` `month`, `temperature`). `years` below 30 means that the mean lacks some.

```sql
WITH good AS (SELECT year(time) AS y, month(time)::INTEGER AS month, temperature AS v
  FROM <monthly> WHERE temperature IS NOT NULL AND coalesce(temperature_flag, 0) NOT IN (5, 7))
SELECT month, max(v) FILTER (WHERE y = 2026) AS value, round(avg(v) FILTER (WHERE y BETWEEN 1991 AND 2020), 2) AS mean,
       count(*) FILTER (WHERE y BETWEEN 1991 AND 2020)::INTEGER AS years
FROM good GROUP BY month ORDER BY month
```

**States side by side, with the rank at the time** (`<rain>`, `<temp>`: dwd_get_regional_climate staged once for each element, same season). The tool ranks a year among all years; `driest_then` counts only the years before it.

```sql
WITH j AS (SELECT region, year, p.value AS mm, t.value AS celsius FROM <rain> p JOIN <temp> t USING (region, year) WHERE NOT p.combined),
r AS (SELECT *, avg(mm) FILTER (WHERE year BETWEEN 1961 AND 1990) OVER w AS mm_61, avg(mm) FILTER (WHERE year BETWEEN 1991 AND 2020) OVER w AS mm_91,
  avg(celsius) FILTER (WHERE year BETWEEN 1961 AND 1990) OVER w AS c_61, avg(celsius) FILTER (WHERE year BETWEEN 1991 AND 2020) OVER w AS c_91 FROM j WINDOW w AS (PARTITION BY region))
SELECT region, year, mm, round(100 * mm / mm_61)::INTEGER AS pct_61_90, round(100 * mm / mm_91)::INTEGER AS pct_91_20,
       (SELECT 1 + count(*) FROM r e WHERE e.region = r.region AND e.year < r.year AND e.mm < r.mm)::INTEGER AS driest_then,
       celsius, round(celsius - c_61, 2) AS k_61_90, round(celsius - c_91, 2) AS k_91_20
FROM r WHERE year IN (2003, 2018, 2022) ORDER BY region, year
```
