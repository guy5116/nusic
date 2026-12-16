// How the engine joins the current track to the next (phase-4 §4.1, ADR-220, ADR-224). Pure.
import type { Next, PlayItem } from '../../shared/player';

/** What main knows of a track for playing and joining it. */
export interface Playback extends Omit<PlayItem, 'trackId'> {
  /** Album position; null without an album or a track number. */
  album: { id: number; disc: number; track: number } | null;
  /** Where sound starts and where the trailing silence starts (4.2's analyzer), in ms. */
  silence: { startMs: number; endMs: number | null } | null;
}

export interface JoinSettings {
  crossfadeSeconds: number;
  gapless: 'album' | 'always';
  skipSilence: boolean;
}

/** `b` is the track right after `a` on one album: the next number, or the next disc's first. */
export function albumRun(a: Playback['album'], b: Playback['album']): boolean {
  if (!a || !b || a.id !== b.id) return false;
  return (b.disc === a.disc && b.track === a.track + 1) || (b.disc === a.disc + 1 && b.track === 1);
}

/**
 * A gapless run (an album in order, or any join without a crossfade when set to `always`) plays
 * exactly as recorded. Elsewhere a crossfade applies, and skip silence trims both sides.
 */
export function joinFor(cur: Playback, next: Playback, s: JoinSettings): Omit<Next, 'item'> {
  const exact = { fade: 0, outAt: null, inAt: 0 };
  if (albumRun(cur.album, next.album)) return { join: 'gapless', ...exact };
  if (s.crossfadeSeconds <= 0 && s.gapless === 'always') return { join: 'gapless', ...exact };
  const outAt = s.skipSilence && cur.silence?.endMs ? cur.silence.endMs / 1000 : null;
  const inAt = s.skipSilence ? startOf(next) : 0;
  return s.crossfadeSeconds > 0
    ? { join: 'crossfade', fade: s.crossfadeSeconds, outAt, inAt }
    : { join: 'cut', fade: 0, outAt, inAt };
}

/** Skip silence: where a track starts when it starts from the top, in seconds. */
export function startOf(p: Playback): number {
  return (p.silence?.startMs ?? 0) / 1000;
}
