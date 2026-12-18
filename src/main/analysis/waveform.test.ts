// The waveform seek bar's data (phase-7 §7.3): stored peaks of the current version, and a file's
// chapters read once per file version however many views ask.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ok } from '../../shared/result';
import { openDatabase } from '../db/database';
import { PEAKS_VERSION } from './analyze';
import { createWaveforms } from './waveform';

function db() {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-wave-'));
  const r = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  const { sqlite } = r.value;
  sqlite.exec(`INSERT INTO library_roots (id, path, mode) VALUES (1, '/m', 'watched')`);
  const add = sqlite.prepare(`INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title,
    sort_key, added_at, duration_ms) VALUES (?, 1, ?, 1, 100, 't', 't', 1, 60000)`);
  for (const id of [1, 2, 3]) add.run(id, `${String(id)}.mp3`);
  const peaks = sqlite.prepare('INSERT INTO waveforms (track_id, peaks, version) VALUES (?, ?, ?)');
  peaks.run(1, Buffer.from([0, 128, 255]), PEAKS_VERSION);
  peaks.run(2, Buffer.from([9]), PEAKS_VERSION + 1); // a version this app can't draw
  return sqlite;
}

it('returns the stored peaks, none before analysis, and reads chapters once per file version', async () => {
  const sqlite = db();
  const chapters = vi.fn((_t: unknown, durationMs: number | null) =>
    Promise.resolve(
      ok([
        { ms: 0, title: 'Intro' },
        { ms: durationMs ?? 0, title: '' },
      ]),
    ),
  );
  const w = createWaveforms({
    sqlite,
    resolveTrack: (id) => (id === '3' ? null : { path: `/m/${id}.mp3`, root: '/m' }),
    chapters,
  });
  const [a, b] = await Promise.all([w.get(1), w.get(1)]); // the bar and Stage at once
  expect(a).toEqual({
    peaks: Uint8Array.from([0, 128, 255]),
    chapters: [
      { ms: 0, title: 'Intro' },
      { ms: 60_000, title: '' },
    ],
  });
  expect(b).toEqual(a);
  expect(chapters).toHaveBeenCalledTimes(1);
  expect(chapters).toHaveBeenCalledWith({ path: '/m/1.mp3', root: '/m' }, 60_000);

  expect((await w.get(2)).peaks).toBeNull(); // not this version
  expect(await w.get(3)).toEqual({ peaks: null, chapters: [] }); // file gone: nothing to read
  expect(await w.get(99)).toEqual({ peaks: null, chapters: [] });
  expect(chapters).toHaveBeenCalledTimes(2);

  sqlite.prepare('UPDATE tracks SET mtime_ms = 200 WHERE id = 1').run(); // the file changed
  await w.get(1);
  expect(chapters).toHaveBeenCalledTimes(3);
  sqlite.close();
});

it('a failed read shows no markers and is not retried for that file', async () => {
  const sqlite = db();
  const chapters = vi.fn(() =>
    Promise.resolve({ ok: false as const, error: { code: 'TOOL_MISSING', messageKey: '' } }),
  );
  const w = createWaveforms({
    sqlite,
    resolveTrack: () => ({ path: '/m/1.mp3', root: '/m' }),
    chapters,
  });
  expect((await w.get(1)).chapters).toEqual([]);
  expect((await w.get(1)).chapters).toEqual([]);
  expect(chapters).toHaveBeenCalledTimes(1);
  sqlite.close();
});
