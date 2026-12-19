// The analyzer utility as main sees it (architecture.md §1, ADR-535): loudness analysis and the
// seek bar's chapter reads run ffmpeg and ffprobe from that process, so main never forks for a
// track. Main resolves the tool (its integrity checks stay here), sends the job, and checks every
// answer with zod before the queue writes it; main stays the only database writer. The utility
// vets each file (security.md threat 5) before a tool sees it and runs the tool through the
// downloads runner: the protocol whitelist, the forced demuxer, `toolScratch`, lowest priority,
// its stall and total timeouts and the tree kill on cancel all hold as they did in main.
//
// The process starts on demand and closes after 60 s idle. It tells main each tool's process ID,
// so if it dies main kills what it left running before anything settles: an orphaned ffmpeg
// would hold the file (ADR-449). After a crash it starts again with backoff, what was in flight
// runs again, and jobs go one at a time until one is answered, so a file that crashes it ends up
// alone. A file is suspected only when alone in flight with its tool started, and failed on its
// second such crash (architecture.md §10). Five crashes in a row with no answer between: it is
// broken for the session, and analysis waits as it does for a missing tool. A job unanswered past
// its tool's own time limit, or any malformed message, ends the process the same way.
import { z } from 'zod';
import { ChapterSchema, CHAPTERS_MAX, type Chapter } from '../../shared/player';
import { err, ok, type Result } from '../../shared/result';
import { killPid } from '../tools/kill';
import { logger, relayLog } from '../util/logger';
import { analysisLimitMs, type Analysis } from './analyze';
import { CHAPTERS_LIMIT_MS } from './chapters';

const log = logger('analysis');

/** What every job carries: the tool main resolved, and the file with its library root. */
interface JobBase {
  exe: string;
  userData: string;
  path: string;
  root: string;
  durationMs: number | null;
}
export type AnalyzeJob = JobBase & { sampleRate: number | null };
export type AnalyzerMessage =
  | (AnalyzeJob & { id: number; kind: 'analyze' })
  | (JobBase & { id: number; kind: 'chapters' })
  | { id: number; kind: 'cancel' };
export type AnalyzerReply =
  { id: number; pid: number } | { id: number; result: Result<unknown> } | { log: string };

/**
 * 48 hours of 100 ms blocks: more than the runner's 64 MB output cap lets ffmpeg print, so no
 * real result is refused; only a bound on what a broken utility could send.
 */
const PEAKS_MAX = 1_728_000;
const AnalysisSchema = z.object({
  lufs: z.number().nullable(),
  truePeak: z.number().nullable(),
  silenceStartMs: z.number().int().min(0),
  silenceEndMs: z.number().int().min(0).nullable(),
  peaks: z.custom<Uint8Array>((b) => b instanceof Uint8Array && b.byteLength <= PEAKS_MAX),
  clipCount: z.number().int().min(0).nullable(),
  hfDb: z.number().nullable(),
}) satisfies z.ZodType<Analysis>;
const ChaptersSchema = z.array(ChapterSchema).max(CHAPTERS_MAX);
/** The utility's errors carry no detail: any it sent is dropped. */
const ErrorSchema = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  messageKey: z.string().max(200),
});
const ReplySchema = z.union([
  z.object({ id: z.number().int(), pid: z.number().int().positive() }),
  z.object({
    id: z.number().int(),
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), value: z.unknown() }),
      z.object({ ok: z.literal(false), error: ErrorSchema }),
    ]),
  }),
  z.object({ log: z.string().max(4000) }),
]);

