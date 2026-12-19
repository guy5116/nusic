// Main's player (architecture.md §8, §10): owns the queue, tells the engine what to load,
// mirrors the queue to the UI, persists the session, and restores it after an engine crash.
// The engine owns the live deck (play state, position, volume) and reports it back (ADR-040).
import { z } from 'zod';
import type { EventPayload } from '../../shared/ipc/contract';
import {
  SLEEP_FADE_SECONDS,
  UP_NEXT_LIMIT,
  type ContextSource,
  type DeckReport,
  type Next,
  type QueueSnapshot,
  type Repeat,
  type Sleep,
} from '../../shared/player';
import { onMainCommand } from '../commands/dispatcher';
import { joinFor, startOf, type JoinSettings, type Playback } from './join';
import { ListenClock, type Listen } from './listens';
import * as q from './queue';

/** The deck part of the session, saved on every report. */
export const DeckMemoSchema = z.object({
  trackId: z.number().int().positive().nullable(),
  position: z.number().nonnegative(),
  volume: z.number().min(0).max(1),
  muted: z.boolean(),
});
export type DeckMemo = z.output<typeof DeckMemoSchema>;

/** Resume positions of long tracks, most recent last: [trackId, seconds] (phase-4 §4.4). */
export const ResumeSchema = z
  .array(z.tuple([z.number().int().positive(), z.number().nonnegative()]))
  .max(1000);

/** Tracks longer than this resume where they were left (phase-4 §4.4). */
export const RESUME_MIN_MS = 20 * 60_000;
/** Left in the first seconds or the last ones, a track starts from the top next time. */
const RESUME_FROM_S = 10;
const RESUME_END_S = 30;
/** Resume positions kept; the oldest go first. */
const RESUME_MAX = 200;
/** A pause this long is a break: the listening-time reminder starts counting again. */
export const BREAK_MS = 10 * 60_000;

export interface PlayerDeps {
  load(p: EventPayload<'player.load'>): void;
  next(p: EventPayload<'player.next'>): void;
  output(p: EventPayload<'player.output'>): void;
  publish(s: QueueSnapshot): void;
  saveQueue(s: q.QueueState): void;
  saveDeck(d: DeckMemo): void;
  notify(n: EventPayload<'app.notice'>): void;
  clearManualOnActivate(): boolean;
  volumeCap(): number;
  bufferCapMb(): number;
  /** Crossfade, gapless and skip silence (phase-4 §4.1). */
  joinSettings(): JoinSettings;
  /**
   * From the library: duration_ms when known, whether seeks in its format are approximate, what
   * OS media controls show, the normalization gain, the album position and the silence offsets.
   */
  playback(trackId: number): Playback;
  now(): number;
  rng: q.Rng;
  /** A listen ended that lasted long enough to be history (ADR-260). */
  listened(l: Listen): void;
  /** Runs `fn` in `ms`; the returned function cancels it. */
  schedule(ms: number, fn: () => void): () => void;
  /** The sleep timer ran out: the engine fades out and pauses, or calls a fade off (null). */
  sleep(p: EventPayload<'player.sleep'>): void;
  saveResume(entries: [number, number][]): void;
  /** Minutes of listening before a break is suggested; 0 is off (security.md §8). */
  breakMinutes(): number;
  /** Why a track couldn't play, when main knows (a fallback format without ffmpeg): a notice key. */
  whyUnplayable(trackId: number): string | null;
}

/** Consecutive unplayable tracks before auto-advance gives up. */
const MAX_FAILURES = 3;

