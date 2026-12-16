// The gain formula (data-model.md §Loudness), peak protection and album loudness (ADR-236).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database';
import { albumLoudness, gainDb, MAX_BOOST_DB, resolveMode, trackAnalysis } from './gain';

const none = { lufs: null, truePeak: null, rgGain: null, rgPeak: null };

describe('gainDb', () => {
  it('is target − measured, and a cut needs no peak', () => {
    expect(gainDb(-14, -8, null)).toBe(-6);
    expect(gainDb(-14, -14, null)).toBe(0);
    expect(gainDb(-14, null, -1)).toBe(0);
    expect(gainDb(-14, 182, null)).toBe(-80); // a garbage ReplayGain tag (−18 − −200)
  });

  it('boosts only as far as the true peak allows, and not at all with an unknown peak', () => {
    expect(gainDb(-14, -20, -10)).toBe(6); // peak ends at −4 dBTP
    expect(gainDb(-14, -20, -3)).toBe(2); // capped at −1 dBTP
    expect(gainDb(-14, -20, 0.5)).toBe(0); // already over: no boost, and no cut either
    expect(gainDb(-14, -20, null)).toBe(0);
    expect(gainDb(-14, -60, -50)).toBe(MAX_BOOST_DB);
  });
});

describe('albumLoudness', () => {
  it('is the length-weighted energy mean and the highest peak', () => {
    const a = albumLoudness([
      { ...none, lufs: -10, truePeak: -1, durationMs: 1000 },
      { ...none, lufs: -20, truePeak: -5, durationMs: 1000 },
      { ...none, durationMs: 5000 }, // not measured: left out
    ]);
    expect(a.lufs).toBeCloseTo(10 * Math.log10((10 ** -1 + 10 ** -2) / 2), 6);
    expect(a.peak).toBe(-1);
  });

  it('reads ReplayGain as −18 − gain where a track has no measurement, and its peak in dB', () => {
    const a = albumLoudness([{ ...none, rgGain: -4, rgPeak: 0.5, durationMs: 1 }]);
    expect(a.lufs).toBeCloseTo(-14, 6);
    expect(a.peak).toBeCloseTo(20 * Math.log10(0.5), 6);
  });

  it('has no peak when one measured track has none', () => {
    const a = albumLoudness([
      { ...none, lufs: -10, truePeak: -1, durationMs: 1 },
      { ...none, rgGain: 2, durationMs: 1 },
    ]);
    expect(a.peak).toBeNull();
  });
});

it('auto is album gain only for an album playing in order', () => {
  const album = { kind: 'album' as const, name: 'A' };
  expect(resolveMode('auto', { source: album, shuffle: false })).toBe('album');
  expect(resolveMode('auto', { source: album, shuffle: true })).toBe('track');
  expect(resolveMode('auto', { source: { kind: 'playlist', name: 'P' }, shuffle: false })).toBe(
    'track',
  );
  expect(resolveMode('off', { source: album, shuffle: false })).toBe('off');
});

it('gives the engine the track or album gain and the silence offsets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-gain-'));
  const r = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  const { sqlite } = r.value;
  sqlite.exec(`
    INSERT INTO library_roots (id, path, mode) VALUES (1, '/m', 'watched');
    INSERT INTO albums (id, title, title_norm, identity_key, rg_album_gain, rg_album_peak)
      VALUES (1, 'A', 'a', 'a', -6, 1.0), (2, 'B', 'b', 'b', -2, 0.5);
    INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, album_id,
        duration_ms, lufs, true_peak, rg_track_gain, rg_track_peak, silence_start_ms,
        silence_end_ms)
      VALUES (1, 1, '1.mp3', 1, 1, 'a', 'a', 1, 1000, -8, -0.5, NULL, NULL, 250, 9000),
             (2, 1, '2.mp3', 1, 1, 'b', 'b', 1, 1000, -12, -2, NULL, NULL, 0, NULL),
             (3, 1, '3.mp3', 1, 1, 'c', 'c', 2, 1000, NULL, NULL, NULL, NULL, NULL, NULL),
             (4, 1, '4.mp3', 1, 1, 'd', 'd', NULL, 1000, NULL, NULL, -4, 0.25, NULL, NULL);
  `);
  expect(trackAnalysis(sqlite, 1, 'track', -14)).toEqual({
    trackId: 1,
    gainDb: -6,
    silenceStartMs: 250,
    silenceEndMs: 9000,
  });
  // Album 1's tracks are measured, so its own ReplayGain tag is not used.
  const albumLufs = 10 * Math.log10((10 ** -0.8 + 10 ** -1.2) / 2);
  expect(trackAnalysis(sqlite, 2, 'album', -14).gainDb).toBeCloseTo(-14 - albumLufs, 2);
  // Album 2 has no measured track: its ReplayGain tag (−18 − (−2) = −16 LUFS, peak −6 dB).
  expect(trackAnalysis(sqlite, 3, 'album', -14).gainDb).toBe(2);
  expect(trackAnalysis(sqlite, 3, 'track', -14).gainDb).toBe(0);
  // ReplayGain alone: −18 − (−4) = −14 LUFS.
  expect(trackAnalysis(sqlite, 4, 'track', -10).gainDb).toBe(4);
  expect(trackAnalysis(sqlite, 1, 'off', -14).gainDb).toBe(0);
  expect(trackAnalysis(sqlite, 99, 'track', -14)).toEqual({
    trackId: 99,
    gainDb: 0,
    silenceStartMs: null,
    silenceEndMs: null,
  });
  sqlite.close();
});
