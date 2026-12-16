// Playlist commands and reads in main (phase-1 §1.6). Electron specifics (native dialogs, the
// UI's route) are injected by src/main/index.ts, as for the library (service.ts).
import { realpath } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type Database from 'better-sqlite3';
import { i18n, t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { PLAYLIST_NAME_MAX, type PlaylistDetail, type PlaylistRow } from '../../shared/library';
import { err, ok, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import { exportFileName, m3u8 } from './m3u';
import { PlaylistRepo } from './playlists';

const log = logger('playlists');

export interface PlaylistDeps {
  sqlite: Database.Database;
  /** The playing track and Up Next, in order (Player.upNextTracks). */
  upNext: () => number[];
  /** A native yes/no question (security.md §7: themes can't hide it); true for yes. */
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>;
  /** A native save dialog; the path the user chose, or null. */
  saveFile: (defaultName: string) => Promise<string | null>;
  notify: (n: EventPayload<'app.notice'>) => void;
  onChanged: () => void;
  /** Shows a view in the UI (`nav.go`). */
  open: (view: string) => void;
  now?: () => number;
}

export interface Playlists {
  list(): PlaylistRow[];
  get(id: number): PlaylistDetail | null;
  exists(id: number): boolean;
  /** For an import (phase-2 §2.5): a new empty playlist named `name`, or "name 2"…; its ID. */
  create(name: string): number;
  /** For an import: finished tracks go at the end. */
  append(id: number, trackIds: number[]): void;
}

const unknown = (): Result<never> => err('PLAYLIST_UNKNOWN', 'error.playlist.unknown');

export function createPlaylists(deps: PlaylistDeps): Playlists {
  const now = deps.now ?? Date.now;
  const repo = new PlaylistRepo(deps.sqlite, now);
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
    const taken = new Set(repo.list().map((p) => p.name));
    let name = base;
    for (let n = 2; taken.has(name); n++) name = t('playlist.numbered', { name: base, n });
    return name;
  };
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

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
  onMainCommand('playlist.export', async ({ id }) => {
    const name = repo.name(id);
    if (name === null) return unknown();
    const file = await deps.saveFile(exportFileName(name));
    if (file === null) return ok({});
    // Only a playlist file: a mistyped name must never replace a song (ADR-078).
    if (!/\.m3u8?$/i.test(file)) return fail('EXPORT_NOT_M3U', 'error.playlist.exportNotM3u');
    // Relative to the folder's real path, as roots are stored: a symlinked or 8.3-named folder
    // would otherwise give paths that detour through its ancestors.
    const dir = await realpath(dirname(file)).catch(() => dirname(file));
    const out = m3u8(name, repo.exportRows(id), dir);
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
  // ponytail: the undo log holds playlist entries only; tag edits, file moves and library
  // removals (data-model.md §Undo) move this handler to one place that dispatches by kind.
  onMainCommand('edit.undo', ({ entry }) => {
    const e = repo.undoLog.pop(entry);
    if (e === null || e === 'stale') {
      info(e === null ? 'notice.undo.nothing' : 'notice.undo.stale');
      return;
    }
    const id = e === 'invalid' ? null : repo.undo(e);
    if (id === null) {
      const messageKey = e === 'invalid' ? 'notice.undo.invalid' : 'notice.undo.gone';
      deps.notify({ level: 'warning', messageKey });
      return;
    }
    deps.onChanged();
    info('notice.undo.done', { name: repo.name(id) ?? '' });
  });

  return {
    list: () => repo.list(),
    get: (id) => repo.get(id),
    exists: (id) => repo.name(id) !== null,
    create(name) {
      const id = repo.create(freshName(name));
      deps.onChanged();
      return id;
    },
    append(id, trackIds) {
      if (repo.add(id, trackIds) > 0) deps.onChanged();
    },
  };
}
