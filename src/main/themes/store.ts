// The user's themes (phase-6 §6.2, ADR-390): one folder per theme under userData/themes, named by
// its ID and holding theme.json plus the files a pack brought. Themes made in the editor are
// saved here; packs are imported into and exported from here.
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, type Result } from '../../shared/result';
import {
  BUILTIN_THEMES,
  ThemeFileSchema,
  ThemeIdSchema,
  type ThemeFile,
} from '../../shared/theme/theme';
import type { MediaTarget } from '../security/media-protocol';
import { safeRelPath, writeZip } from '../tools/zip';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import { filesOf, readPack, THEME_JSON } from './pack';

const log = logger('themes');

/** Imports unpack here first; a name no theme ID can have. */
const STAGING = '.import-';

export interface UserTheme {
  id: string;
  file: ThemeFile;
}

export interface Themes {
  load(): Promise<void>;
  list(): UserTheme[];
  /** A built-in or user theme by ID. */
  get(id: string): ThemeFile | undefined;
  isUser(id: string): boolean;
  /** Overwrites user theme `id`, or saves a new one when null. Returns the ID. */
  save(id: string | null, file: ThemeFile): Promise<Result<string>>;
  remove(id: string): Promise<Result<Record<string, never>>>;
  /** Checks a `.nusictheme` and adds it as a new theme. Returns the ID. */
  importPack(archive: string): Promise<Result<string>>;
  exportPack(id: string, dest: string): Promise<Result<Record<string, never>>>;
  /** A pack's background or grain image, for `nusic-media://theme/<id>/<slot>`. */
  asset(id: string, slot: string): MediaTarget | null;
}

const unknown = (): Result<never> => err('THEME_UNKNOWN', 'error.theme.unknown');

export function createThemes(dir: string, changed: (themes: UserTheme[]) => void): Themes {
  const user = new Map<string, ThemeFile>();
  const list = (): UserTheme[] => [...user].map(([id, file]) => ({ id, file }));

  /** An ID from the name that no theme has and every OS takes as a folder name. */
  const freeId = (name: string): string => {
    const slug =
      name
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 56) || 'theme';
    for (let n = 1; ; n++) {
      const id = n === 1 ? slug : `${slug}-${String(n)}`;
      if (!BUILTIN_THEMES.has(id) && !user.has(id) && safeRelPath(id)) return id;
    }
  };

  return {
    async load() {
      await mkdir(dir, { recursive: true });
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        if (e.name.startsWith(STAGING)) {
          await rm(path, { recursive: true, force: true }); // an import cut short
          continue;
        }
        if (!e.isDirectory() || BUILTIN_THEMES.has(e.name)) continue;
        if (!ThemeIdSchema.safeParse(e.name).success) continue;
        try {
          const parsed = ThemeFileSchema.safeParse(
            JSON.parse(await readFile(join(path, THEME_JSON), 'utf8')),
          );
          if (parsed.success) user.set(e.name, parsed.data);
          else log.warn('skipped an invalid theme', e.name);
        } catch {
          log.warn('skipped an unreadable theme', e.name);
        }
      }
    },
    list,
    get: (id) => user.get(id) ?? BUILTIN_THEMES.get(id),
    isUser: (id) => user.has(id),
    async save(id, file) {
      if (id !== null && !user.has(id)) return unknown();
      const target = id ?? freeId(file.name);
      const folder = join(dir, target);
      // A theme may name only files it already has; the editor adds none.
      const present = new Set(id === null ? [] : await readdir(folder));
      if (!filesOf(file).every((f) => f === THEME_JSON || present.has(f)))
        return err('THEME_FILES', 'error.theme.files');
      await mkdir(folder, { recursive: true });
      await writeFileAtomic(join(folder, THEME_JSON), JSON.stringify(file, null, 2), 0o644);
      user.set(target, file);
      changed(list());
      return ok(target);
    },
    async remove(id) {
      if (!user.has(id)) return unknown();
      await rm(join(dir, id), { recursive: true, force: true });
      user.delete(id);
      changed(list());
      return ok({});
    },
    async importPack(archive) {
      await mkdir(dir, { recursive: true });
      const staging = await mkdtemp(join(dir, STAGING));
      try {
        const r = await readPack(archive, staging);
        if (!r.ok) return r;
        const id = freeId(r.value.name);
        await rename(staging, join(dir, id));
        user.set(id, r.value);
        changed(list());
        return ok(id);
      } finally {
        await rm(staging, { recursive: true, force: true });
      }
    },
    async exportPack(id, dest) {
      const own = user.get(id);
      const theme = own ?? BUILTIN_THEMES.get(id);
      if (!theme) return unknown();
      const files = own
        ? await Promise.all(
            filesOf(own).map(async (name) => ({
              name,
              data: await readFile(join(dir, id, name)),
            })),
          )
        : [{ name: THEME_JSON, data: Buffer.from(JSON.stringify(theme, null, 2)) }];
      await writeFileAtomic(dest, writeZip(files), 0o644);
      return ok({});
    },
    asset(id, slot) {
      const file =
        slot === 'background' || slot === 'grain' ? user.get(id)?.assets?.[slot] : undefined;
      return file ? { path: join(dir, id, file), root: join(dir, id) } : null;
    },
  };
}
