// The queue model (architecture.md §8). Pure: every function returns a new state and never
// mutates its input. Main owns the state; the engine and UI get mirrors. Decisions: ADR-040.
import { z } from 'zod';
import {
  ContextSourceSchema,
  RepeatSchema,
  type ContextSource,
  type QueueSnapshot,
  type Repeat,
} from '../../shared/player';

export const HISTORY_MAX = 500;
/** Previous restarts the track when more than this many seconds in. */
export const RESTART_AFTER_SECONDS = 3;

const int = z.number().int();
const playable = z.object({ trackId: int.positive(), ci: int.nonnegative().nullable() });

export const QueueStateSchema = z.object({
  source: ContextSourceSchema.nullable(),
  /** The context's track IDs, frozen at play time. A context index (`ci`) points into it. */
  tracks: z.array(int.positive()),
  /** Context indexes in play order. Entries the user removed are absent. */
  order: z.array(int.nonnegative()),
  /** Position in `order` of the last context track started; -1 before the first. */
  index: int.min(-1),
  /** `ci` is null when the track came from the manual queue or history, not the context. */
  current: playable.nullable(),
  manual: z.array(z.object({ uid: int.nonnegative(), trackId: int.positive() })),
  history: z.array(playable),
  shuffle: z.boolean(),
  repeat: RepeatSchema,
  nextUid: int.nonnegative(),
});
export type QueueState = z.output<typeof QueueStateSchema>;
type Playable = z.output<typeof playable>;

export type Rng = () => number;

/** What the deck should do after a step. */
export type Action = 'play' | 'restart' | 'stop' | 'none';
export interface Step {
  state: QueueState;
  action: Action;
}

export function emptyQueue(): QueueState {
  return {
    source: null,
    tracks: [],
    order: [],
    index: -1,
    current: null,
    manual: [],
    history: [],
    shuffle: false,
    repeat: 'off',
    nextUid: 0,
  };
}

/** Structural invariants; restore rejects a session that breaks them. */
export function isConsistent(s: QueueState): boolean {
  const n = s.tracks.length;
  if (new Set(s.order).size !== s.order.length || s.order.some((ci) => ci >= n)) return false;
  if (s.index >= s.order.length) return false;
  const cur = s.current;
  if (cur?.ci != null && (s.order[s.index] !== cur.ci || s.tracks[cur.ci] !== cur.trackId))
    return false;
  if (new Set(s.manual.map((e) => e.uid)).size !== s.manual.length) return false;
  if (s.manual.some((e) => e.uid >= s.nextUid)) return false;
  if (s.history.length > HISTORY_MAX) return false;
  return s.history.every((h) => h.ci === null || s.tracks[h.ci] === h.trackId);
}

function shuffled<T>(items: readonly T[], rng: Rng): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

function pushHistory(history: readonly Playable[], p: Playable | null): Playable[] {
  if (!p) return [...history];
  return [...history, p].slice(-HISTORY_MAX);
}

function contextAt(s: QueueState, index: number): Playable {
  const ci = s.order[index] ?? 0;
  return { trackId: s.tracks[ci] ?? 0, ci };
}

/** Activating a track in a list: that list becomes the context and playback starts there. */
export function activate(
  s: QueueState,
  source: ContextSource,
  tracks: readonly number[],
  start: number,
  opts: { clearManual: boolean; rng: Rng },
): QueueState {
  const identity = tracks.map((_, i) => i);
  const order = s.shuffle
    ? [
        start,
        ...shuffled(
          identity.filter((i) => i !== start),
          opts.rng,
        ),
      ]
    : identity;
  // Old history points into the old context, so it is kept as plain tracks.
  const detach = (p: Playable): Playable => ({ trackId: p.trackId, ci: null });
  return {
    ...s,
    source,
    tracks: [...tracks],
    order,
    index: s.shuffle ? 0 : start,
    current: { trackId: tracks[start] ?? 0, ci: start },
    manual: opts.clearManual ? [] : s.manual,
    history: pushHistory(s.history.map(detach), s.current && detach(s.current)),
  };
}

/**
 * Next track: the head of the manual queue, else the next context track. `auto` is the deck
 * finishing a track, which is when repeat-one repeats; the user pressing next always moves on.
 */
