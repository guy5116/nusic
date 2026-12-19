// The analysis queue (phase-4 §4.2, ADR-233): order, workers, pause, failures, tools, resume.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { ok, type Result } from '../../shared/result';
import { openDatabase } from '../db/database';
import { PEAKS_VERSION, type Analysis } from './analyze';
import { createAnalysis, type AnalysisDeps } from './service';

/** vi.waitFor's 1 s default is too short on a loaded Windows runner (service.test.ts in downloads). */
const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 20 });

const RESULT: Analysis = {
  lufs: -9.5,
  truePeak: -0.4,
  silenceStartMs: 120,
  silenceEndMs: 4000,
  peaks: Uint8Array.from([0, 128, 255]),
  clipCount: 3,
  hfDb: -25,
};

function db(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-anq-'));
  const r = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  const { sqlite } = r.value;
  sqlite.exec(`INSERT INTO library_roots (id, path, mode) VALUES (1, '/m', 'watched')`);
  // Track n was added at time n: 6 is the newest. 7 is missing.
  const add = sqlite.prepare(`INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title,
    sort_key, added_at, missing_since) VALUES (?, 1, ?, 1, 100, 't', 't', ?, ?)`);
  for (let id = 1; id <= 7; id++) add.run(id, `${String(id)}.mp3`, id, id === 7 ? 1 : null);
  return sqlite;
}

/** A queue whose analyses finish only when the test says so. */
function setup(sqlite: Database.Database, o: Partial<AnalysisDeps> = {}) {
  const pending = new Map<number, (r: Result<Analysis>) => void>();
  const started: number[] = [];
  const queue = createAnalysis({
    sqlite,
    analyze: ({ id }, signal) =>
      new Promise((resolve) => {
        started.push(id);
        pending.set(id, resolve);
        signal.addEventListener('abort', () => {
          resolve({ ok: false, error: { code: 'CANCELED', messageKey: '' } });
        });
      }),
    priority: () => [],
    workers: () => 2,
    paused: () => null,
    ...o,
  });
  const finish = async (id: number, r: Result<Analysis> = ok(RESULT)): Promise<void> => {
    const done = pending.get(id);
    if (!done) throw new Error(`track ${String(id)} is not running`);
    pending.delete(id);
    done(r);
    await waitFor(() => {
      expect(queue.status().running).toBeLessThanOrEqual(pending.size);
    });
  };
  return { queue, started, finish, pending };
}

const row = (sqlite: Database.Database, id: number) =>
  sqlite
    .prepare(
      `SELECT lufs, true_peak AS truePeak, silence_start_ms AS silenceStartMs,
       silence_end_ms AS silenceEndMs, analyzed_mtime AS analyzedMtime,
       analysis_error AS analysisError, clip_count AS clipCount, hf_db AS hfDb
       FROM tracks WHERE id = ?`,
    )
    .get(id);

it('takes the playing track and Up Next first, then the newest additions, with N workers', async () => {
  const sqlite = db();
  const upNext = [2, 3];
  const saved: number[] = [];
  const { queue, started, finish } = setup(sqlite, {
    priority: () => upNext,
    saved: (id) => saved.push(id),
  });
  queue.kick();
  expect(started).toEqual([2, 3]); // two workers
  await finish(2);
  expect(started).toEqual([2, 3, 6]); // Up Next is done: newest first
  await finish(3);
  await finish(6);
  expect(started).toEqual([2, 3, 6, 5, 4]);
  await finish(5);
  await finish(4);
  await finish(1);
  expect(started).toEqual([2, 3, 6, 5, 4, 1]); // the missing track 7 never runs
  expect(queue.status()).toMatchObject({ done: 6, pending: 0, failed: 0, state: 'idle' });
  expect(saved).toEqual(started); // each, once its peaks are in (the waveform's cue, 7.3)

  expect(row(sqlite, 2)).toEqual({
    lufs: -9.5,
    truePeak: -0.4,
    silenceStartMs: 120,
    silenceEndMs: 4000,
    analyzedMtime: 100,
    analysisError: null,
    clipCount: 3,
    hfDb: -25,
  });
  expect(sqlite.prepare('SELECT peaks, version FROM waveforms WHERE track_id = 2').get()).toEqual({
    peaks: Buffer.from([0, 128, 255]),
    version: PEAKS_VERSION,
  });
  sqlite.close();
});

it('marks a file that fails and runs it again only once the file changed', async () => {
  const sqlite = db();
  const saved: number[] = [];
  const { queue, started, finish } = setup(sqlite, {
    workers: () => 1,
    saved: (id) => saved.push(id),
  });
  queue.kick();
  await finish(6, { ok: false, error: { code: 'ANALYSIS_FAILED', messageKey: '' } });
  expect(saved).toEqual([]);
  expect(row(sqlite, 6)).toMatchObject({ analyzedMtime: 100, analysisError: 'ANALYSIS_FAILED' });
  expect(queue.status()).toMatchObject({ failed: 1, pending: 5 });
  expect(started).toEqual([6, 5]);
  await finish(5);
  // A rescan saw track 5's file change: its result is stale and it runs again, ahead of older ones.
  sqlite.prepare('UPDATE tracks SET mtime_ms = 200 WHERE id IN (5, 6)').run();
  await finish(4);
  expect(started).toEqual([6, 5, 4, 6]);
  sqlite.close();
});

