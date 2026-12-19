import { chmodSync, cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  APP_SCHEMA_VERSION,
  backupDaily,
  compareVersions,
  listBackups,
  openDatabase,
} from './database';

const migrationsDir = join(import.meta.dirname, 'migrations');
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-db-'));
  return {
    dir,
    opts: {
      file: join(dir, 'library.sqlite'),
      migrationsDir,
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    },
  };
};

describe('openDatabase', () => {
  it('migrates a new database with WAL, foreign keys, FTS tables and meta', () => {
    const { opts } = setup();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    const { sqlite } = r.value;
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as {
        name: string;
      }[]
    ).map((t) => t.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'tracks',
        'albums',
        'artists',
        'playlists',
        'tracks_fts',
        'tracks_tri',
        'names_fts',
        'track_lyrics',
        'lyrics_fts',
      ]),
    );
    const meta = Object.fromEntries(
      (sqlite.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map(
        (m) => [m.key, m.value],
      ),
    );
    expect(meta.schema_version).toBe(String(APP_SCHEMA_VERSION));
    expect(meta.min_app_version).toBe('0.0.1');
    expect(meta.library_uuid).toMatch(/^[0-9a-f-]{36}$/);
    sqlite.close();
    // Reopening is idempotent and keeps the UUID.
    const again = openDatabase(opts);
    if (!again.ok) throw new Error(again.error.code);
    expect(
      again.value.sqlite.prepare("SELECT value FROM meta WHERE key = 'library_uuid'").pluck().get(),
    ).toBe(meta.library_uuid);
    again.value.sqlite.close();
  });

  it('upgrades a library made by the previous migration, keeping its rows', () => {
    const { dir, opts } = setup();
    const prev = join(dir, 'previous');
    cpSync(migrationsDir, prev, { recursive: true });
    const journalFile = join(prev, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as { entries: unknown[] };
    journal.entries.pop();
    writeFileSync(journalFile, JSON.stringify(journal));
    const old = openDatabase({ ...opts, migrationsDir: prev });
    if (!old.ok) throw new Error(old.error.code);
    old.value.sqlite.prepare("INSERT INTO playlists (name, kind) VALUES (?, 'manual')").run('Kept');
    old.value.sqlite.close();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    const { sqlite } = r.value;
    expect(sqlite.prepare('SELECT name FROM playlists').pluck().all()).toEqual(['Kept']);
    expect(sqlite.prepare('SELECT count(*) FROM __drizzle_migrations').pluck().get()).toBe(
      APP_SCHEMA_VERSION,
    );
    expect(sqlite.pragma('foreign_key_check')).toEqual([]);
    sqlite.close();
  });

  it('refuses a database whose schema or minimum app version is newer than this build', () => {
    const { opts } = setup();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    r.value.sqlite.prepare("UPDATE meta SET value = '999' WHERE key = 'schema_version'").run();
    r.value.sqlite.close();
    expect(openDatabase(opts)).toMatchObject({ ok: false, error: { code: 'DB_TOO_NEW' } });

    const second = setup();
    const r2 = openDatabase(second.opts);
    if (!r2.ok) throw new Error(r2.error.code);
    r2.value.sqlite.prepare("UPDATE meta SET value = '9.0.0' WHERE key = 'min_app_version'").run();
    r2.value.sqlite.close();
    expect(openDatabase(second.opts)).toMatchObject({ ok: false, error: { code: 'DB_TOO_NEW' } });
  });

  it('moves a corrupt database aside and restores the newest good backup', async () => {
    const { dir, opts } = setup();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    r.value.sqlite.prepare("INSERT INTO playlists (name, kind) VALUES ('kept', 'manual')").run();
    await backupDaily(r.value.sqlite, opts.backupsDir, new Date('2026-01-02'));
    r.value.sqlite.close();
    writeFileSync(opts.file, 'this is not a database'.repeat(100));

    const restored = openDatabase(opts);
    if (!restored.ok) throw new Error(restored.error.code);
    expect(restored.value.recovery?.restoredFrom).toMatch(/library-2026-01-02\.sqlite$/);
    expect(readdirSync(dir).some((f) => f.startsWith('library.sqlite.corrupt-'))).toBe(true);
    expect(restored.value.sqlite.prepare('SELECT name FROM playlists').pluck().all()).toEqual([
      'kept',
    ]);
    restored.value.sqlite.close();
  });

  it('starts fresh when the database is corrupt and no backup exists', () => {
    const { opts } = setup();
    writeFileSync(opts.file, 'garbage');
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.recovery).toMatchObject({ restoredFrom: null });
    r.value.sqlite.close();
  });

  // ST1-1: a portable library another computer still holds (ADR-343's exclusive lock) is whole;
  // only a damaged file is moved aside and replaced.
  it('refuses a database another connection holds, moving nothing', () => {
    const { dir, opts } = setup();
    const held = { ...opts, exclusive: true };
    const a = openDatabase(held);
    if (!a.ok) throw new Error(a.error.code);
    a.value.sqlite.prepare("INSERT INTO meta (key, value) VALUES ('probe', 'A wrote this')").run();
    const b = openDatabase(held);
    expect(b).toMatchObject({ ok: false, error: { code: 'DB_LOCKED' } });
    expect(readdirSync(dir).some((f) => f.includes('.corrupt-'))).toBe(false);
    expect(a.value.sqlite.prepare("SELECT value FROM meta WHERE key = 'probe'").pluck().get()).toBe(
      'A wrote this',
    );
    a.value.sqlite.close();
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'returns an error, never throws, when a damaged database can’t be moved aside',
    () => {
      const { dir, opts } = setup();
      writeFileSync(opts.file, 'garbage');
      chmodSync(dir, 0o555);
      try {
        expect(openDatabase(opts)).toMatchObject({ ok: false, error: { code: 'DB_OPEN_FAILED' } });
      } finally {
        chmodSync(dir, 0o755);
      }
      expect(readFileSync(opts.file, 'utf8')).toBe('garbage');
    },
  );

  it('opens a database from elsewhere only when every row is one Nusic writes (ADR-570)', () => {
    const { opts } = setup();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    r.value.sqlite.close();
    const clean = openDatabase({ ...opts, foreign: true });
    if (!clean.ok) throw new Error(clean.error.code);
    clean.value.sqlite
      .prepare(
        `INSERT INTO download_jobs (id, url, source_kind, status, created_at, updated_at, position)
         VALUES ('../../Music', 'https://archive.org/details/x', 'archive', 'queued', 1, 1, 1)`,
      )
      .run();
    clean.value.sqlite.close();
    expect(openDatabase({ ...opts, foreign: true })).toMatchObject({
      ok: false,
      error: { code: 'DB_FOREIGN' },
    });
    // The profile's own library isn't checked: it is Nusic's.
    const own = openDatabase(opts);
    expect(own.ok).toBe(true);
    if (own.ok) own.value.sqlite.close();
  });

  it('refuses a trigger in a database from elsewhere before Nusic writes a thing', () => {
    const { dir, opts } = setup();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    // An older library: this build has one more migration, whose bookkeeping row would fire it.
    r.value.sqlite.exec(`CREATE TABLE fired (n INTEGER);
      CREATE TRIGGER t AFTER INSERT ON __drizzle_migrations BEGIN INSERT INTO fired VALUES (1); END`);
    r.value.sqlite.close();
    const newer = join(dir, 'migrations');
    cpSync(migrationsDir, newer, { recursive: true });
    const journal = JSON.parse(readFileSync(join(newer, 'meta/_journal.json'), 'utf8')) as {
      entries: object[];
    };
    journal.entries.push({
      idx: 99,
      version: '6',
      when: Date.now(),
      tag: '0099_next',
      breakpoints: true,
    });
    writeFileSync(join(newer, 'meta/_journal.json'), JSON.stringify(journal));
    writeFileSync(join(newer, '0099_next.sql'), 'CREATE TABLE next_thing (x integer);');
    expect(openDatabase({ ...opts, migrationsDir: newer, foreign: true })).toMatchObject({
      ok: false,
      error: { code: 'DB_FOREIGN' },
    });
    const look = new Database(opts.file, { readonly: true });
    expect(look.prepare('SELECT count(*) FROM fired').pluck().get()).toBe(0);
    look.close();
  });
});

describe('backupDaily', () => {
  it('makes one backup per day and keeps the newest seven', async () => {
    const { opts } = setup();
    const r = openDatabase(opts);
    if (!r.ok) throw new Error(r.error.code);
    for (let d = 1; d <= 10; d++) {
      await backupDaily(
        r.value.sqlite,
        opts.backupsDir,
        new Date(`2026-03-${String(d).padStart(2, '0')}T12:00:00Z`),
      );
    }
    expect(
      await backupDaily(r.value.sqlite, opts.backupsDir, new Date('2026-03-10T18:00:00Z')),
    ).toBeNull();
    const kept = listBackups(opts.backupsDir).map((p) => basename(p));
    expect(kept).toHaveLength(7);
    expect(kept[0]).toBe('library-2026-03-10.sqlite');
    expect(kept.at(-1)).toBe('library-2026-03-04.sqlite');
    const copy = new Database(listBackups(opts.backupsDir)[0] ?? '');
    expect(copy.pragma('quick_check', { simple: true })).toBe('ok');
    copy.close();
    r.value.sqlite.close();
  });
});

describe('compareVersions', () => {
  it('orders semantic versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBe(0);
    expect(compareVersions('0.0.1', '0.0.2')).toBe(-1);
  });
});
