// The library in main: roots, scanner, watcher, their commands and IPC (phase-1 §1.1).
// Electron specifics (folder picker, utility process) are injected by src/main/index.ts.
import { mkdir, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, sep } from 'node:path';
import type Database from 'better-sqlite3';
import type { CoverResult } from '../../shared/covers';
import type { EventPayload, RequestOutput } from '../../shared/ipc/contract';
import type { LibraryWatch } from '../../shared/library';
import { err, ok, type Result } from '../../shared/result';
import { FALLBACK_EXT, type IssueReason } from '../../shared/scanner-protocol';
import { onMainCommand } from '../commands/dispatcher';
import type { MediaTarget } from '../security/media-protocol';
import { Covers } from './covers';
import { LibraryRepo } from './repo';
import { Roots, type Root, type RootMode } from './roots';
import { Scanner, type ScannerChild, type ScanSummary } from './scan';
import { RootWatcher } from './watch';

export interface LibraryDeps {
  sqlite: Database.Database;
  /** Native folder picker; null when cancelled. */
  pickFolder: () => Promise<string | null>;
  /** Default managed folder (~/Music/Nusic), created only when the user asks for it. */
  managedDir: () => string;
  spawnScanner: () => ScannerChild;
  /** userData/covers: originals and thumbnails (ADR-056). */
  coversDir: string;
  /** Thumbnails from the tasks window (src/main/windows/tasks.ts). */
  decodeCover: (hash: string, bytes: Uint8Array) => Promise<CoverResult>;
  onScan: (p: EventPayload<'library.scan'>) => void;
  onChanged: (p: EventPayload<'library.changed'>) => void;
  now?: () => number;
  /** ffmpeg is missing, so tracks in fallback formats can't play (phase-4 §4.4). */
  fallbackBlocked?: () => boolean;
  /** A portable library: its own folder is its only one (ADR-342). */
  portable?: boolean;
  /** The `library.watch` setting (ADR-563); `watch` when absent. */
  watch?: () => LibraryWatch;
}

export interface Library {
  start(): void;
  stop(): void;
  scanner: Scanner;
  resolveTrack(id: string): MediaTarget | null;
  resolveArt(id: string): MediaTarget | null;
  roots(): RequestOutput<'library.roots'>;
  issues(offset: number, limit: number): RequestOutput<'library.issues'>;
  diagnostics(): RequestOutput<'diagnostics.get'>['library'];
  /** Where downloads are filed: the managed folder `id`, else the first, if any (phase-2 §2.5). */
  managedRoot(id?: number | null): Root | undefined;
  /** Scans `rootId` for a file just filed there; its track ID, or null if it did not index. */
  index(rootId: number, rel: string): Promise<number | null>;
  /** Adds a folder the user dropped on the window and agreed to, watched (ADR-334). */
  addFolder(path: string): Promise<Result<object>>;
  /** `library.watch` changed: every root is watched again the new way (ADR-563). */
  watchChanged(): void;
}

/**
 * Tracks that play only from a transcode (`fallbackOf`): the fallback extensions, and ALAC,
 * which music-metadata names in `codec`. Built from constants only.
 */
const extLike = (col: string): string =>
  [...FALLBACK_EXT].map((e) => `${col} LIKE '%${e}'`).join(' OR ');
const FALLBACK_SQL = `(${extLike('t.rel_path')} OR (t.rel_path LIKE '%.m4a' AND t.codec = 'ALAC'))`;
/** Unplayable while ffmpeg is missing: listed with the files that couldn't be imported. */
const BLOCKED = `SELECT t.root_id, t.rel_path, 'needs_ffmpeg' AS reason FROM tracks t
  JOIN library_roots r ON r.id = t.root_id AND r.removed_at IS NULL
  WHERE t.scan_error IS NULL AND t.missing_since IS NULL AND ${FALLBACK_SQL}`;

const home = homedir();
/** Paths are shown, never handed back: renderers cannot open them (ADR-032). */
export function displayPath(p: string): string {
  return home.length > 1 && (p === home || p.startsWith(home + sep))
    ? `~${p.slice(home.length)}`
    : p;
}

