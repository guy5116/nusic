// Scan orchestration in main (phase-1 §1.1, architecture.md §10): one root at a time through
// the scanner utility process; batches are validated and written here, the only DB writer.
// A crashed or hung scanner restarts with backoff; the scan resumes because finished batches
// are already stored. Files in flight during a crash are retried alone; a file that crashes it
// twice is listed as "Couldn't import" (reason `crashed`) and skipped from then on.
import type Database from 'better-sqlite3';
import {
  CoverImageSchema,
  CoverRecordSchema,
  isTrackPath,
  ScannerMessageSchema,
  ScanRecordSchema,
  type CoverImage,
  type CoverRecord,
  type ScanJob,
  type ScanRecord,
} from '../../shared/scanner-protocol';
import { logger } from '../util/logger';
import type { LibraryRepo } from './repo';

const log = logger('scan');
const MAX_RESTARTS = 4;
const HANG_MS = 60_000;
const PROGRESS_EVERY_MS = 200;

/** The scanner process as main sees it (Electron's UtilityProcess, or a fake in tests). */
export interface ScannerChild {
  postMessage(message: ScanJob): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

export interface ScanSummary {
  rootId: number;
  reachable: boolean;
  total: number;
  added: number;
  updated: number;
  moved: number;
  missing: number;
  failed: number;
  /** Database rows written by this scan (0 for an unchanged library). */
  changes: number;
  ms: number;
  at: number;
}

export interface ScanProgress {
  rootId: number;
  phase: 'walking' | 'parsing' | 'done' | 'failed';
  done: number;
  total: number;
}

export interface ScannerDeps {
  sqlite: Database.Database;
  repo: LibraryRepo;
  spawn: () => ScannerChild;
  /** Absolute path of an active root, or null when it is gone. */
  rootPath: (rootId: number) => string | null;
  onProgress: (p: ScanProgress) => void;
  onChanged: () => void;
  /** The cover store (phase-1 §1.2). */
  covers: {
    hashes(): string[];
    store(images: readonly CoverImage[]): Promise<void>;
    prune(): Promise<void>;
  };
  now?: () => number;
  backoffMs?: number;
  hangMs?: number;
}

/** A file the scanner announced; `pass2` when it was reading the file's cover. */
type InFlight = ScanRecord & { pass2: boolean };
type Attempt = { done: true } | { done: false; inflight: Map<string, InFlight> };

export class Scanner {
  private readonly queue: number[] = [];
  private readonly waiters = new Map<number, ((s: ScanSummary | null) => void)[]>();
  private running: number | null = null;
  private readonly progress = new Map<number, ScanProgress>();
  readonly summaries = new Map<number, ScanSummary>();
  /** Roots whose last scan gave up after repeated crashes. */
  readonly failed = new Set<number>();
  private stopRunning: (() => void) | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: ScannerDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Queues an incremental scan of a root; resolves with its summary (null if it vanished). */
  enqueue(rootId: number): Promise<ScanSummary | null> {
    return new Promise((resolve) => {
      const list = this.waiters.get(rootId);
      if (list) list.push(resolve);
      else {
        this.waiters.set(rootId, [resolve]);
        this.queue.push(rootId);
      }
      void this.pump();
    });
  }

  /** Stops a running scan of a root at once: nothing more is written for it. */
  cancel(rootId: number): void {
    if (this.running === rootId) this.stopRunning?.();
  }

  /** Current progress of a root being scanned or queued. */
  status(rootId: number): ScanProgress | undefined {
    return this.progress.get(rootId);
  }

  private async pump(): Promise<void> {
    if (this.running !== null) return;
    for (let rootId = this.queue.shift(); rootId !== undefined; rootId = this.queue.shift()) {
      const waiters = this.waiters.get(rootId) ?? [];
      this.waiters.delete(rootId);
      this.running = rootId;
      let summary: ScanSummary | null = null;
      try {
        summary = await this.scan(rootId);
      } catch (e) {
        log.error('scan failed', e);
      }
      this.running = null;
      for (const w of waiters) w(summary);
    }
  }

  private emit(p: ScanProgress): void {
    if (p.phase === 'done' || p.phase === 'failed') this.progress.delete(p.rootId);
    else this.progress.set(p.rootId, p);
    this.deps.onProgress(p);
  }

