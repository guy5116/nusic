import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  activate,
  addToQueue,
  clear,
  dropTracks,
  emptyQueue,
  HISTORY_MAX,
  isConsistent,
  move,
  next,
  playNext,
  previous,
  QueueStateSchema,
  remove,
  setRepeat,
  setShuffle,
  snapshot,
  upNext,
  upNextTracks,
  type QueueState,
  type Rng,
} from './queue';

/** Deterministic PRNG (mulberry32) so failures replay. */
function seeded(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = seeded(1);
const album = { kind: 'album', name: 'Album' } as const;
/** Track IDs 101..100+n. */
const ids = (n: number): number[] => Array.from({ length: n }, (_, i) => 101 + i);
const play = (tracks: number[], start = 0, s = emptyQueue()): QueueState =>
  activate(s, album, tracks, start, { clearManual: false, rng });
const step = (s: QueueState, auto = false): QueueState => next(s, { auto, rng }).state;
const cur = (s: QueueState): number | undefined => s.current?.trackId;

/** Plays through with `next` and returns the track IDs heard after the current one. */
function drain(s: QueueState, limit = 1000): number[] {
  const heard: number[] = [];
  for (let i = 0; i < limit; i++) {
    const r = next(s, { auto: true, rng });
    if (r.action !== 'play') break;
    s = r.state;
    heard.push(cur(s) ?? -1);
  }
  return heard;
}

describe('activating a track in a list', () => {
  it('makes the list the context and starts at that track', () => {
    const s = play(ids(5), 2);
    expect(s.source).toEqual(album);
    expect(s.tracks).toEqual(ids(5));
    expect(cur(s)).toBe(103);
    expect(snapshot(s, 100).upcoming.map((e) => e.trackId)).toEqual([104, 105]);
    expect(isConsistent(s)).toBe(true);
  });

  it('keeps the manual queue, or clears it when the setting says so', () => {
    const queued = addToQueue(play(ids(3)), [900]);
    expect(play([7, 8], 0, queued).manual.map((e) => e.trackId)).toEqual([900]);
    const cleared = activate(queued, album, [7, 8], 0, { clearManual: true, rng });
    expect(cleared.manual).toEqual([]);
  });

  it('records the previous track in history and detaches old context positions', () => {
    const s = play([7, 8], 1, step(play(ids(3))));
    expect(s.history).toEqual([
      { trackId: 101, ci: null },
      { trackId: 102, ci: null },
    ]);
  });

  it('with shuffle on, starts at the chosen track and shuffles the rest', () => {
    const s = play(ids(20), 7, setShuffle(emptyQueue(), true, rng));
    expect(cur(s)).toBe(108);
    expect(s.index).toBe(0);
    expect([...s.order].sort((a, b) => a - b)).toEqual(ids(20).map((_, i) => i));
    expect(isConsistent(s)).toBe(true);
  });
});

describe('play next versus add to queue', () => {
  it('play next goes in front of the manual queue; add to queue goes at the end', () => {
    let s = play(ids(3));
    s = addToQueue(s, [901, 902]);
    s = playNext(s, [801, 802]);
    s = addToQueue(s, [903]);
    expect(s.manual.map((e) => e.trackId)).toEqual([801, 802, 901, 902, 903]);
    expect(drain(s)).toEqual([801, 802, 901, 902, 903, 102, 103]);
  });

  it('the manual queue plays before the context and the context resumes where it was', () => {
    const s = addToQueue(step(play(ids(4))), [900]);
    expect(cur(s)).toBe(102);
    expect(drain(s)).toEqual([900, 103, 104]);
  });

  it('gives every entry its own key, so the same track can be queued twice', () => {
    const s = addToQueue(play(ids(1)), [900, 900]);
    const keys = snapshot(s, 100).manual.map((e) => e.key);
    expect(new Set(keys).size).toBe(2);
    expect(remove(s, [keys[0] ?? '']).manual.map((e) => e.trackId)).toEqual([900]);
  });
});

describe('shuffle', () => {
  it('on: the current track stays and only what follows it is shuffled', () => {
    const s0 = step(step(play(ids(30)))); // at 103
    const s = setShuffle(s0, true, rng);
    expect(cur(s)).toBe(103);
    expect(s.order.slice(0, 3)).toEqual([0, 1, 2]);
    expect(s.order.slice(3)).not.toEqual(s0.order.slice(3));
    expect([...s.order.slice(3)].sort((a, b) => a - b)).toEqual(s0.order.slice(3));
  });

  it('off: restores the original order and continues after the current track', () => {
    let s = setShuffle(play(ids(30)), true, rng);
    s = step(step(s));
    const playing = cur(s) ?? 0;
    s = setShuffle(s, false, rng);
    expect(s.order).toEqual(ids(30).map((_, i) => i));
    expect(cur(s)).toBe(playing);
    expect(snapshot(s, 1).upcoming[0]?.trackId).toBe(playing + 1 <= 130 ? playing + 1 : undefined);
    expect(isConsistent(s)).toBe(true);
  });

  it('off keeps tracks the user removed out of the restored order', () => {
    let s = setShuffle(play(ids(10)), true, rng);
    const key = snapshot(s, 100).upcoming[2]?.key ?? '';
    const gone = Number(key.slice(1));
    s = setShuffle(remove(s, [key]), false, rng);
    expect(s.order).not.toContain(gone);
    expect(s.order).toHaveLength(9);
  });
});

describe('repeat', () => {
  it('off: the end of the context stops on the last track', () => {
    const s = step(step(play(ids(3))));
    const r = next(s, { auto: true, rng });
    expect(r.action).toBe('stop');
    expect(cur(r.state)).toBe(103);
  });

  it('all without shuffle starts over from the top', () => {
    const s = setRepeat(play(ids(3)), 'all');
    expect(drain(s, 7)).toEqual([102, 103, 101, 102, 103, 101, 102]);
  });

  it('all with shuffle reshuffles each cycle and never plays a track twice in a row', () => {
    let s = setRepeat(setShuffle(play(ids(6)), true, rng), 'all');
    const heard = [cur(s) ?? 0, ...drain(s, 59)];
    const cycles: number[][] = [];
    for (let i = 0; i < heard.length; i += 6) cycles.push(heard.slice(i, i + 6));
    expect(cycles).toHaveLength(10);
    for (const c of cycles) expect([...c].sort((a, b) => a - b)).toEqual(ids(6));
    expect(new Set(cycles.map((c) => c.join())).size).toBeGreaterThan(1);
    for (let i = 1; i < heard.length; i++) expect(heard[i]).not.toBe(heard[i - 1]);
    s = step(s);
    expect(isConsistent(s)).toBe(true);
  });

  it('one repeats when the track ends, but next moves on', () => {
    const s = setRepeat(play(ids(3)), 'one');
    expect(next(s, { auto: true, rng }).action).toBe('restart');
    expect(cur(step(s))).toBe(102);
  });

  it('cycles off → all → one → off', () => {
    const modes: string[] = [];
    let s = emptyQueue();
    for (let i = 0; i < 3; i++) modes.push((s = setRepeat(s, undefined)).repeat);
    expect(modes).toEqual(['all', 'one', 'off']);
  });
});

describe('previous', () => {
  it('more than 3 s in restarts the track', () => {
    const s = step(play(ids(3)));
    expect(previous(s, 3.5)).toEqual({ state: s, action: 'restart' });
  });

  it('at 3 s or less goes back through history; next returns', () => {
    const s = step(step(play(ids(4))));
    const back = previous(s, 1);
    expect(back.action).toBe('play');
    expect(cur(back.state)).toBe(102);
    expect(cur(previous(back.state, 0).state)).toBe(101);
    expect(cur(step(back.state))).toBe(103);
  });

  it('with no history restarts', () => {
    expect(previous(play(ids(2)), 0).action).toBe('restart');
    expect(previous(emptyQueue(), 0).action).toBe('none');
  });

  it('from a manual track goes back and puts it next again', () => {
    const s = step(addToQueue(play(ids(3)), [900]));
    expect(cur(s)).toBe(900);
    const back = previous(s, 0).state;
    expect(cur(back)).toBe(101);
    expect(drain(back)).toEqual([900, 102, 103]);
  });

  it('back across a reshuffled repeat-all cycle, next returns to the track left', () => {
    let s = setRepeat(setShuffle(play(ids(6)), true, rng), 'all');
    while (s.index < s.order.length - 1) s = step(s);
    const last = cur(s);
    s = step(s); // wraps: a new shuffled cycle
    const first = cur(s);
    const back = previous(s, 0).state;
    expect(cur(back)).toBe(last);
    expect(isConsistent(back)).toBe(true);
    expect(cur(step(back))).toBe(first);
  });

  it('back to a manual track keeps the context position', () => {
    const s = step(step(addToQueue(play(ids(3)), [900]))); // 101, 900, 102
    const back = previous(s, 0).state;
    expect(cur(back)).toBe(900);
    expect(drain(back)).toEqual([102, 103]);
  });
});

describe('removing and reordering', () => {
  it('removes a queued manual track and an upcoming context track', () => {
    let s = addToQueue(play(ids(5)), [900, 901]);
    const view = snapshot(s, 100);
    s = remove(s, [view.manual[0]?.key ?? '', view.upcoming[1]?.key ?? '']);
    expect(drain(s)).toEqual([901, 102, 104, 105]);
    expect(isConsistent(s)).toBe(true);
  });

  it('never removes the playing track or already played ones', () => {
    const s = step(play(ids(3)));
    expect(remove(s, ['c0', 'c1'])).toEqual(s);
  });

  it('clear empties Up Next and keeps the playing track', () => {
    const s = clear(addToQueue(step(play(ids(5))), [900]));
    expect(cur(s)).toBe(102);
    expect(snapshot(s, 100)).toMatchObject({ manualTotal: 0, upcomingTotal: 0 });
    expect(next(s, { auto: true, rng }).action).toBe('stop');
  });

  it('moves entries within a section', () => {
    let s = addToQueue(play(ids(5)), [900, 901, 902]);
    s = move(s, ['m2'], { key: 'm0', position: 'before' });
    expect(s.manual.map((e) => e.trackId)).toEqual([902, 900, 901]);
    s = move(s, ['c1', 'c2'], { key: 'c4', position: 'after' });
    expect(snapshot(s, 100).upcoming.map((e) => e.trackId)).toEqual([104, 105, 102, 103]);
    expect(move(s, ['c1'], { key: 'c1', position: 'after' })).toEqual(s);
  });

  it('Up Next as a list: the playing track, the manual queue, then the rest of the context', () => {
    expect(upNextTracks(emptyQueue())).toEqual([]);
    let s = addToQueue(step(play(ids(5))), [900, 900]);
    s = move(s, ['c4'], { key: 'c2', position: 'before' });
    expect(upNextTracks(s)).toEqual([102, 900, 900, 105, 103, 104]);
    expect(upNextTracks(clear(s))).toEqual([102]);
  });

  it('a track removed from the library leaves the queue but finishes if playing', () => {
    let s = addToQueue(step(play(ids(4))), [102, 900]);
    s = dropTracks(s, new Set([102]));
    expect(cur(s)).toBe(102);
    expect(s.current?.ci).toBeNull();
    expect(drain(s)).toEqual([900, 103, 104]);
    expect(isConsistent(s)).toBe(true);
  });
});

describe('persistence', () => {
  it('state is plain JSON that round-trips through its schema', () => {
    const s = setRepeat(addToQueue(setShuffle(step(play(ids(8))), true, rng), [900]), 'all');
    const back = QueueStateSchema.parse(JSON.parse(JSON.stringify(s)));
    expect(back).toEqual(s);
    expect(isConsistent(back)).toBe(true);
  });

  it('rejects inconsistent state', () => {
    expect(isConsistent({ ...play(ids(3)), order: [0, 0, 1] })).toBe(false);
    expect(isConsistent({ ...play(ids(3)), index: 3 })).toBe(false);
    expect(isConsistent({ ...play(ids(3)), current: { trackId: 999, ci: 0 } })).toBe(false);
  });

  it('caps history', () => {
    let s = setRepeat(play(ids(3)), 'all');
    for (let i = 0; i < HISTORY_MAX + 20; i++) s = step(s);
    expect(s.history).toHaveLength(HISTORY_MAX);
  });
});

// Random operation sequences keep the model's invariants (testing.md §2: queue invariants).
const op = fc.oneof(
  fc.record({ k: fc.constant('activate'), n: fc.integer({ min: 1, max: 12 }), at: fc.nat() }),
  fc.record({ k: fc.constant('next'), auto: fc.boolean() }),
  fc.record({ k: fc.constant('previous'), pos: fc.double({ min: 0, max: 10, noNaN: true }) }),
  fc.record({ k: fc.constant('shuffle'), on: fc.boolean() }),
  fc.record({ k: fc.constant('repeat'), mode: fc.constantFrom('off', 'all', 'one') }),
  fc.record({ k: fc.constant('playNext'), ids: fc.array(fc.integer({ min: 1, max: 20 })) }),
  fc.record({ k: fc.constant('add'), ids: fc.array(fc.integer({ min: 1, max: 20 })) }),
  fc.record({ k: fc.constant('remove'), pick: fc.array(fc.nat(), { maxLength: 3 }) }),
  fc.record({ k: fc.constant('move'), pick: fc.nat(), to: fc.nat(), after: fc.boolean() }),
  fc.record({ k: fc.constant('drop'), ids: fc.array(fc.integer({ min: 1, max: 20 })) }),
  fc.record({ k: fc.constant('clear') }),
);
type Op = typeof op extends fc.Arbitrary<infer T> ? T : never;

function apply(s: QueueState, o: Op, r: Rng): QueueState {
  const view = snapshot(s, 1000);
  const keys = [...view.manual, ...view.upcoming].map((e) => e.key);
  switch (o.k) {
    case 'activate': {
      const tracks = Array.from({ length: o.n }, (_, i) => 1 + ((i * 7) % 20));
      return activate(s, album, tracks, o.at % o.n, { clearManual: false, rng: r });
    }
    case 'next':
      return next(s, { auto: o.auto, rng: r }).state;
    case 'previous':
      return previous(s, o.pos).state;
    case 'shuffle':
      return setShuffle(s, o.on, r);
    case 'repeat':
      return setRepeat(s, o.mode);
    case 'playNext':
      return playNext(s, o.ids);
    case 'add':
      return addToQueue(s, o.ids);
    case 'remove':
      return remove(
        s,
        o.pick.flatMap((p) => (keys.length ? [keys[p % keys.length] ?? ''] : [])),
      );
    case 'move': {
      const from = keys[o.pick % (keys.length || 1)];
      const to = keys[o.to % (keys.length || 1)];
      return from && to ? move(s, [from], { key: to, position: o.after ? 'after' : 'before' }) : s;
    }
    case 'drop':
      return dropTracks(s, new Set(o.ids));
    case 'clear':
      return clear(s);
  }
}

describe('queue invariants (property)', () => {
  it('hold after any sequence of operations', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), fc.integer(), (ops, seed) => {
        const r = seeded(seed);
        let s = emptyQueue();
        for (const o of ops) {
          s = apply(s, o, r);
          if (!isConsistent(s)) return false;
          // Up Next always lists every manual entry and every upcoming context entry once.
          const view = snapshot(s, 1000);
          if (view.manualTotal !== s.manual.length) return false;
          if (view.upcomingTotal !== s.order.length - s.index - 1) return false;
          // Windows of a section (as Up Next fetches them) reassemble it.
          for (const section of ['manual', 'upcoming'] as const) {
            const head = upNext(s, section, 0, 3);
            const rest = upNext(s, section, 3, 1000);
            const whole = section === 'manual' ? view.manual : view.upcoming;
            if (JSON.stringify([...head.entries, ...rest.entries]) !== JSON.stringify(whole))
              return false;
            if (head.total !== whole.length) return false;
          }
        }
        return true;
      }),
      { numRuns: 500 },
    );
  });

  it('previous then next is a round trip unless tracks are queued ahead of the context', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), fc.integer(), (ops, seed) => {
        const r = seeded(seed);
        const s = ops.reduce((acc, o) => apply(acc, o, r), emptyQueue());
        const back = previous(s, 0);
        if (back.action !== 'play') return true;
        if (!isConsistent(back.state)) return false;
        if (s.manual.length > 0 && s.current?.ci !== null) return true; // queued tracks come first
        return cur(next(back.state, { auto: false, rng: r }).state) === cur(s);
      }),
      { numRuns: 1000 },
    );
  });

  it('shuffle on then off restores the original order with the same track playing', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.nat(),
        fc.nat(10),
        fc.integer(),
        (n, start, steps, seed) => {
          const r = seeded(seed);
          let s = activate(emptyQueue(), album, ids(n), start % n, { clearManual: false, rng: r });
          s = setShuffle(s, true, r);
          for (let i = 0; i < steps; i++) s = next(s, { auto: false, rng: r }).state;
          const playing = cur(s);
          s = setShuffle(s, false, r);
          return (
            cur(s) === playing &&
            s.order.every((ci, i) => ci === i) &&
            s.order[s.index] === s.current?.ci
          );
        },
      ),
    );
  });

  it('without repeat, a context plays every remaining track exactly once', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 40 }),
        fc.boolean(),
        fc.integer(),
        (n, shuffle, seed) => {
          const r = seeded(seed);
          let s = setShuffle(emptyQueue(), shuffle, r);
          s = activate(s, album, ids(n), 0, { clearManual: false, rng: r });
          const heard = [cur(s) ?? 0];
          for (;;) {
            const x = next(s, { auto: true, rng: r });
            if (x.action !== 'play') break;
            s = x.state;
            heard.push(cur(s) ?? 0);
          }
          return heard.length === n && new Set(heard).size === n;
        },
      ),
    );
  });

  it('repeat-all with shuffle never plays the same track twice in a row', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 8 }), fc.integer(), (n, seed) => {
        const r = seeded(seed);
        let s = setRepeat(setShuffle(emptyQueue(), true, r), 'all');
        s = activate(s, album, ids(n), 0, { clearManual: false, rng: r });
        let last = cur(s);
        for (let i = 0; i < n * 5; i++) {
          s = next(s, { auto: true, rng: r }).state;
          if (cur(s) === last) return false;
          last = cur(s);
        }
        return true;
      }),
    );
  });
});
