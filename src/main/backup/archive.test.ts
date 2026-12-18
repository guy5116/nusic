import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { BACKUP_FORMAT, SETTINGS_FILE_MAX, SETTINGS_FORMAT } from '../../shared/backup';
import { settingById, type SettingId } from '../../shared/settings';
import { BUILTIN_THEMES, DEFAULT_THEME, type ThemeFile } from '../../shared/theme/theme';
import { APP_SCHEMA_VERSION, openDatabase } from '../db/database';
import { PlaylistRepo } from '../library/playlists';
import { jsonFileBackend } from '../settings/store';
import { createThemes } from '../themes/store';
import { writeZip } from '../tools/zip';
import {
  applyRestore,
  checkedValues,
  markReady,
  PREVIOUS_DIR,
  readSettingsFile,
  RESTORE_DIR,
  settingsFile,
  stageRestore,
  writeArchive,
} from './archive';

const APP = { schemaVersion: APP_SCHEMA_VERSION, version: '0.0.1' };
const temp = (): string => mkdtempSync(join(tmpdir(), 'nusic-backup-'));

function database(file: string): Database.Database {
  const opened = openDatabase({
    file,
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(file, '..', 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  return opened.value.sqlite;
}

const defaults = (id: SettingId): unknown => settingById.get(id)?.default;

/** A database with one playlist, a user theme, and an archive of both. */
async function backup(over: Partial<Record<string, unknown>> = {}) {
  const dir = temp();
  const db = database(join(dir, 'library.sqlite'));
  new PlaylistRepo(db).create('Road trip');
  const themes = createThemes(
    join(dir, 'themes'),
    () => undefined,
    () => Promise.resolve(),
  );
  const base = BUILTIN_THEMES.get(DEFAULT_THEME) as ThemeFile;
  const saved = await themes.save(null, { ...base, name: 'Mine' });
  if (!saved.ok) throw new Error('theme');
  const stored = (id: SettingId): unknown => (id in over ? over[id] : defaults(id));
  const file = join(dir, 'out.nusicbackup');
  const r = await writeArchive(file, {
    sqlite: db,
    work: join(dir, 'work'),
    meta: {
      format: BACKUP_FORMAT,
      version: 1,
      createdAt: 1_700_000_000_000,
      appVersion: '0.0.1',
      schemaVersion: APP_SCHEMA_VERSION,
    },
    settings: settingsFile('settings', stored, 1, '0.0.1'),
    themes: themes.list().map((x) => x.id),
    exportTheme: (id, dest) => themes.exportPack(id, dest),
  });
  db.close();
  expect(r.ok).toBe(true);
  expect(existsSync(join(dir, 'work'))).toBe(false);
  return { dir, file, themeId: saved.value };
}

describe('settings files', () => {
  it('hold every visible setting by scope, never hidden ones or the device’s', () => {
    const all = settingsFile('settings', defaults, 5, '1.0.0');
    expect(all).toMatchObject({ format: SETTINGS_FORMAT, kind: 'settings', exportedAt: 5 });
    expect(all.values.app).toHaveProperty(['network.offline']);
    expect(all.values.profile).toHaveProperty(['appearance.theme']);
    expect(all.values.library).toHaveProperty(['library.namingTemplate']);
    expect(all.values.app).not.toHaveProperty(['tools.paths']);
    expect(all.values.app).not.toHaveProperty(['network.allowLocalSources']);
    expect(Object.keys(all.values).sort()).toEqual(['app', 'library', 'profile']);
    const profile = settingsFile('profile', defaults, 5, '1.0.0');
    expect(Object.keys(profile.values)).toEqual(['profile']);
  });

  it('take back only known, visible values of their scope that pass the setting’s schema', () => {
    expect(
      checkedValues(
        {
          'network.offline': true,
          'network.allowLocalSources': true, // hidden
          'tools.paths': { ytDlp: '/tmp/evil' }, // hidden
          'appearance.theme': 'nightshift', // another scope
          'integrations.discord': 'yes', // fails its schema
          'no.such': 1,
        },
        'app',
      ),
    ).toEqual({ 'network.offline': true });
    expect(checkedValues(undefined, 'profile')).toEqual({});
  });

  it('are read back capped, as JSON, against the schema', async () => {
    const dir = temp();
    const good = join(dir, 'good.json');
    writeFileSync(good, JSON.stringify(settingsFile('profile', defaults, 1, '1.0.0')));
    expect((await readSettingsFile(good)).ok).toBe(true);
    const cases: [string, string][] = [
      ['big.json', 'x'.repeat(SETTINGS_FILE_MAX + 1)],
      ['text.json', 'not json'],
      ['other.json', JSON.stringify({ format: 'something-else', version: 1 })],
      [
        'extra.json',
        JSON.stringify({ ...settingsFile('profile', defaults, 1, '1'), secrets: { token: 'x' } }),
      ],
    ];
    const codes: string[] = [];
    for (const [name, text] of cases) {
      writeFileSync(join(dir, name), text);
      const r = await readSettingsFile(join(dir, name));
      codes.push(r.ok ? 'ok' : r.error.code);
    }
    expect(codes).toEqual([
      'BACKUP_TOO_LARGE',
      'BACKUP_INVALID',
      'BACKUP_INVALID',
      'BACKUP_INVALID',
    ]);
    const missing = await readSettingsFile(join(dir, 'none.json'));
    expect(missing.ok ? null : missing.error.code).toBe('BACKUP_UNREADABLE');
  });
});

describe('the archive', () => {
  it('restores the library, settings and themes at the next start, keeping what it replaced', async () => {
    const { file, themeId } = await backup({ 'network.offline': true });

    // The profile being replaced: its own library, settings, theme and session.
    const userData = temp();
    const dbFile = join(userData, 'library.sqlite');
    database(dbFile).close();
    const appFile = join(userData, 'settings.json');
    await jsonFileBackend(appFile).save({
      'network.offline': false,
      'integrations.discord': true,
      'tools.paths': { ytDlp: '/opt/yt-dlp' },
    });
    await jsonFileBackend(join(userData, 'profiles', 'Default.json')).save({
      'playback.crossfadeSeconds': 3,
    });
    mkdirSync(join(userData, 'themes', 'old'), { recursive: true });
    mkdirSync(join(userData, 'session'), { recursive: true });

    const dir = join(userData, RESTORE_DIR);
    const staged = await stageRestore(file, dir, APP);
    if (!staged.ok) throw new Error(staged.error.code);
    expect(staged.value).toMatchObject({ playlists: 1, themes: 1, skippedThemes: 0 });

    // Not agreed to: the next start throws it away.
    expect(await applyRestore(userData, dbFile)).toEqual({ ok: true, value: null });
    expect(existsSync(dir)).toBe(false);

    expect((await stageRestore(file, dir, APP)).ok).toBe(true);
    await markReady(dir);
    expect(await applyRestore(userData, dbFile)).toEqual({ ok: true, value: 1_700_000_000_000 });

    const db = database(dbFile);
    expect(new PlaylistRepo(db).list().map((p) => p.name)).toContain('Road trip');
    db.close();
    // App settings come from the backup, but hidden ones (tool paths) stay this computer's.
    expect(await jsonFileBackend(appFile).load()).toMatchObject({
      'network.offline': true,
      'integrations.discord': false,
      'tools.paths': { ytDlp: '/opt/yt-dlp' },
    });
    // The profile's values come from the backup too.
    expect(await jsonFileBackend(join(userData, 'profiles', 'Default.json')).load()).toMatchObject({
      'playback.crossfadeSeconds': 0,
    });
    expect(existsSync(join(userData, 'themes', themeId, 'theme.json'))).toBe(true);
    expect(existsSync(join(userData, 'themes', 'old'))).toBe(false);
    // What it replaced is kept aside.
    const prev = join(userData, PREVIOUS_DIR);
    expect(existsSync(join(prev, 'library.sqlite'))).toBe(true);
    expect(existsSync(join(prev, 'themes', 'old'))).toBe(true);
    expect(existsSync(join(prev, 'session'))).toBe(true);
    expect(JSON.parse(readFileSync(join(prev, 'settings.json'), 'utf8'))).toMatchObject({
      values: { 'integrations.discord': true },
    });
    expect(existsSync(dir)).toBe(false);
  });

  it('puts back what it replaced when a step fails part-way', async () => {
    const { file } = await backup({ 'network.offline': true });
    const userData = temp();
    const dbFile = join(userData, 'library.sqlite');
    database(dbFile).close();
    const appFile = join(userData, 'settings.json');
    await jsonFileBackend(appFile).save({ 'network.offline': false });
    const before = readFileSync(appFile, 'utf8');
    // A file where the profile's folder should be: writing the profile fails after the swap.
    writeFileSync(join(userData, 'profiles'), '');
    const dir = join(userData, RESTORE_DIR);
    expect((await stageRestore(file, dir, APP)).ok).toBe(true);
    await markReady(dir);
    const r = await applyRestore(userData, dbFile);
    expect(r.ok ? null : r.error.code).toBe('RESTORE_FAILED');
    const db = database(dbFile);
    expect(new PlaylistRepo(db).list().map((p) => p.name)).not.toContain('Road trip');
    db.close();
    expect(readFileSync(appFile, 'utf8')).toBe(before);
    expect(existsSync(dir)).toBe(false);
  });

  it('refuses what isn’t a whole backup from this or an older version', async () => {
    const { dir, file } = await backup();
    const zip = (name: string, files: { name: string; data: string | Buffer }[]): string => {
      const path = join(dir, name);
      writeFileSync(
        path,
        writeZip(files.map((f) => ({ name: f.name, data: Buffer.from(f.data) }))),
      );
      return path;
    };
    const meta = (o: object = {}) =>
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        createdAt: 1,
        appVersion: '0.0.1',
        schemaVersion: APP_SCHEMA_VERSION,
        ...o,
      });
    const settings = JSON.stringify(settingsFile('settings', defaults, 1, '0.0.1'));
    const db = readFileSync(join(dir, 'library.sqlite'));
    // The same database with a trigger planted in it (ADR-460).
    const planted = join(dir, 'planted.sqlite');
    writeFileSync(planted, db);
    const p = new Database(planted);
    p.exec(`CREATE TRIGGER t AFTER INSERT ON plays BEGIN DELETE FROM playlists; END`);
    p.close();
    writeFileSync(join(dir, 'junk.nusicbackup'), 'not a zip');
    const cases = {
      junk: join(dir, 'junk.nusicbackup'),
      noDb: zip('a', [
        { name: 'backup.json', data: meta() },
        { name: 'settings.json', data: settings },
      ]),
      badDb: zip('b', [
        { name: 'backup.json', data: meta() },
        { name: 'settings.json', data: settings },
        { name: 'library.db', data: 'SQLite format 3\0 but not really' },
      ]),
      newer: zip('c', [
        { name: 'backup.json', data: meta({ schemaVersion: APP_SCHEMA_VERSION + 1 }) },
        { name: 'settings.json', data: settings },
        { name: 'library.db', data: db },
      ]),
      badMeta: zip('d', [
        { name: 'backup.json', data: meta({ format: 'other' }) },
        { name: 'settings.json', data: settings },
        { name: 'library.db', data: db },
      ]),
      // Names outside the allowlist are never extracted (the zip reader also refuses `..`).
      outside: zip('e', [
        { name: 'backup.json', data: meta() },
        { name: '../settings.json', data: settings },
        { name: 'library.db', data: db },
      ]),
      trigger: zip('f', [
        { name: 'backup.json', data: meta() },
        { name: 'settings.json', data: settings },
        { name: 'library.db', data: readFileSync(planted) },
      ]),
      missing: join(dir, 'none.nusicbackup'),
    };
    const got: Record<string, string> = {};
    for (const [k, path] of Object.entries(cases)) {
      const r = await stageRestore(path, join(dir, 'restore'), APP);
      got[k] = r.ok ? 'ok' : r.error.code;
    }
    expect(got).toEqual({
      junk: 'BACKUP_INVALID',
      noDb: 'BACKUP_INVALID',
      badDb: 'BACKUP_INVALID',
      newer: 'BACKUP_TOO_NEW',
      badMeta: 'BACKUP_INVALID',
      outside: 'BACKUP_INVALID',
      trigger: 'BACKUP_INVALID',
      missing: 'BACKUP_UNREADABLE',
    });
    expect(existsSync(join(dir, 'settings.json'))).toBe(false);
    // The good one still stages.
    expect((await stageRestore(file, join(dir, 'restore'), APP)).ok).toBe(true);
  });

  it('leaves out a theme pack a theme import would refuse', async () => {
    const { dir, file } = await backup();
    const restore = join(dir, 'restore');
    const staged = await stageRestore(file, restore, APP);
    if (!staged.ok) throw new Error(staged.error.code);
    // The same archive with one hostile pack added: a script in its SVG.
    const bad = writeZip([
      { name: 'theme.json', data: Buffer.from('{"name":"x"}') },
      { name: 'grain.svg', data: Buffer.from('<svg><script>alert(1)</script></svg>') },
    ]);
    const entries = [
      { name: 'backup.json', data: readFileSync(join(restore, 'backup.json')) },
      { name: 'settings.json', data: readFileSync(join(restore, 'settings.json')) },
      { name: 'library.db', data: readFileSync(join(restore, 'library.db')) },
      { name: 'themes/evil.nusictheme', data: bad },
    ];
    const path = join(dir, 'hostile.nusicbackup');
    writeFileSync(path, writeZip(entries));
    const r = await stageRestore(path, join(dir, 'restore2'), APP);
    expect(r.ok && r.value).toMatchObject({ themes: 0, skippedThemes: 1 });
    expect(existsSync(join(dir, 'restore2', 'themes', 'evil'))).toBe(false);
  });
});
