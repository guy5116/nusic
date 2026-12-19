import { describe, expect, it } from 'vitest';
import type { EventPayload } from '../../shared/ipc/contract';
import type { DeckState } from '../../shared/player';
import type { JoinSettings } from './join';
import { isPlay, type Listen } from './listens';
import { Player, type PlayerDeps } from './player';
import type { QueueState } from './queue';

function setup(ready = true) {
  let now = 1_000;
  const loads: EventPayload<'player.load'>[] = [];
  const nexts: EventPayload<'player.next'>[] = [];
  const notices: string[] = [];
  const join: JoinSettings = { crossfadeSeconds: 0, gapless: 'album', skipSilence: false };
  /** Normalization gains by track, in dB; 0 when absent. */
  const gains = new Map<number, number>();
  let saved: QueueState | null = null;
  const listens: Listen[] = [];
  const timers: { ms: number; fn: () => void; off: boolean }[] = [];
  const fades: (number | null)[] = [];
  let resume: [number, number][] = [];
  const ears = { minutes: 0 };
  const deps: PlayerDeps = {
    load: (p) => loads.push(p),
    next: (p) => nexts.push(p),
    output: () => undefined,
    publish: () => undefined,
    saveQueue: (s) => {
      saved = s;
    },
    saveDeck: () => undefined,
    notify: (n) => notices.push(n.messageKey),
    clearManualOnActivate: () => false,
    volumeCap: () => 1,
    bufferCapMb: () => 300,
    joinSettings: () => join,
    // Tracks 1–3 are album 10 in order; 4 has silence at both ends (4.2's offsets); 9 is long.
    playback: (id) => ({
      durationMs: id === 1 ? 180_024 : id === 9 ? 3_600_000 : null,
      approximateSeek: id === 1,
      meta: id === 1 ? { title: 'One', artist: 'Ana', album: 'A', art: null } : null,
      album: id <= 3 ? { id: 10, disc: 1, track: id } : null,
      silence: id === 4 ? { startMs: 1_500, endMs: 170_000 } : null,
      gainDb: gains.get(id) ?? 0,
    }),
    now: () => now,
    rng: () => 0.5,
    listened: (l) => listens.push(l),
    schedule: (ms, fn) => {
      const t = { ms, fn, off: false };
      timers.push(t);
      return () => {
        t.off = true;
      };
    },
    sleep: (p) => fades.push(p.fade),
    saveResume: (e) => {
      resume = e;
    },
    breakMinutes: () => ears.minutes,
    whyUnplayable: (id) => (id === 5 ? 'notice.player.needsFfmpeg' : null),
  };
  const player = new Player(deps);
  if (ready) player.engineReady();
  const last = () =>
    loads.at(-1) ?? {
      seq: -1,
      trackId: null,
      position: 0,
      play: false,
      durationMs: null,
      approximateSeek: false,
      meta: null,
      gainDb: 0,
      next: null,
    };
  const state = (over: Partial<DeckState> = {}): DeckState => ({
    trackId: last().trackId,
    playing: true,
    position: 0,
    duration: 100,
    volume: 1,
    muted: false,
    approximate: false,
    speed: 1,
    loop: null,
    ...over,
  });
  return {
    player,
    loads,
    nexts,
    join,
    gains,
    notices,
    listens,
    last,
    state,
    saved: () => saved,
    tick: (ms: number) => (now += ms),
    timers,
    fades,
    resume: () => resume,
    ears,
  };
}

const album = { kind: 'album', name: 'A' } as const;

