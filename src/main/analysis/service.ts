// The analysis queue (phase-4 §4.2, architecture.md §9). The playing track and Up Next go
// first, then every other present track newest first, so recent additions and downloads come
// before the older backlog (ADR-233), unless the backlog is turned off (ADR-562). Its state is
// `tracks.analyzed_mtime`: the queue resumes after a restart, and a file that changed is analyzed
// again. Main writes each result; nothing new starts while paused (on battery) or while ffmpeg
// can't run.
import type Database from 'better-sqlite3';
import type { RequestOutput } from '../../shared/ipc/contract';
import type { Result } from '../../shared/result';
import { logger } from '../util/logger';
import { PEAKS_VERSION, type Analysis } from './analyze';

const log = logger('analysis');

/** Up Next is looked at this far ahead; the rest of it waits with the backlog. */
const PRIORITY_MAX = 200;
/** With the backlog off, only the playing track and the one after it (ADR-562). */
const PRIORITY_WITHOUT_BACKLOG = 2;

export type AnalysisStatus = RequestOutput<'diagnostics.get'>['analysis'];

export interface AnalysisDeps {
  sqlite: Database.Database;
  analyze: (track: Todo, signal: AbortSignal) => Promise<Result<Analysis>>;
  /** Track IDs to take first, in order: the playing track, then Up Next. */
  priority: () => readonly number[];
  workers: () => number;
  /** Why nothing new may start: on battery, or the tool manager hasn't looked for ffmpeg yet. */
  paused: () => 'battery' | 'tool' | null;
  /** A track's results, its peaks among them, were just saved. */
  saved?: (trackId: number) => void;
  /** At least this long between two starts (ADR-536); none when absent. */
  gapMs?: number;
  /**
   * False: only the first two `priority` tracks (the playing one and the next) are analyzed; the
   * backlog waits (ADR-562). True when absent.
   */
  backlog?: () => boolean;
}

/**
 * Main's share of a track (its pick, the tool check, the messages, the write) is about 1 ms of
 * CPU however long the track is. Five starts a second keeps it under 1% of a core on a library
 * of seconds-long clips; songs take seconds each to decode, so they never reach it (ADR-536).
 */
export const ANALYSIS_GAP_MS = 200;

export interface AnalysisQueue {
  /** Something changed (tracks, the queue, settings, power): start what may start. */
  kick(): void;
  /** ffmpeg may have been installed or repaired: try again. */
  toolsChanged(): void;
  status(): AnalysisStatus;
  /** At quit: running analyses are killed and stay pending. */
  stop(): void;
  /**
   * Nusic is about to replace or move library files: running analyses stop and none start
   * until `fn` settles. Windows can't replace a file ffmpeg has open (ADR-449).
   */
  writing<T>(fn: () => Promise<T>): Promise<T>;
}

/** A track to analyze, as the queue read it. */
export interface Todo {
  id: number;
  mtime: number;
  durationMs: number | null;
  sampleRate: number | null;
}

const TODO = 'missing_since IS NULL AND analyzed_mtime IS NOT mtime_ms';

