// Backups (phase-5 §5.7, ADR-370–373): the settings file and the full app-data archive.
//
// A settings file holds every setting a renderer may see, by scope; hidden ones (paths, consent,
// main-only switches) and secrets never leave. Reading one back takes each value only if its
// setting exists, isn't hidden, sits in the scope the file says and passes its own schema.
//
// The archive is a zip: backup.json, settings.json, the library database (SQLite's online backup)
// and each user theme as a `.nusictheme` pack. Restoring checks all of it into
// userData/restore first (zip limits, schemas, the database's integrity and version, every pack
// as a theme import would), asks, then swaps it in at the next start, before anything is opened.
// What it replaced goes to userData/restore-previous.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import {
  BACKUP_ARCHIVE_MAX,
  BACKUP_THEMES_MAX,
  BackupMetaSchema,
  FILE_SCOPES,
  SETTINGS_FILE_MAX,
  SETTINGS_FORMAT,
  SettingsFileSchema,
  type BackupMeta,
  type FileScope,
  type SettingsFile,
} from '../../shared/backup';
import { THEME_PACK_EXT } from '../../shared/constants';
import { err, ok, type Result } from '../../shared/result';
import { settingById, settingList, type SettingId } from '../../shared/settings';
import { BUILTIN_THEMES, ThemeIdSchema } from '../../shared/theme/theme';
import { compareVersions } from '../db/database';
import { jsonFileBackend } from '../settings/store';
import { readPack } from '../themes/pack';
import { readCapped } from '../themes/watched';
import { extractZip, writeZip } from '../tools/zip';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('backup');

export const RESTORE_DIR = 'restore';
export const PREVIOUS_DIR = 'restore-previous';
const META = 'backup.json';
const SETTINGS = 'settings.json';
const DB = 'library.db';
/** Written once the user agreed; the next start applies the restore. */
const READY = 'ready';
const THEME_ENTRY = /^themes\/([a-z0-9][a-z0-9-]{0,63})\.nusictheme$/;

const invalid = (why: string): Result<never> => err('BACKUP_INVALID', 'error.backup.invalid', why);

/** The values of `scope` a file may set: known, not hidden, in that scope, valid. */
export function checkedValues(
  values: Record<string, unknown> | undefined,
  scope: FileScope,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [id, value] of Object.entries(values ?? {})) {
    const def = settingById.get(id);
    if (!def || def.hidden || def.scope !== scope) continue;
    const parsed = def.schema.safeParse(value);
    if (parsed.success) out[id] = parsed.data;
  }
  return out;
}

/** Every visible setting of the file's scopes, as stored (safe mode doesn't change what's saved). */
export function settingsFile(
  kind: SettingsFile['kind'],
  stored: (id: SettingId) => unknown,
  now: number,
  appVersion: string,
): SettingsFile {
  const scopes: readonly string[] = kind === 'profile' ? ['profile'] : FILE_SCOPES;
  const values: Partial<Record<FileScope, Record<string, unknown>>> = {};
  for (const s of settingList) {
    if (s.hidden === true || !scopes.includes(s.scope)) continue;
    (values[s.scope as FileScope] ??= {})[s.id] = stored(s.id);
  }
  return { format: SETTINGS_FORMAT, version: 1, kind, exportedAt: now, appVersion, values };
}

/** A settings file from disk: a file, at most 1 MiB, JSON, the schema. */
export async function readSettingsFile(path: string): Promise<Result<SettingsFile>> {
  let text: string | null;
  try {
    text = await readCapped(path, SETTINGS_FILE_MAX);
  } catch {
    return err('BACKUP_UNREADABLE', 'error.backup.unreadable');
  }
  if (text === null) return err('BACKUP_TOO_LARGE', 'error.backup.tooLarge');
  try {
    const parsed = SettingsFileSchema.safeParse(JSON.parse(text));
    return parsed.success ? ok(parsed.data) : invalid('settings');
  } catch {
    return invalid('settings');
  }
}

export interface ArchiveInput {
  sqlite: Database.Database;
  /** A scratch folder of its own; emptied first and removed after. */
  work: string;
  meta: BackupMeta;
  settings: SettingsFile;
  themes: readonly string[];
  /** Writes user theme `id` as a pack to `dest` (the theme store's export). */
  exportTheme: (id: string, dest: string) => Promise<Result<unknown>>;
}

