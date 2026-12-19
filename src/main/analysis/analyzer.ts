// The analyzer utility as main sees it (architecture.md §1, ADR-535): loudness analysis and the
// seek bar's chapter reads run ffmpeg and ffprobe from that process, so main never forks for a
// track. Main resolves the tool (its integrity checks stay here), sends the job, and checks every
// answer with zod before the queue writes it; main stays the only database writer. The utility
// vets each file (security.md threat 5) before a tool sees it and runs the tool through the
// downloads runner: the protocol whitelist, the forced demuxer, `toolScratch`, lowest priority,
// its stall and total timeouts and the tree kill on cancel all hold as they did in main.
//
// The process starts on demand and closes after 60 s idle. It tells main each tool's process ID,
// so if it dies main kills what it left running: an orphaned ffmpeg would hold the file
// (ADR-449). A file in flight during two of its crashes is failed; once, it runs again
// (architecture.md §10).
import { z } from 'zod';
import { ChapterSchema, CHAPTERS_MAX, type Chapter } from '../../shared/player';
import { err, ok, type Result } from '../../shared/result';
import { killPid } from '../tools/kill';
import { logger, relayLog } from '../util/logger';
import type { Analysis } from './analyze';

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

/** Ten hours of 100 ms blocks: more is not a waveform the analyzer printed. */
const PEAKS_MAX = 360_000;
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

export function createAnalyzer(deps: {
  spawn: () => AnalyzerChild;
  kill?: (pid: number) => void;
  idleMs?: number;
}): Analyzer {
  const kill = deps.kill ?? killPid;
  interface Pending {
    path: string;
    pids: number[];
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
  /** Files in flight when the utility died, and how often. */
  const crashes = new Map<string, number>();

  const retire = (u: Utility): void => {
    if (current === u) current = null;
    u.child.kill();
  };

  const utility = (): Utility => {
    if (current) return current;
    const u: Utility = { child: deps.spawn(), pending: new Map() };
    u.child.on('message', (raw) => {
      const m = ReplySchema.safeParse(raw);
      if (!m.success) {
        log.warn('ignored a malformed analyzer message');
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
      p.done(r.result);
      if (current === u && u.pending.size === 0) {
        clearTimeout(idle);
        idle = setTimeout(() => {
          if (u.pending.size === 0) retire(u);
        }, deps.idleMs ?? 60_000);
        idle.unref();
      }
    });
    u.child.on('exit', (code) => {
      if (current === u) current = null;
      if (u.pending.size > 0 && !stopped) log.warn('the analyzer exited during a run', code);
      for (const p of u.pending.values()) {
        for (const pid of p.pids) kill(pid);
        const n = (crashes.get(p.path) ?? 0) + 1;
        crashes.set(p.path, n);
        p.done(n >= 2 ? FAILED : CANCELED);
      }
      u.pending.clear();
    });
    current = u;
    return u;
  };

  function send<T>(
    job: AnalyzerMessage & { path: string },
    schema: z.ZodType<T>,
    signal?: AbortSignal,
  ): Promise<Result<T>> {
    if (stopped || signal?.aborted) return Promise.resolve(CANCELED);
    clearTimeout(idle);
    const u = utility();
    return new Promise((resolve) => {
      // The answer comes once the tool has exited, so a hold (ADR-449) waits for it.
      const onAbort = (): void => {
        u.child.postMessage({ id: job.id, kind: 'cancel' });
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      u.pending.set(job.id, {
        path: job.path,
        pids: [],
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
      for (const p of u.pending.values()) for (const pid of p.pids) kill(pid);
      retire(u);
    },
  };
}