describe('Player', () => {
  it('advances when the current load ends and ignores stale reports', () => {
    const t = setup();
    t.player.activate(album, [1, 2, 3], 0);
    expect(t.last()).toMatchObject({ trackId: 1, play: true });
    const first = t.last().seq;
    t.player.next();
    // The first track's "ended" arrives after the user already skipped: ignored.
    t.player.report({ event: 'ended', seq: first, state: t.state({ playing: false }) });
    expect(t.last().trackId).toBe(2);
    t.player.report({ event: 'ended', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.last().trackId).toBe(3);
  });

  it('previous restarts after 3 s using the extrapolated position', () => {
    const t = setup();
    t.player.activate(album, [1, 2], 0);
    t.player.next();
    t.player.report({ event: 'state', seq: t.last().seq, state: t.state({ position: 1 }) });
    t.tick(2_500);
    t.player.previous();
    expect(t.last()).toMatchObject({ trackId: 2, position: 0, play: true });
    t.player.previous();
    expect(t.last().trackId).toBe(1);
  });

  it('after an engine crash resumes once at the extrapolated position; a second crash stays paused', () => {
    const t = setup();
    t.player.activate(album, [1, 2, 3], 0);
    t.player.report({ event: 'state', seq: t.last().seq, state: t.state({ position: 10 }) });
    t.tick(4_000);
    t.player.engineGone(false);
    t.player.engineReady();
    expect(t.last()).toMatchObject({ trackId: 1, position: 14, play: true });
    // Again with track 1 loaded: it may be what crashes the engine, so it isn't loaded again
    // (ADR-584). Each further crash in a row skips on.
    t.player.engineGone(true);
    t.player.engineReady();
    expect(t.last()).toMatchObject({ trackId: 2, position: 0, play: false });
    expect(t.player.currentTrack).toBe(2);
    t.player.engineGone(true);
    t.player.engineReady();
    expect(t.last()).toMatchObject({ trackId: 3, play: false });
  });

  it('restores a saved session paused', () => {
    const a = setup();
    a.player.activate(album, [1, 2, 3], 1);
    const b = setup(false);
    b.player.restore(a.saved(), { trackId: 2, position: 42, volume: 0.5, muted: false });
    b.player.engineReady();
    expect(b.last()).toMatchObject({ trackId: 2, position: 42, play: false });
    expect(b.player.snapshot().upcoming.map((e) => e.trackId)).toEqual([3]);
  });

  it('skips an unplayable track while playing, gives up after three, and never skips while paused', () => {
    const t = setup();
    t.player.activate(album, [1, 2, 3, 4, 5], 0);
    for (let i = 0; i < 3; i++)
      t.player.report({ event: 'error', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.last().trackId).toBe(3);
    expect(t.notices).toHaveLength(1);

    const p = setup();
    p.player.enqueue([7, 8], false); // loads 7 paused
    p.player.report({ event: 'error', seq: p.last().seq, state: p.state({ playing: false }) });
    expect(p.last()).toMatchObject({ trackId: 7, play: false });
  });

  it('stops after three failures even with repeat-all, replaying the real engine sequence', () => {
    const t = setup();
    t.player.repeat('all');
    t.player.activate(album, [1, 2, 3, 4], 0);
    // The engine reports `play` (playing: true) as soon as play() is called, then the load fails.
    for (let i = 0; i < 50; i++) {
      const { seq } = t.last();
      t.player.report({ event: 'state', seq, state: t.state() });
      t.player.report({ event: 'error', seq, state: t.state() });
    }
    expect(t.loads.map((l) => l.trackId)).toEqual([null, 1, 2, 3]); // null: the empty startup load
    expect(t.notices).toHaveLength(1);
    // Given up: nothing is playing, so the position stands still.
    const at = t.player.position();
    t.tick(5_000);
    expect(t.player.position()).toBe(at);
    // Audio actually flowing resets the count; so does the user moving on.
    t.player.next();
    t.player.report({ event: 'started', seq: t.last().seq, state: t.state() });
    t.player.report({ event: 'error', seq: t.last().seq, state: t.state() });
    expect(t.last().trackId).toBe(1);
  });

  it('holds loads until the engine is up and keeps the play intent', () => {
    const t = setup(false);
    t.player.activate(album, [1, 2], 0); // e.g. a cold-start command before the engine loaded
    expect(t.loads).toEqual([]);
    t.player.engineReady();
    // The library's duration (ADR-018) and the OS media metadata (ADR-007) go along; unknown
    // tracks send null.
    expect(t.loads).toEqual([
      expect.objectContaining({
        trackId: 1,
        position: 0,
        play: true,
        durationMs: 180_024,
        approximateSeek: true,
        meta: { title: 'One', artist: 'Ana', album: 'A', art: null },
      }),
    ]);

    // During crash recovery a click on next is not lost either.
    t.player.engineGone(true);
    t.player.next();
    expect(t.loads).toHaveLength(1);
    t.player.engineReady();
    expect(t.last()).toMatchObject({
      trackId: 2,
      position: 0,
      play: true,
      durationMs: null,
      approximateSeek: false,
      meta: null,
    });
  });

  it('end of context stops on the last track at 0', () => {
    const t = setup();
    t.player.activate(album, [1], 0);
    t.player.report({ event: 'ended', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.last()).toMatchObject({ trackId: 1, position: 0, play: false });
  });

  it('tells the engine what follows and how it joins, and follows it when it advances', () => {
    const t = setup();
    t.player.activate(album, [1, 2, 4, 3], 0);
    // 1 → 2 is the album in order: gapless.
    expect(t.last()).toMatchObject({
      trackId: 1,
      next: { item: { trackId: 2 }, join: 'gapless', fade: 0, outAt: null, inAt: 0 },
    });
    const seq = t.last().seq;
    t.player.report({ event: 'advanced', seq, state: t.state({ trackId: 2, position: 0.1 }) });
    // No new load: the engine is already playing 2. It gets a new seq and what follows.
    expect(t.last().trackId).toBe(1);
    expect(t.player.snapshot().current).toBe(2);
    expect(t.nexts.at(-1)).toMatchObject({
      seq: seq + 1,
      trackId: 2,
      next: { item: { trackId: 4 }, join: 'cut' },
    });
    // Reports carry the new seq; one for the old one is stale.
    t.player.report({ event: 'ended', seq, state: t.state({ trackId: 2, playing: false }) });
    expect(t.player.snapshot().current).toBe(2);
    // The engine counts the advance too: a report before `player.next` arrives is current.
    t.player.report({
      event: 'state',
      seq: seq + 1,
      state: t.state({ trackId: 2, position: 7, playing: false }),
    });
    expect(t.player.position()).toBe(7);

    // A setting change re-sends; skip silence trims both sides outside gapless runs.
    t.join.crossfadeSeconds = 4;
    t.join.skipSilence = true;
    t.player.playbackSettingsChanged();
    expect(t.nexts.at(-1)).toMatchObject({
      trackId: 2,
      next: { item: { trackId: 4 }, join: 'crossfade', fade: 4, outAt: null, inAt: 1.5 },
    });
    const sent = t.nexts.length;
    t.player.playbackSettingsChanged();
    expect(t.nexts).toHaveLength(sent); // unchanged: nothing sent
    t.player.report({ event: 'advanced', seq: seq + 1, state: t.state({ trackId: 4 }) });
    // 4 → 3 crosses albums: a crossfade, out where 4's trailing silence starts.
    expect(t.nexts.at(-1)).toMatchObject({
      trackId: 4,
      next: { item: { trackId: 3 }, join: 'crossfade', outAt: 170, inAt: 0 },
    });

    // A queue change while 4 plays re-sends what follows.
    t.player.enqueue([1], true);
    expect(t.nexts.at(-1)).toMatchObject({ trackId: 4, next: { item: { trackId: 1 } } });
  });

  it('sends each track’s gain with it, and keeps the playing track’s until a setting changes', () => {
    const t = setup();
    t.gains.set(1, -6).set(2, 3);
    t.player.activate(album, [1, 2], 0);
    expect(t.last()).toMatchObject({
      trackId: 1,
      gainDb: -6,
      next: { item: { trackId: 2, gainDb: 3 } },
    });
    // Analyses land mid-track: what follows picks them up; the playing track keeps its level.
    t.gains.set(1, -2).set(3, 2);
    t.player.enqueue([3], true);
    expect(t.nexts.at(-1)).toMatchObject({
      trackId: 1,
      gainDb: -6,
      next: { item: { trackId: 3, gainDb: 2 } },
    });
    // The engine advances into 3 at the gain it was told, whatever the library says since.
    t.gains.set(3, 4);
    t.player.report({ event: 'advanced', seq: t.last().seq, state: t.state({ trackId: 3 }) });
    expect(t.nexts.at(-1)).toMatchObject({ trackId: 3, gainDb: 2 });
    // A normalization setting re-reads it.
    t.player.playbackSettingsChanged();
    expect(t.nexts.at(-1)).toMatchObject({ trackId: 3, gainDb: 4 });
  });

  it('loads the queue’s track when the engine advanced into another one', () => {
    const t = setup();
    t.player.activate(album, [1, 2, 3], 0);
    const seq = t.last().seq;
    t.player.report({ event: 'advanced', seq, state: t.state({ trackId: 3 }) });
    expect(t.last()).toMatchObject({ trackId: 2, play: true, seq: seq + 2 });
    // The engine's reports about 3, counted one on, are stale.
    t.player.report({ event: 'ended', seq: seq + 1, state: t.state({ trackId: 3 }) });
    expect(t.last()).toMatchObject({ trackId: 2, seq: seq + 2 });
  });

  it('a reshuffled repeat-all cycle plays the track the engine was told about', () => {
    const t = setup();
    t.player.repeat('all');
    t.player.shuffle(true);
    t.player.activate(album, [1, 2, 3, 5, 6], 0);
    for (let i = 0; i < 4; i++) {
      const next = t.nexts.at(-1)?.next ?? t.last().next;
      t.player.report({
        event: 'advanced',
        seq: t.nexts.at(-1)?.seq ?? t.last().seq,
        state: t.state({ trackId: next?.item.trackId ?? null }),
      });
    }
    // The end of the cycle: what the engine was told is what plays, though a reshuffle follows.
    const told = t.nexts.at(-1)?.next?.item.trackId;
    t.player.report({
      event: 'advanced',
      seq: t.nexts.at(-1)?.seq ?? -1,
      state: t.state({ trackId: told ?? null }),
    });
    expect(t.player.snapshot().current).toBe(told);
    expect(t.loads.filter((l) => l.trackId !== null)).toHaveLength(1);
  });

  it('skip silence starts a track from the top where its sound starts', () => {
    const t = setup();
    t.join.skipSilence = true;
    t.player.activate(album, [4], 0);
    expect(t.last()).toMatchObject({ trackId: 4, position: 1.5, next: null });
  });
});

describe('listens (ADR-260)', () => {
  /** The engine says the loaded track is playing (or not) now. */
  const heard = (t: ReturnType<typeof setup>, playing = true): void => {
    t.player.report({ event: 'state', seq: t.last().seq, state: t.state({ playing }) });
  };

  it('counts a play at 30 s or half a short track, pauses excluded, at the track change', () => {
    const t = setup();
    t.player.activate(album, [2, 3, 1], 0); // 2 and 3: length unknown
    heard(t);
    t.tick(20_000);
    heard(t, false); // paused
    t.tick(600_000);
    heard(t);
    t.tick(10_000);
    expect(t.listens).toEqual([]); // nothing until the listen ends
    t.player.report({ event: 'ended', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.listens).toEqual([
      { trackId: 2, startedAt: 1_000, msListened: 30_000, completed: true, skipped: false },
    ]);
    // Track 3: 29 s and gone by itself is neither a play nor a skip, but history.
    heard(t);
    t.tick(29_000);
    t.player.report({ event: 'ended', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.listens[1]).toMatchObject({ trackId: 3, completed: false, skipped: false });
    // Track 1 (180 s): half is 90 s, past 30 s anyway.
    heard(t);
    t.tick(30_000);
    t.player.endListen(); // quit
    expect(t.listens[2]).toMatchObject({ trackId: 1, msListened: 30_000, completed: true });
  });

  it('a skip is leaving for another track after 2 s and before it counted', () => {
    const t = setup();
    t.player.activate(album, [2, 3, 4, 5], 0);
    heard(t);
    t.tick(1_500);
    t.player.next(); // under 2 s: no trace
    heard(t);
    t.tick(12_000);
    t.player.next(); // a skip of 3
    heard(t);
    t.tick(12_000);
    t.player.activate(album, [4, 5], 0); // the same track again: not leaving it
    heard(t);
    t.tick(40_000);
    t.player.next(); // already a play
    expect(t.listens.map((l) => [l.trackId, l.completed, l.skipped])).toEqual([
      [3, false, true],
      [4, false, false],
      [4, true, false],
    ]);
  });

  it('repeat one and Previous after 3 s start a new listen of the same track', () => {
    const t = setup();
    t.player.activate(album, [2, 3], 0);
    t.player.repeat('one');
    heard(t);
    t.tick(40_000);
    t.player.report({ event: 'ended', seq: t.last().seq, state: t.state({ playing: false }) });
    heard(t);
    t.tick(10_000);
    t.player.previous(); // a restart, not a skip
    expect(t.listens.map((l) => [l.trackId, l.completed, l.skipped])).toEqual([
      [2, true, false],
      [2, false, false],
    ]);
  });

  it('a join into the next track ends the listen; an engine restart continues it', () => {
    const t = setup();
    t.player.activate(album, [1, 2, 3], 0);
    heard(t);
    t.tick(5_000);
    t.player.engineGone(false);
    t.tick(60_000); // the engine is away: no time
    t.player.engineReady();
    heard(t);
    t.tick(30_000);
    t.player.report({ event: 'advanced', seq: t.last().seq, state: t.state({ trackId: 2 }) });
    expect(t.listens).toEqual([
      { trackId: 1, startedAt: 1_000, msListened: 35_000, completed: true, skipped: false },
    ]);
    t.tick(3_000);
    t.player.next();
    expect(t.listens[1]).toMatchObject({ trackId: 2, msListened: 3_000, skipped: true });
  });

  it('time the system sleeps is not listening', () => {
    const t = setup();
    t.player.activate(album, [2, 3], 0);
    heard(t);
    t.tick(10_000);
    t.player.sleep(true);
    t.tick(3_600_000);
    t.player.sleep(false);
    t.tick(5_000);
    t.player.next();
    expect(t.listens[0]).toMatchObject({ trackId: 2, msListened: 15_000, skipped: true });
  });

  it('a very short track played through is a play, though under 2 s', () => {
    expect(isPlay(1_500, 2_500)).toBe(true);
    expect(isPlay(1_000, 2_500)).toBe(false);
    expect(isPlay(29_999, null)).toBe(false);
    expect(isPlay(30_000, 600_000)).toBe(true);
  });
});

describe('extras (phase-4 §4.4)', () => {
  it('sleep after this track: nothing follows, and the next track waits paused', () => {
    const t = setup();
    t.player.activate(album, [1, 2], 0);
    t.player.setSleep('track');
    expect(t.nexts.at(-1)).toMatchObject({ next: null });
    expect(t.player.snapshot().sleep).toEqual({ endOfTrack: true });
    t.player.report({ event: 'ended', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.last()).toMatchObject({ trackId: 2, position: 0, play: false });
    expect(t.player.snapshot().sleep).toBeNull();
  });

  it('a sleep in minutes fades out before its end; moving on during the fade calls it off', () => {
    const t = setup();
    t.player.activate(album, [1, 2], 0);
    t.player.setSleep({ minutes: 15 });
    expect(t.player.snapshot().sleep).toEqual({ at: 1_000 + 15 * 60_000 });
    expect(t.timers[0]?.ms).toBe(15 * 60_000 - 15_000);
    // Another choice replaces it.
    t.player.setSleep({ minutes: 30 });
    expect(t.timers[0]?.off).toBe(true);
    t.timers[1]?.fn();
    expect(t.fades).toEqual([15]);
    expect(t.player.snapshot().sleep).toBeNull();
    t.tick(5_000);
    t.player.next();
    expect(t.fades).toEqual([15, null]);
  });

  it('resumes a long track where it was left, and forgets it once finished', () => {
    const t = setup();
    t.player.activate(album, [9, 2], 0);
    t.player.report({ event: 'state', seq: t.last().seq, state: t.state({ position: 600 }) });
    t.player.next();
    expect(t.resume()).toEqual([[9, 600]]);
    t.player.previous();
    expect(t.last()).toMatchObject({ trackId: 9, position: 600 });
    expect(t.resume()).toEqual([]);

    // Restored from the session file; a short track is never remembered.
    const r = setup();
    r.player.restore(null, null, [[9, 1_200]]);
    r.player.activate(album, [2, 9], 0);
    r.player.report({ event: 'state', seq: r.last().seq, state: r.state({ position: 60 }) });
    r.player.next();
    expect(r.last()).toMatchObject({ trackId: 9, position: 1_200 });
    expect(r.resume()).toEqual([]);
  });

  it('suggests a break after the set listening time; a pause of 10 minutes is one', () => {
    const t = setup();
    t.ears.minutes = 60;
    t.player.activate(album, [1, 2], 0);
    const report = (playing: boolean) => {
      t.player.report({ event: 'state', seq: t.last().seq, state: t.state({ playing }) });
    };
    report(true);
    t.tick(40 * 60_000);
    report(false);
    t.tick(5 * 60_000); // not a break
    report(true);
    t.tick(20 * 60_000);
    report(true);
    expect(t.notices).toEqual(['notice.hearing.break']);
    t.tick(30 * 60_000);
    report(false);
    t.tick(10 * 60_000); // a break
    report(true);
    t.tick(50 * 60_000);
    report(true);
    expect(t.notices).toEqual(['notice.hearing.break']);
  });

  it('a device change brings the volume down to the cap, never up', () => {
    const t = setup();
    t.player.deviceChanged(0.5);
    expect(t.notices).toEqual(['notice.hearing.deviceVolume']);
    t.player.deviceChanged(0.8);
    expect(t.notices).toHaveLength(1);
  });

  it('says why a track in a fallback format failed', () => {
    const t = setup();
    t.player.activate(album, [5], 0);
    t.player.report({ event: 'error', seq: t.last().seq, state: t.state({ playing: false }) });
    expect(t.notices).toEqual(['notice.player.needsFfmpeg']);
  });
});