  private async scan(rootId: number): Promise<ScanSummary | null> {
    const root = this.deps.rootPath(rootId);
    if (root === null) return null;
    const { repo } = this.deps;
    const start = this.now();
    const summary: ScanSummary = {
      rootId,
      reachable: true,
      total: 0,
      added: 0,
      updated: 0,
      moved: 0,
      missing: 0,
      failed: 0,
      changes: 0,
      ms: 0,
      at: start,
    };
    this.emit({ rootId, phase: 'walking', done: 0, total: 0 });

    const suspects = new Map<string, number>();
    let restarts = 0;
    const removed = (): boolean => {
      if (this.deps.rootPath(rootId) !== null) return false;
      this.progress.delete(rootId);
      return true;
    };
    for (;;) {
      if (removed()) return null; // during the backoff
      const outcome = await this.attempt(rootId, root, suspects, summary);
      if (removed()) return null; // cancelled: write nothing more
      if (outcome.done) break;
      for (const rel of outcome.inflight.keys()) suspects.set(rel, (suspects.get(rel) ?? 0) + 1);
      const [only] = outcome.inflight.values();
      if (outcome.inflight.size === 1 && only && (suspects.get(only.rel) ?? 0) >= 2) {
        const { pass2, ...record } = only;
        log.warn(
          `scanner crashed twice on one file${pass2 ? ' reading its cover' : ''}; skipping it`,
        );
        // A cover that crashes the scanner leaves the track without one; the track stays.
        if (pass2)
          this.writeCovers(rootId, [{ rel: record.rel, art: 'crashed', hash: null }], summary);
        else this.write(rootId, [{ ...record, tags: null, error: 'crashed' }], summary);
        suspects.delete(only.rel);
      }
      if (++restarts > MAX_RESTARTS) {
        log.error('scanner keeps crashing; giving up on this scan');
        this.failed.add(rootId);
        this.emit({ rootId, phase: 'failed', done: 0, total: 0 });
        return null;
      }
      const wait = (this.deps.backoffMs ?? 500) * 2 ** (restarts - 1);
      await new Promise((r) => setTimeout(r, wait));
    }

    if (summary.added + summary.updated + summary.moved + summary.failed + summary.missing > 0) {
      this.counted(summary, () => {
        repo.pruneOrphans();
      });
    }
    if (summary.changes > 0) await this.deps.covers.prune();
    summary.ms = this.now() - start;
    this.summaries.set(rootId, summary);
    this.failed.delete(rootId);
    this.emit({ rootId, phase: 'done', done: summary.total, total: summary.total });
    log.info(
      `scan of root ${String(rootId)}: ${String(summary.total)} files, +${String(summary.added)}`,
      `~${String(summary.updated)} >${String(summary.moved)} -${String(summary.missing)}`,
      `!${String(summary.failed)}, ${String(summary.changes)} rows, ${String(summary.ms)} ms`,
    );
    return summary;
  }

  /**
   * Runs one of the scan's writes and counts its rows. Not total_changes() over the whole scan:
   * loudness analysis and thumbnails write on the same connection meanwhile.
   */
  private counted<T>(summary: ScanSummary, write: () => T): T {
    const total = (): number =>
      this.deps.sqlite.prepare('SELECT total_changes()').pluck().get() as number;
    const before = total();
    const r = write();
    summary.changes += total() - before;
    return r;
  }

  private write(rootId: number, records: ScanRecord[], summary: ScanSummary): void {
    const c = this.counted(summary, () => this.deps.repo.applyBatch(rootId, records, this.now()));
    summary.added += c.added;
    summary.updated += c.updated;
    summary.moved += c.moved;
    summary.failed += c.failed;
    if (c.added + c.updated + c.moved > 0) this.deps.onChanged();
  }

  private writeCovers(rootId: number, records: readonly CoverRecord[], summary: ScanSummary): void {
    if (this.counted(summary, () => this.deps.repo.applyCovers(rootId, records)) > 0)
      this.deps.onChanged();
  }

