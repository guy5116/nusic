// Taking songs out of the library (phase-4 §4.9 "Deletion wording everywhere", ADR-200–203), the
// one removal path: the song menu and palette, the Stats page and the Library Doctor (4.8) all
// come here. "Remove from library" changes the database only, and keeps a file still on disk out
// of later scans; "Delete file…" moves files to the OS trash after a native confirmation, and can
// keep their sources from being downloaded again. Each pushes an undo entry (data-model.md §Undo
// `library_remove`, `trash`). Nusic never deletes a file itself.
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { TrashItem } from '../../shared/doctor';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import { EDIT_MAX } from '../../shared/tag-edit';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import type { LibraryRepo } from './repo';
import type { Removed, Row, UndoEntry, UndoLog } from './undo';

const log = logger('removal');

/** Files a confirmation names before "and N more". */
const LISTED = 12;

/** A native question; Cancel is its default (security.md §7). */
export interface Question {
  message: string;
  detail: string;
  yes: string;
  checkbox?: { label: string; checked: boolean };
}

export interface RemovalDeps {
  sqlite: Database.Database;
  repo: Pick<LibraryRepo, 'removeTracks' | 'restoreTracks'>;
  undoLog: UndoLog;
  ask: (q: Question) => Promise<{ yes: boolean; checked: boolean }>;
  /** Moves a file to the OS trash. */
  trash: (path: string) => Promise<void>;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Songs came or went; `gone` left the library (and so the queue). */
  changed: (gone: ReadonlySet<number>) => void;
  /** Rescans a library folder. */
  rescan: (rootId: number) => void;
  now?: () => number;
}

/** A song's file: its folder (`root`, an active library folder) and its path inside it. */
export interface TrackFile {
  id: number;
  rootId: number;
  root: string;
  rel: string;
  mtime: number;
  mode: string;
  ms: number | null;
}

/** The songs of `ids` in active library folders that match `where`. */
export function trackFiles(
  db: Database.Database,
  ids: readonly number[],
  where = 'TRUE',
): TrackFile[] {
  return db
    .prepare(
      `SELECT t.id, t.root_id AS rootId, r.path AS root, t.rel_path AS rel,
        t.mtime_ms AS mtime, r.mode, t.duration_ms AS ms
      FROM tracks t JOIN library_roots r ON r.id = t.root_id
      WHERE t.id IN (SELECT value FROM json_each(?)) AND r.removed_at IS NULL AND ${where}`,
    )
    .all(JSON.stringify(ids)) as TrackFile[];
}

export const pathOf = (f: { root: string; rel: string }): string => join(f.root, f.rel);

/** The files a confirmation names: the first few, then "and N more". */
export function listed(fs: readonly { rel: string }[]): string {
  const names = fs.slice(0, LISTED).map((f) => f.rel);
  if (fs.length > LISTED) names.push(t('library.confirm.more', { count: fs.length - LISTED }));
  return names.join('\n');
}