export class Player {
  private queue = q.emptyQueue();
  private seq = 0;
  private deck = { trackId: null as number | null, position: 0, at: 0, playing: false };
  private volume = 1;
  private muted = false;
  private resumeOnReady = false;
  /** The track loaded when the engine crashed twice in a row: it isn't loaded again. */
  private skipOnReady: number | null = null;
  private failures = 0;
  /** False until the engine page has loaded, and again after it dies. */
  private engineUp = false;
  /** The step a finished track takes, computed once per queue state so a reshuffle is stable. */
  private pending: { from: q.QueueState; step: q.Step } | null = null;
  /** The `next` the engine last got, as JSON, to send only changes. */
  private sentNext = '';
  /** The `next` item the engine last got: its gain is the one it plays at once it advances. */
  private told: Next | null = null;
  /**
   * The current track's gain as the engine plays it. Fixed at load, so an analysis landing
   * mid-track doesn't move the volume; a normalization setting re-reads it (ADR-237).
   */
  private gain: { trackId: number; db: number } | null = null;
  /** Playback speed as the engine last reported it: kept through an engine restart. */
  private speed = 1;
  /** The sleep timer (phase-4 §4.4), and how to cancel its countdown. */
  private sleepFor: Sleep | null = null;
  private cancelSleep: (() => void) | null = null;
  /** While the sleep fade runs (epoch ms), a command that moves on calls it off. */
  private fadeUntil = 0;
  /** Where long tracks were left, in seconds (phase-4 §4.4). */
  private readonly resume = new Map<number, number>();
  /** Listening time since the last break (security.md §8), and since when it is counted. */
  private readonly ears = { ms: 0, since: 0, playing: false };

  /** The current listen: what becomes a play, a skip and history (ADR-260). */
  private readonly listens: ListenClock;

  constructor(private readonly deps: PlayerDeps) {
    this.listens = new ListenClock(
      () => deps.now(),
      (l) => {
        deps.listened(l);
      },
    );
  }

  /** Session restore: everything comes back, always paused (architecture.md §8). */
  restore(
    queue: q.QueueState | null,
    deck: DeckMemo | null,
    resume: readonly [number, number][] | null = null,
  ): void {
    for (const [id, at] of resume ?? []) this.resume.set(id, at);
    if (queue && q.isConsistent(queue)) this.queue = queue;
    if (!deck) return;
    this.volume = deck.volume;
    this.muted = deck.muted;
    if (deck.trackId !== null && deck.trackId === this.queue.current?.trackId)
      this.deck.position = deck.position;
  }

  /** Saves the deck now, with the extrapolated position (on quit). */
  persist(): void {
    this.saveDeck();
  }

  /** Quit: the listen so far goes into the history; leaving the app is not a skip. */
  endListen(): void {
    this.listens.end(false);
  }

  /** The system goes to sleep (`asleep`) or wakes: time asleep is not listening (ADR-260). */
  sleep(asleep: boolean): void {
    this.listens.tick(asleep ? null : this.deck.trackId, !asleep && this.deck.playing);
  }

  snapshot(): QueueSnapshot {
    return { ...q.snapshot(this.queue, UP_NEXT_LIMIT), sleep: this.sleepFor };
  }

  upNext(
    section: 'manual' | 'upcoming',
    offset: number,
    limit: number,
  ): ReturnType<typeof q.upNext> {
    return q.upNext(this.queue, section, offset, limit);
  }

  /** What "save as playlist" saves (ADR-077). */
  upNextTracks(): number[] {
    return q.upNextTracks(this.queue);
  }

  /** The current track, for the tray and taskbar (phase-5 §5.1). */
  get currentTrack(): number | null {
    return this.queue.current?.trackId ?? null;
  }

  /** Whether the deck plays, as the engine last reported it. */
  get playing(): boolean {
    return this.deck.playing;
  }

  /** Seconds into the current track, extrapolated from the last report while playing. */
  position(): number {
    const d = this.deck;
    const running = d.playing && this.engineUp;
    // Media time runs at the playback speed.
    return running ? d.position + ((this.deps.now() - d.at) / 1000) * this.speed : d.position;
  }

  /**
   * A (re)loaded engine gets the output state and the current track. It plays if it was
   * playing before a single crash, or if a command asked to play while it was not up yet
   * (a cold-start `--next`, a click during crash recovery).
   */
  engineReady(): void {
    this.engineUp = true;
    this.sendOutput(true);
    const crashed = this.skipOnReady;
    this.skipOnReady = null;
    // It crashed again with this track loaded, which may be what crashes it (a damaged or hostile
    // file): the new engine never gets it; the next waits, paused (ADR-584). A track chosen
    // since is loaded as usual.
    if (crashed !== null && crashed === this.deck.trackId) {
      this.resumeOnReady = false;
      const step = q.next(this.queue, { auto: false, rng: this.deps.rng });
      this.setQueue(step.state, false);
      this.load(step.state.current?.trackId ?? null, 0, false);
      return;
    }
    const play = this.resumeOnReady || this.deck.playing;
    this.resumeOnReady = false;
    this.load(this.queue.current?.trackId ?? null, this.deck.position, play);
  }

