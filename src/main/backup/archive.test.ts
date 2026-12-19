import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { BACKUP_FORMAT, SETTINGS_FILE_MAX, SETTINGS_FORMAT } from '../../shared/backup';
import { settingById, type SettingId } from '../../shared/settings';
import { BUILTIN_THEMES, DEFAULT_THEME, type ThemeFile } from '../../shared/theme/theme';
import { APP_SCHEMA_VERSION, openDatabase } from '../db/database';
import { PlaylistRepo } from '../library/playlists';
import { launchProfile } from '../settings/profiles';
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

const APP = { schemaVersion: APP_SCHEMA_VERSION, version: '0.0.1', floorBytes: 0 };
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

const PROFILES = [
  { name: 'Default', values: { 'playback.crossfadeSeconds': 1 } },
  { name: 'Night', values: { 'playback.crossfadeSeconds': 7 } },
];

/** A database with one playlist, a user theme, profiles, and an archive of them. */
async function backup(over: Partial<Record<string, unknown>> = {}, profiles = PROFILES) {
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
    settings: settingsFile(stored, 1, '0.0.1'),
    themes: themes.list().map((x) => x.id),
    exportTheme: (id, dest) => themes.exportPack(id, dest),
    profiles,
  });
  db.close();
  expect(r.ok).toBe(true);
  expect(existsSync(join(dir, 'work'))).toBe(false);
  return { dir, file, themeId: saved.value };
}

describe('settings files', () => {
  it('hold every visible setting by scope, never hidden ones or the device’s', () => {
    const all = settingsFile(defaults, 5, '1.0.0');
    expect(all).toMatchObject({ format: SETTINGS_FORMAT, exportedAt: 5 });
    expect(all.values.app).toHaveProperty(['network.offline']);
    expect(all.values.profile).toHaveProperty(['appearance.theme']);
    expect(all.values.library).toHaveProperty(['library.namingTemplate']);
    expect(all.values.app).not.toHaveProperty(['tools.paths']);
    expect(all.values.app).not.toHaveProperty(['network.allowLocalSources']);
    expect(Object.keys(all.values).sort()).toEqual(['app', 'library', 'profile']);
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
    writeFileSync(good, JSON.stringify(settingsFile(defaults, 1, '1.0.0')));
    expect((await readSettingsFile(good)).ok).toBe(true);
    const cases: [string, string][] = [
      ['big.json', 'x'.repeat(SETTINGS_FILE_MAX + 1)],
      ['text.json', 'not json'],
      ['other.json', JSON.stringify({ format: 'something-else', version: 1 })],
      // 6.6's profile file is not a settings file.
      ['profile.json', JSON.stringify({ ...settingsFile(defaults, 1, '1'), kind: 'profile' })],
      [
        'extra.json',
        JSON.stringify({ ...settingsFile(defaults, 1, '1'), secrets: { token: 'x' } }),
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
      'BACKUP_INVALID',
    ]);
    const missing = await readSettingsFile(join(dir, 'none.json'));
    expect(missing.ok ? null : missing.error.code).toBe('BACKUP_UNREADABLE');
  });
});

