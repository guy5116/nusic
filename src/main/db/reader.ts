// Reads that can't stay within testing.md §8's 16 ms on main run on a worker thread over a
// read-only connection (architecture.md §3): the Doctor's checks, the Stats page, Rewind and smart
// playlists, whose rules run on every read (ADR-465). WAL lets it read beside main's writes; main
// stays the only writer. Bundled as `db-reader.js`; main talks to it through `readsOffThread`.
import Database from 'better-sqlite3';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { CheckId } from '../../shared/doctor';
import type { SmartRules } from '../../shared/smart';
import type { StatsPeriod } from '../../shared/stats';
import { createChecks } from '../doctor/checks';
import { PlaylistRepo } from '../library/playlists';
import { smartQuery, smartTracks } from '../library/smart';
import { createRewind } from '../library/rewind';
import { createStats } from '../library/stats';
import { logger } from '../util/logger';

/** Every read the worker answers, on any connection: the worker's, or a test's own. */
export function createReads(db: Database.Database) {
  const checks = createChecks(db);
  const stats = createStats(db);
  const rewind = createRewind(db);
  // The repo's clock is the asker's: each read says when "now" is.
  let at = 0;
  const playlists = new PlaylistRepo(db, () => at);
  const when = <T>(now: number, read: () => T): T => {
    at = now;
    return read();
  };
  return {
    summary: () => checks.summary(),
    findings: (check: CheckId) => checks.findings(check),
    stats: (period: StatsPeriod, now: number) => stats.get(period, now),
    /** A year in review (ADR-514): `year`, or the newest with plays. */
    rewind: (year: number | undefined, now: number) => rewind.get(year, now),
    playlists: (now: number) => when(now, () => playlists.list()),
    playlist: (id: number, now: number) => when(now, () => playlists.get(id)),
    exportRows: (id: number, now: number) => when(now, () => playlists.exportRows(id)),
    /** The tracks `rules` match now, in order. */
    smart: (rules: SmartRules, now: number) => smartQuery(db, rules, now),
    /** A smart playlist's tracks now; null when it isn't one. */
    smartTracks: (id: number, now: number) => smartTracks(db, id, now),
  };
}
export type Reads = ReturnType<typeof createReads>;
type Method = keyof Reads;
/** The reads, answered later: by the worker, or (in tests) on this thread. */
export type AsyncReads = {
  [K in Method]: (...args: Parameters<Reads[K]>) => Promise<ReturnType<Reads[K]>>;
};

/**
 * The reads on this thread, as the worker would answer them: for tests, and for a library opened
 * with exclusive locking (`readsFor`).
 */
export function readsHere(db: Database.Database): AsyncReads {
  const reads = createReads(db);
  const out: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const [k, read] of Object.entries(reads) as [string, (...args: unknown[]) => unknown][])
    out[k] = (...args) => Promise.resolve().then(() => read(...args));
  return out as AsyncReads;
}

interface Job {
  nusicReads: string;
}
interface Ask {
  id: number;
  method: Method;
  args: unknown[];
}
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false };

/**
 * One long-lived worker, started on the first read and again after it dies. Reads queue behind
 * each other: a long one (all-time stats) delays the next, never main.
 * ponytail: one worker; a small pool if reads wait on each other noticeably.
 */
export function readsOffThread(dbFile: string, workerFile: string): AsyncReads & { stop(): void } {
  const log = logger('reader');
  let worker: Worker | null = null;
  let next = 0;
  const waiting = new Map<number, (r: Reply) => void>();
  const start = (): Worker => {
    if (worker) return worker;
    const job: Job = { nusicReads: dbFile };
    const w = new Worker(workerFile, { workerData: job });
    w.on('message', (m: Reply) => {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    });
    const fail = (e?: unknown): void => {
      if (e) log.error('the database reader failed', e);
      if (worker === w) worker = null;
      for (const [id, settle] of waiting) settle({ id, ok: false });
      waiting.clear();
    };
    w.on('error', fail);
    w.on('exit', () => {
      fail();
    });
    w.unref();
    return (worker = w);
  };
  const call =
    <K extends Method>(method: K) =>
    (...args: Parameters<Reads[K]>): Promise<ReturnType<Reads[K]>> =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, (r) => {
          if (r.ok) resolve(r.value as ReturnType<Reads[K]>);
          else reject(new Error('the library could not be read'));
        });
        const a: Ask = { id, method, args };
        start().postMessage(a);
      });
  return {
    summary: call('summary'),
    findings: call('findings'),
    stats: call('stats'),
    rewind: call('rewind'),
    playlists: call('playlists'),
    playlist: call('playlist'),
    exportRows: call('exportRows'),
    smart: call('smart'),
    smartTracks: call('smartTracks'),
    stop: () => {
      void worker?.terminate();
      worker = null;
    },
  };
}

function isJob(data: unknown): data is Job {
  return typeof data === 'object' && data !== null && 'nusicReads' in data;
}

if (!isMainThread && parentPort && isJob(workerData)) {
  const port = parentPort;
  const db = new Database(workerData.nusicReads, { readonly: true, fileMustExist: true });
  db.pragma('trusted_schema = OFF'); // as every open of the library (ADR-460)
  const reads = createReads(db) as unknown as Record<Method, (...args: unknown[]) => unknown>;
  port.on('message', (a: Ask) => {
    try {
      const value = reads[a.method](...a.args);
      port.postMessage({ id: a.id, ok: true, value } satisfies Reply);
    } catch {
      port.postMessage({ id: a.id, ok: false } satisfies Reply);
    }
  });
}

/**
 * The reads main uses. A library on a network share is opened with exclusive locking (ADR-343):
 * main's connection holds the file for the session, so the worker's connection could never read.
 * There they run on main's connection instead, slower for main but answered (ADR-574).
 */
export function readsFor(
  sqlite: Database.Database,
  o: { dbFile: string; workerFile: string; exclusive: boolean },
): AsyncReads & { stop(): void } {
  if (o.exclusive)
    return {
      ...readsHere(sqlite),
      stop: () => undefined,
    };
  return readsOffThread(o.dbFile, o.workerFile);
}