  /**
   * The engine died. A second crash within 60 s (`repeated`) stays paused, and the track it had
   * loaded is skipped.
   */
  engineGone(repeated: boolean): void {
    const { playing, trackId } = this.deck;
    this.deck = { ...this.deck, position: this.position(), playing: false };
    this.listens.tick(null, false);
    this.engineUp = false;
    this.resumeOnReady = playing && trackId !== null && !repeated;
    this.skipOnReady = repeated ? trackId : null;
  }

  report(r: DeckReport): void {
    const { state } = r;
    const outputChanged = state.volume !== this.volume || state.muted !== this.muted;
    this.volume = state.volume;
    this.muted = state.muted;
    this.speed = state.speed;
    this.hear(state.playing && r.event !== 'error');
    // Reports for an earlier load (a track that ended just as the user skipped) are stale.
    if (r.seq !== this.seq) {
      if (outputChanged) this.saveDeck();
      return;
    }
    const intended = this.deck.playing;
    // Before and after the step this report causes: time goes to the listen it was heard in.
    const heard = state.playing && r.event !== 'error';
    this.listens.tick(state.trackId, heard);
    this.deck = {
      trackId: state.trackId,
      position: state.position,
      at: this.deps.now(),
      // A failed load is not playing, whatever the element's paused flag says.
      playing: state.playing && r.event !== 'error',
    };
    this.saveDeck();
    if (r.event === 'ended') this.ended();
    else if (r.event === 'advanced') this.advanced(state.trackId);
    else if (r.event === 'error') this.failed(intended);
    else if (r.event === 'started') this.failures = 0;
    this.listens.tick(state.trackId, heard);
  }

  /**
   * The engine joined into the `next` it was given (ADR-220). Both sides count the advance as a
   * new `seq`, so the engine's next reports (an error on the new track) are current before
   * `player.next` reaches it. The queue takes the same step and the engine gets what follows.
   * If the queue changed in between, main's track wins and is loaded, a `seq` further on, so
   * reports about the wrong track are stale.
   */
  private advanced(trackId: number | null): void {
    this.seq += 1;
    const step = this.nextStep();
    if (trackId === null || upcomingId(step) !== trackId) {
      this.apply(step);
      return;
    }
    if (this.told?.item.trackId === trackId) this.gain = { trackId, db: this.told.item.gainDb };
    // It started where it was left, if it was (`upcoming`).
    if (this.resume.delete(trackId)) this.saveResume();
    this.listens.end(false);
    this.listens.begin(trackId, this.deps.playback(trackId).durationMs);
    this.setQueue(step.state, false);
    this.sendNext(true);
  }

  /**
   * A setting that changes how tracks join (crossfade, gapless, skip silence) or how loud they
   * play (normalization): the engine hears what follows, and the playing track's gain, again.
   */
  playbackSettingsChanged(): void {
    this.gain = null;
    this.sendNext();
  }

  /** The current track's gain: pinned once read (see `gain`). */
  private gainOf(trackId: number): number {
    if (this.gain?.trackId !== trackId)
      this.gain = { trackId, db: this.deps.playback(trackId).gainDb };
    return this.gain.db;
  }

  private nextStep(): q.Step {
    if (this.pending?.from !== this.queue)
      this.pending = {
        from: this.queue,
        step: q.next(this.queue, { auto: true, rng: this.deps.rng }),
      };
    return this.pending.step;
  }

