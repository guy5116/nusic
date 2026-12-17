// The Library Doctor (phase-4 §4.8): its checks, the prober pass that feeds two of them, and the
// fixes. Every fix is a user's command after a preview, and goes in the undo log. Files change
// only through the tag editor (art, album artists, names), the prober's seek-header splice, and
// the OS trash, which asks first in a native dialog (security.md §7). Nothing goes online.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { CheckId, DoctorSummary, Finding, TrashItem } from '../../shared/doctor';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import type { AnalyzeDeps } from '../analysis/analyze';
import type { LibraryRepo } from '../library/repo';
import type { Removed, RemuxUndo, Row, UndoEntry, UndoLog } from '../library/undo';
import type { MediaTarget } from '../security/media-protocol';
import { logger } from '../util/logger';
import { remux, spectrogram } from './ffmpeg';
import type { Prober } from './prober';
import type { ChecksApi } from './worker';

const log = logger('doctor');

/** Files the prober reads per process. */
const BATCH = 100;
/** While the prober runs, the view hears of its progress at most this often. */
const PROGRESS_MS = 1000;
/** Files a confirmation names before "and N more". */
const LISTED = 12;

export interface DoctorDeps {
  sqlite: Database.Database;
  /** The checks, off main's thread (worker.ts). */
  checks: ChecksApi;
  repo: Pick<LibraryRepo, 'removeTracks' | 'restoreTracks'>;
  prober: Prober;
  undoLog: UndoLog;
  /** ffmpeg, for the remux and the spectrogram. */
  tools: AnalyzeDeps['tools'];
  userData: string;
  /** A native yes/no dialog. */
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>;
  /** Moves a file to the OS trash. */
  trash: (path: string) => Promise<void>;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Rescans a root and resolves when done. */
  rescan: (rootId: number) => Promise<unknown>;
  /** Puts songs back in the analyzer's queue. */
  analyze: () => void;
  /** The Doctor's lists changed. */
  changed: () => void;
  /** Songs came or went. */
  libraryChanged: () => void;
  now?: () => number;
}

interface FileRow {
  id: number;
  rootId: number;
  root: string;
  rel: string;
  mtime: number;
  mode: string;
  ms: number | null;
}