export function createRemoval(deps: RemovalDeps) {
  const db = deps.sqlite;
  const now = deps.now ?? Date.now;

  /** More songs than one undo entry holds (its payload's cap): refused with a notice. */
  const tooMany = (n: number): Result<object> | null => {
    if (n <= EDIT_MAX) return null;
    deps.notify({
      level: 'warning',
      messageKey: 'notice.library.tooMany',
      params: { max: EDIT_MAX },
    });
    return err('LIBRARY_TOO_MANY', 'notice.library.tooMany');
  };
  const pushUndo = (e: UndoEntry): number | null => {
    deps.undoLog.push(e);
    return deps.undoLog.newest();
  };
  const done = (gone: readonly number[]): void => {
    deps.changed(new Set(gone));
  };

  /**
   * "Remove from library": the songs leave the database, their files stay, and their paths are left
   * out of later scans (ADR-200), even a missing song's, whose drive may only be unplugged. The
   * Doctor, removing songs whose files are gone, passes `keepOut: false`. More than one song is
   * confirmed first, listing them. A song of a folder no longer in the library can go too.
   */
  async function remove(
    trackIds: readonly number[],
    o: { ask: boolean; keepOut?: boolean },
  ): Promise<Result<object>> {
    const refused = tooMany(trackIds.length);
    if (refused) return refused;
    const keepOut = o.keepOut ?? true;
    const targets = db
      .prepare(
        `SELECT id, rel_path AS rel FROM tracks WHERE id IN (SELECT value FROM json_each(?))
        ORDER BY rel_path`,
      )
      .all(JSON.stringify(trackIds)) as { id: number; rel: string }[];
    if (targets.length === 0) return err('LIBRARY_NOTHING', 'error.library.nothing');
    if (o.ask && targets.length > 1) {
      const a = await deps.ask({
        message: t('library.confirm.remove', { count: targets.length }),
        detail: `${t('library.confirm.removeDetail')}\n\n${listed(targets)}`,
        yes: t('library.confirm.removeYes'),
      });
      if (!a.yes) return ok({});
    }
    const ids = targets.map((f) => f.id);
    const entry = db.transaction(() => {
      const r = deps.repo.removeTracks(ids, { keepOut, at: now() });
      return pushUndo({ kind: 'library_remove', payload: r });
    })();
    deps.notify({
      level: 'info',
      messageKey: keepOut ? 'notice.library.removed' : 'notice.library.removedMissing',
      params: { count: ids.length },
      ...(entry === null ? {} : { undo: entry }),
    });
    done(ids);
    return ok({});
  }

  /**
   * "Delete file…": files to the OS trash after a native confirmation that names them, then their
   * songs leave the library. A duplicate's playlist items move to the copy `keep` names. With
   * `offerExclude`, downloaded songs get a "don't download again" box, ticked when one of them is
   * in a linked playlist (data-model.md §Downloads).
   */
  async function trash(
    items: readonly TrashItem[],
    o: { offerExclude: boolean },
  ): Promise<Result<object>> {
    const refused = tooMany(items.length);
    if (refused) return refused;
    const doomed = new Set(items.map((i) => i.trackId));
    const targets = trackFiles(db, [...doomed], 't.missing_since IS NULL');
    if (targets.length === 0) {
      deps.notify({ level: 'info', messageKey: 'notice.library.nothingToDelete' });
      return err('LIBRARY_NOTHING', 'error.library.nothing');
    }
    // A copy to keep must stay: never one that is going too.
    const keepIds = items.flatMap((i) => (i.keep !== null && !doomed.has(i.keep) ? [i.keep] : []));
    const kept = new Set(trackFiles(db, keepIds, 't.missing_since IS NULL').map((f) => f.id));
    const list = JSON.stringify(targets.map((f) => f.id));
    const sourced = o.offerExclude
      ? (db
          .prepare(
            `SELECT count(DISTINCT track_id) FROM track_sources
            WHERE track_id IN (SELECT value FROM json_each(?))`,
          )
          .pluck()
          .get(list) as number)
      : 0;
    const linked =
      sourced > 0 &&
      db
        .prepare(
          `SELECT 1 FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
          WHERE p.kind = 'linked' AND i.track_id IN (SELECT value FROM json_each(?)) LIMIT 1`,
        )
        .get(list) !== undefined;
    const a = await deps.ask({
      message: t('library.confirm.trash', { count: targets.length }),
      detail: `${t('library.confirm.trashDetail')}\n\n${listed(targets)}`,
      yes: t('library.confirm.trashYes'),
      ...(sourced > 0
        ? {
            checkbox: {
              label: t('library.confirm.dontDownload', { count: sourced }),
              checked: linked,
            },
          }
        : {}),
    });
    if (!a.yes) return ok({});
    const moved: number[] = [];
    for (const f of targets) {
      try {
        // Only a file really inside its library folder, links resolved (security.md threat 3).
        const [real, within] = await Promise.all([realpath(pathOf(f)), realpath(f.root)]);
        if (!isInside(real, within)) throw new Error('SECURITY_PATH');
        await deps.trash(pathOf(f));
        moved.push(f.id);
      } catch (e) {
        log.warn('a file could not go to the trash', e instanceof Error ? e.name : e);
      }
    }
    if (moved.length > 0) {
      const keep = new Map<number, number>();
      for (const i of items) if (i.keep !== null && kept.has(i.keep)) keep.set(i.trackId, i.keep);
      const exclude = sourced > 0 && a.checked;
      const entry = db.transaction(() => {
        const r = deps.repo.removeTracks(moved, { keep, exclude, at: now() });
        return pushUndo({ kind: 'trash', payload: r });
      })();
      deps.notify({
        level: 'info',
        messageKey: 'notice.library.trashed',
        params: { count: moved.length },
        ...(entry === null ? {} : { undo: entry }),
      });
    }
    if (moved.length < targets.length)
      deps.notify({
        level: 'warning',
        messageKey: 'notice.library.trashFailed',
        params: { count: targets.length - moved.length },
      });
    done(moved);
    return ok({});
  }

  /** Undo of either: the rows go back; a file not there (in the trash) comes back missing. */
  function restore(r: Removed): number {
    const roots = new Map(
      (
        db.prepare('SELECT id, path FROM library_roots').all() as { id: number; path: string }[]
      ).map((x) => [x.id, x.path]),
    );
    const present = (row: Row): boolean => {
      const root = roots.get(Number(row.root_id));
      return root !== undefined && existsSync(join(root, String(row.rel_path)));
    };
    let back: number[] = [];
    try {
      back = deps.repo.restoreTracks(r, now(), present);
    } catch (e) {
      log.error('a removal could not be undone', e);
    }
    done([]);
    return back.length;
  }

  /**
   * Songs removed from the library come back on the next scan: of folder `rootId`, or of every
   * folder in the library; a folder taken out of it keeps its own (ADR-200). Returns how many
   * files were let back in.
   */
  function addBack(rootId?: number): number {
    const rows = db
      .prepare(
        `DELETE FROM removed_files WHERE (@root IS NULL OR root_id = @root)
        AND root_id IN (SELECT id FROM library_roots WHERE removed_at IS NULL) RETURNING root_id`,
      )
      .pluck()
      .all({ root: rootId ?? null }) as number[];
    for (const id of new Set(rows)) deps.rescan(id);
    deps.notify(
      rows.length > 0
        ? { level: 'info', messageKey: 'notice.library.addedBack', params: { count: rows.length } }
        : { level: 'info', messageKey: 'notice.library.addedBackNone' },
    );
    return rows.length;
  }

  return {
    remove,
    trash,
    addBack,
    /** Undo handlers (registerUndo). */
    undo: {
      library_remove: (e: Extract<UndoEntry, { kind: 'library_remove' }>): void => {
        const n = restore(e.payload);
        deps.notify({ level: 'info', messageKey: 'notice.undo.removed', params: { count: n } });
      },
      trash: (e: Extract<UndoEntry, { kind: 'trash' }>): void => {
        const n = restore(e.payload);
        deps.notify({ level: 'info', messageKey: 'notice.undo.trash', params: { count: n } });
      },
    },
  };
}
export type Removal = ReturnType<typeof createRemoval>;
