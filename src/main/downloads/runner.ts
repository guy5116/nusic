// The downloads runner (ytdlp-runner.md §1–3, security.md §3): yt-dlp and ffmpeg run by absolute
// path with argument arrays, no shell, a hidden window, the scrubbed environment and the job's
// staging folder as the working directory. Each run has stage timers; a timeout or a cancel kills
// the whole process tree (src/main/tools/kill.ts). Output is read line by line: sentinels drive
// the stages, everything else goes to the redacted log.
import { spawn } from 'node:child_process';
import { constants, setPriority } from 'node:os';
import { err, ok, type AppError, type Result } from '../../shared/result';
import { DETACHED, killTree } from '../tools/kill';
import { logger } from '../util/logger';
import { mapToolError } from './errors';
import { parseLine, ResolveSchema, type Done, type Progress, type Resolved } from './ytdlp';

const log = logger('downloads');

/** ytdlp-runner.md §3. Tests shorten them. */
export interface Timeouts {
  /** Resolve, in total. */
  resolveMs: number;
  /** Download: no progress line for this long. */
  stallMs: number;
  /** A post-processor gets max(this, 1.5 × the media's duration). */
  ppMinMs: number;
}
export const TIMEOUTS: Timeouts = { resolveMs: 60_000, stallMs: 120_000, ppMinMs: 180_000 };

/** The one post-processor that runs before the download: the thumbnail's (ADR-126). */
const BEFORE_DOWNLOAD = 'ThumbnailsConvertor';
/** When resolve reports no duration, the timers assume this much media. */
const UNKNOWN_DURATION_S = 3600;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const KEPT_LINES = 200;

export interface RunContext {
  cwd: string;
  env: Record<string, string>;
  signal: AbortSignal;
  /** Each plain log line (never stdout JSON), for the job's log excerpt. */
  onLog?: (line: string) => void;
  /** Runs at the lowest CPU priority: background work such as loudness analysis (ADR-234). */
  background?: boolean;
}

type Ending = 'exit' | 'timeout' | 'canceled' | 'overflow' | 'spawn';

interface Run {
  /** The tool's process ID; undefined when it could not start. */
  pid: number | undefined;
  /** (Re)starts the stage timer: the tree is killed unless the next arm comes within `ms`. */
  arm(ms: number): void;
  done: Promise<{ code: number | null; ending: Ending }>;
}

export function runTool(
  exe: string,
  args: readonly string[],
  ctx: RunContext & { totalMs: number; onLine: (line: string, stream: 'out' | 'err') => void },
): Run {
  const child = spawn(exe, args, {
    shell: false,
    windowsHide: true,
    detached: DETACHED,
    cwd: ctx.cwd,
    env: ctx.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (ctx.background && child.pid !== undefined) {
    // ponytail: Linux nice is per thread; threads the tool starts later inherit it, ones it
    // already started do not. ffmpeg starts its decoder threads after probing, so this holds.
    try {
      setPriority(child.pid, constants.priority.PRIORITY_LOW);
    } catch {
      // already gone, or not permitted: it runs at normal priority
    }
  }
  let ending: Ending = 'exit';
  const stop = (why: Ending): void => {
    if (ending === 'exit') ending = why;
    killTree(child);
  };
  let stage: NodeJS.Timeout | undefined;
  const total = setTimeout(() => {
    stop('timeout');
  }, ctx.totalMs);
  const onAbort = (): void => {
    stop('canceled');
  };
  if (ctx.signal.aborted) onAbort();
  else ctx.signal.addEventListener('abort', onAbort, { once: true });

  let bytes = 0;
  for (const [stream, name] of [
    [child.stdout, 'out'],
    [child.stderr, 'err'],
  ] as const) {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk: string) => {
      bytes += chunk.length;
      if (bytes > MAX_OUTPUT_BYTES) stop('overflow');
      const parts = (buf + chunk).split(/\r\n|\r|\n/);
      buf = parts.pop() ?? '';
      for (const line of parts) if (line !== '') ctx.onLine(line, name);
    });
    stream.on('end', () => {
      if (buf !== '') ctx.onLine(buf, name);
      buf = '';
    });
  }

  const done = new Promise<{ code: number | null; ending: Ending }>((resolve) => {
    let settled = false;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(stage);
      clearTimeout(total);
      ctx.signal.removeEventListener('abort', onAbort);
      resolve({ code, ending });
    };
    child.on('error', (e) => {
      log.warn('a tool failed to start', e.message);
      if (ending === 'exit') ending = 'spawn';
      finish(null);
    });
    child.on('close', (code) => {
      finish(code);
    });
  });
  return {
    pid: child.pid,
    arm(ms) {
      clearTimeout(stage);
      stage = setTimeout(() => {
        stop('timeout');
      }, ms);
    },
    done,
  };
}

export const ENDINGS: Record<Exclude<Ending, 'exit'>, AppError> = {
  timeout: { code: 'TIMEOUT', messageKey: 'error.download.timeout' },
  canceled: { code: 'CANCELED', messageKey: 'error.download.canceled' },
  overflow: { code: 'DOWNLOAD_FAILED', messageKey: 'error.download.failed' },
  spawn: { code: 'TOOL_BROKEN', messageKey: 'error.download.toolBroken' },
};

const fail = (e: AppError): Result<never> => ({ ok: false, error: e });

/** Plain output goes to the log, redacted by the logger and cut short. */
export const logLine = (tool: string, line: string): void => {
  log.info(`${tool}:`, line.length > 500 ? `${line.slice(0, 500)}…` : line);
};