/** Writes the archive to `dest`, private to the user: it holds the listening history. */
export async function writeArchive(dest: string, a: ArchiveInput): Promise<Result<number>> {
  await rm(a.work, { recursive: true, force: true });
  await mkdir(a.work, { recursive: true });
  try {
    const db = join(a.work, DB);
    await a.sqlite.backup(db);
    const files = [
      { name: META, data: Buffer.from(JSON.stringify(a.meta, null, 2)) },
      { name: SETTINGS, data: Buffer.from(JSON.stringify(a.settings, null, 2)) },
      { name: DB, data: await readFile(db) },
    ];
    for (const id of a.themes.slice(0, BACKUP_THEMES_MAX)) {
      const pack = join(a.work, `${id}${THEME_PACK_EXT}`);
      if ((await a.exportTheme(id, pack)).ok)
        files.push({ name: `themes/${id}${THEME_PACK_EXT}`, data: await readFile(pack) });
    }
    if (files.reduce((n, f) => n + f.data.byteLength, 0) > BACKUP_ARCHIVE_MAX)
      return err('BACKUP_TOO_LARGE', 'error.backup.tooLarge');
    // ponytail: built in memory (writeZip); stream it if libraries past a few hundred MB appear.
    const zip = writeZip(files);
    await writeFileAtomic(dest, zip);
    return ok(zip.byteLength);
  } catch (e) {
    log.warn('backup failed', e);
    return err('BACKUP_FAILED', 'error.backup.failed');
  } finally {
    await rm(a.work, { recursive: true, force: true });
  }
}

export interface Staged {
  meta: BackupMeta;
  settings: SettingsFile;
  tracks: number;
  playlists: number;
  themes: number;
  /** Packs that failed a theme import's checks; left out. */
  skippedThemes: number;
}

/**
 * The database file as Nusic would open it: whole (quick_check), not from a newer Nusic, and
 * Nusic's (a meta table and the tables counted). Opened here like a portable library's (ADR-372).
 */
function checkDatabase(
  file: string,
  schemaVersion: number,
  appVersion: string,
): Result<{ tracks: number; playlists: number }> {
  let probe: Database.Database | undefined;
  try {
    probe = new Database(file, { fileMustExist: true });
    // SQLite's advice for files from elsewhere: no side-effecting functions from the schema.
    probe.pragma('trusted_schema = OFF');
    probe.pragma('cell_size_check = ON');
    const check = probe.pragma('quick_check') as { quick_check: string }[];
    if (check.length !== 1 || check[0]?.quick_check !== 'ok') return invalid('database');
    // Nusic's schema has none: a trigger or view would run SQL on Nusic's own writes (ADR-460).
    const extra = probe
      .prepare("SELECT count(*) FROM sqlite_schema WHERE type IN ('trigger', 'view')")
      .pluck()
      .get() as number;
    if (extra > 0) return invalid('database');
    const meta = new Map(
      (probe.prepare('SELECT key, value FROM meta').all() as { key: string; value: string }[]).map(
        (r) => [r.key, r.value],
      ),
    );
    const version = Number(meta.get('schema_version'));
    if (!Number.isInteger(version)) return invalid('database');
    if (
      version > schemaVersion ||
      compareVersions(meta.get('min_app_version') ?? '0.0.0', appVersion) > 0
    )
      return err('BACKUP_TOO_NEW', 'error.backup.tooNew');
    const count = (table: string): number =>
      probe?.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
    return ok({ tracks: count('tracks'), playlists: count('playlists') });
  } catch {
    return invalid('database');
  } finally {
    probe?.close();
  }
}

/** Checks `archive` into `dir` (emptied first). On failure the caller removes `dir`. */
export async function stageRestore(
  archive: string,
  dir: string,
  app: { schemaVersion: number; version: string },
): Promise<Result<Staged>> {
  try {
    if ((await stat(archive)).size > BACKUP_ARCHIVE_MAX)
      return err('BACKUP_TOO_LARGE', 'error.backup.tooLarge');
  } catch {
    return err('BACKUP_UNREADABLE', 'error.backup.unreadable');
  }
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const wanted = (p: string): string | null =>
    p === META || p === SETTINGS || p === DB || THEME_ENTRY.test(p) ? p : null;
  const limits = {
    entries: BACKUP_THEMES_MAX + 3,
    totalBytes: BACKUP_ARCHIVE_MAX,
    fileBytes: BACKUP_ARCHIVE_MAX,
  };
  const x = await extractZip(archive, dir, wanted, limits).catch(() => invalid('archive'));
  if (!x.ok) return invalid('archive');

  let meta: BackupMeta;
  try {
    const text = await readCapped(join(dir, META), 64 * 1024);
    const parsed = BackupMetaSchema.safeParse(JSON.parse(text ?? ''));
    if (!parsed.success) return invalid('meta');
    meta = parsed.data;
  } catch {
    return invalid('meta');
  }
  if (meta.schemaVersion > app.schemaVersion) return err('BACKUP_TOO_NEW', 'error.backup.tooNew');
  const settings = await readSettingsFile(join(dir, SETTINGS));
  if (!settings.ok) return settings;
  if (!existsSync(join(dir, DB))) return invalid('database');
  const db = checkDatabase(join(dir, DB), app.schemaVersion, app.version);
  if (!db.ok) return db;

  let themes = 0;
  let skippedThemes = 0;
  const packs = existsSync(join(dir, 'themes')) ? await readdir(join(dir, 'themes')) : [];
  for (const name of packs) {
    const pack = join(dir, 'themes', name);
    const id = name.slice(0, -THEME_PACK_EXT.length);
    const dest = join(dir, 'themes', id);
    const good =
      ThemeIdSchema.safeParse(id).success &&
      !BUILTIN_THEMES.has(id) &&
      (await readPack(pack, dest)).ok;
    if (good) themes++;
    else {
      skippedThemes++;
      await rm(dest, { recursive: true, force: true });
    }
    await rm(pack, { force: true });
  }
  return ok({ meta, settings: settings.value, ...db.value, themes, skippedThemes });
}

