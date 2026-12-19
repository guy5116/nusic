// What the waveform seek bar draws (phase-7 §7.3, ADR-480): the analyzer's stored peaks, and the
// chapters the file holds (ADR-481), read when a song is first asked for and kept for the session.
// The peaks never wait for the read: its chapters follow through `changed`.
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
  /** A song's chapters were read and it has some: ask for its waveform again. */
  changed: (trackId: number) => void;
}

export function createWaveforms(deps: WaveformDeps): { get(trackId: number): Waveform } {
  const q = {
    track: deps.sqlite.prepare(
      'SELECT mtime_ms AS mtime, duration_ms AS durationMs FROM tracks WHERE id = ?',
    ),
    peaks: deps.sqlite
      .prepare('SELECT peaks FROM waveforms WHERE track_id = ? AND version = ?')
      .pluck(),
  };
  /** By track, for its file as of `mtime`; `null` while being read, so it is read once. */
  const kept = new Map<number, { mtime: number; chapters: Chapter[] | null }>();

  function chaptersOf(id: number, mtime: number, durationMs: number | null): Chapter[] {
    const had = kept.get(id);
    kept.delete(id);
    if (had?.mtime === mtime) {
      kept.set(id, had);
      return had.chapters ?? [];
    }
    const target = deps.resolveTrack(String(id));
    if (!target) return [];
    const entry: { mtime: number; chapters: Chapter[] | null } = { mtime, chapters: null };
    kept.set(id, entry);
    for (const old of kept.keys()) {
      if (kept.size <= KEPT) break;
      kept.delete(old);
    }
    void deps
      .chapters(target, durationMs)
      .catch(() => ({ ok: true as const, value: [] }))
      .then((r) => {
        if (kept.get(id) !== entry) return;
        // No ffprobe yet (tools still starting, or not installed), or the analyzer utility died
        // during the read: ask again next time.
        if (!r.ok && (r.error.code.startsWith('TOOL_') || r.error.code === 'CANCELED')) {
          kept.delete(id);
          return;
        }
        // An unreadable file shows no markers, and is not read again until it changes.
        entry.chapters = r.ok ? r.value : [];
        if (entry.chapters.length > 0) deps.changed(id);
      });
    return [];
  }

  return {
    get(trackId) {
      const t = q.track.get(trackId) as { mtime: number; durationMs: number | null } | undefined;
      if (!t) return { peaks: null, chapters: [] };
      const peaks = q.peaks.get(trackId, PEAKS_VERSION) as Buffer | undefined;
      return {
        peaks: peaks ? new Uint8Array(peaks) : null,
        chapters: chaptersOf(trackId, t.mtime, t.durationMs),
      };
    },
  };
}
