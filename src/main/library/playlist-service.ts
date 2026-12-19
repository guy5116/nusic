// Playlist commands and reads in main (phase-1 §1.6). Electron specifics (native dialogs, the
// UI's route) are injected by src/main/index.ts, as for the library (service.ts).
import { realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { i18n, t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import {
  PLAYLIST_NAME_MAX,
  type PlaylistDetail,
  type PlaylistFormat,
  type PlaylistRow,
} from '../../shared/library';
import { err, ok, type Result } from '../../shared/result';
import { BUILTIN_SMART, type SmartRules } from '../../shared/smart';
import { onMainCommand } from '../commands/dispatcher';
import type { AsyncReads } from '../db/reader';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import { exportFileName, jspf, m3u8 } from './m3u';
import { PlaylistRepo } from './playlists';
import type { UndoEntry } from './undo';

const log = logger('playlists');

export interface PlaylistDeps {
  sqlite: Database.Database;
  /** Reads that run smart rules, off main's thread (db/reader.ts, ADR-465). */
  reads: Pick<AsyncReads, 'playlists' | 'playlist' | 'exportRows' | 'smart'>;
  /** The playing track and Up Next, in order (Player.upNextTracks). */
  upNext: () => number[];
  /** A native yes/no question (security.md §7: themes can't hide it); true for yes. */
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>;
  /** A native save dialog for that format; the path the user chose, or null. */
  saveFile: (defaultName: string, format: PlaylistFormat) => Promise<string | null>;
  /** A native folder dialog; the folder the user chose, or null. */
  pickFolder: () => Promise<string | null>;
  notify: (n: EventPayload<'app.notice'>) => void;
  onChanged: () => void;
  /** Shows a view in the UI (`nav.go`). */
  open: (view: string) => void;
  now?: () => number;
}

export interface Playlists {
  /** Reverts a playlist edit or deletion `edit.undo` took off the log (registerUndo). */
  undo(e: Extract<UndoEntry, { kind: 'playlist_edit' | 'playlist_delete' }>): void;
  list(): Promise<PlaylistRow[]>;
  get(id: number): Promise<PlaylistDetail | null>;
  /** Whether playlist `id` exists, of any kind. */
  has(id: number): boolean;
  /** Whether playlist `id` is smart: its songs come from the database reader (ADR-465). */
  smart(id: number): boolean;
  /** Whether an import can add to playlist `id`: it exists and isn't smart (ADR-264). */
  exists(id: number): boolean;
  /**
   * For an import (phase-2 §2.5): a new empty playlist named `name`, or "name 2"…; its ID.
   * `origin`: the playlist link it came from, kept so it can be linked (phase-3 §3.6).
   */
  create(name: string, origin?: string): number;
  /** For an import: finished tracks go at the end. */
  append(id: number, trackIds: number[]): void;
  /** How many songs `rules` match now: the rule editor's live count. */
  preview(rules: SmartRules): Promise<number>;
}

const unknown = (): Result<never> => err('PLAYLIST_UNKNOWN', 'error.playlist.unknown');
const WRITE = { m3u8, jspf } as const;
/** The extensions each format's file may have. */
const FILE_NAME: Record<PlaylistFormat, RegExp> = { m3u8: /\.m3u8?$/i, jspf: /\.(jspf|json)$/i };

/**
 * The built-in smart playlists, once per library and in its language; then they are the user's
 * to edit, rename or delete (ADR-262).
 */
export function seedBuiltins(sqlite: Database.Database): void {
  if (sqlite.prepare("SELECT 1 FROM meta WHERE key = 'smart_builtins'").get() !== undefined) return;
  const repo = new PlaylistRepo(sqlite);
  sqlite.transaction(() => {
    for (const b of BUILTIN_SMART) repo.createSmart(t(`smart.builtin.${b.key}`), b.rules);
    sqlite.prepare("INSERT INTO meta (key, value) VALUES ('smart_builtins', '1')").run();
  })();
}

export function createPlaylists(deps: PlaylistDeps): Playlists {
  const now = deps.now ?? Date.now;
  // Writes and cheap reads on main; anything that runs smart rules goes through `deps.reads`.
  const repo = new PlaylistRepo(deps.sqlite, now);
  const names = deps.sqlite.prepare('SELECT name FROM playlists').pluck();
  const info = (messageKey: string, params: Record<string, string | number> = {}): void => {
    deps.notify({ level: 'info', messageKey, params });
  };
  /** A notice whose Undo button reverts the change just made, and only that change. */
  const undoable = (messageKey: string, params: Record<string, string | number>): void => {
    const undo = repo.undoLog.newest();
    deps.notify({ level: 'info', messageKey, params, ...(undo === null ? {} : { undo }) });
  };
  /** A failure said in a notice (renderer-run commands drop their result). */
  const fail = (code: string, messageKey: string): Result<never> => {
    deps.notify({ level: 'error', messageKey });
    return err(code, messageKey);
  };
  /** `base`, or "base 2", "base 3"… when a playlist already has that name. */
  const freshName = (wanted: string): string => {
    const base = wanted.slice(0, PLAYLIST_NAME_MAX - 12); // room for " 2", " 3"…
    const taken = new Set(names.all() as string[]);
    let name = base;
    for (let n = 2; taken.has(name); n++) name = t('playlist.numbered', { name: base, n });
    return name;
  };
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

  onMainCommand('playlist.saveSmart', ({ id, name, rules }) => {
    if (id === undefined) {
      const made = repo.createSmart(name, rules);
      deps.onChanged();
      deps.open(`playlist/${String(made)}`);
      return ok({});
    }
    if (!repo.updateSmart(id, name, rules)) return unknown();
    deps.onChanged();
    return ok({});
  });

  onMainCommand('playlist.create', ({ name, trackIds }) => {
    const id = repo.create(name ?? freshName(t('playlist.newName')), trackIds ?? []);
    deps.onChanged();
    deps.open(`playlist/${String(id)}`);
  });
  onMainCommand('queue.saveAsPlaylist', ({ name }) => {
    const tracks = deps.upNext();
    if (tracks.length === 0) return err('QUEUE_EMPTY', 'error.queue.empty');
    const chosen = name ?? freshName(t('playlist.upNextName', { date: dates.format(now()) }));
    const id = repo.create(chosen, tracks);
    deps.onChanged();
    info('notice.playlist.saved', { name: chosen, count: repo.get(id)?.count ?? 0 });
    return ok({});
  });
  onMainCommand('playlist.rename', ({ id, name }) => {
    if (!repo.rename(id, name)) return unknown();
    deps.onChanged();
    return ok({});
  });
  onMainCommand('playlist.duplicate', ({ id }) => {
    const name = repo.name(id);
    if (name === null) return unknown();
    const short = name.slice(0, PLAYLIST_NAME_MAX - 20); // room for " (copy)" and a number
    repo.duplicate(id, freshName(t('playlist.copyName', { name: short })));
    deps.onChanged();
    return ok({});
  });
  onMainCommand('playlist.delete', async ({ id }) => {
    const name = repo.name(id);
    if (name === null) return unknown();
    const yes = await deps.confirm({
      message: t('playlist.deleteConfirm', { name }),
      detail: t('playlist.deleteDetail'),
      yes: t('playlist.delete'),
    });
    if (yes && repo.delete(id)) {
      deps.onChanged();
      undoable('notice.playlist.deleted', { name });
    }
    return ok({});
  });
  onMainCommand('playlist.add', ({ id, trackIds, at }) => {
    const name = repo.name(id);
    if (name === null) return unknown();
    if (repo.kind(id) === 'smart') return fail('PLAYLIST_SMART', 'error.playlist.smart');
    const count = repo.add(id, trackIds, at);
    if (count > 0) {
      deps.onChanged();
      undoable('notice.playlist.added', { name, count });
    }
    return ok({});
  });
  onMainCommand('playlist.remove', ({ id, itemIds }) => {
    const name = repo.name(id);
    if (name === null) return unknown();
    const count = repo.remove(id, itemIds);
    if (count > 0) {
      deps.onChanged();
      undoable('notice.playlist.removed', { name, count });
    }
    return ok({});
  });
  onMainCommand('playlist.move', ({ id, itemIds, target }) => {
    if (repo.move(id, itemIds, target)) deps.onChanged();
  });
  onMainCommand('playlist.reorder', ({ id, target }) => {
    if (repo.reorder(id, target)) deps.onChanged();
  });
  onMainCommand('playlist.export', async ({ id, format = 'm3u8' }) => {
    const name = repo.name(id);
    if (name === null) return unknown();
    const file = await deps.saveFile(exportFileName(name, format), format);
    if (file === null) return ok({});
    // Only a playlist file: a mistyped name must never replace a song (ADR-078).
    if (!FILE_NAME[format].test(file))
      return format === 'm3u8'
        ? fail('EXPORT_NOT_M3U', 'error.playlist.exportNotM3u')
        : fail('EXPORT_NOT_JSPF', 'error.playlist.exportNotJspf');
    // Relative to the folder's real path, as roots are stored: a symlinked or 8.3-named folder
    // would otherwise give paths that detour through its ancestors.
    const dir = await realpath(dirname(file)).catch(() => dirname(file));
    const out = WRITE[format](name, await deps.reads.exportRows(id, now()), dir);
    try {
      await writeFileAtomic(file, out.text, 0o644);
    } catch (e) {
      log.warn('export failed', e);
      return fail('EXPORT_FAILED', 'error.playlist.exportFailed');
    }
    info(out.skipped > 0 ? 'notice.playlist.exportedSome' : 'notice.playlist.exported', {
      name,
      file: basename(file),
      count: out.written,
      skipped: out.skipped,
    });
    return ok({});
  });
  // Every playlist into a folder the user chose (phase-5 §5.7): new files only, so a playlist
  // file already there, or another playlist of the same name, is never written over.
  onMainCommand('playlist.exportAll', async ({ format }) => {
    const folder = await deps.pickFolder();
    if (folder === null) return ok({});
    const dir = await realpath(folder).catch(() => folder);
    let count = 0;
    let skipped = 0;
    try {
      for (const p of await deps.reads.playlists(now())) {
        const base = exportFileName(p.name, format).slice(0, -(format.length + 1));
        const out = WRITE[format](p.name, await deps.reads.exportRows(p.id, now()), dir);
        skipped += out.skipped;
        for (let n = 1; n < 1000; n++) {
          const file = join(dir, n === 1 ? `${base}.${format}` : `${base} ${String(n)}.${format}`);
          const written = await writeFile(file, out.text, { flag: 'wx', mode: 0o644 }).then(
            () => true,
            (e: unknown) => {
              if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
              throw e;
            },
          );
          if (written) break;
        }
        count++;
      }
    } catch (e) {
      log.warn('export failed', e);
      return fail('EXPORT_FAILED', 'error.playlist.exportFailed');
    }
    info(skipped > 0 ? 'notice.playlist.exportedAllSome' : 'notice.playlist.exportedAll', {
      count,
      folder: basename(dir),
      skipped,
    });
    return ok({});
  });

  return {
    undo(e) {
      const id = repo.undo(e);
      if (id === null) {
        deps.notify({ level: 'warning', messageKey: 'notice.undo.gone' });
        return;
      }
      deps.onChanged();
      info('notice.undo.done', { name: repo.name(id) ?? '' });
    },
    list: () => deps.reads.playlists(now()),
    // A manual playlist is a quick read on main; a smart one runs its rules on the reader.
    get: (id) =>
      repo.kind(id) === 'smart' ? deps.reads.playlist(id, now()) : Promise.resolve(repo.get(id)),
    has: (id) => repo.kind(id) !== null,
    smart: (id) => repo.kind(id) === 'smart',
    exists: (id) => (repo.kind(id) ?? 'smart') !== 'smart',
    create(name, origin) {
      const id = repo.create(freshName(name));
      if (origin !== undefined)
        deps.sqlite
          .prepare('UPDATE playlists SET link_json = ? WHERE id = ?')
          .run(JSON.stringify({ source: origin }), id);
      deps.onChanged();
      return id;
    },
    append(id, trackIds) {
      if (repo.add(id, trackIds) > 0) deps.onChanged();
    },
    preview: async (rules) => (await deps.reads.smart(rules, now())).length,
  };
}