  /**
   * What follows the current track and how they join, or null at the end of the queue or when
   * the sleep timer stops after this track. A long track left midway starts where it was, unless
   * it joins gaplessly, which plays exactly as recorded.
   */
  private upcoming(): Next | null {
    const cur = this.queue.current?.trackId;
    const id = upcomingId(this.nextStep());
    if (cur === undefined || id === null || this.afterTrack) return null;
    const { album: _a, silence: _s, ...item } = this.deps.playback(id);
    const join = joinFor(this.deps.playback(cur), this.deps.playback(id), this.deps.joinSettings());
    const left = this.resume.get(id);
    return {
      item: { trackId: id, ...item },
      ...join,
      ...(left !== undefined && join.join !== 'gapless' ? { inAt: left } : {}),
    };
  }

  /** The current track ended with nothing joined: the next step, or a stop for the sleep timer. */
  private ended(): void {
    const step = this.nextStep();
    if (!this.afterTrack) {
      this.apply(step);
      return;
    }
    // The next track waits, paused at its start.
    this.sleepFor = null;
    this.apply({ state: step.state, action: step.action === 'none' ? 'none' : 'stop' });
    this.deps.publish(this.snapshot());
  }

  /** The sleep timer stops after the current track. */
  private get afterTrack(): boolean {
    return this.sleepFor !== null && 'endOfTrack' in this.sleepFor;
  }

  /**
   * The sleep timer (phase-4 §4.4): in `minutes` the mix fades out over its last
   * SLEEP_FADE_SECONDS and pauses; `track` stops at the end of the current track; null is off.
   */
  setSleep(s: { minutes: number } | 'track' | null): void {
    this.cancelSleep?.();
    this.cancelSleep = null;
    if (s === null) this.sleepFor = null;
    else if (s === 'track') this.sleepFor = { endOfTrack: true };
    else {
      const ms = s.minutes * 60_000;
      this.sleepFor = { at: this.deps.now() + ms };
      this.cancelSleep = this.deps.schedule(Math.max(0, ms - SLEEP_FADE_SECONDS * 1000), () => {
        this.cancelSleep = null;
        this.sleepFor = null;
        if (this.deck.playing) {
          this.fadeUntil = this.deps.now() + SLEEP_FADE_SECONDS * 1000;
          this.deps.sleep({ fade: SLEEP_FADE_SECONDS });
        }
        this.deps.publish(this.snapshot());
      });
    }
    this.deps.publish(this.snapshot());
    this.sendNext(); // after this track, nothing follows
  }

  /** The output device changed (security.md §8): the volume comes back at most `max`. */
  deviceChanged(max: number): void {
    if (this.volume <= max) return;
    this.volume = max;
    if (this.engineUp) this.sendOutput();
    this.saveDeck();
    this.deps.notify({
      level: 'info',
      messageKey: 'notice.hearing.deviceVolume',
      params: { percent: Math.round(max * 100) },
    });
  }

  /** `fresh`: a new engine, which also gets the speed; otherwise its own speed stands. */
  private sendOutput(fresh = false): void {
    this.deps.output({
      volume: this.volume,
      muted: this.muted,
      cap: this.deps.volumeCap(),
      bufferCapMb: this.deps.bufferCapMb(),
      ...(fresh ? { speed: this.speed } : {}),
    });
  }

  /**
   * Counts listening time (security.md §8): a pause of BREAK_MS is a break; after
   * `breakMinutes` without one, a notice suggests one and the count starts again.
   */
  private hear(playing: boolean): void {
    const now = this.deps.now();
    const e = this.ears;
    if (e.playing) e.ms += now - e.since;
    else if (playing && now - e.since >= BREAK_MS) e.ms = 0;
    if (e.playing || playing) e.since = now;
    e.playing = playing;
    const limit = this.deps.breakMinutes() * 60_000;
    if (limit > 0 && e.ms >= limit) {
      this.deps.notify({
        level: 'info',
        messageKey: 'notice.hearing.break',
        params: { minutes: Math.round(e.ms / 60_000) },
      });
      e.ms = 0;
    }
  }