describe('the archive', () => {
  it('restores the library, settings, profiles and themes at the next start, keeping what it replaced', async () => {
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
      'profiles.active': 'Work',
    });
    await jsonFileBackend(join(userData, 'profiles', 'Default.json')).save({
      'playback.crossfadeSeconds': 3,
    });
    await jsonFileBackend(join(userData, 'profiles', 'Work.json')).save({});
    mkdirSync(join(userData, 'themes', 'old'), { recursive: true });
    mkdirSync(join(userData, 'session'), { recursive: true });

    const dir = join(userData, RESTORE_DIR);
    const staged = await stageRestore(file, dir, APP);
    if (!staged.ok) throw new Error(staged.error.code);
    expect(staged.value).toMatchObject({
      playlists: 1,
      themes: 1,
      skippedThemes: 0,
      profiles: 2,
      skippedProfiles: 0,
    });

    // Not agreed to: the next start throws it away.
    expect(await applyRestore(userData, dbFile)).toEqual({ ok: true, value: null });
    expect(existsSync(dir)).toBe(false);

    expect((await stageRestore(file, dir, APP)).ok).toBe(true);
    await markReady(dir);
    expect(await applyRestore(userData, dbFile)).toEqual({ ok: true, value: 1_700_000_000_000 });

    const db = database(dbFile);
    expect(new PlaylistRepo(db).list().map((p) => p.name)).toContain('Road trip');
    db.close();
    // App settings come from the backup, but hidden ones (tool paths, the profile in use) stay
    // this computer's.
    expect(await jsonFileBackend(appFile).load()).toMatchObject({
      'network.offline': true,
      'integrations.discord': false,
      'tools.paths': { ytDlp: '/opt/yt-dlp' },
      'profiles.active': 'Work',
    });
    // Every profile comes from the backup; one in use that it lacks gives way to Default (6.6).
    const profiles = join(userData, 'profiles');
    expect(await jsonFileBackend(join(profiles, 'Default.json')).load()).toEqual({
      'playback.crossfadeSeconds': 1,
    });
    expect(await jsonFileBackend(join(profiles, 'Night.json')).load()).toEqual({
      'playback.crossfadeSeconds': 7,
    });
    expect(existsSync(join(profiles, 'Work.json'))).toBe(false);
    expect(await launchProfile(profiles, 'Work')).toBe('Default');
    expect(await launchProfile(profiles, 'Night')).toBe('Night');
    expect(existsSync(join(userData, 'themes', themeId, 'theme.json'))).toBe(true);
    expect(existsSync(join(userData, 'themes', 'old'))).toBe(false);
    // What it replaced is kept aside.
    const prev = join(userData, PREVIOUS_DIR);
    expect(existsSync(join(prev, 'library.sqlite'))).toBe(true);
    expect(existsSync(join(prev, 'themes', 'old'))).toBe(true);
    expect(existsSync(join(prev, 'session'))).toBe(true);
    expect(existsSync(join(prev, 'profiles', 'Work.json'))).toBe(true);
    expect(JSON.parse(readFileSync(join(prev, 'settings.json'), 'utf8'))).toMatchObject({
      values: { 'integrations.discord': true },
    });
    expect(existsSync(dir)).toBe(false);
  });

  it('restores an archive without profiles into Default, leaving the others', async () => {
    const { file } = await backup(
      {
        'playback.crossfadeSeconds': 4,
        'hearing.breakMinutes': 5,
        'keys.bindings': [{ command: 'tools.clearPath', args: { binary: 'ytdlp' }, key: 'x' }],
      },
      [],
    );
    const userData = temp();
    const dbFile = join(userData, 'library.sqlite');
    database(dbFile).close();
    const profiles = join(userData, 'profiles');
    await jsonFileBackend(join(profiles, 'Work.json')).save({ 'playback.crossfadeSeconds': 9 });
    const dir = join(userData, RESTORE_DIR);
    const staged = await stageRestore(file, dir, APP);
    expect(staged.ok && staged.value).toMatchObject({ profiles: 0 });
    await markReady(dir);
    expect((await applyRestore(userData, dbFile)).ok).toBe(true);
    const restored = await jsonFileBackend(join(profiles, 'Default.json')).load();
    expect(restored).toMatchObject({ 'playback.crossfadeSeconds': 4, 'keys.bindings': [] });
    expect(restored).not.toHaveProperty(['hearing.breakMinutes']);
    expect(await jsonFileBackend(join(profiles, 'Work.json')).load()).toEqual({
      'playback.crossfadeSeconds': 9,
    });
  });

  it('puts back what it replaced when a step fails part-way', async () => {
    const { file } = await backup({ 'network.offline': true }, []);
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
    const settings = JSON.stringify(settingsFile(defaults, 1, '0.0.1'));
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

  // S3-1, S3-2, ST2-2: rows that would become a folder to empty, a file to delete or a crash in
  // the UI refuse the whole backup (ADR-570), before the user is asked.
  it.each([
    [
      'a job whose ID climbs out of staging',
      `INSERT INTO download_jobs (id, url, source_kind, status, created_at, updated_at, position)
       VALUES ('../../../Music', 'https://archive.org/details/x', 'archive', 'queued', 1, 1, 1)`,
    ],
    [
      'a cover named by a path',
      "INSERT INTO covers (hash, mime, bytes, state) VALUES ('../../../.ssh/id_ed25519', 'image/png', 1, 'failed')",
    ],
    ['a playlist kind Nusic doesn’t know', "UPDATE playlists SET kind = 'evil'"],
  ])('refuses a database holding %s', async (_name, sql) => {
    const { dir, file } = await backup();
    const restore = join(dir, 'restore');
    expect((await stageRestore(file, restore, APP)).ok).toBe(true);
    const db = new Database(join(restore, 'library.db'));
    db.exec(sql);
    db.close();
    const path = join(dir, 'hostile.nusicbackup');
    writeFileSync(
      path,
      writeZip(
        ['backup.json', 'settings.json', 'library.db'].map((name) => ({
          name,
          data: readFileSync(join(restore, name)),
        })),
      ),
    );
    const r = await stageRestore(path, join(dir, 'restore2'), APP);
    expect(r.ok ? 'ok' : r.error.code).toBe('BACKUP_INVALID');
  });

  // S3-3: a small archive whose theme packs each pass every pack check yet expand to 60 MB.
  it('counts every pack as it would expand, and keeps the disk floor', async () => {
    const { dir, file } = await backup();
    const restore = join(dir, 'restore');
    expect((await stageRestore(file, restore, APP)).ok).toBe(true);
    const png = readFileSync(
      join(import.meta.dirname, '../../../tests/fixtures/generated/audio/cover.png'),
    );
    const big = Buffer.concat([png, Buffer.alloc(60 * 1024 ** 2 - png.length - 4096)]);
    const base = BUILTIN_THEMES.get(DEFAULT_THEME) as ThemeFile;
    const pack = writeZip([
      {
        name: 'theme.json',
        data: Buffer.from(
          JSON.stringify({ ...base, name: 'Bomb', assets: { background: 'bg.png' } }),
        ),
      },
      { name: 'bg.png', data: big },
    ]);
    const path = join(dir, 'bomb.nusicbackup');
    writeFileSync(
      path,
      writeZip([
        ...['backup.json', 'settings.json', 'library.db'].map((name) => ({
          name,
          data: readFileSync(join(restore, name)),
        })),
        ...Array.from({ length: 4 }, (_, i) => ({
          name: `themes/t${String(i)}.nusictheme`,
          data: pack,
        })),
      ]),
    );
    expect(statSync(path).size).toBeLessThan(1024 ** 2);
    const disk = await statfs(dir);
    const free = disk.bavail * disk.bsize;
    // As if the disk had 100 MB above the floor: the second pack would cross it.
    const out = join(dir, 'restore2');
    const tight = await stageRestore(path, out, { ...APP, floorBytes: free - 100 * 1024 ** 2 });
    expect(tight.ok ? 'ok' : tight.error.code).toBe('BACKUP_NO_SPACE');
    const written = (d: string): number =>
      readdirSync(d, { withFileTypes: true }).reduce(
        (n, e) => n + (e.isDirectory() ? written(join(d, e.name)) : statSync(join(d, e.name)).size),
        0,
      );
    expect(written(out)).toBeLessThan(100 * 1024 ** 2);
    // No room at all: nothing is written.
    const none = await stageRestore(path, join(dir, 'restore3'), { ...APP, floorBytes: free + 1 });
    expect(none.ok ? 'ok' : none.error.code).toBe('BACKUP_NO_SPACE');
    expect(existsSync(join(dir, 'restore3'))).toBe(false);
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

  it('keeps only profiles with a good name, in the store’s format, and only their profile settings', async () => {
    const { dir, file } = await backup();
    const restore = join(dir, 'restore');
    expect((await stageRestore(file, restore, APP)).ok).toBe(true);
    const entry = (n: number, name: string, values: object, schemaVersion = 1) => ({
      name: `profiles/${String(n)}.json`,
      data: Buffer.from(JSON.stringify({ name, schemaVersion, values })),
    });
    const entries = [
      { name: 'backup.json', data: readFileSync(join(restore, 'backup.json')) },
      { name: 'settings.json', data: readFileSync(join(restore, 'settings.json')) },
      { name: 'library.db', data: readFileSync(join(restore, 'library.db')) },
      entry(0, 'Planted', {
        'playback.crossfadeSeconds': 2,
        'network.offline': true, // app scope
        'tools.paths': { ytDlp: '/tmp/evil' }, // hidden
        'no.such': 1,
        // As a profile import from elsewhere (ADR-430, ADR-540): hearing protections and a main
        // command's arguments are left out.
        'hearing.deviceChangeVolume': 1,
        'keys.bindings': [
          { command: 'downloads.start', args: { url: 'https://evil.example/x' }, key: 'space' },
          { command: 'tools.clearPath', args: { binary: 'ytdlp' }, key: 'x' },
          { command: 'player.seek', args: { by: 30 }, key: 'right' },
          { command: 'downloads.pause', key: 'p' },
        ],
      }),
      // The same name again, case aside: one file on Windows and macOS, so only the first.
      entry(1, 'planted', {}),
      entry(2, '.hidden', {}), // names fail the profile name schema
      entry(3, 'CON', {}),
      entry(4, '../Default', {}),
      entry(5, 'Newer', {}, 99),
      { name: 'profiles/6.json', data: Buffer.from('not json') },
      // A name the zip's ASCII-only entry names couldn't carry.
      entry(7, 'Café ☕', { 'playback.crossfadeSeconds': 5 }),
    ];
    const path = join(dir, 'planted.nusicbackup');
    writeFileSync(path, writeZip(entries));
    const out = join(dir, 'restore2');
    const r = await stageRestore(path, out, APP);
    expect(r.ok ? r.value : r.error).toMatchObject({ profiles: 2, skippedProfiles: 6 });
    expect(readdirSync(join(out, 'profiles')).sort()).toEqual(['Café ☕.json', 'Planted.json']);
    expect(existsSync(join(out, 'profiles-in'))).toBe(false);
    expect(await jsonFileBackend(join(out, 'profiles', 'Planted.json')).load()).toEqual({
      'playback.crossfadeSeconds': 2,
      'keys.bindings': [
        { command: 'player.seek', args: { by: 30 }, key: 'right' },
        { command: 'downloads.pause', key: 'p' },
      ],
    });
  });
});
