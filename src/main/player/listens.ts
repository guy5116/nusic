// What counts as a play and a skip (phase-4 §4.5, ADR-260). A listen is one stay on a track: from
// its load (or the join into it) to the load of another track, a restart, or quit. Its time is
// what the engine reported playing, so pauses don't count and seeks neither add nor remove time.

/** A listen this long counts as a play, as does half of a shorter track. */
export const PLAY_MS = 30_000;
/** Shorter listens leave no history unless they were a play (half a very short track). */
export const SKIP_MIN_MS = 2_000;

export interface Listen {
  trackId: number;
  startedAt: number;
  msListened: number;
  /** It counted as a play. */
  completed: boolean;
  /** The user left it for another track before it counted. */
  skipped: boolean;
}

/** Whether `ms` of listening to a track of `durationMs` (null: unknown) counts as a play. */
export const isPlay = (ms: number, durationMs: number | null): boolean =>
  ms >= PLAY_MS || (durationMs !== null && durationMs > 0 && ms >= durationMs / 2);

export class ListenClock {
  private cur: {
    trackId: number;
    durationMs: number | null;
    startedAt: number;
    ms: number;
    /** Playing since then; null while paused. */
    since: number | null;
  } | null = null;

  constructor(
    private readonly now: () => number,
    private readonly record: (l: Listen) => void,
  ) {}

  get trackId(): number | null {
    return this.cur?.trackId ?? null;
  }

  /** A new listen; call `end` for the one before first. */
  begin(trackId: number, durationMs: number | null): void {
    this.cur = { trackId, durationMs, startedAt: this.now(), ms: 0, since: null };
  }

  /** The deck says `trackId` is playing or not; time counts only while the listen's is. */
  tick(trackId: number | null, playing: boolean): void {
    const c = this.cur;
    if (!c) return;
    const at = this.now();
    if (c.since !== null) c.ms += Math.max(0, at - c.since);
    c.since = playing && trackId === c.trackId ? at : null;
  }

  /** Ends the listen; `left`: the user moved to another track. Records it if it lasted. */
  end(left: boolean): void {
    this.tick(null, false);
    const c = this.cur;
    this.cur = null;
    if (!c) return;
    const completed = isPlay(c.ms, c.durationMs);
    if (c.ms < SKIP_MIN_MS && !completed) return;
    this.record({
      trackId: c.trackId,
      startedAt: c.startedAt,
      msListened: Math.round(c.ms),
      completed,
      skipped: left && !completed,
    });
  }
}
