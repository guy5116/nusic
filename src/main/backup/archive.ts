// Backups (phase-5 §5.7, ADR-370–373): the settings file and the full app-data archive.
//
// A settings file holds every setting a renderer may see, by scope; hidden ones (paths, consent,
// main-only switches) and secrets never leave. Reading one back takes each value only if its
// setting exists, isn't hidden, sits in the scope the file says and passes its own schema.
//
// The archive is a zip: backup.json, settings.json, the library database (SQLite's online backup),
// every profile as `profiles/<n>.json` (its name, and its profile settings in the settings
// store's format; 6.6) and each user theme as a `.nusictheme` pack. Restoring checks all of it into
// userData/restore first (zip limits, schemas, the database's integrity and version, every pack
// as a theme import would), asks, then swaps it in at the next start, before anything is opened.
// What it replaced goes to userData/restore-previous.
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { z } from 'zod';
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
import { PROFILE_FILE_MAX, PROFILES_MAX, ProfileNameSchema } from '../../shared/profile';
import { err, ok, type Result } from '../../shared/result';
import {
  importedProfileSettings,
  settingById,
  settingList,
  type SettingId,
} from '../../shared/settings';
import { BUILTIN_THEMES, ThemeIdSchema } from '../../shared/theme/theme';
import { compareVersions } from '../db/database';
import { foreignProblem, hasSchemaCode } from '../db/foreign';
import { jsonFileBackend, SETTINGS_SCHEMA_VERSION } from '../settings/store';
import { PACK_LIMITS, readPack } from '../themes/pack';
import { readCapped } from '../themes/watched';
import { extractZip, writeZip, zipBytes } from '../tools/zip';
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
/**
 * Written as a start begins applying the restore: the staged entries it found. A start that
 * finds it was cut short, and `restore-previous` holds the only copy of what it replaced.
 */
const APPLYING = 'applying';
const THEME_ENTRY = /^themes\/([a-z0-9][a-z0-9-]{0,63})\.nusictheme$/;
const PROFILES = 'profiles';
/** Profile entries are numbered: the zip reader takes ASCII names only, profile names aren't. */
const PROFILE_ENTRY = /^profiles\/(\d{1,3})\.json$/;
/** Where profile entries are extracted, before each is checked into `profiles/<name>.json`. */
const PROFILES_IN = 'profiles-in';
/** A profile entry: its name, then its file as the settings store writes it. */
const ProfileEntrySchema = z.object({
  name: ProfileNameSchema,
  schemaVersion: z.number().int().min(1).max(SETTINGS_SCHEMA_VERSION),
  values: z.record(z.string(), z.unknown()),
});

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

/**
 * Every visible setting of the file's scopes, as stored (safe mode doesn't change what's saved).
 * Its profile values are the profile in use.
 */
export function settingsFile(
  stored: (id: SettingId) => unknown,
  now: number,
  appVersion: string,
): SettingsFile {
  const scopes: readonly string[] = FILE_SCOPES;
  const values: Partial<Record<FileScope, Record<string, unknown>>> = {};
  for (const s of settingList) {
    if (s.hidden === true || !scopes.includes(s.scope)) continue;
    (values[s.scope as FileScope] ??= {})[s.id] = stored(s.id);
  }
  return { format: SETTINGS_FORMAT, version: 1, exportedAt: now, appVersion, values };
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
  /** Every profile with its settings (6.6); the one in use as it is now. */
  profiles: readonly { name: string; values: Record<string, unknown> }[];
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
    for (const [i, p] of a.profiles.slice(0, PROFILES_MAX).entries()) {
      const entry = {
        name: p.name,
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        values: checkedValues(p.values, 'profile'),
      };
      files.push({
        name: `${PROFILES}/${String(i)}.json`,
        data: Buffer.from(JSON.stringify(entry)),
      });
    }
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
  /** Profiles kept, and those whose file wasn't one; an archive without any restores Default. */
  profiles: number;
  skippedProfiles: number;
}

