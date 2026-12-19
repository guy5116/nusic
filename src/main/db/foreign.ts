// A library database from elsewhere (a restored backup, ADR-372; a portable library, ADR-460) is
// untrusted input. Its rows become file names (job staging folders, cover files), paths (a
// song's place in its folder), URLs yt-dlp fetches and values the UI draws. Before Nusic uses
// one, every row must hold what Nusic itself writes: the column types, enums and flags the
// Drizzle schema declares, timestamps a Date can hold, ratings and counts in range, valid JSON,
// and the formats below. One row that doesn't refuses the whole file (ADR-570).
import { isAbsolute, posix, win32 } from 'node:path';
import type Database from 'better-sqlite3';
import { is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { CoverHashSchema } from '../../shared/covers';
import { JOB_STATUSES } from '../../shared/downloads';
import { SESSION_STATUSES } from '../../shared/playlist-import';
import { RelPathSchema } from '../../shared/scanner-protocol';
import { isUlid } from '../downloads/jobs';
import * as schema from './schema';

/** The largest epoch ms a Date holds; past it `toISOString` and Intl formatting throw. */
const DATE_MAX = 8.64e15;
/** Integer columns that are times (epoch ms), by name: `*_at`, `at`, mtimes, `missing_since`. */
const TIME = /(^|_)at$|mtime|^missing_since$/;
/**
 * Ranges the schema can't say (data-model.md), by column name in any table: a rating outside 0–5
 * breaks the Songs table; counts, sizes and durations are never negative.
 */
const RANGES: [RegExp, number, number][] = [
  [/^rating$/, 0, 5],
  [/(^|_)count$|^size$|^bytes$|^attempts$|^duration_ms$|^ms_listened$/, 0, Number.MAX_SAFE_INTEGER],
];
/** Enums the schema types only in TypeScript. */
const ENUMS: Record<string, Record<string, readonly string[]>> = {
  download_jobs: { status: JOB_STATUSES },
  import_sessions: { status: SESSION_STATUSES },
};

const httpUrl = (v: unknown): boolean => {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password;
  } catch {
    return false;
  }
};
/** On Windows a backslash separates too; elsewhere it is part of a file's name. */
const relPath = (v: unknown): boolean =>
  RelPathSchema.safeParse(v).success &&
  !(process.platform === 'win32' && String(v).split(/[/\\]/).includes('..'));
const hash = (v: unknown): boolean => v === null || CoverHashSchema.safeParse(v).success;
/** A folder's path as this computer or another OS wrote it; resolved against nothing. */
const rootPath = (v: unknown): boolean =>
  typeof v === 'string' &&
  !v.includes('\0') &&
  (isAbsolute(v) || posix.isAbsolute(v) || win32.isAbsolute(v));

/** Values a query reads, each of which must pass. Rows of undo entries come back on Undo. */
const FORMATS: { table: string; column: string; sql: string; ok: (v: unknown) => boolean }[] = [
  { table: 'download_jobs', column: 'id', sql: 'SELECT id FROM download_jobs', ok: isUlid },
  { table: 'download_jobs', column: 'url', sql: 'SELECT url FROM download_jobs', ok: httpUrl },
  { table: 'covers', column: 'hash', sql: 'SELECT hash FROM covers', ok: hash },
  { table: 'tracks', column: 'cover_hash', sql: 'SELECT cover_hash FROM tracks', ok: hash },
  { table: 'albums', column: 'cover_hash', sql: 'SELECT cover_hash FROM albums', ok: hash },
  { table: 'tracks', column: 'rel_path', sql: 'SELECT rel_path FROM tracks', ok: relPath },
  {
    table: 'scan_issues',
    column: 'rel_path',
    sql: 'SELECT rel_path FROM scan_issues',
    ok: relPath,
  },
  {
    table: 'removed_files',
    column: 'rel_path',
    sql: 'SELECT rel_path FROM removed_files',
    ok: relPath,
  },
  { table: 'library_roots', column: 'path', sql: 'SELECT path FROM library_roots', ok: rootPath },
  ...(['rel_path', 'cover_hash'] as const).map((c) => ({
    table: 'undo_log',
    column: 'payload_json',
    sql: `SELECT j.value ->> '${c}' FROM undo_log u, json_each(u.payload_json, '$.tracks') j
      WHERE u.kind IN ('trash', 'library_remove')`,
    ok: (v: unknown) => (c === 'rel_path' ? relPath(v) : hash(v ?? null)),
  })),
  {
    table: 'undo_log',
    column: 'payload_json',
    sql: `SELECT j.value ->> 'cover_hash' FROM undo_log u, json_each(u.payload_json, '$.albums') j
      WHERE u.kind IN ('trash', 'library_remove')`,
    ok: (v: unknown) => hash(v ?? null),
  },
];

