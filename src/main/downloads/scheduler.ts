// The download scheduler (architecture.md §9, phase-2 §2.3): when a queued job starts. Each site
// takes its jobs in queue order, starts them 5–10 s apart and only with a token in its budget,
// and runs at most `concurrency` at once (after the spacing, as the spec orders them). All
// sites together run at most MAX_CONCURRENCY. A job waiting out a retry delay does not hold up
// the jobs behind it. Nothing starts while the queue is paused or offline mode is on. The job
// itself (service.ts) takes a token before each yt-dlp run through `acquire`.
import { MAX_CONCURRENCY } from '../../shared/downloads';
import { logger } from '../util/logger';
import { bucketOf, type RateBudget } from './budget';
import type { Queued } from './jobs';

const log = logger('downloads');

export { MAX_CONCURRENCY };

export interface JobContext {
  signal: AbortSignal;
  /** Waits for a token in the job's site budget and takes it; rejects when the job is aborted. */
  acquire: () => Promise<void>;
}

export interface SchedulerDeps {
  budget: RateBudget;
  queued: () => Queued[];
  run: (id: string, ctx: JobContext) => Promise<void>;
  /** Jobs per site at once (the `downloads.concurrency` setting). */
  concurrency: () => number;
  /** Paused or offline: nothing starts. */
  blocked: () => boolean;
  /** A job ended and is no longer counted as running. */
  settled?: () => void;
  now?: () => number;
}

/** Resolves after `ms`, or rejects with the signal's reason once it aborts. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason as Error);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export class Scheduler {
  private readonly running = new Map<string, { bucket: string; abort: AbortController }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private readonly now: () => number;

  constructor(private readonly deps: SchedulerDeps) {
    this.now = deps.now ?? Date.now;
  }

  runningIn(bucket: string): number {
    let n = 0;
    for (const r of this.running.values()) if (r.bucket === bucket) n++;
    return n;
  }

  get size(): number {
    return this.running.size;
  }

  has(id: string): boolean {
    return this.running.has(id);
  }

  /** Stops a running job; its pipeline reads the reason to tell a cancel from an interruption. */
  abort(id: string, reason: string): boolean {
    const r = this.running.get(id);
    r?.abort.abort(reason);
    return r !== undefined;
  }

  abortAll(reason: string): void {
    for (const r of this.running.values()) r.abort.abort(reason);
  }

  /** Starts what may start now, and sets a timer for when the next one may. */
  pump(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || this.deps.blocked()) return;
    const now = this.now();
    const cap = this.deps.concurrency();
    let wake = Infinity;
    const considered = new Set<string>();
    for (const job of this.deps.queued()) {
      if (this.running.size >= MAX_CONCURRENCY) break;
      if (this.running.has(job.id)) continue;
      if (job.nextAttemptAt > now) {
        wake = Math.min(wake, job.nextAttemptAt - now);
        continue;
      }
      const bucket = bucketOf(job.source);
      // Queue order per site: only its first ready job is a candidate.
      if (considered.has(bucket)) continue;
      considered.add(bucket);
      if (this.runningIn(bucket) >= cap) continue;
      if (this.deps.budget.startWait(bucket) === 0) {
        this.deps.budget.started(bucket);
        this.start(job.id, bucket);
        if (this.runningIn(bucket) >= cap) continue;
      }
      // When this site's next job may go (it may have none; then the wake finds nothing).
      wake = Math.min(wake, this.deps.budget.startWait(bucket));
    }
    if (wake < Infinity)
      this.timer = setTimeout(() => {
        this.pump();
      }, Math.ceil(wake));
  }

  private start(id: string, bucket: string): void {
    const abort = new AbortController();
    this.running.set(id, { bucket, abort });
    const acquire = async (): Promise<void> => {
      const { budget } = this.deps;
      while (!budget.take(bucket)) await sleep(budget.tokenWait(bucket), abort.signal);
    };
    void this.deps
      .run(id, { signal: abort.signal, acquire })
      .catch((e: unknown) => {
        log.error('a download job failed unexpectedly', e);
      })
      .finally(() => {
        this.running.delete(id);
        this.pump();
        this.deps.settled?.();
      });
  }

  /** At quit: nothing starts again, and running jobs are stopped with `reason`. */
  stop(reason: string): void {
    this.stopped = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.abortAll(reason);
  }
}
