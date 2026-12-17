// The library service in a portable library (ADR-342): its own folder is its only one, can't be
// removed, and takes downloads and imports as the managed folder does.
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { bindPortableRoot } from './portable';
import { createLibrary } from './service';

function setup(portable: boolean) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-service-')));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const sqlite = opened.value.sqlite;
  const folder = join(dir, 'Stick');
  mkdirSync(folder);
  const picked = join(dir, 'Elsewhere');
  mkdirSync(picked);
  const rootId = portable ? bindPortableRoot(sqlite, folder, 1) : null;
  const lib = createLibrary({
    sqlite,
    pickFolder: () => Promise.resolve(picked),
    managedDir: () => join(dir, 'Music', 'Nusic'),
    spawnScanner: () => {
      throw new Error('no scans here');
    },
    coversDir: join(dir, 'covers'),
    decodeCover: () => Promise.reject(new Error('no covers here')),
    onScan: () => undefined,
    onChanged: () => undefined,
    portable,
  });
  return { dir, sqlite, folder, rootId, lib };
}

describe('the library service in a portable library', () => {
  it('refuses another folder, leaving no folder made for it behind', async () => {
    const { dir, sqlite, lib } = setup(true);
    for (const mode of ['watched', 'managed'] as const)
      expect(await dispatch('library.addFolder', { mode }, 'menu')).toMatchObject({
        ok: false,
        error: { code: 'PORTABLE_ONE_FOLDER' },
      });
    expect(existsSync(join(dir, 'Music', 'Nusic'))).toBe(false);
    expect(sqlite.prepare('SELECT count(*) FROM library_roots').pluck().get()).toBe(1);
    lib.stop();
  });

  it('refuses to remove its own folder, and files downloads into it', async () => {
    const { folder, rootId, lib } = setup(true);
    expect(await dispatch('library.removeFolder', { rootId }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'PORTABLE_ROOT' },
    });
    expect(lib.managedRoot()).toMatchObject({ id: rootId, path: folder, mode: 'portable' });
    lib.stop();
  });

  it('keeps a watched folder out of downloads in an ordinary library', () => {
    const { sqlite, folder, lib } = setup(false);
    sqlite.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(folder);
    expect(lib.managedRoot()).toBeUndefined();
    lib.stop();
  });
});
