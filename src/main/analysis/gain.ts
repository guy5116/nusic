// Normalization (phase-4 §4.2, data-model.md §Loudness): playback gain = target − measured, where
// measured is the analyzer's LUFS, else −18 − the ReplayGain gain. Peak protection keeps a boost
// from taking the true peak over the ceiling. Album mode uses the album's loudness (ADR-236).
import type Database from 'better-sqlite3';
import type { EventPayload } from '../../shared/ipc/contract';
import type { QueueSnapshot } from '../../shared/player';
import type { SettingValue } from '../../shared/settings';

/** A boost never takes the true peak above this, in dBTP. */
export const PEAK_CEILING_DB = -1;
/** The largest boost, whatever the peak: a near-silent recording must not become loud hiss. */
export const MAX_BOOST_DB = 12;
/** ReplayGain's reference: its gain is relative to −18 LUFS (data-model.md). */
const RG_REFERENCE = -18;
/** An album track whose length is unknown weighs as much as a typical song. */
const TYPICAL_MS = 180_000;

export interface Loudness {
  lufs: number | null;
  truePeak: number | null;
  rgGain: number | null;
  /** Linear sample peak, 1 = full scale. */
  rgPeak: number | null;
}

export const measuredLufs = (l: Loudness): number | null =>
  l.lufs ?? (l.rgGain === null ? null : RG_REFERENCE - l.rgGain);

export const peakDb = (l: Loudness): number | null =>
  l.truePeak ?? (l.rgPeak !== null && l.rgPeak > 0 ? 20 * Math.log10(l.rgPeak) : null);

/** The deepest cut: a nonsense ReplayGain tag must not mute a track (player.analysis's floor). */
const MAX_CUT_DB = -80;

/** dB to apply. Unknown loudness gets none; an unknown peak gets no boost. */
export function gainDb(target: number, lufs: number | null, peak: number | null): number {
  if (lufs === null) return 0;
  let g = Math.max(MAX_CUT_DB, target - lufs);
  if (g > 0) g = Math.max(0, Math.min(g, MAX_BOOST_DB, peak === null ? 0 : PEAK_CEILING_DB - peak));
  return Math.round(g * 100) / 100;
}

/**
 * An album's loudness: the length-weighted energy mean of its tracks' loudness (what one
 * measurement over the whole album gives, up to gating), and its highest peak; unknown if any
 * measured track's peak is.
 */
export function albumLoudness(tracks: readonly (Loudness & { durationMs: number | null })[]): {
  lufs: number | null;
  peak: number | null;
} {
  let energy = 0;
  let weight = 0;
  let peak: number | null = -Infinity;
  for (const t of tracks) {
    const l = measuredLufs(t);
    if (l === null) continue;
    const w = t.durationMs ?? TYPICAL_MS;
    energy += w * 10 ** (l / 10);
    weight += w;
    const p = peakDb(t);
    peak = p === null || peak === null ? null : Math.max(peak, p);
  }
  if (weight === 0) return { lufs: null, peak: null };
  return { lufs: 10 * Math.log10(energy / weight), peak };
}

/** Auto is album gain while an album plays in order (from its album page, unshuffled). */
export function resolveMode(
  mode: SettingValue<'playback.normalization'>,
  queue: Pick<QueueSnapshot, 'source' | 'shuffle'>,
): 'off' | 'track' | 'album' {
  if (mode !== 'auto') return mode;
  return queue.source?.kind === 'album' && !queue.shuffle ? 'album' : 'track';
}

interface Row {
  lufs: number | null;
  true_peak: number | null;
  rg_track_gain: number | null;
  rg_track_peak: number | null;
  duration_ms: number | null;
}
const loudness = (r: Row): Loudness => ({
  lufs: r.lufs,
  truePeak: r.true_peak,
  rgGain: r.rg_track_gain,
  rgPeak: r.rg_track_peak,
});

/**
 * What the engine gets with each load (`player.analysis`): the gain for `mode`, and the silence
 * offsets 4.1's skip-silence reads. A track the library doesn't know plays at unity.
 */
export function trackAnalysis(
  sqlite: Database.Database,
  trackId: number,
  mode: 'off' | 'track' | 'album',
  target: number,
): EventPayload<'player.analysis'> {
  const row = sqlite
    .prepare(
      `SELECT lufs, true_peak, rg_track_gain, rg_track_peak, duration_ms, album_id,
       silence_start_ms, silence_end_ms FROM tracks WHERE id = ?`,
    )
    .get(trackId) as
    | (Row & {
        album_id: number | null;
        silence_start_ms: number | null;
        silence_end_ms: number | null;
      })
    | undefined;
  if (!row) return { trackId, gainDb: 0, silenceStartMs: null, silenceEndMs: null };
  let gain = 0;
  if (mode !== 'off') {
    let lufs = measuredLufs(loudness(row));
    let peak = peakDb(loudness(row));
    if (mode === 'album' && row.album_id !== null) {
      const album = albumLoudness(
        (
          sqlite
            .prepare(
              `SELECT lufs, true_peak, rg_track_gain, rg_track_peak, duration_ms FROM tracks
               WHERE album_id = ? AND missing_since IS NULL`,
            )
            .all(row.album_id) as Row[]
        ).map((r) => ({ ...loudness(r), durationMs: r.duration_ms })),
      );
      const rg = sqlite
        .prepare('SELECT rg_album_gain AS gain, rg_album_peak AS peak FROM albums WHERE id = ?')
        .get(row.album_id) as { gain: number | null; peak: number | null } | undefined;
      // The album's own ReplayGain tags only when none of its tracks is measured.
      const tagged = {
        lufs: null,
        truePeak: null,
        rgGain: rg?.gain ?? null,
        rgPeak: rg?.peak ?? null,
      };
      if (album.lufs !== null) ({ lufs, peak } = album);
      else if (tagged.rgGain !== null) [lufs, peak] = [measuredLufs(tagged), peakDb(tagged)];
    }
    gain = gainDb(target, lufs, peak);
  }
  return {
    trackId,
    gainDb: gain,
    silenceStartMs: row.silence_start_ms,
    silenceEndMs: row.silence_end_ms,
  };
}
