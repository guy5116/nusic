// What the waveform seek bar draws (phase-7 §7.3, ADR-480): the analyzer's stored peaks, and the
// chapters the file holds (ADR-481), read when a song is first asked for and kept for the session.
import type Database from 'better-sqlite3';
import type { Chapter, Waveform } from '../../shared/player';
import type { Result } from '../../shared/result';
import { PEAKS_VERSION } from './analyze';

/** Songs whose chapters are kept; the oldest asked for goes first. */
const KEPT = 50;

export interface WaveformDeps {
  sqlite: Database.Database;
  resolveTrack: (id: string) => { path: string; root: string } | null;
  chapters: (
    target: { path: string; root: string },
    durationMs: number | null,
  ) => Promise<Result<Chapter[]>>;
}

export function createWaveforms(deps: WaveformDeps): { get(trackId: number): Promise<Waveform> } {
  const q = {
    track: deps.sqlite.prepare(
      'SELECT mtime_ms AS mtime, duration_ms AS durationMs FROM tracks WHERE id = ?',
    ),
    peaks: deps.sqlite
      .prepare('SELECT peaks FROM waveforms WHERE track_id = ? AND version = ?')
      .pluck(),
  };
  /** By track, for its file as of `mtime`: one read however many views ask at once. */
  const kept = new Map<number, { mtime: number; chapters: Promise<Chapter[]> }>();

  function chaptersOf(id: number, mtime: number, durationMs: number | null): Promise<Chapter[]> {
    const had = kept.get(id);
    kept.delete(id);
    if (had?.mtime === mtime) {
      kept.set(id, had);
      return had.chapters;
    }
    const target = deps.resolveTrack(String(id));
    // ffprobe missing or the file unreadable: no markers, and no second try this session.
    const chapters = target
      ? deps.chapters(target, durationMs).then((r) => (r.ok ? r.value : []))
      : Promise.resolve([]);
    kept.set(id, { mtime, chapters });
    for (const old of kept.keys()) {
      if (kept.size <= KEPT) break;
      kept.delete(old);
    }
    return chapters;
  }

  return {
    async get(trackId) {
      const t = q.track.get(trackId) as { mtime: number; durationMs: number | null } | undefined;
      if (!t) return { peaks: null, chapters: [] };
      const peaks = q.peaks.get(trackId, PEAKS_VERSION) as Buffer | undefined;
      return {
        peaks: peaks ? new Uint8Array(peaks) : null,
        chapters: await chaptersOf(trackId, t.mtime, t.durationMs),
      };
    },
  };
}