export function next(s: QueueState, opts: { auto: boolean; rng: Rng }): Step {
  if (opts.auto && s.repeat === 'one' && s.current) return { state: s, action: 'restart' };
  const history = pushHistory(s.history, s.current);
  const [head, ...rest] = s.manual;
  if (head) {
    const current = { trackId: head.trackId, ci: null };
    return { state: { ...s, manual: rest, current, history }, action: 'play' };
  }
  if (s.index + 1 < s.order.length) {
    const index = s.index + 1;
    return { state: { ...s, index, current: contextAt(s, index), history }, action: 'play' };
  }
  if (s.repeat === 'all' && s.order.length > 0) {
    const order = s.shuffle ? reshuffle(s, opts.rng) : s.order;
    const state = { ...s, order, index: 0, history };
    return { state: { ...state, current: contextAt(state, 0) }, action: 'play' };
  }
  // End of context: keep the last track loaded, paused at 0.
  return { state: s, action: s.current ? 'stop' : 'none' };
}

/** A new shuffled cycle whose first track is not the one that just played. */
function reshuffle(s: QueueState, rng: Rng): number[] {
  const order = shuffled(s.order, rng);
  const last = s.current?.trackId;
  if (s.tracks[order[0] ?? -1] === last) {
    const j = order.findIndex((ci) => s.tracks[ci] !== last);
    if (j > 0) [order[0], order[j]] = [order[j] as number, order[0] as number];
  }
  return order;
}

/** Previous: more than 3 s in restarts the track; otherwise go back through history. */
export function previous(s: QueueState, positionSeconds: number): Step {
  const cur = s.current;
  if (!cur) return { state: s, action: 'none' };
  const top = s.history.at(-1);
  if (positionSeconds > RESTART_AFTER_SECONDS || !top) return { state: s, action: 'restart' };
  let { index, manual, nextUid } = s;
  // The track we leave becomes the next one again, so previous then next is a round trip.
  if (cur.ci !== null) index -= 1;
  else manual = [{ uid: nextUid++, trackId: cur.trackId }, ...manual];
  // The track we go back to keeps its context position only if it sits right at the cursor;
  // one from an earlier shuffled cycle (or moved since) plays detached, like a manual track.
  const current =
    top.ci !== null && s.order[index] === top.ci ? top : { trackId: top.trackId, ci: null };
  return {
    state: { ...s, index, manual, nextUid, current, history: s.history.slice(0, -1) },
    action: 'play',
  };
}

/** Shuffle on: Fisher–Yates over what comes after the current track. Off: original order. */
export function setShuffle(s: QueueState, on: boolean, rng: Rng): QueueState {
  if (on === s.shuffle) return s;
  if (on) {
    const cut = s.index + 1;
    return {
      ...s,
      shuffle: true,
      order: [...s.order.slice(0, cut), ...shuffled(s.order.slice(cut), rng)],
    };
  }
  const order = [...s.order].sort((a, b) => a - b);
  const anchor = s.order[s.index];
  return { ...s, shuffle: false, order, index: anchor === undefined ? -1 : order.indexOf(anchor) };
}

const nextRepeat: Record<Repeat, Repeat> = { off: 'all', all: 'one', one: 'off' };

export function setRepeat(s: QueueState, mode: Repeat | undefined): QueueState {
  return { ...s, repeat: mode ?? nextRepeat[s.repeat] };
}

function entries(s: QueueState, trackIds: readonly number[]) {
  return trackIds.map((trackId, i) => ({ uid: s.nextUid + i, trackId }));
}

/** "Play next": in front of the manual queue, keeping the given order. */
export function playNext(s: QueueState, trackIds: readonly number[]): QueueState {
  const added = entries(s, trackIds);
  return { ...s, manual: [...added, ...s.manual], nextUid: s.nextUid + added.length };
}

/** "Add to queue": at the end of the manual queue. */
export function addToQueue(s: QueueState, trackIds: readonly number[]): QueueState {
  const added = entries(s, trackIds);
  return { ...s, manual: [...s.manual, ...added], nextUid: s.nextUid + added.length };
}

function parseKeys(keys: readonly string[]): { uids: Set<number>; cis: Set<number> } {
  const uids = new Set<number>();
  const cis = new Set<number>();
  for (const k of keys) (k.startsWith('m') ? uids : cis).add(Number(k.slice(1)));
  return { uids, cis };
}

/** Keeps the order entries `keep` accepts; the cursor stays on the last kept entry at or before it. */
function filterOrder(s: QueueState, keep: (ci: number) => boolean): QueueState {
  const order: number[] = [];
  let index = -1;
  s.order.forEach((ci, pos) => {
    if (keep(ci)) order.push(ci);
    if (pos === s.index) index = order.length - 1;
  });
  const cur = s.current;
  // A playing track that leaves the context finishes; next continues after its old place.
  const current = cur?.ci != null && !keep(cur.ci) ? { trackId: cur.trackId, ci: null } : cur;
  return { ...s, order, index, current };
}