/** SQL true for a value of `c` as Nusic writes it (column `kind` from Drizzle). */
function valid(
  table: string,
  c: { name: string; columnType: string; notNull: boolean; enumValues?: unknown },
  notNull = c.notNull,
): string {
  const q = `"${c.name}"`;
  const parts: string[] = [];
  const numeric = c.columnType === 'SQLiteInteger' || c.columnType === 'SQLiteReal';
  if (c.columnType === 'SQLiteBoolean') parts.push(`${q} IN (0, 1)`);
  else if (numeric)
    // Numbers, not "integers": some integer columns hold the fractions JavaScript gave them.
    parts.push(`typeof(${q}) IN ('integer', 'real')`);
  else if (c.columnType === 'SQLiteText') parts.push(`typeof(${q}) = 'text'`);
  else parts.push(`typeof(${q}) = 'blob'`);
  const values = Array.isArray(c.enumValues) ? c.enumValues : ENUMS[table]?.[c.name];
  if (values && values.length > 0)
    parts.push(`${q} IN (${values.map((v) => `'${String(v).replaceAll("'", "''")}'`).join(', ')})`);
  if (c.columnType === 'SQLiteInteger' && TIME.test(c.name))
    parts.push(`${q} BETWEEN ${String(-DATE_MAX)} AND ${String(DATE_MAX)}`);
  for (const [name, lo, hi] of RANGES)
    if (numeric && name.test(c.name)) parts.push(`${q} BETWEEN ${String(lo)} AND ${String(hi)}`);
  if (c.name.endsWith('_json')) parts.push(`json_valid(${q})`);
  if (table === 'tracks' && c.name === 'genres_json') parts.push(`json_type(${q}) = 'array'`);
  const all = parts.join(' AND ');
  return notNull ? all : `(${q} IS NULL OR (${all}))`;
}

/** Where the rows an undo entry puts back (trash, library_remove) are in its payload. */
const UNDO_ROWS: Record<string, string> = {
  tracks: '$.tracks',
  albums: '$.albums',
  artists: '$.artists',
};

/**
 * Nusic's schema has no triggers or views: a trigger runs SQL on Nusic's own writes, and a view
 * in a table's place hides its rows from these checks (ADR-460, ADR-570). Asked before anything
 * is written to the file.
 */
export const hasSchemaCode = (sqlite: Database.Database): boolean =>
  sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger', 'view') LIMIT 1").get() !==
  undefined;

/**
 * The first table holding a row Nusic wouldn't have written, or null when every row is sound.
 * Tables and columns the file doesn't have yet (an older schema, before its migrations) are
 * skipped. Throws when the file can't be read: the caller refuses it then too. A portable
 * library has exactly one folder, its own (ADR-342): any other would be a folder downloads file
 * into, or scans, that the user never chose.
 */
export function foreignProblem(
  sqlite: Database.Database,
  o: { portable?: boolean } = {},
): string | null {
  if (hasSchemaCode(sqlite)) return 'sqlite_schema';
  const have = new Map<string, Set<string>>();
  for (const r of sqlite
    .prepare(
      `SELECT m.name AS t, p.name AS c FROM sqlite_schema m, pragma_table_info(m.name) p
       WHERE m.type = 'table'`,
    )
    .all() as { t: string; c: string }[])
    have.set(r.t, (have.get(r.t) ?? new Set()).add(r.c));

  for (const table of Object.values(schema)) {
    if (!is(table, SQLiteTable)) continue;
    const { name, columns } = getTableConfig(table);
    const cols = columns.filter((c) => have.get(name)?.has(c.name));
    if (cols.length === 0) continue;
    // One pass over the table: a row failing any column's check.
    const bad = sqlite
      .prepare(
        `SELECT 1 FROM "${name}" WHERE (${cols.map((c) => valid(name, c)).join(' AND ')}) IS NOT 1 LIMIT 1`,
      )
      .get();
    if (bad !== undefined) return name;
    // The same checks on the rows Undo would put back into this table; a column an older entry
    // lacks is left out of its row.
    const path = UNDO_ROWS[name];
    if (path === undefined || !have.has('undo_log')) continue;
    const loose = cols.map((c) => valid(name, c, false));
    const undone = sqlite
      .prepare(
        `SELECT 1 FROM (SELECT ${cols.map((c) => `j.value ->> '${c.name}' AS "${c.name}"`).join(', ')}
         FROM undo_log u, json_each(u.payload_json, '${path}') j
         WHERE u.kind IN ('trash', 'library_remove'))
         WHERE (${loose.join(' AND ')}) IS NOT 1 LIMIT 1`,
      )
      .get();
    if (undone !== undefined) return 'undo_log';
  }
  if (
    o.portable &&
    sqlite
      .prepare(
        `SELECT 1 FROM library_roots WHERE mode != 'portable'
         OR id != (SELECT min(id) FROM library_roots WHERE mode = 'portable') LIMIT 1`,
      )
      .get() !== undefined
  )
    return 'library_roots';
  for (const f of FORMATS) {
    if (!have.get(f.table)?.has(f.column)) continue;
    for (const v of sqlite.prepare(f.sql).pluck().iterate()) if (!f.ok(v)) return f.table;
  }
  return null;
}
