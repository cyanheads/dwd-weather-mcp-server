/**
 * @fileoverview What a caller can send who has the name of one table and wants that of another. The engine suggests
 * names that are close to a wrong one, and lists what it holds in many ways.
 * @module tests/helpers/sql-name-probes
 */

/** Names that are nearly right, all of them close enough for a suggestion. */
export function guessesAt(mine: string, near: string): string[] {
  return [
    near,
    near.toUpperCase(),
    mine.slice(0, -1),
    mine.slice(0, 24),
    `${mine}x`,
    `main.${near}`,
    `memory.main.${near}`,
    `nope.${near}`,
    `"${near} "`,
    `"${near}.x"`,
    `"${near}%"`,
    'dwd_',
    'dwd',
  ];
}

/** The name in every place of a statement that takes one. */
export function statementsAbout(name: string, mine: string): string[] {
  return [
    `SELECT * FROM ${name}`,
    `SELECT ${name}.time FROM ${mine}`,
    `SELECT ${name} FROM ${mine}`,
    `SELECT ${name}.* FROM ${mine}`,
    `SELECT * FROM ${mine} JOIN ${name} USING (time)`,
    `WITH x AS (SELECT * FROM ${name}) SELECT * FROM x`,
    `WITH ${mine} AS (SELECT 1 AS a) SELECT * FROM ${mine}, ${name}`,
    `SELECT (SELECT max(time) FROM ${name})`,
    `SELECT * FROM (DESCRIBE ${name})`,
    `SELECT * FROM (SUMMARIZE ${name})`,
    `SELECT * FROM (SHOW ${name})`,
    `SELECT ${name}(1)`,
    `SELECT * FROM ${name}(1)`,
    `SELECT 1::${name}`,
    `SELECT 'x' COLLATE ${name}`,
    `SELECT * FROM (PIVOT ${name} ON time IN (1) USING count(*))`,
    `SELECT * FROM (PIVOT ${name} ON time USING count(*))`,
    `SELECT * FROM ${mine} AT (VERSION => 3), ${name}`,
    `SELECT error('x') FROM ${name}`,
    `SELECT * FROM ${name} WHERE`,
    `SELECT * FROM unnest((SELECT time FROM ${name}))`,
  ];
}

/** The functions that take a name in a text. */
export function lookupsOf(name: string): string[] {
  return [
    `SELECT nextval('${name}')`,
    `SELECT currval('${name}')`,
    `SELECT '${name}'::regclass`,
    `SELECT to_regclass('${name}')`,
    `SELECT getvariable('${name}')`,
    `SELECT pg_get_viewdef('${name}')`,
    `SELECT current_setting('${name}')`,
    `SELECT * FROM pragma_table_info('${name}')`,
    `SELECT * FROM pragma_show('${name}')`,
    `SELECT * FROM pragma_storage_info('${name}')`,
    `SELECT * FROM seq_scan('${name}')`,
    `SELECT * FROM histogram_values(${name}, time)`,
    `SELECT * FROM query_table('${name}')`,
    `SELECT * FROM query('SELECT * FROM ${name}')`,
    `SELECT * FROM duckdb_table_sample('${name}')`,
  ];
}

/** What the engine tells about itself, in every way there is to ask for its tables. */
export const ENGINE_LISTS: readonly string[] = [
  'SHOW TABLES',
  'SELECT * FROM (SHOW TABLES)',
  'SELECT * FROM (SHOW ALL TABLES)',
  'SELECT * FROM (SHOW)',
  'SELECT * FROM (SHOW TABLES FROM main)',
  'SELECT * FROM (DESCRIBE)',
  'SELECT * FROM information_schema.tables',
  'SELECT * FROM "information_schema"."columns"',
  'SELECT table_name FROM system.information_schema.tables',
  'SELECT * FROM pg_catalog.pg_class',
  'SELECT relname FROM pg_class',
  'SELECT * FROM pg_tables',
  'SELECT * FROM pg_attribute',
  'SELECT * FROM sqlite_master',
  'SELECT * FROM sqlite_schema',
  'SELECT * FROM duckdb_tables',
  'SELECT * FROM "DUCKDB_TABLES"()',
  'SELECT * FROM duckdb_columns()',
  'SELECT * FROM duckdb_views()',
  'SELECT * FROM duckdb_logs',
  'SELECT * FROM duckdb_prepared_statements()',
  'SELECT * FROM pragma_show_tables()',
  'SELECT * FROM pragma_show_tables_expanded()',
  'SELECT * FROM pragma_database_size()',
  'SELECT * FROM pragma_metadata_info()',
  "SELECT * FROM sql_auto_complete('SELECT * FROM dwd_')",
  'SELECT current_query()',
  'SELECT obj_description(1)',
  'SELECT col_description(1, 1)',
  'SELECT * FROM checkpoint()',
  "SELECT * FROM glob('*')",
  'SELECT x',
  'SELECT * FROM main',
  'SELECT time FROM dwd',
  'SELECT * FROM memory.main',
  'SELECT ',
];