  /** A long track left midway is remembered; one finished, or barely started, is forgotten. */
  private remember(trackId: number, at: number): void {
    const ms = this.deps.playback(trackId).durationMs;
    const had = this.resume.delete(trackId);
    const midway =
      ms !== null && ms > RESUME_MIN_MS && at >= RESUME_FROM_S && at < ms / 1000 - RESUME_END_S;
    if (midway) this.resume.set(trackId, at);
    for (const id of this.resume.keys()) {
      if (this.resume.size <= RESUME_MAX) break;
      this.resume.delete(id);
    }
    if (midway || had) this.saveResume();
  }

  private saveResume(): void {
    this.deps.saveResume([...this.resume]);
  }

  /** Tells the engine what follows its current track, when that changed (or `force`). */
  private sendNext(force = false): void {
    const trackId = this.queue.current?.trackId;
    if (!this.engineUp || trackId === undefined || trackId !== this.deck.trackId) return;
    const next = this.upcoming();
    const gainDb = this.gainOf(trackId);
    const json = JSON.stringify([trackId, gainDb, next]);
    if (!force && json === this.sentNext) return;
    this.sentNext = json;
    this.told = next;
    this.deps.next({ seq: this.seq, trackId, gainDb, next });
  }

  /**
   * An unplayable track: say so once per run, and skip it only if it was meant to be playing.
   * After MAX_FAILURES in a row it stops on the failed track, whatever the repeat mode; only
   * audio actually flowing (`started`) or a user command resets the count.
   */
  private failed(intended: boolean): void {
    this.failures += 1;
    if (this.failures === 1) {
      const id = this.deck.trackId;
      const why = id === null ? null : this.deps.whyUnplayable(id);
      this.deps.notify({ level: 'warning', messageKey: why ?? 'notice.player.unplayable' });
    }
    if (!intended || this.failures >= MAX_FAILURES) return;
    this.apply(q.next(this.queue, { auto: false, rng: this.deps.rng }));
  }

  // Commands (architecture.md §5, §8).

  activate(source: ContextSource, trackIds: readonly number[], index: number): void {
    const opts = { clearManual: this.deps.clearManualOnActivate(), rng: this.deps.rng };
    this.failures = 0;
    const state = q.activate(this.queue, source, trackIds, index, opts);
    this.apply({ state, action: 'play' }, true);
  }

  next(): void {
    this.failures = 0;
    this.apply(q.next(this.queue, { auto: false, rng: this.deps.rng }), true);
  }

  previous(): void {
    this.failures = 0;
    this.apply(q.previous(this.queue, this.position()), true);
  }

  shuffle(on: boolean | undefined): void {
    this.setQueue(q.setShuffle(this.queue, on ?? !this.queue.shuffle, this.deps.rng));
  }

  repeat(mode: Repeat | undefined): void {
    this.setQueue(q.setRepeat(this.queue, mode));
  }

  enqueue(trackIds: readonly number[], front: boolean): void {
    const s = front ? q.playNext(this.queue, trackIds) : q.addToQueue(this.queue, trackIds);
    if (s.current) {
      this.setQueue(s);
      return;
    }
    // Nothing loaded yet: load the first queued track, paused.
    const step = q.next(s, { auto: false, rng: this.deps.rng });
    this.setQueue(step.state);
    this.load(step.state.current?.trackId ?? null, 0, false);
  }

  remove(keys: readonly string[]): void {
    this.setQueue(q.remove(this.queue, keys));
  }

  move(keys: readonly string[], target: { key: string; position: 'before' | 'after' }): void {
    this.setQueue(q.move(this.queue, keys, target));
  }

  clear(): void {
    this.setQueue(q.clear(this.queue));
  }

  /** Library removal (1.1 calls this): dropped from the queue; a playing track finishes. */
  dropTracks(trackIds: ReadonlySet<number>): void {
    this.setQueue(q.dropTracks(this.queue, trackIds));
  }

  /** `user`: a command moved on, so leaving the current track early is a skip (ADR-260). */
  private apply({ state, action }: q.Step, user = false): void {
    const id = state.current?.trackId ?? null;
    // Moving on during the sleep fade calls it off.
    if (user && this.deps.now() < this.fadeUntil) {
      this.fadeUntil = 0;
      this.deps.sleep({ fade: null });
    }
    if (action !== 'none') this.listens.end(user && id !== this.listens.trackId);
    this.setQueue(state);
    if (action === 'play' || action === 'restart') this.load(id, 0, true);
    else if (action === 'stop') this.load(id, 0, false);
  }

