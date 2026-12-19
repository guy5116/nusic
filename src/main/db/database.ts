// Opening the library database (data-model.md, architecture.md §10): integrity check with
// restore-from-backup, schema-version guard, WAL, Drizzle migrations, daily backups.
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { err, ok, type Result } from '../../shared/result';
import { logger } from '../util/logger';
import { foreignProblem, hasSchemaCode } from './foreign';
import journal from './migrations/meta/_journal.json';
import * as schema from './schema';

const log = logger('db');

/** Schema version this build writes: one per migration. */
export const APP_SCHEMA_VERSION = journal.entries.length;
/** Oldest app version able to open a database at APP_SCHEMA_VERSION. Raise it with breaking migrations. */
export const MIN_APP_VERSION = '0.0.1';
const BACKUPS_KEPT = 7;

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

export interface OpenOptions {
  file: string;
  migrationsDir: string;
  backupsDir: string;
  appVersion: string;
  /**
   * A library on a network share (phase-5 §5.4, ADR-343): WAL needs shared memory a network
   * filesystem can't give, so it gets a rollback journal with exclusive locking instead.
   */
  exclusive?: boolean;
  /**
   * A portable library's database, which may come from anywhere (ADR-460): refused unless every
   * row is one Nusic would write and its only folder is its own (ADR-570).
   */
  foreign?: boolean;
}

export interface Opened {
  db: Db;
  sqlite: Database.Database;
  /** Set when the database failed its integrity check and was replaced. */
  recovery?: { movedAside: string; restoredFrom: string | null };
}

/** Compares x.y.z versions numerically; prerelease suffixes are ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).slice(0, 3).map(Number);
  const pb = b.split(/[.+-]/).slice(0, 3).map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/**
 * What `quick_check` makes of the file. Only a check that ran and failed, or SQLite saying the
 * file is damaged or not a database, is `corrupt`: a file another program or computer holds, or
 * one Nusic may not open, is `busy` or `unavailable`, and is never moved aside (ADR-573).
 */
function health(file: string, exclusive = false): 'ok' | 'corrupt' | 'busy' | 'unavailable' {
  let probe: Database.Database | undefined;
  try {
    probe = new Database(file, { fileMustExist: true });
    // Before the first read, so a WAL database never maps shared memory on a network share.
    if (exclusive) probe.pragma('locking_mode = EXCLUSIVE');
    const rows = probe.pragma('quick_check') as { quick_check: string }[];
    return rows.length === 1 && rows[0]?.quick_check === 'ok' ? 'ok' : 'corrupt';
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code !== 'string') return 'unavailable';
    if (/^SQLITE_(CORRUPT|NOTADB)/.test(code)) return 'corrupt';
    return /^SQLITE_(BUSY|LOCKED)/.test(code) ? 'busy' : 'unavailable';
  } finally {
    probe?.close();
  }
}

function moveAside(file: string): string {
  const aside = `${file}.corrupt-${String(Date.now())}`;
  renameSync(file, aside);
  for (const ext of ['-wal', '-shm'])
    if (existsSync(file + ext)) renameSync(file + ext, aside + ext);
  return aside;
}

export function listBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^library-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f))
    .sort()
    .reverse()
    .map((f) => join(dir, f));
}

function readMeta(sqlite: Database.Database): Map<string, string> {
  const exists = sqlite
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get();
  if (!exists) return new Map();
  const rows = sqlite.prepare('SELECT key, value FROM meta').all() as {
    key: string;
    value: string;
  }[];
  return new Map(rows.map((r) => [r.key, r.value]));
}

export function openDatabase(opts: OpenOptions): Result<Opened> {
  let recovery: Opened['recovery'];
  let sqlite: Database.Database;
  try {
    mkdirSync(join(opts.file, '..'), { recursive: true });
    const state = existsSync(opts.file) ? health(opts.file, opts.exclusive) : 'ok';
    if (state === 'busy') return err('DB_LOCKED', 'error.db.locked');
    if (state === 'unavailable') return err('DB_OPEN_FAILED', 'error.db.openFailed');
    if (state === 'corrupt') {
      const movedAside = moveAside(opts.file);
      const restoredFrom = listBackups(opts.backupsDir).find((b) => health(b) === 'ok') ?? null;
      if (restoredFrom) copyFileSync(restoredFrom, opts.file);
      recovery = { movedAside, restoredFrom };
      log.error(
        'database failed quick_check; moved aside',
        movedAside,
        'restored from',
        restoredFrom ?? 'nothing',
      );
    }
    sqlite = new Database(opts.file);
  } catch (e) {
    // A folder Nusic can't write, or a damaged file it couldn't move aside: nothing was opened.
    log.error('could not open database', e);
    return err('DB_OPEN_FAILED', 'error.db.openFailed');
  }
  try {
    if (opts.exclusive) {
      sqlite.pragma('locking_mode = EXCLUSIVE');
      sqlite.pragma('journal_mode = DELETE');
    } else sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('synchronous = NORMAL');
    sqlite.pragma('busy_timeout = 5000');
    // A restored backup or a portable library's database comes from elsewhere: its schema may
    // not call side-effecting functions (ADR-460). Nusic's own schema has no triggers or views.
    sqlite.pragma('trusted_schema = OFF');
    if (opts.foreign && hasSchemaCode(sqlite)) {
      log.error('the library database has a trigger or view Nusic would not write');
      sqlite.close();
      return err('DB_FOREIGN', 'error.db.foreign');
    }

    // Refuse, never downgrade, a database written by a newer app (portable libraries).
    const meta = readMeta(sqlite);
    const storedSchema = Number(meta.get('schema_version') ?? 0);
    const minApp = meta.get('min_app_version') ?? '0.0.0';
    if (storedSchema > APP_SCHEMA_VERSION || compareVersions(minApp, opts.appVersion) > 0) {
      sqlite.close();
      return err('DB_TOO_NEW', 'error.db.tooNew', minApp);
    }

    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: opts.migrationsDir });
    if (opts.foreign) {
      const bad = foreignProblem(sqlite, { portable: true });
      if (bad !== null) {
        log.error('the library database holds a row Nusic would not write, in', bad);
        sqlite.close();
        return err('DB_FOREIGN', 'error.db.foreign');
      }
    }

    const upsert = sqlite.prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    sqlite.transaction(() => {
      upsert.run('schema_version', String(APP_SCHEMA_VERSION));
      upsert.run('min_app_version', MIN_APP_VERSION);
      if (!meta.has('library_uuid')) upsert.run('library_uuid', randomUUID());
    })();
    return ok(recovery ? { db, sqlite, recovery } : { db, sqlite });
  } catch (e) {
    sqlite.close();
    log.error('could not open database', e);
    return err('DB_OPEN_FAILED', 'error.db.openFailed');
  }
}

/** Daily copy through SQLite's online backup API; keeps the newest seven. */
export async function backupDaily(
  sqlite: Database.Database,
  dir: string,
  today = new Date(),
): Promise<string | null> {
  mkdirSync(dir, { recursive: true });
  const name = `library-${today.toISOString().slice(0, 10)}.sqlite`;
  const target = join(dir, name);
  if (existsSync(target) && statSync(target).size > 0) return null;
  await sqlite.backup(target);
  for (const old of listBackups(dir).slice(BACKUPS_KEPT)) rmSync(old, { force: true });
  return target;
}