it('with the backlog off, analyzes only the playing track and the next (ADR-562)', async () => {
  const sqlite = db();
  let upNext: number[] = [];
  let backlog = false;
  const { queue, started, finish } = setup(sqlite, {
    priority: () => upNext,
    backlog: () => backlog,
  });
  queue.kick();
  expect(started).toEqual([]); // nothing about to play: no ffmpeg at all
  expect(queue.status()).toMatchObject({ pending: 6, running: 0, state: 'upNext' });

  upNext = [3, 2, 1];
  queue.kick();
  expect(started).toEqual([3, 2]);
  expect(queue.status().state).toBe('running');
  await finish(3);
  await finish(2);
  expect(started).toEqual([3, 2]); // the rest of Up Next and the backlog wait
  expect(queue.status().state).toBe('upNext');

  backlog = true;
  queue.kick();
  expect(started).toEqual([3, 2, 1, 6]);
  sqlite.close();
});

it('waits without marking anything while ffmpeg is missing, and while on battery', async () => {
  const sqlite = db();
  let paused: 'battery' | null = 'battery';
  const { queue, started, finish } = setup(sqlite, { workers: () => 1, paused: () => paused });
  queue.kick();
  expect(started).toEqual([]);
  expect(queue.status().state).toBe('battery');

  paused = null;
  queue.kick();
  await finish(6, { ok: false, error: { code: 'TOOL_NOT_INSTALLED', messageKey: '' } });
  expect(started).toEqual([6]);
  expect(row(sqlite, 6)).toMatchObject({ analyzedMtime: null, analysisError: null });
  expect(queue.status()).toMatchObject({ state: 'tool', pending: 6 });
  queue.kick(); // a queue change is not a tool change
  expect(started).toEqual([6]);

  queue.toolsChanged();
  expect(started).toEqual([6, 6]);
  sqlite.close();
});

it('tries a file that could not be opened again at the next launch', async () => {
  const sqlite = db();
  const first = setup(sqlite, { workers: () => 1 });
  first.queue.kick();
  await first.finish(6, { ok: false, error: { code: 'ANALYSIS_MISSING', messageKey: '' } });
  expect(first.started).toEqual([6, 5]); // not again this session
  first.queue.stop();

  const second = setup(sqlite, { workers: () => 1 });
  second.queue.kick();
  expect(second.started).toEqual([6]);
  second.queue.stop();
  sqlite.close();
});

it('resumes after a restart: what was running at quit runs again', async () => {
  const sqlite = db();
  const first = setup(sqlite);
  first.queue.kick();
  await first.finish(6);
  expect(first.started).toEqual([6, 5, 4]);
  first.queue.stop(); // 5 and 4 are killed and stay pending
  await waitFor(() => {
    expect(first.queue.status().running).toBe(0);
  });
  expect(row(sqlite, 5)).toMatchObject({ analyzedMtime: null });

  const second = setup(sqlite);
  second.queue.kick();
  expect(second.started).toEqual([5, 4]);
  expect(second.queue.status()).toMatchObject({ done: 1, pending: 5, running: 2 });
  second.queue.stop();
  sqlite.close();
});

it('lets go of every file while Nusic writes one, then picks the canceled ones up again', async () => {
  const sqlite = db();
  const { queue, started } = setup(sqlite);
  queue.kick();
  expect(started).toEqual([6, 5]);
  let during: number | null = null;
  const written = await queue.writing(() => {
    during = queue.status().running; // ffmpeg is gone before the write starts
    queue.kick(); // nothing starts meanwhile
    return Promise.resolve('done');
  });
  expect(written).toBe('done');
  expect(during).toBe(0);
  expect(started).toEqual([6, 5, 6, 5]); // the canceled ones were never marked
  expect(row(sqlite, 6)).toMatchObject({ analysisError: null, analyzedMtime: null });
});

it("spaces starts by the gap, so main's share of each track stays small (ADR-536)", async () => {
  const sqlite = db();
  const { queue, started, finish } = setup(sqlite, { workers: () => 3, gapMs: 100 });
  const t = Date.now();
  queue.kick();
  queue.kick(); // a kick doesn't jump the gap
  expect(started).toEqual([6]);
  await waitFor(() => {
    expect(started).toEqual([6, 5, 4]);
  });
  expect(Date.now() - t).toBeGreaterThanOrEqual(190);
  // A free worker waits for the gap too, then takes the next.
  await finish(6);
  await waitFor(() => {
    expect(started).toEqual([6, 5, 4, 3]);
  });
  expect(Date.now() - t).toBeGreaterThanOrEqual(290); // 4 started at 200 at the earliest
  queue.stop();
  sqlite.close();
});