/** Runs yt-dlp with `-J` under the resolve timeout: its stdout lines, its stderr, how it ended. */
async function runJson(
  exe: string,
  args: readonly string[],
  ctx: RunContext,
  timeouts: Timeouts,
): Promise<{ out: string[]; errLines: string[]; code: number | null; ending: Ending }> {
  const out: string[] = [];
  const errLines: string[] = [];
  const run = runTool(exe, args, {
    ...ctx,
    totalMs: timeouts.resolveMs,
    // stdout is the JSON (with cookies and signed URLs the site sent): parsed, never logged.
    onLine: (line, stream) => {
      if (stream === 'out') out.push(line);
      else {
        errLines.push(line);
        logLine('yt-dlp', line);
        ctx.onLog?.(line);
      }
    },
  });
  return { out, errLines, ...(await run.done) };
}

/** Runs a resolve (`-J`) and validates what it prints. */
export async function resolveUrl(
  exe: string,
  args: readonly string[],
  ctx: RunContext,
  timeouts: Timeouts = TIMEOUTS,
): Promise<Result<Resolved>> {
  const { out, errLines, code, ending } = await runJson(exe, args, ctx, timeouts);
  if (ending !== 'exit') return fail(ENDINGS[ending]);
  if (code !== 0) return fail(mapToolError(errLines));
  let json: unknown;
  try {
    json = JSON.parse(out.join('\n'));
  } catch {
    return err('DOWNLOAD_FAILED', 'error.download.failed');
  }
  const parsed = ResolveSchema.safeParse(json);
  return parsed.success ? ok(parsed.data) : err('DOWNLOAD_FAILED', 'error.download.failed');
}

/**
 * Runs a search with several targets (ytdlp-runner.md §1): one JSON line per target, in order;
 * a line that doesn't parse is null. A target that failed still leaves the others' lines, so
 * only a run with none is an error.
 */
export async function searchUrls(
  exe: string,
  args: readonly string[],
  ctx: RunContext,
  timeouts: Timeouts = TIMEOUTS,
): Promise<Result<unknown[]>> {
  const { out, errLines, code, ending } = await runJson(exe, args, ctx, timeouts);
  if (ending !== 'exit') return fail(ENDINGS[ending]);
  const pages = out.map((line): unknown => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
  // One target answering doesn't excuse the other's bot check or 429: the site must pause.
  const error = code === 0 ? ENDINGS.overflow : mapToolError(errLines);
  if (pages.some((p) => p !== null) && !['YT_BOT_CHECK', 'RATE_LIMITED'].includes(error.code))
    return ok(pages);
  return fail(error);
}

export interface DownloadContext extends RunContext {
  /** From resolve; sets the post-processing and whole-job allowances. */
  durationS: number | null;
  onStage: (stage: 'downloading' | 'postprocessing', progress: Progress | null) => void;
  /** Every line as printed (test:net records them for the fake yt-dlp). */
  onRaw?: (line: string, stream: 'out' | 'err') => void;
}

/** Runs a download and returns what its NUSIC_DONE line reported. */
export async function downloadUrl(
  exe: string,
  args: readonly string[],
  ctx: DownloadContext,
  timeouts: Timeouts = TIMEOUTS,
): Promise<Result<Done>> {
  const media = (ctx.durationS ?? UNKNOWN_DURATION_S) * 1000;
  const ppMs = Math.max(timeouts.ppMinMs, 1.5 * media);
  const kept: string[] = [];
  let done = null as Done | null; // set in a callback, so TS must not narrow it to null
  // Progress and NUSIC_PP may come on different pipes (ADR-101; under --no-quiet both are on
  // stdout, ADR-146), which have no order between them, so a progress line can arrive after
  // post-processing began. It must not move the stage back, nor cut a silent post-processor's
  // allowance to the stall timeout.
  let postprocessing = false;
  const run = runTool(exe, args, {
    ...ctx,
    totalMs: 4 * media + 10 * 60_000,
    onLine: (line, stream) => {
      ctx.onRaw?.(line, stream);
      const p = parseLine(line);
      switch (p.kind) {
        case 'progress':
          if (postprocessing) break;
          run.arm(timeouts.stallMs);
          ctx.onStage('downloading', { fraction: p.fraction, speed: p.speed, eta: p.eta });
          break;
        case 'pp':
          // A post-processor may be silent for a long time; the next one starts its own clock.
          run.arm(p.status === 'started' ? ppMs : timeouts.stallMs);
          // --convert-thumbnails runs before the download (yt-dlp's `before_dl`): timed like a
          // post-processor, but the download and its progress lines are still to come.
          if (p.name === BEFORE_DOWNLOAD) break;
          postprocessing = true;
          ctx.onStage('postprocessing', null);
          break;
        case 'done':
          done = p.info;
          break;
        case 'log':
          kept.push(p.text);
          if (kept.length > KEPT_LINES) kept.shift();
          logLine('yt-dlp', p.text);
          ctx.onLog?.(p.text);
      }
    },
  });
  run.arm(timeouts.stallMs);
  const { code, ending } = await run.done;
  if (ending !== 'exit') return fail(ENDINGS[ending]);
  if (code !== 0) return fail(mapToolError(kept));
  // Exit 0 with nothing printed: skipped by a filter (a live item) or by the size cap.
  if (!done) {
    const e = mapToolError(kept);
    return fail(
      e.code === 'DOWNLOAD_FAILED'
        ? { code: 'NOTHING_DOWNLOADED', messageKey: 'error.download.nothing' }
        : e,
    );
  }
  return ok(done);
}
