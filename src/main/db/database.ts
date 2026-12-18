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

function integrityOk(file: string, exclusive = false): boolean {
  let probe: Database.Database | undefined;
  try {
    probe = new Database(file, { fileMustExist: true });
    // Before the first read, so a WAL database never maps shared memory on a network share.
    if (exclusive) probe.pragma('locking_mode = EXCLUSIVE');
    const rows = probe.pragma('quick_check') as { quick_check: string }[];
    return rows.length === 1 && rows[0]?.quick_check === 'ok';
  } catch {
    return false;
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
  mkdirSync(join(opts.file, '..'), { recursive: true });
  let recovery: Opened['recovery'];

  if (existsSync(opts.file) && !integrityOk(opts.file, opts.exclusive)) {
    const movedAside = moveAside(opts.file);
    const restoredFrom = listBackups(opts.backupsDir).find((b) => integrityOk(b)) ?? null;
    if (restoredFrom) copyFileSync(restoredFrom, opts.file);
    recovery = { movedAside, restoredFrom };
    log.error(
      'database failed quick_check; moved aside',
      movedAside,
      'restored from',
      restoredFrom ?? 'nothing',
    );
  }

  const sqlite = new Database(opts.file);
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