/** The utility as main sees it (Electron's UtilityProcess, or the in-process one in tests). */
export interface AnalyzerChild {
  postMessage(message: AnalyzerMessage): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

export interface Analyzer {
  analyze(job: AnalyzeJob, signal: AbortSignal): Promise<Result<Analysis>>;
  chapters(job: JobBase): Promise<Result<Chapter[]>>;
  /** At quit: the utility and every tool it started are killed. */
  stop(): void;
}

const CANCELED = err('CANCELED', 'error.download.canceled');
const FAILED = err('ANALYSIS_FAILED', 'error.analysis.failed');
/** A `TOOL_` code: the queue waits as it does for a missing ffmpeg (service.ts). */
const BROKEN = err('TOOL_ANALYZER_CRASHED', 'error.analysis.failed');
/** Crashes in a row, with no answer between, before the utility counts as broken. */
const MAX_RESTARTS = 4;
/** What a job may take beyond its tool's own limit before main ends the utility. */
const GRACE_MS = 60_000;

export function createAnalyzer(deps: {
  spawn: () => AnalyzerChild;
  kill?: (pid: number) => Promise<void> | void;
  idleMs?: number;
  /** The first restart's wait; each crash in a row doubles it. */
  backoffMs?: number;
  /** How long a job may go unanswered (tests shorten it). */
  limitMs?: (m: AnalyzerMessage & { kind: 'analyze' | 'chapters' }) => number;
}): Analyzer {
  const kill = deps.kill ?? killPid;
  const limitMs =
    deps.limitMs ??
    ((m) => (m.kind === 'chapters' ? CHAPTERS_LIMIT_MS : analysisLimitMs(m.durationMs)) + GRACE_MS);
  interface Pending {
    path: string;
    pids: number[];
    watchdog: NodeJS.Timeout;
    done: (r: Result<unknown>) => void;
  }
  interface Utility {
    child: AnalyzerChild;
    pending: Map<number, Pending>;
  }
  let current: Utility | null = null;
  let nextId = 0;
  let idle: NodeJS.Timeout | undefined;
  let stopped = false;
  /** Crashes in a row with no answer between, and no start again before `restartAt`. */
  let crashes = 0;
  let restartAt = 0;
  let broken = false;
  /** Files that were alone in flight, their tool started, when the utility died once. */
  const suspects = new Set<string>();
  /** Jobs waiting for the one in flight, while crashes isolate the file. */
  let waiters: (() => void)[] = [];
  const wake = (): void => {
    const now = waiters;
    waiters = [];
    for (const w of now) w();
  };

  const retire = (u: Utility): void => {
    if (current === u) current = null;
    u.child.kill();
  };

  const crashed = async (u: Utility, code: number): Promise<void> => {
    if (current === u) current = null;
    const jobs = [...u.pending.values()];
    u.pending.clear();
    if (jobs.length === 0) return;
    if (!stopped) log.warn('the analyzer exited during a run', code);
    for (const p of jobs) clearTimeout(p.watchdog);
    // Its tools are gone before anything settles, so a hold (ADR-449) can write at once.
    await Promise.all(jobs.flatMap((p) => p.pids.map(async (pid) => kill(pid))));
    // A chapter read and the analysis of one song are one file in flight. A utility that dies
    // before its tool starts is broken, not the file.
    const paths = new Set(jobs.map((p) => p.path));
    const [alone] = paths;
    const suspect = paths.size === 1 && jobs.some((p) => p.pids.length > 0) ? alone : undefined;
    const blamed = suspect !== undefined && suspects.has(suspect);
    if (suspect !== undefined) {
      if (blamed) suspects.delete(suspect);
      else suspects.add(suspect);
    }
    if (blamed) log.warn('the analyzer crashed twice on one file; skipping it');
    crashes++;
    restartAt = performance.now() + (deps.backoffMs ?? 500) * 2 ** (crashes - 1);
    if (crashes > MAX_RESTARTS && !broken) {
      broken = true;
      log.error('the analyzer keeps crashing; analysis waits until Nusic restarts');
    }
    for (const p of jobs) p.done(stopped ? CANCELED : blamed ? FAILED : broken ? BROKEN : CANCELED);
    wake();
  };

  const utility = (): Utility => {
    if (current) return current;
    const u: Utility = { child: deps.spawn(), pending: new Map() };
    u.child.on('message', (raw) => {
      const m = ReplySchema.safeParse(raw);
      if (!m.success) {
        // Not something the utility says: end it, as if it had crashed.
        log.warn('a malformed analyzer message; restarting it');
        retire(u);
        return;
      }
      const r = m.data;
      if ('log' in r) {
        relayLog(r.log);
        return;
      }
      const p = u.pending.get(r.id);
      if (!p) return;
      if ('pid' in r) {
        p.pids.push(r.pid);
        return;
      }
      u.pending.delete(r.id);
      clearTimeout(p.watchdog);
      // It answered: it works, and this file did not crash it.
      crashes = 0;
      suspects.delete(p.path);
      p.done(r.result);
      wake();
      if (current === u && u.pending.size === 0) {
        clearTimeout(idle);
        idle = setTimeout(() => {
          if (u.pending.size === 0) retire(u);
        }, deps.idleMs ?? 60_000);
        idle.unref();
      }
    });
    u.child.on('exit', (code) => {
      void crashed(u, code);
    });
    current = u;
    return u;
  };

  async function send<T>(
    job: AnalyzerMessage & { kind: 'analyze' | 'chapters' },
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<Result<T>> {
    const wait = restartAt - performance.now();
    if (wait > 0 && !current) await new Promise((r) => setTimeout(r, wait));
    // Nothing awaits from here to the send, so one job at a time really is one.
    while (crashes > 0 && (current?.pending.size ?? 0) > 0)
      await new Promise<void>((r) => waiters.push(r));
    if (broken) return BROKEN;
    if (stopped || signal?.aborted) return CANCELED;
    clearTimeout(idle);
    const u = utility();
    return new Promise((resolve) => {
      // The answer comes once the tool has exited, so a hold (ADR-449) waits for it.
      const onAbort = (): void => {
        try {
          u.child.postMessage({ id: job.id, kind: 'cancel' });
        } catch {
          // it just died: its exit settles the job
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const watchdog = setTimeout(() => {
        log.warn('the analyzer did not answer in time; restarting it');
        retire(u);
      }, limitMs(job));
      watchdog.unref();
      u.pending.set(job.id, {
        path: job.path,
        pids: [],
        watchdog,
        done: (r) => {
          signal?.removeEventListener('abort', onAbort);
          if (!r.ok) {
            resolve(r);
            return;
          }
          const v = schema.safeParse(r.value);
          if (!v.success) log.warn('ignored a malformed analyzer result');
          resolve(v.success ? ok(v.data) : FAILED);
        },
      });
      u.child.postMessage(job);
    });
  }

  return {
    analyze: (job, signal) =>
      send({ ...job, id: nextId++, kind: 'analyze' }, AnalysisSchema, signal),
    chapters: (job) => send({ ...job, id: nextId++, kind: 'chapters' }, ChaptersSchema),
    stop() {
      stopped = true;
      clearTimeout(idle);
      const u = current;
      if (!u) return;
      for (const p of u.pending.values()) for (const pid of p.pids) void kill(pid);
      retire(u);
      wake();
    },
  };
}