/** Removes Up Next entries (manual or upcoming context tracks). The playing track stays. */
export function remove(s: QueueState, keys: readonly string[]): QueueState {
  const { uids, cis } = parseKeys(keys);
  const upcoming = new Set(s.order.slice(s.index + 1));
  const manual = s.manual.filter((e) => !uids.has(e.uid));
  return filterOrder({ ...s, manual }, (ci) => !(cis.has(ci) && upcoming.has(ci)));
}

/** Clears Up Next: the manual queue and the rest of the context. The playing track stays. */
export function clear(s: QueueState): QueueState {
  return { ...s, manual: [], order: s.order.slice(0, s.index + 1) };
}

/** A track removed from the library leaves the queue; if it is playing, it finishes. */
export function dropTracks(s: QueueState, trackIds: ReadonlySet<number>): QueueState {
  const kept = filterOrder(s, (ci) => !trackIds.has(s.tracks[ci] ?? 0));
  return {
    ...kept,
    manual: s.manual.filter((e) => !trackIds.has(e.trackId)),
    history: s.history.filter((h) => !trackIds.has(h.trackId)),
  };
}

function reorder<T>(
  items: readonly T[],
  moved: (t: T) => boolean,
  target: T | undefined,
  after: boolean,
): T[] {
  if (target === undefined || moved(target)) return [...items];
  const rest = items.filter((t) => !moved(t));
  const at = rest.indexOf(target) + (after ? 1 : 0);
  return [...rest.slice(0, at), ...items.filter(moved), ...rest.slice(at)];
}

/** Drag-and-drop reorder within one Up Next section (manual or upcoming context). */
export function move(
  s: QueueState,
  keys: readonly string[],
  target: { key: string; position: 'before' | 'after' },
): QueueState {
  const { uids, cis } = parseKeys(keys);
  const after = target.position === 'after';
  const t = Number(target.key.slice(1));
  if (target.key.startsWith('m')) {
    const manual = reorder(
      s.manual,
      (e) => uids.has(e.uid),
      s.manual.find((e) => e.uid === t),
      after,
    );
    return { ...s, manual };
  }
  const cut = s.index + 1;
  const upcoming = s.order.slice(cut);
  const tail = reorder(
    upcoming,
    (ci) => cis.has(ci),
    upcoming.find((ci) => ci === t),
    after,
  );
  return { ...s, order: [...s.order.slice(0, cut), ...tail] };
}

/** What the UI shows: the playing track, then the manual queue, then the upcoming context. */
/** A window of one Up Next section, and the section's length. */
export function upNext(
  s: QueueState,
  section: 'manual' | 'upcoming',
  offset: number,
  limit: number,
): { entries: QueueSnapshot['manual']; total: number } {
  if (section === 'manual')
    return {
      entries: s.manual
        .slice(offset, offset + limit)
        .map((e) => ({ key: `m${String(e.uid)}`, trackId: e.trackId })),
      total: s.manual.length,
    };
  const start = s.index + 1 + offset;
  return {
    entries: s.order
      .slice(start, start + limit)
      .map((ci) => ({ key: `c${String(ci)}`, trackId: s.tracks[ci] ?? 0 })),
    total: Math.max(0, s.order.length - s.index - 1),
  };
}

/** The playing track, then the manual queue, then the upcoming context: Up Next as shown. */
export function upNextTracks(s: QueueState): number[] {
  return [
    ...(s.current ? [s.current.trackId] : []),
    ...s.manual.map((e) => e.trackId),
    ...s.order.slice(s.index + 1).map((ci) => s.tracks[ci] ?? 0),
  ].filter((id) => id > 0);
}

export function snapshot(s: QueueState, limit: number): QueueSnapshot {
  const manual = upNext(s, 'manual', 0, limit);
  const upcoming = upNext(s, 'upcoming', 0, limit);
  return {
    current: s.current?.trackId ?? null,
    source: s.source,
    shuffle: s.shuffle,
    repeat: s.repeat,
    manual: manual.entries,
    manualTotal: manual.total,
    upcoming: upcoming.entries,
    upcomingTotal: upcoming.total,
    sleep: null, // the player's, not the queue's
  };
}
