import { describe, expect, it } from 'vitest';
import type { EventPayload } from '../../shared/ipc/contract';
import type { DeckState } from '../../shared/player';
import { Player, type PlayerDeps } from './player';
import type { QueueState } from './queue';

function setup(ready = true) {
  let now = 1_000;
  const loads: EventPayload<'player.load'>[] = [];
  const notices: string[] = [];
  let saved: QueueState | null = null;
  const deps: PlayerDeps = {
    load: (p) => loads.push(p),
    output: () => undefined,
    publish: () => undefined,
    saveQueue: (s) => {
      saved = s;
    },
    saveDeck: () => undefined,
    notify: (n) => notices.push(n.messageKey),
    clearManualOnActivate: () => false,
    volumeCap: () => 1,
    playback: (id) => ({
      durationMs: id === 1 ? 180_024 : null,
      approximateSeek: id === 1,
      meta: id === 1 ? { title: 'One', artist: 'Ana', album: 'A', art: null } : null,
    }),
    now: () => now,
    rng: () => 0.5,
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
    };
  const state = (over: Partial<DeckState> = {}): DeckState => ({
    trackId: last().trackId,
    playing: true,
    position: 0,
    duration: 100,
    volume: 1,
    muted: false,
    approximate: false,
    ...over,
  });
  return {
    player,
    loads,
    notices,
    last,
    state,
    saved: () => saved,
    tick: (ms: number) => (now += ms),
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
    t.player.activate(album, [1, 2], 0);
    t.player.report({ event: 'state', seq: t.last().seq, state: t.state({ position: 10 }) });
    t.tick(4_000);
    t.player.engineGone(false);
    t.player.engineReady();
    expect(t.last()).toMatchObject({ trackId: 1, position: 14, play: true });
    t.player.engineGone(true);
    t.player.engineReady();
    expect(t.last()).toMatchObject({ trackId: 1, play: false });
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
});