export function createLibrary(deps: LibraryDeps): Library {
  const now = deps.now ?? Date.now;
  const { sqlite } = deps;
  const repo = new LibraryRepo(sqlite);
  const roots = new Roots(sqlite);

  // At most one event per 300 ms; a scan or a run of thumbnails changes rows in bursts.
  const debounced = (kinds: EventPayload<'library.changed'>['kinds']): (() => void) => {
    let timer: NodeJS.Timeout | undefined;
    return () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        deps.onChanged({ kinds });
      }, 300);
    };
  };
  const changed = debounced(['tracks', 'albums', 'artists']);
  const covers = new Covers({
    sqlite,
    dir: deps.coversDir,
    decode: deps.decodeCover,
    onChanged: debounced(['albums']),
  });
  const scanner = new Scanner({
    sqlite,
    repo,
    spawn: deps.spawnScanner,
    rootPath: (id) => roots.get(id)?.path ?? null,
    onProgress: deps.onScan,
    onChanged: changed,
    covers,
    now,
  });
  const watcher = new RootWatcher(
    (id) => void scanner.enqueue(id),
    undefined,
    deps.watch ?? (() => 'watch'),
  );
  const syncWatch = (): void => {
    void watcher.sync(roots.active());
  };

  async function addRoot(path: string, mode: RootMode, created?: string): Promise<Result<object>> {
    // Another folder's absolute path would not travel with the library (ADR-342).
    if (deps.portable) {
      if (created !== undefined) await rmdir(path).catch(() => undefined);
      return err('PORTABLE_ONE_FOLDER', 'error.portable.oneFolder');
    }
    const added = await roots.add(path, mode, now());
    if (!added.ok) {
      // Refused (say, inside a watched ~/Music, ADR-037): don't leave an empty folder behind.
      if (created !== undefined) await rmdir(path).catch(() => undefined);
      return added;
    }
    syncWatch();
    void scanner.enqueue(added.value.id);
    return ok({});
  }
  onMainCommand('library.addFolder', async ({ mode }): Promise<Result<object>> => {
    if (mode === 'managed') {
      const path = deps.managedDir();
      return addRoot(path, mode, await mkdir(path, { recursive: true }));
    }
    const path = await deps.pickFolder();
    return path === null ? ok({}) : addRoot(path, mode);
  });
  onMainCommand('library.removeFolder', ({ rootId }) => {
    // A portable library's folder is the library: "Use the local library" leaves it instead.
    if (roots.get(rootId)?.mode === 'portable')
      return err('PORTABLE_ROOT', 'error.portable.removeRoot');
    if (roots.remove(rootId, now())) {
      scanner.cancel(rootId); // before retiring, so no later batch revives its tracks
      repo.retireRoot(rootId, now());
      scanner.summaries.delete(rootId);
      syncWatch();
      changed();
    }
  });
  onMainCommand('library.rescan', ({ rootId }) => {
    for (const r of roots.active())
      if (rootId === undefined || r.id === rootId) void scanner.enqueue(r.id);
  });

  const lastScan = (
    s: ScanSummary | undefined,
  ): RequestOutput<'library.roots'>['roots'][number]['lastScan'] =>
    s
      ? {
          at: s.at,
          ms: s.ms,
          total: s.total,
          added: s.added,
          updated: s.updated,
          moved: s.moved,
          missing: s.missing,
          failed: s.failed,
          changes: s.changes,
        }
      : null;

  return {
    scanner,
    start() {
      // Files listed as unsupported before 4.4 that now play from a transcode: the scan below
      // reads them again.
      sqlite
        .prepare(
          `DELETE FROM scan_issues WHERE reason = 'unsupported' AND (${extLike('rel_path')})`,
        )
        .run();
      syncWatch();
      // Reconcile whatever changed while Nusic was closed (and after a database restore).
      for (const r of roots.active()) void scanner.enqueue(r.id);
      covers.kick(); // thumbnails left pending when Nusic last quit
    },
    stop() {
      watcher.close();
    },
    watchChanged() {
      // Re-watching drops a pending debounced rescan, and `watch` notices nothing from before it.
      const active = roots.active();
      void watcher.rewatch(active).then(() => {
        for (const r of active) void scanner.enqueue(r.id);
      });
    },
    resolveTrack: (id) => roots.resolveTrack(id),
    addFolder: (path) => addRoot(path, 'watched'),
    managedRoot(id) {
      // A portable library's folder takes downloads like a managed one (ADR-342).
      const managed = roots.active().filter((r) => r.mode !== 'watched');
      return managed.find((r) => r.id === id) ?? managed[0];
    },
    async index(rootId, rel) {
      // Filed on purpose (a download, a watch-folder import): a song removed from this path
      // before no longer keeps it out (ADR-200).
      sqlite
        .prepare('DELETE FROM removed_files WHERE root_id = ? AND rel_path = ?')
        .run(rootId, rel);
      await scanner.enqueue(rootId); // incremental: only the new file is parsed
      const row = sqlite
        .prepare(
          `SELECT id FROM tracks WHERE root_id = ? AND rel_path = ?
           AND scan_error IS NULL AND missing_since IS NULL`,
        )
        .get(rootId, rel) as { id: number } | undefined;
      return row?.id ?? null;
    },
    resolveArt: (id) => covers.resolve(id),
    roots() {
      const counts = new Map(
        (
          sqlite
            .prepare(
              `SELECT root_id AS id, count(*) AS tracks, count(missing_since) AS missing,
               count(scan_error) AS errors FROM tracks GROUP BY root_id`,
            )
            .all() as { id: number; tracks: number; missing: number; errors: number }[]
        ).map((c) => [c.id, c]),
      );
      const removed = new Map(
        (
          sqlite
            .prepare('SELECT root_id AS id, count(*) AS n FROM removed_files GROUP BY root_id')
            .all() as { id: number; n: number }[]
        ).map((c) => [c.id, c.n]),
      );
      const blocked = deps.fallbackBlocked?.() ? ` UNION ALL SELECT root_id FROM (${BLOCKED})` : '';
      const issues = new Map(
        (
          sqlite
            .prepare(
              `SELECT root_id AS id, count(*) AS n FROM (SELECT root_id FROM scan_issues${blocked})
               GROUP BY root_id`,
            )
            .all() as { id: number; n: number }[]
        ).map((c) => [c.id, c.n]),
      );
      const list = roots.active().map((r) => {
        const c = counts.get(r.id);
        const w = watcher.status(r.id);
        const summary = scanner.summaries.get(r.id);
        return {
          id: r.id,
          name: basename(r.path) || r.path,
          path: displayPath(r.path),
          mode: r.mode,
          tracks: (c?.tracks ?? 0) - (c?.missing ?? 0),
          missing: c?.missing ?? 0,
          issues: (issues.get(r.id) ?? 0) + (c?.errors ?? 0),
          removed: removed.get(r.id) ?? 0,
          available: summary?.reachable ?? true,
          watch: w.mode,
          watchReason: w.mode === 'native' ? null : (w.reason ?? null),
          scan: scanner.status(r.id) ?? null,
          scanFailed: scanner.failed.has(r.id),
          lastScan: lastScan(summary),
        };
      });
      return {
        roots: list,
        tracks: list.reduce((n, r) => n + r.tracks, 0),
        hasManaged: list.some((r) => r.mode !== 'watched'),
      };
    },
    issues(offset, limit) {
      const from = `FROM (
        SELECT i.root_id, i.rel_path, i.reason FROM scan_issues i
          JOIN library_roots r ON r.id = i.root_id AND r.removed_at IS NULL
        UNION ALL
        SELECT t.root_id, t.rel_path, t.scan_error FROM tracks t
          JOIN library_roots r ON r.id = t.root_id AND r.removed_at IS NULL
          WHERE t.scan_error IS NOT NULL
        ${deps.fallbackBlocked?.() ? `UNION ALL ${BLOCKED}` : ''})`;
      const total = sqlite.prepare(`SELECT count(*) ${from}`).pluck().get() as number;
      const rows = sqlite
        .prepare(`SELECT root_id, rel_path, reason ${from} ORDER BY rel_path LIMIT ? OFFSET ?`)
        .all(limit, offset) as { root_id: number; rel_path: string; reason: IssueReason }[];
      return {
        total,
        rows: rows.map((r) => ({ rootId: r.root_id, path: r.rel_path, reason: r.reason })),
      };
    },
    diagnostics() {
      const active = roots.active();
      const periodic = active.flatMap((r) => {
        const w = watcher.status(r.id);
        return w.mode === 'periodic'
          ? [{ name: basename(r.path) || r.path, reason: w.reason }]
          : [];
      });
      return {
        roots: active.length,
        watched: active.filter((r) => watcher.status(r.id).mode === 'native').length,
        periodic,
        covers: covers.counts(),
      };
    },
  };
}