export function createAnalysis(deps: AnalysisDeps): AnalysisQueue {
  const { sqlite } = deps;
  const q = {
    first: sqlite.prepare(`SELECT t.id, t.mtime_ms AS mtime, t.duration_ms AS durationMs,
      t.sample_rate AS sampleRate
      FROM json_each(?) j JOIN tracks t ON t.id = j.value
      WHERE t.missing_since IS NULL AND t.analyzed_mtime IS NOT t.mtime_ms
      ORDER BY j.key LIMIT ?`),
    backlog: sqlite.prepare(`SELECT id, mtime_ms AS mtime, duration_ms AS durationMs,
      sample_rate AS sampleRate FROM tracks
      WHERE ${TODO} ORDER BY added_at DESC, id DESC LIMIT ?`),
    done: sqlite.prepare(`UPDATE tracks SET lufs = @lufs, true_peak = @truePeak,
      silence_start_ms = @silenceStartMs, silence_end_ms = @silenceEndMs,
      clip_count = @clipCount, hf_db = @hfDb,
      analyzed_mtime = @mtime, analysis_error = NULL WHERE id = @id`),
    peaks: sqlite.prepare(`INSERT INTO waveforms (track_id, peaks, version) VALUES (?, ?, ?)
      ON CONFLICT(track_id) DO UPDATE SET peaks = excluded.peaks, version = excluded.version`),
    failed: sqlite.prepare('UPDATE tracks SET analyzed_mtime = ?, analysis_error = ? WHERE id = ?'),
    counts: sqlite.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE analyzed_mtime IS NOT mtime_ms) AS pending,
      count(*) FILTER (WHERE analyzed_mtime IS mtime_ms AND analysis_error IS NOT NULL) AS failed
      FROM tracks WHERE missing_since IS NULL`),
  };
  // A file that couldn't be opened (a drive or share offline) gets another try each launch.
  // ponytail: not when it comes back mid-session; a root-reachability event could clear these.
  sqlite
    .prepare(
      `UPDATE tracks SET analyzed_mtime = NULL, analysis_error = NULL
       WHERE analysis_error = 'ANALYSIS_MISSING'`,
    )
    .run();
  const running = new Map<number, { ac: AbortController; done: Promise<void> }>();
  let stopped = false;
  /** Writes under way (`writing`): nothing starts meanwhile. */
  let holds = 0;
  /** ffmpeg is missing or refused: wait for the next kick (the tools changed). */
  let noTool = false;
  /** No start before this (`gapMs`), and the timer that looks again then. */
  let notBefore = 0;
  let later: NodeJS.Timeout | undefined;

  const save = sqlite.transaction((t: Todo, a: Analysis) => {
    const { peaks, ...values } = a;
    if (q.done.run({ ...values, mtime: t.mtime, id: t.id }).changes > 0)
      q.peaks.run(
        t.id,
        Buffer.from(peaks.buffer, peaks.byteOffset, peaks.byteLength),
        PEAKS_VERSION,
      );
  });

  function finish(t: Todo, r: Result<Analysis>): void {
    if (stopped) return; // the database may already be closed
    if (r.ok) {
      save(t, r.value);
      deps.saved?.(t.id);
      return;
    }
    const { code } = r.error;
    if (code === 'CANCELED') return;
    if (code.startsWith('TOOL_')) {
      if (!noTool) log.warn('ffmpeg is unavailable; analysis waits', code);
      noTool = true;
      return;
    }
    log.info('a track could not be analyzed', t.id, code);
    q.failed.run(t.mtime, code, t.id);
  }

  function next(n: number): Todo[] {
    const want = n + running.size;
    const backlog = deps.backlog?.() !== false;
    const ids = deps.priority().slice(0, backlog ? PRIORITY_MAX : PRIORITY_WITHOUT_BACKLOG);
    const rows = [
      ...(ids.length > 0 ? (q.first.all(JSON.stringify(ids), want) as Todo[]) : []),
      ...(backlog ? (q.backlog.all(want) as Todo[]) : []),
    ];
    const seen = new Set(running.keys());
    return rows.filter((r) => !seen.has(r.id) && seen.add(r.id)).slice(0, n);
  }

  function start(t: Todo): void {
    const ac = new AbortController();
    const done = deps
      .analyze(t, ac.signal)
      .then(
        (r) => {
          finish(t, r);
        },
        (e: unknown) => {
          log.error('analysis failed', e);
          finish(t, { ok: false, error: { code: 'ANALYSIS_FAILED', messageKey: '' } });
        },
      )
      .finally(() => {
        running.delete(t.id);
        pump();
      });
    running.set(t.id, { ac, done });
  }

  function pump(): void {
    if (stopped || noTool || holds > 0 || deps.paused() !== null || later) return;
    const free = deps.workers() - running.size;
    if (free <= 0) return;
    const gap = deps.gapMs ?? 0;
    const wait = notBefore - performance.now();
    if (gap > 0 && wait > 0) {
      later = setTimeout(() => {
        later = undefined;
        pump();
      }, wait);
      return;
    }
    const todo = next(gap > 0 ? 1 : free);
    for (const t of todo) start(t);
    if (gap > 0 && todo.length > 0) {
      notBefore = performance.now() + gap;
      if (free > 1) pump(); // the next worker waits its turn
    }
  }

  return {
    kick: pump,
    toolsChanged() {
      noTool = false;
      pump();
    },
    status() {
      const c = q.counts.get() as { total: number; pending: number; failed: number };
      const paused = noTool ? 'tool' : deps.paused();
      const idle = running.size === 0;
      const state =
        c.pending === 0
          ? 'idle'
          : paused && idle
            ? paused
            : idle && deps.backlog?.() === false
              ? 'upNext'
              : 'running';
      return {
        done: c.total - c.pending - c.failed,
        pending: c.pending,
        failed: c.failed,
        running: running.size,
        workers: deps.workers(),
        state,
      };
    },
    stop() {
      stopped = true;
      clearTimeout(later);
      for (const r of running.values()) r.ac.abort();
    },
    async writing(fn) {
      holds++;
      try {
        const now = [...running.values()];
        for (const r of now) r.ac.abort();
        await Promise.all(now.map((r) => r.done)); // their ffmpeg has exited
        return await fn();
      } finally {
        holds--;
        pump();
      }
    },
  };
}
