// ST1-5: a start that applies a restore and is killed part-way leaves the `ready` marker, so the
// next start applies it again. That rerun must keep `restore-previous`, the only copy of the
// library the restore replaced (ADR-572). The kill is a file copy that never returns.
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { BACKUP_FORMAT } from '../../shared/backup';
import { settingById, type SettingId } from '../../shared/settings';
import { APP_SCHEMA_VERSION, openDatabase } from '../db/database';
import { PlaylistRepo } from '../library/playlists';
import { jsonFileBackend } from '../settings/store';
import {
  applyRestore,
  markReady,
  PREVIOUS_DIR,
  RESTORE_DIR,
  settingsFile,
  stageRestore,
  writeArchive,
} from './archive';

const cut = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    copyFile: (...a: Parameters<typeof fs.copyFile>) =>
      cut.on ? new Promise<void>(() => undefined) : fs.copyFile(...a),
  };
});

function library(file: string, playlist: string): void {
  const opened = openDatabase({
    file,
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(file, '..', 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  new PlaylistRepo(opened.value.sqlite).create(playlist);
  opened.value.sqlite.close();
}

function playlists(file: string): string[] {
  const opened = openDatabase({
    file,
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(file, '..', 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const names = new PlaylistRepo(opened.value.sqlite).list().map((p) => p.name);
  opened.value.sqlite.close();
  return names;
}

it('keeps the replaced library when a restore cut short runs again', async () => {
  const from = mkdtempSync(join(tmpdir(), 'nusic-rerun-'));
  const backupDb = join(from, 'library.sqlite');
  library(backupDb, 'From the backup');
  const opened = openDatabase({
    file: backupDb,
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(from, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const archive = join(from, 'out.nusicbackup');
  const written = await writeArchive(archive, {
    sqlite: opened.value.sqlite,
    work: join(from, 'work'),
    meta: {
      format: BACKUP_FORMAT,
      version: 1,
      createdAt: 1_700_000_000_000,
      appVersion: '0.0.1',
      schemaVersion: APP_SCHEMA_VERSION,
    },
    settings: settingsFile((id: SettingId) => settingById.get(id)?.default, 1, '0.0.1'),
    themes: [],
    exportTheme: () => Promise.reject(new Error('no themes')),
    profiles: [],
  });
  opened.value.sqlite.close();
  expect(written.ok).toBe(true);

  const userData = mkdtempSync(join(tmpdir(), 'nusic-rerun-'));
  const dbFile = join(userData, 'library.sqlite');
  library(dbFile, 'Mine');
  await jsonFileBackend(join(userData, 'settings.json')).save({ 'network.offline': false });
  const dir = join(userData, RESTORE_DIR);
  const staged = await stageRestore(archive, dir, {
    schemaVersion: APP_SCHEMA_VERSION,
    version: '0.0.1',
    floorBytes: 0,
  });
  expect(staged.ok).toBe(true);
  await markReady(dir);

  // The first start: killed while it keeps a copy of settings.json, after the database swap.
  cut.on = true;
  void applyRestore(userData, dbFile);
  await vi.waitFor(
    () => {
      expect(existsSync(join(dir, 'library.db'))).toBe(false);
    },
    { timeout: 20_000, interval: 20 },
  );
  cut.on = false;

  // The next start finds `ready` again.
  const again = await applyRestore(userData, dbFile);
  expect(again).toEqual({ ok: true, value: 1_700_000_000_000 });
  expect(playlists(dbFile)).toContain('From the backup');
  expect(playlists(join(userData, PREVIOUS_DIR, 'library.sqlite'))).toContain('Mine');
  expect(existsSync(dir)).toBe(false);
});