/**
 * The database file as Nusic would open it: whole (quick_check), not from a newer Nusic, and
 * Nusic's (a meta table, the tables counted, and every row as Nusic writes it: ADR-570). Opened
 * here like a portable library's (ADR-372).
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
    // A trigger or view would run SQL on Nusic's own writes (ADR-460): read nothing through one.
    if (hasSchemaCode(probe)) return invalid('database');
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
    const bad = foreignProblem(probe);
    if (bad !== null) {
      log.warn('a backup database holds a row Nusic would not write, in', bad);
      return invalid('database');
    }
    const count = (table: string): number =>
      probe?.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
    return ok({ tracks: count('tracks'), playlists: count('playlists') });
  } catch {
    return invalid('database');
  } finally {
    probe?.close();
  }
}

/**
 * Checks `archive` into `dir` (emptied first). On failure the caller removes `dir`. Everything
 * it writes there, the archive's entries and each theme pack as it expands, stays within
 * `BACKUP_ARCHIVE_MAX` and leaves `floorBytes` free on the disk (security.md §8, ADR-571): each
 * part's declared size is counted before it is written.
 */
export async function stageRestore(
  archive: string,
  dir: string,
  app: { schemaVersion: number; version: string; floorBytes: number },
): Promise<Result<Staged>> {
  try {
    if ((await stat(archive)).size > BACKUP_ARCHIVE_MAX)
      return err('BACKUP_TOO_LARGE', 'error.backup.tooLarge');
  } catch {
    return err('BACKUP_UNREADABLE', 'error.backup.unreadable');
  }
  const wanted = (p: string): string | null => {
    if (p === META || p === SETTINGS || p === DB || THEME_ENTRY.test(p)) return p;
    const n = PROFILE_ENTRY.exec(p)?.[1];
    return n !== undefined && Number(n) < PROFILES_MAX ? `${PROFILES_IN}/${n}.json` : null;
  };
  const limits = {
    entries: BACKUP_THEMES_MAX + PROFILES_MAX + 3,
    totalBytes: BACKUP_ARCHIVE_MAX,
    fileBytes: BACKUP_ARCHIVE_MAX,
  };
  const disk = await statfs(dirname(dir)).catch(() => null);
  const room = disk ? disk.bavail * disk.bsize - app.floorBytes : 0;
  const budget = Math.min(BACKUP_ARCHIVE_MAX, room);
  const over = (): Result<never> =>
    room < BACKUP_ARCHIVE_MAX
      ? err('BACKUP_NO_SPACE', 'error.backup.noSpace')
      : err('BACKUP_TOO_LARGE', 'error.backup.tooLarge');
  const outer = await zipBytes(archive, limits).catch(() => invalid('archive'));
  if (!outer.ok) return invalid('archive');
  let used = outer.value;
  if (used > budget) return over();

  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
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
    // A pack's every entry counts, as readPack writes them all before keeping the used ones; a
    // pack whose listing fails is refused by readPack before it writes anything.
    const expands = await zipBytes(pack, {
      entries: PACK_LIMITS.entries,
      totalBytes: PACK_LIMITS.expandedBytes,
      fileBytes: PACK_LIMITS.expandedBytes,
    }).catch(() => null);
    used += expands?.ok ? expands.value : 0;
    if (used > budget) return over();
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

  // Each profile: at most 1 MiB, the entry's format, a profile's name (a file name too; once,
  // case aside), then only the profile settings it may set.
  let profiles = 0;
  let skippedProfiles = 0;
  const incoming = join(dir, PROFILES_IN);
  const entries = existsSync(incoming) ? await readdir(incoming) : [];
  const taken = new Set<string>();
  for (const name of entries.toSorted((a, b) => parseInt(a) - parseInt(b))) {
    let entry: z.output<typeof ProfileEntrySchema> | null = null;
    try {
      const text = await readCapped(join(incoming, name), PROFILE_FILE_MAX);
      const parsed = ProfileEntrySchema.safeParse(JSON.parse(text ?? ''));
      if (parsed.success && !taken.has(parsed.data.name.toLowerCase())) entry = parsed.data;
    } catch {
      entry = null;
    }
    if (!entry) {
      skippedProfiles++;
      continue;
    }
    taken.add(entry.name.toLowerCase());
    const file = join(dir, PROFILES, `${entry.name}.json`);
    await mkdir(join(dir, PROFILES), { recursive: true });
    await writeFileAtomic(
      file,
      JSON.stringify({ schemaVersion: entry.schemaVersion, values: entry.values }),
    );
    const backend = jsonFileBackend(file); // migrates an older file as the store would
    // The archive is untrusted (ADR-372): a profile in it is read as an imported one (ADR-540).
    await backend.save(importedProfileSettings(checkedValues(await backend.load(), 'profile')));
    profiles++;
  }
  await rm(incoming, { recursive: true, force: true });
  return ok({
    meta,
    settings: settings.value,
    ...db.value,
    themes,
    skippedThemes,
    profiles,
    skippedProfiles,
  });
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
    // A start killed part-way through (ADR-572): `prev` holds what that start replaced, the only
    // copy of the user's own library, so it stays, and each step below skips what was done.
    const applying = join(dir, APPLYING);
    const rerun = existsSync(applying);
    const staged = rerun
      ? z.array(z.string()).parse(JSON.parse(await readFile(applying, 'utf8')))
      : [DB, PROFILES, 'themes'].filter((n) => existsSync(join(dir, n)));
    if (!rerun) {
      await rm(prev, { recursive: true, force: true });
      await mkdir(prev, { recursive: true });
      await writeFileAtomic(applying, JSON.stringify(staged));
    }
    /** Moves `from` into `prev`, unless an earlier start already put the original there. */
    const aside = async (from: string, name = basename(from)): Promise<void> => {
      if (!existsSync(from) || existsSync(join(prev, name))) return;
      await rename(from, join(prev, name));
      undo.push(async () => {
        await rm(from, { recursive: true, force: true });
        await rename(join(prev, name), from);
      });
    };
    /** Keeps a copy of a settings file that is about to be rewritten (the first copy, on a rerun). */
    const keep = async (from: string, name: string): Promise<void> => {
      if (existsSync(join(prev, name))) return;
      const had = existsSync(from);
      if (had) await copyFile(from, join(prev, name));
      undo.push(() => (had ? copyFile(join(prev, name), from) : rm(from, { force: true })));
    };
    /**
     * Puts the staged `name` in place of `to`. A staged entry already moved in by a start cut
     * short is left as it is; with nothing staged, `to` only goes aside.
     */
    const swap = async (name: string, to: string, asides = [to]): Promise<void> => {
      if (!staged.includes(name)) {
        for (const a of asides) await aside(a);
        return;
      }
      if (!existsSync(join(dir, name))) return;
      for (const a of asides) await aside(a);
      await rename(join(dir, name), to);
    };
    await swap(
      DB,
      dbFile,
      ['', '-wal', '-shm'].map((ext) => dbFile + ext),
    );

    const appFile = join(userData, 'settings.json');
    await keep(appFile, 'settings.json');
    const app = jsonFileBackend(appFile);
    const kept = Object.fromEntries(
      Object.entries(await app.load()).filter(([id]) => settingById.get(id)?.hidden === true),
    );
    await app.save({ ...checkedValues(file.values.app, 'app'), ...kept });
    if (staged.includes(PROFILES)) {
      // Every profile, in place of this computer's. `profiles.active` is hidden, so it stays; a
      // profile it names that the backup lacks gives way to Default at launch (6.6).
      await swap(PROFILES, join(userData, PROFILES));
    } else {
      // A backup without profiles: its profile settings become Default's.
      const profileFile = join(userData, PROFILES, 'Default.json');
      await keep(profileFile, 'profile.json');
      await jsonFileBackend(profileFile).save(
        importedProfileSettings(checkedValues(file.values.profile, 'profile')),
      );
    }
    // Library settings travel inside the database.

    await swap('themes', join(userData, 'themes'));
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