  private load(trackId: number | null, position: number, play: boolean): void {
    this.seq += 1;
    // A long track left midway is remembered; one started from the top resumes (phase-4 §4.4).
    const leaving = this.deck.trackId;
    if (leaving !== null && leaving !== trackId) this.remember(leaving, this.position());
    const left = trackId === null || position > 0 ? undefined : this.resume.get(trackId);
    if (left !== undefined && trackId !== null) {
      position = left;
      this.resume.delete(trackId);
      this.saveResume();
    }
    const known = trackId === null ? null : this.deps.playback(trackId);
    // A reload of the same track (engine restart) goes on with its listen.
    if (trackId !== this.listens.trackId) {
      this.listens.end(false);
      if (trackId !== null) this.listens.begin(trackId, known?.durationMs ?? null);
    }
    // Skip silence: a track started from the top starts where its sound does (ADR-224).
    if (position === 0 && known && this.deps.joinSettings().skipSilence) position = startOf(known);
    this.deck = { trackId, position, at: this.deps.now(), playing: play };
    // Until the engine is up, engineReady sends the latest of these instead.
    if (!this.engineUp) return;
    const next = trackId === null ? null : this.upcoming();
    const gainDb = known?.gainDb ?? 0;
    this.gain = trackId === null ? null : { trackId, db: gainDb };
    this.sentNext = JSON.stringify([trackId, gainDb, next]);
    this.told = next;
    this.deps.load({
      seq: this.seq,
      trackId,
      position,
      play,
      durationMs: known?.durationMs ?? null,
      approximateSeek: known?.approximateSeek ?? false,
      meta: known?.meta ?? null,
      gainDb,
      next,
    });
    this.saveDeck();
  }

  /** A new queue state; the engine hears if what follows changed (unless a load follows). */
  private setQueue(s: q.QueueState, tellEngine = true): void {
    if (s === this.queue) return;
    this.queue = s;
    this.deps.saveQueue(s);
    this.deps.publish(this.snapshot());
    if (tellEngine) this.sendNext();
  }

  private saveDeck(): void {
    this.deps.saveDeck({
      trackId: this.deck.trackId,
      position: this.position(),
      volume: this.volume,
      muted: this.muted,
    });
  }
}

/** The track a step plays, or null when it stops. */
function upcomingId(step: q.Step): number | null {
  const play = step.action === 'play' || step.action === 'restart';
  return play ? (step.state.current?.trackId ?? null) : null;
}

/** Main-target player commands; transport commands go straight to the engine (ADR-040). */
export function registerPlayerCommands(player: Player): void {
  onMainCommand('playback.playTrack', ({ trackId }) => {
    player.activate({ kind: 'tracks', name: '' }, [trackId], 0);
  });
  onMainCommand('queue.playContext', ({ source, trackIds, index }) => {
    player.activate(source, trackIds, index);
  });
  onMainCommand('queue.next', () => {
    player.next();
  });
  onMainCommand('queue.previous', () => {
    player.previous();
  });
  onMainCommand('queue.playNext', ({ trackIds }) => {
    player.enqueue(trackIds, true);
  });
  onMainCommand('queue.add', ({ trackIds }) => {
    player.enqueue(trackIds, false);
  });
  onMainCommand('queue.remove', ({ keys }) => {
    player.remove(keys);
  });
  onMainCommand('queue.move', ({ keys, target }) => {
    player.move(keys, target);
  });
  onMainCommand('queue.clear', () => {
    player.clear();
  });
  onMainCommand('player.shuffle', ({ on }) => {
    player.shuffle(on);
  });
  onMainCommand('player.repeat', ({ mode }) => {
    player.repeat(mode);
  });
  onMainCommand('player.sleep', ({ minutes }) => {
    player.setSleep({ minutes });
  });
  onMainCommand('player.sleepAfterTrack', () => {
    player.setSleep('track');
  });
  onMainCommand('player.sleepOff', () => {
    player.setSleep(null);
  });
}