  private attempt(
    rootId: number,
    root: string,
    suspects: Map<string, number>,
    summary: ScanSummary,
  ): Promise<Attempt> {
    return new Promise((resolve) => {
      const child = this.deps.spawn();
      const inflight = new Map<string, InFlight>();
      // Covers are stored (async file writes) in arrival order; the attempt ends after them.
      let covers: Promise<void> = Promise.resolve();
      let finished = false;
      let stopped = false;
      let walkedDirs = 0;
      let parsed = 0;
      let toParse = 0;
      let lastProgress = 0;
      let hang: NodeJS.Timeout | undefined;
      const alive = (): void => {
        clearTimeout(hang);
        hang = setTimeout(() => {
          log.warn('scanner stopped responding; restarting it');
          child.kill();
        }, this.deps.hangMs ?? HANG_MS);
      };
      alive();
      const stop = (): void => {
        stopped = true;
        child.kill();
      };
      this.stopRunning = stop;

      child.on('message', (raw) => {
        if (stopped) return;
        const msg = ScannerMessageSchema.safeParse(raw);
        if (!msg.success) {
          log.warn('ignored a malformed scanner message');
          return;
        }
        const m = msg.data;
        // A walk is alive while it keeps reading folders; a stuck one (dead mount) is restarted.
        if (m.t !== 'walking' || m.dirs > walkedDirs) alive();
        switch (m.t) {
          case 'walking':
            walkedDirs = m.dirs;
            break;
          case 'walked': {
            summary.reachable = m.reachable;
            summary.total = m.total;
            toParse = m.toParse;
            const missing = this.counted(summary, () =>
              this.deps.repo.applyWalk(rootId, m.vanished, this.now()),
            );
            summary.missing += missing;
            if (missing > 0) this.deps.onChanged();
            this.emit({ rootId, phase: 'parsing', done: 0, total: toParse });
            break;
          }
          case 'file':
            inflight.set(m.rel, {
              rel: m.rel,
              size: m.size,
              mtimeMs: m.mtimeMs,
              tags: null,
              error: null,
              pass2: m.pass === 2,
            });
            break;
          case 'covers': {
            const records = m.records.flatMap((r) => {
              const ok = CoverRecordSchema.safeParse(r);
              if (!ok.success) log.warn('ignored a malformed cover record');
              return ok.success ? [ok.data] : [];
            });
            const images = m.images.flatMap((r) => {
              const ok = CoverImageSchema.safeParse(r);
              if (!ok.success) log.warn('ignored a malformed cover image');
              return ok.success ? [ok.data] : [];
            });
            for (const r of records) {
              inflight.delete(r.rel);
              suspects.delete(r.rel);
            }
            covers = covers
              .then(async () => {
                await this.deps.covers.store(images);
                if (!stopped) this.writeCovers(rootId, records, summary);
              })
              .catch((e: unknown) => {
                log.error('storing covers failed', e);
              });
            break;
          }
          case 'batch': {
            const records: ScanRecord[] = [];
            for (const r of m.records) {
              const ok = ScanRecordSchema.safeParse(r);
              // Only what the walk may return becomes a track that nusic-media will serve.
              if (ok.success && ok.data.tags !== null && !isTrackPath(ok.data.rel))
                log.warn('ignored a scan record outside the library rules');
              else if (ok.success) records.push(ok.data);
              else {
                // Never drop a file silently: a record main cannot trust is listed as corrupt.
                const base = ScanRecordSchema.pick({
                  rel: true,
                  size: true,
                  mtimeMs: true,
                }).safeParse(r);
                if (base.success) records.push({ ...base.data, tags: null, error: 'corrupt' });
                else log.warn('ignored an unidentifiable scan record');
              }
            }
            for (const r of records) {
              inflight.delete(r.rel);
              suspects.delete(r.rel);
            }
            this.write(rootId, records, summary);
            parsed += records.length;
            const t = this.now();
            if (t - lastProgress >= PROGRESS_EVERY_MS) {
              lastProgress = t;
              this.emit({ rootId, phase: 'parsing', done: parsed, total: toParse });
            }
            break;
          }
          case 'done':
            finished = true;
            clearTimeout(hang);
            child.kill();
            void covers.then(() => {
              resolve({ done: true });
            });
            break;
        }
      });
      child.on('exit', (code) => {
        clearTimeout(hang);
        if (this.stopRunning === stop) this.stopRunning = undefined; // a later attempt may own it
        if (finished) return;
        log.warn('scanner exited early', code);
        void covers.then(() => {
          resolve({ done: false, inflight });
        });
      });
      const isolate = [...suspects.keys()];
      const { repo } = this.deps;
      child.postMessage({
        t: 'scan',
        root,
        known: repo.known(rootId),
        isolate,
        art: repo.art(rootId),
        covers: this.deps.covers.hashes(),
      });
    });
  }
}