export function createDoctor(deps: DoctorDeps) {
  const db = deps.sqlite;
  const now = deps.now ?? Date.now;
  const work = join(deps.userData, 'doctor');
  const spectra = join(work, 'spectrum');
  let probing: Promise<void> | null = null;
  const progress = { done: 0, total: 0 };
  let stopped = false;

  const files = (ids: readonly number[], where = 'TRUE'): FileRow[] =>
    db
      .prepare(
        `SELECT t.id, t.root_id AS rootId, r.path AS root, t.rel_path AS rel,
          t.mtime_ms AS mtime, r.mode, t.duration_ms AS ms
        FROM tracks t JOIN library_roots r ON r.id = t.root_id
        WHERE t.id IN (SELECT value FROM json_each(?)) AND r.removed_at IS NULL AND ${where}`,
      )
      .all(JSON.stringify(ids)) as FileRow[];
  const pathOf = (f: { root: string; rel: string }): string => join(f.root, f.rel);
  const listed = (fs: readonly FileRow[]): string => {
    const names = fs.slice(0, LISTED).map((f) => f.rel);
    if (fs.length > LISTED) names.push(t('doctor.confirm.more', { count: fs.length - LISTED }));
    return names.join('\n');
  };
  const pushUndo = (e: UndoEntry): number | null => {
    deps.undoLog.push(e);
    return deps.undoLog.newest();
  };

  // -- The prober pass: audio hashes and seek headers, for files new or changed since (ADR-291).
  const save = db.prepare(`UPDATE tracks SET audio_hash = @hash, mp3_header = @header,
    probed_mtime = @mtime WHERE id = @id AND mtime_ms = @mtime`);
  async function probe(only: readonly number[] | null): Promise<void> {
    const todo = db
      .prepare(
        `SELECT t.id, r.path AS root, t.rel_path AS rel, t.mtime_ms AS mtime FROM tracks t
        JOIN library_roots r ON r.id = t.root_id
        WHERE t.missing_since IS NULL AND r.removed_at IS NULL AND t.probed_mtime IS NOT t.mtime_ms
          AND (@only IS NULL OR t.id IN (SELECT value FROM json_each(@only))) ORDER BY t.id`,
      )
      .all({ only: only && JSON.stringify(only) }) as Pick<
      FileRow,
      'id' | 'root' | 'rel' | 'mtime'
    >[];
    if (!only) Object.assign(progress, { done: 0, total: todo.length });
    let told = Date.now();
    for (let i = 0; i < todo.length && !stopped; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      const replies = await deps.prober.probe(
        batch.map((f) => ({ id: f.id, path: pathOf(f), within: f.root })),
        true,
      );
      db.transaction(() => {
        for (const f of batch) {
          const r = replies.get(f.id);
          const good = r?.ok ? r : null;
          save.run({
            id: f.id,
            mtime: f.mtime,
            hash: good?.hash ?? null,
            header: good?.mp3?.header ?? null,
          });
        }
      })();
      if (!only) progress.done += batch.length;
      if (Date.now() - told >= PROGRESS_MS) {
        told = Date.now();
        deps.changed();
      }
    }
  }

  function check(): void {
    probing ??= probe(null)
      .catch((e: unknown) => {
        log.error('the prober pass failed', e);
      })
      .finally(() => {
        probing = null;
        deps.changed();
      });
  }

  // -- Removal and the trash (data-model.md §Undo `library_remove`, `trash`).
  function remove(trackIds: readonly number[]): Result<object> {
    const gone = files(trackIds, 't.missing_since IS NOT NULL').map((f) => f.id);
    if (gone.length === 0) return err('DOCTOR_NOTHING', 'error.doctor.nothing');
    const removed = db.transaction(() => {
      const r = deps.repo.removeTracks(gone);
      return { r, entry: pushUndo({ kind: 'library_remove', payload: r }) };
    })();
    deps.notify({
      level: 'info',
      messageKey: 'notice.doctor.removed',
      params: { count: removed.r.tracks.length },
      ...(removed.entry === null ? {} : { undo: removed.entry }),
    });
    deps.libraryChanged();
    deps.changed();
    return ok({});
  }

  async function trash(items: readonly TrashItem[]): Promise<Result<object>> {
    const doomed = new Set(items.map((i) => i.trackId));
    const targets = files([...doomed], 't.missing_since IS NULL');
    if (targets.length === 0) return err('DOCTOR_NOTHING', 'error.doctor.nothing');
    // A copy to keep must stay: never one that is going too.
    const keepIds = items.flatMap((i) => (i.keep !== null && !doomed.has(i.keep) ? [i.keep] : []));
    const kept = new Set(files(keepIds, 't.missing_since IS NULL').map((f) => f.id));
    const yes = await deps.confirm({
      message: t('doctor.confirm.trash', { count: targets.length }),
      detail: `${t('doctor.confirm.trashDetail')}\n\n${listed(targets)}`,
      yes: t('doctor.confirm.trashYes'),
    });
    if (!yes) return ok({});
    const moved: FileRow[] = [];
    for (const f of targets) {
      try {
        await deps.trash(pathOf(f));
        moved.push(f);
      } catch (e) {
        log.warn('a file could not go to the trash', e instanceof Error ? e.name : e);
      }
    }
    if (moved.length > 0) {
      const keep = new Map<number, number>();
      for (const i of items) if (i.keep !== null && kept.has(i.keep)) keep.set(i.trackId, i.keep);
      const entry = db.transaction(() => {
        const r = deps.repo.removeTracks(
          moved.map((f) => f.id),
          keep,
        );
        return pushUndo({ kind: 'trash', payload: r });
      })();
      deps.notify({
        level: 'info',
        messageKey: 'notice.doctor.trashed',
        params: { count: moved.length },
        ...(entry === null ? {} : { undo: entry }),
      });
    }
    if (moved.length < targets.length)
      deps.notify({
        level: 'warning',
        messageKey: 'notice.doctor.trashFailed',
        params: { count: targets.length - moved.length },
      });
    deps.libraryChanged();
    deps.changed();
    return ok({});
  }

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
    deps.libraryChanged();
    deps.changed();
    return back.length;
  }

  // -- Ignore (ADR-296).
  function ignore(check: CheckId, keys: readonly string[]): void {
    const at = now();
    const put = db.prepare(
      'INSERT OR IGNORE INTO doctor_ignored ("check", key, at) VALUES (?, ?, ?)',
    );
    const { added, entry } = db.transaction(() => {
      const added = keys.filter((k) => put.run(check, k, at).changes > 0);
      const entry =
        added.length > 0
          ? pushUndo({ kind: 'doctor_ignore', payload: { keys: added.map((k) => [check, k]) } })
          : null;
      return { added, entry };
    })();
    deps.notify({
      level: 'info',
      messageKey: 'notice.doctor.ignored',
      params: { count: added.length },
      ...(entry === null ? {} : { undo: entry }),
    });
    deps.changed();
  }
  function unignore(keys: readonly (readonly [string, string])[] | null): void {
    if (keys === null) db.prepare('DELETE FROM doctor_ignored').run();
    else {
      const drop = db.prepare('DELETE FROM doctor_ignored WHERE "check" = ? AND key = ?');
      db.transaction(() => {
        for (const [c, k] of keys) drop.run(c, k);
      })();
    }
    deps.changed();
  }

  // -- The seek-header fix (ADR-293).
  async function rescanAndProbe(fs: readonly FileRow[]): Promise<void> {
    for (const root of new Set(fs.map((f) => f.rootId))) await deps.rescan(root);
    await probe(fs.map((f) => f.id));
    deps.changed();
  }

  async function remuxAll(trackIds: readonly number[]): Promise<Result<object>> {
    const targets = files(trackIds, "t.missing_since IS NULL AND t.mp3_header = 'none'");
    if (targets.length === 0) return err('DOCTOR_NOTHING', 'error.doctor.nothing');
    const own = targets.filter((f) => f.mode !== 'managed');
    if (own.length > 0) {
      const yes = await deps.confirm({
        message: t('doctor.confirm.remux', { count: own.length }),
        detail: `${t('doctor.confirm.remuxDetail')}\n\n${listed(own)}`,
        yes: t('doctor.confirm.remuxYes'),
      });
      if (!yes) return ok({});
    }
    await mkdir(work, { recursive: true });
    const done: RemuxUndo['files'] = [];
    let entry: number | null = null;
    let failed = 0;
    for (const f of targets) {
      const out = join(work, `${randomUUID()}.mp3`);
      try {
        const r = await remux(
          { tools: deps.tools, userData: deps.userData },
          { path: pathOf(f), root: f.root },
          out,
          new AbortController().signal,
        );
        const spliced = r.ok
          ? (
              await deps.prober.splice([
                {
                  id: f.id,
                  path: pathOf(f),
                  within: f.root,
                  from: { path: out, within: work },
                  cut: null,
                },
              ])
            ).get(f.id)
          : undefined;
        if (spliced?.ok) {
          // The entry goes in with the first file and grows with each, so a quit mid-batch
          // keeps the undo of every file changed before it (ADR-293, as ADR-270).
          done.push({ trackId: f.id, sha: spliced.sha });
          const e: UndoEntry = { kind: 'remux', payload: { files: done } };
          if (entry === null) entry = pushUndo(e);
          else deps.undoLog.amend(entry, e);
        } else failed++;
      } finally {
        await rm(out, { force: true });
      }
    }
    if (done.length > 0)
      deps.notify({
        level: 'info',
        messageKey: 'notice.doctor.remuxed',
        params: { count: done.length },
        ...(entry === null ? {} : { undo: entry }),
      });
    if (failed > 0)
      deps.notify({
        level: 'warning',
        messageKey: 'notice.doctor.remuxFailed',
        params: { count: failed },
      });
    await rescanAndProbe(targets);
    return ok({});
  }

  async function unremux(u: RemuxUndo): Promise<void> {
    const sha = new Map(u.files.map((f) => [f.trackId, f.sha]));
    const targets = files([...sha.keys()], 't.missing_since IS NULL');
    const replies = await deps.prober.splice(
      targets.map((f) => ({
        id: f.id,
        path: pathOf(f),
        within: f.root,
        from: null,
        cut: sha.get(f.id) ?? null,
      })),
    );
    const back = [...replies.values()].filter((r) => r.ok).length;
    deps.notify(
      back === u.files.length
        ? { level: 'info', messageKey: 'notice.undo.remux', params: { count: back } }
        : {
            level: 'warning',
            messageKey: 'notice.undo.remuxPartly',
            params: { count: u.files.length - back },
          },
    );
    await rescanAndProbe(targets);
  }

  // -- The spectrogram of a suspected transcode (ADR-292).
  async function spectrum(trackId: number): Promise<{ id: string; sampleRate: number } | null> {
    const [f] = files([trackId], 't.missing_since IS NULL');
    const rate = db.prepare('SELECT sample_rate FROM tracks WHERE id = ?').pluck().get(trackId);
    if (!f || typeof rate !== 'number') return null;
    const id = `${String(f.id)}-${String(f.mtime)}`;
    const out = join(spectra, `${id}.png`);
    if (!existsSync(out)) {
      await mkdir(spectra, { recursive: true });
      // Older pictures of this song go: its file changed since.
      for (const n of await readdir(spectra))
        if (n.startsWith(`${String(f.id)}-`)) await rm(join(spectra, n), { force: true });
      const tmp = join(spectra, `${randomUUID()}.png`);
      const r = await spectrogram(
        { tools: deps.tools, userData: deps.userData },
        { path: pathOf(f), root: f.root },
        tmp,
        f.ms,
        new AbortController().signal,
      );
      if (!r.ok) {
        await rm(tmp, { force: true });
        return null;
      }
      await rm(out, { force: true });
      await rename(tmp, out);
    }
    return { id, sampleRate: rate };
  }

  return {
    async summary(): Promise<Result<DoctorSummary>> {
      try {
        const s = await deps.checks.summary();
        return ok({ ...s, probe: { running: probing !== null, ...progress } });
      } catch {
        return err('DOCTOR_CHECKS', 'error.doctor.checks');
      }
    },
    async findings(check: CheckId): Promise<Result<{ findings: Finding[]; total: number }>> {
      try {
        return ok(await deps.checks.findings(check));
      } catch {
        return err('DOCTOR_CHECKS', 'error.doctor.checks');
      }
    },
    probing: (): boolean => probing !== null,
    check,
    /** Analyzes again the songs measured before clipping and the high band were (ADR-292). */
    measure(): void {
      db.prepare(
        `UPDATE tracks SET analyzed_mtime = NULL WHERE missing_since IS NULL
        AND analyzed_mtime = mtime_ms AND analysis_error IS NULL AND clip_count IS NULL`,
      ).run();
      deps.analyze();
      deps.changed();
    },
    remove,
    trash,
    ignore,
    unignore: () => {
      unignore(null);
    },
    remux: remuxAll,
    spectrum,
    /** nusic-media://spectrum/<id>: a picture `spectrum` made. */
    resolveSpectrum(id: string): MediaTarget | null {
      return /^\d+-\d+$/.test(id) ? { path: join(spectra, `${id}.png`), root: spectra } : null;
    },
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
      doctor_ignore: (e: Extract<UndoEntry, { kind: 'doctor_ignore' }>): void => {
        unignore(e.payload.keys);
        deps.notify({ level: 'info', messageKey: 'notice.undo.ignored' });
      },
      remux: (e: Extract<UndoEntry, { kind: 'remux' }>): Promise<void> => unremux(e.payload),
    },
    stop(): void {
      stopped = true;
    },
  };
}
export type Doctor = ReturnType<typeof createDoctor>;