/** The user agreed: the next start applies the staged restore. */
export async function markReady(dir: string): Promise<void> {
  await writeFileAtomic(join(dir, READY), '');
}

/**
 * At startup, before settings, themes and the database are opened: swaps a staged restore in.
 * App settings keep their hidden values (tool paths, consent, the portable library), which a
 * backup never sets. Returns the backup's date, or null when nothing was staged.
 */
export async function applyRestore(
  userData: string,
  dbFile: string,
): Promise<Result<number | null>> {
  const dir = join(userData, RESTORE_DIR);
  if (!existsSync(join(dir, READY))) {
    // A restore checked but not agreed to, or cut short by a quit.
    await rm(dir, { recursive: true, force: true });
    return ok(null);
  }
  const prev = join(userData, PREVIOUS_DIR);
  // Each step that replaced something, undone in reverse if a later one fails.
  const undo: (() => Promise<void>)[] = [];
  try {
    const meta = BackupMetaSchema.parse(JSON.parse(await readFile(join(dir, META), 'utf8')));
    const file = SettingsFileSchema.parse(JSON.parse(await readFile(join(dir, SETTINGS), 'utf8')));
    await rm(prev, { recursive: true, force: true });
    await mkdir(prev, { recursive: true });
    const aside = async (from: string, name = basename(from)): Promise<void> => {
      if (!existsSync(from)) return;
      await rename(from, join(prev, name));
      undo.push(async () => {
        await rm(from, { recursive: true, force: true });
        await rename(join(prev, name), from);
      });
    };
    /** Keeps a copy of a settings file that is about to be rewritten. */
    const keep = async (from: string, name: string): Promise<void> => {
      const had = existsSync(from);
      if (had) await copyFile(from, join(prev, name));
      undo.push(() => (had ? copyFile(join(prev, name), from) : rm(from, { force: true })));
    };
    for (const ext of ['', '-wal', '-shm']) await aside(dbFile + ext);
    await rename(join(dir, DB), dbFile);

    const appFile = join(userData, 'settings.json');
    await keep(appFile, 'settings.json');
    const app = jsonFileBackend(appFile);
    const kept = Object.fromEntries(
      Object.entries(await app.load()).filter(([id]) => settingById.get(id)?.hidden === true),
    );
    await app.save({ ...checkedValues(file.values.app, 'app'), ...kept });
    const profileFile = join(userData, 'profiles', 'Default.json');
    await keep(profileFile, 'profile.json');
    await jsonFileBackend(profileFile).save(checkedValues(file.values.profile, 'profile'));
    // Library settings travel inside the database.

    await aside(join(userData, 'themes'));
    if (existsSync(join(dir, 'themes')))
      await rename(join(dir, 'themes'), join(userData, 'themes'));
    // Up Next and resume points name tracks by the old database's IDs.
    await aside(join(userData, 'session'));
    await rm(dir, { recursive: true, force: true });
    log.info('restored a backup from', new Date(meta.createdAt).toISOString());
    return ok(meta.createdAt);
  } catch (e) {
    log.error('restore failed; putting back what it replaced', e);
    for (const step of undo.reverse())
      await step().catch((u: unknown) => {
        log.error('could not put back a file the restore replaced', u);
      });
    await rm(dir, { recursive: true, force: true });
    return err('RESTORE_FAILED', 'error.backup.restoreFailed');
  }
}
