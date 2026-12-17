// The review queue (phase-3 §3.3): the songs waiting, the one on screen, the candidate picked and
// its preview. The keys (1–5, S, N, Enter, P) and the palette act on it through UI commands, which
// only run while the queue is open (`when: review`); each decision is a `matches.*` command.
import { create } from 'zustand';
import { ACCEPT_DEFAULT, type ReviewItem, type ReviewRow } from '../../shared/review';
import { onUiCommand } from '../commands';
import { usePlayer } from './player';

interface ReviewStore {
  /** The session the queue shows, or null for every import's. */
  session: string | null;
  /** Null until the first answer. */
  rows: ReviewRow[] | null;
  total: number;
  /** The song on screen. */
  current: number | null;
  item: ReviewItem | null;
  /** Candidate ID → its cached thumbnail. */
  thumbs: Record<number, string | null>;
  /** The candidate picked, by index: what Enter accepts and P previews. */
  pick: number;
  /** "Accept every song scoring at least". */
  min: number;
  searching: boolean;
  /** Why the last action failed (an i18n key). */
  error: string | null;
  preview: { candidate: number; playing: boolean } | null;
}

export const useReview = create<ReviewStore>()(() => ({
  session: null,
  rows: null,
  total: 0,
  current: null,
  item: null,
  thumbs: {},
  pick: 0,
  min: ACCEPT_DEFAULT,
  searching: false,
  error: null,
  preview: null,
}));

const get = useReview.getState;
const set = useReview.setState;
const dispatch = window.nusic.commands.dispatch;
/** The search field, for `review.searchAgain`. */
export const SEARCH_INPUT = '[data-ui="review-search"] input';

/** Shows a song: its candidates now, their thumbnails when cached. */
async function select(id: number | null): Promise<void> {
  if (get().preview) stopPreview();
  set({ current: id, item: null, thumbs: {}, pick: 0, error: null });
  if (id === null) return;
  const r = await window.nusic.review.item({ id });
  if (get().current !== id || !r.ok) return;
  set({ item: r.value.item });
  if (!r.value.item?.candidates.length) return;
  const t = await window.nusic.review.thumbs({ id });
  if (get().current !== id || !t.ok) return;
  set({ thumbs: Object.fromEntries(t.value.thumbs.map((x) => [x.id, x.thumb])) });
}

/** The songs waiting; the one on screen stays while it waits, else the first is shown. */
export async function load(): Promise<void> {
  const { session } = get();
  const r = await window.nusic.review.list({ session });
  if (!r.ok || get().session !== session) return;
  const { rows, total } = r.value;
  set({ rows, total });
  const { current } = get();
  if (current === null || !rows.some((x) => x.id === current)) await select(rows[0]?.id ?? null);
}

/** The queue opened on `session` (null: every import). */
export function open(session: string | null): void {
  set({ session, rows: null, total: 0, error: null });
  void select(null).then(load);
}

export function close(): void {
  if (get().preview) stopPreview();
  set({ rows: null, current: null, item: null });
}

// Decisions and new matches anywhere change the queue; only an open one asks again.
window.nusic.on('imports.changed', () => {
  if (get().rows !== null) void load();
});

export const choose = (id: number): void => void select(id);

/** The song after this one; at the end, the one before. */
function neighbor(): number | null {
  const { rows, current } = get();
  const i = rows?.findIndex((x) => x.id === current) ?? -1;
  return rows?.[i + 1]?.id ?? rows?.[i - 1]?.id ?? null;
}

export function next(): void {
  const { rows, current } = get();
  const i = rows?.findIndex((x) => x.id === current) ?? -1;
  const after = rows?.[i + 1];
  if (after) void select(after.id);
}

/** A decision on the song on screen: it leaves the list and the next one shows at once. */
function decide(run: () => Promise<{ ok: boolean; error?: { messageKey: string } }>): void {
  const { current } = get();
  if (current === null) return;
  const after = neighbor();
  set((s) => ({ rows: s.rows?.filter((x) => x.id !== current) ?? null, total: s.total - 1 }));
  void select(after);
  void run().then((r) => {
    if (!r.ok) {
      set({ error: r.error?.messageKey ?? null });
      void load();
    }
  });
}

export function pick(n: number): void {
  if (get().item?.candidates[n - 1]) set({ pick: n - 1 });
}

export function accept(): void {
  const { item, pick: i } = get();
  const c = item?.candidates[i];
  if (!item || !c) return;
  decide(() =>
    dispatch({ id: 'matches.accept', args: { item: item.id, candidate: c.id }, origin: 'menu' }),
  );
}

export function skip(): void {
  const { item } = get();
  if (item) decide(() => dispatch({ id: 'matches.skip', args: { item: item.id }, origin: 'menu' }));
}

/** Plays the picked candidate's clip, or stops it when it is the one playing or being fetched. */
export function preview(index = get().pick): void {
  const c = get().item?.candidates[index];
  if (!c) return;
  if (get().preview?.candidate === c.id) {
    stopPreview();
    return;
  }
  set({ preview: { candidate: c.id, playing: false }, error: null });
  void dispatch({ id: 'matches.preview', args: { candidate: c.id }, origin: 'menu' }).then((r) => {
    if (r.ok || get().preview?.candidate !== c.id) return;
    // A newer preview or Stop canceled this one: nothing to say.
    set({ preview: null, error: r.error.code === 'CANCELED' ? null : r.error.messageKey });
  });
}

export function stopPreview(): void {
  set({ preview: null });
  void dispatch({ id: 'find.stopPreview', args: {}, origin: 'menu' });
}

// The preview deck says when a clip plays, stops or fails (as for Find music).
usePlayer.subscribe((s, before) => {
  const p = get().preview;
  if (!p || s.preview === before.preview) return;
  if (s.preview.failed) set({ preview: null, error: 'find.previewFailed' });
  else if (s.preview.playing) set({ preview: { ...p, playing: true } });
  else if (p.playing) set({ preview: null });
});

/** Searches YouTube in the user's words; the answer replaces the song's candidates. */
export async function searchAgain(query: string): Promise<void> {
  const { item } = get();
  if (!item || query.trim() === '' || get().searching) return;
  set({ searching: true, error: null });
  const r = await dispatch({
    id: 'matches.search',
    args: { item: item.id, query },
    origin: 'menu',
  });
  set({ searching: false });
  if (!r.ok) set({ error: r.error.messageKey });
  else if (get().current === item.id) await select(item.id);
}

export function acceptAbove(): void {
  const { min, session } = get();
  void dispatch({ id: 'matches.acceptAbove', args: { min, session }, origin: 'menu' });
}

export function skipNotFound(): void {
  void dispatch({ id: 'matches.skipNotFound', args: { session: get().session }, origin: 'menu' });
}

onUiCommand('review.next', next);
onUiCommand('review.pick', ({ n }) => {
  pick(n);
});
onUiCommand('review.accept', accept);
onUiCommand('review.skip', skip);
onUiCommand('review.preview', () => {
  preview();
});
onUiCommand('review.searchAgain', () => {
  document.querySelector<HTMLInputElement>(SEARCH_INPUT)?.focus();
});
onUiCommand('review.acceptAbove', acceptAbove);
onUiCommand('review.skipNotFound', skipNotFound);
