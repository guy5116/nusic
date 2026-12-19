// The UI's mirror of playback: deck state from the engine port, the queue from main, and
// display metadata for track IDs, fetched in batches.
import { useEffect } from 'react';
import { create } from 'zustand';
import {
  DeckMessageSchema,
  portPeer,
  PreviewMessageSchema,
  VizMessageSchema,
  type ToEngine,
  type VizFrame,
} from '../../shared/engine-protocol';
import { t } from '../../shared/i18n';
import type { DeckState, QueueSnapshot, TrackSummary } from '../../shared/player';

interface PlayerStore {
  deck: DeckState;
  queue: QueueSnapshot;
  /** `null` once looked up and unknown. */
  tracks: Partial<Record<number, TrackSummary | null>>;
  /** The last track change, for the polite live region. */
  announcement: string;
  /** The preview deck's last word on a Find music clip: a new object for each. */
  preview: { playing: boolean; failed: boolean };
}

export const usePlayer = create<PlayerStore>()(() => ({
  deck: {
    trackId: null,
    playing: false,
    position: 0,
    duration: 0,
    volume: 1,
    muted: false,
    approximate: false,
    speed: 1,
    loop: null,
  },
  queue: {
    current: null,
    source: null,
    shuffle: false,
    repeat: 'off',
    manual: [],
    manualTotal: 0,
    upcoming: [],
    upcomingTotal: 0,
    sleep: null,
  },
  tracks: {},
  announcement: '',
  preview: { playing: false, failed: false },
}));

/** Where visualizer frames go while one draws (renderer/viz/feed.ts); null asks for none. */
let vizHandler: ((frame: VizFrame) => void) | null = null;
export function setVizHandler(handler: ((frame: VizFrame) => void) | null): void {
  vizHandler = handler;
  toEngine({ type: handler ? 'viz.subscribe' : 'viz.unsubscribe' });
}
function toEngine(m: ToEngine): void {
  port?.postMessage(m);
}

// Deck state over the engine port; a recreated engine brings a new port.
let port: MessagePort | undefined;
window.addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== window || portPeer(e.data) !== 'engine') return;
  const next = e.ports[0];
  if (!next) return;
  port?.close();
  port = next;
  if (vizHandler) toEngine({ type: 'viz.subscribe' });
  // Each message is parsed by the schema of its type alone: a failed parse costs more than a good
  // one, and deck reports come five times a second (ADR-537).
  port.onmessage = (m: MessageEvent<unknown>) => {
    const type = (m.data as { type?: unknown } | null)?.type;
    if (type === 'viz') {
      const frame = VizMessageSchema.safeParse(m.data);
      if (frame.success) vizHandler?.(frame.data);
    } else if (type === 'state') {
      const parsed = DeckMessageSchema.safeParse(m.data);
      if (parsed.success) report(parsed.data.state);
    } else if (type === 'preview') {
      const preview = PreviewMessageSchema.safeParse(m.data);
      if (preview.success)
        usePlayer.setState({
          preview: { playing: preview.data.playing, failed: preview.data.failed },
        });
    }
  };
});

/** Whether `next` differs from `before` in its position alone. */
export function onlyPositionMoved(before: DeckState, next: DeckState): boolean {
  return JSON.stringify({ ...before, position: 0 }) === JSON.stringify({ ...next, position: 0 });
}

// While the page is hidden (in the tray, minimized), a report that only moves the position waits:
// nothing would draw it, yet the seek bar would render five times a second. Any other change goes
// through at once; the latest waiting one when the page shows (ADR-537).
let held: DeckState | null = null;
function report(deck: DeckState): void {
  if (document.hidden && onlyPositionMoved(usePlayer.getState().deck, deck)) {
    held = deck;
    return;
  }
  held = null;
  usePlayer.setState({ deck });
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !held) return;
  usePlayer.setState({ deck: held });
  held = null;
});

let changed = false;
window.nusic.on('player.changed', (queue) => {
  changed = true;
  usePlayer.setState({ queue });
});
void window.nusic.player.snapshot({}).then((r) => {
  if (r.ok && !changed) usePlayer.setState({ queue: r.value });
});

// Summaries are cached for the session and fetched again when the library changes, so a cover
// whose thumbnails arrive after the track started still shows up.
// ponytail: refetches every cached summary per change; key it by kind if sessions get huge.
const requested = new Set<number>();
const wanted = new Set<number>();
let scheduled = false;

window.nusic.on('library.changed', () => {
  for (const id of Object.keys(usePlayer.getState().tracks)) wanted.add(Number(id));
  schedule();
});

function want(id: number): void {
  if (requested.has(id)) return;
  requested.add(id);
  wanted.add(id);
  schedule();
}

async function fetchWanted(): Promise<void> {
  scheduled = false;
  const ids = [...wanted].slice(0, 500);
  for (const id of ids) wanted.delete(id);
  if (wanted.size > 0) schedule();
  const r = await window.nusic.library.trackSummaries({ ids });
  usePlayer.setState((s) => {
    const tracks = { ...s.tracks };
    // A failed refetch keeps what was shown; a failed first fetch reads as unknown.
    for (const id of ids) tracks[id] = r.ok ? null : (tracks[id] ?? null);
    if (r.ok) for (const t of r.value.tracks) tracks[t.id] = t;
    return { tracks };
  });
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => void fetchWanted());
}

/** Title and artists for a track: `undefined` while loading, `null` when unknown. */
export function useTrack(id: number | null): TrackSummary | null | undefined {
  const track = usePlayer((s) => (id === null ? null : s.tracks[id]));
  useEffect(() => {
    if (id !== null) want(id);
  }, [id]);
  return track;
}

// Track changes are announced in the bar's polite live region (architecture.md §11): once per
// track the engine starts playing, so a paused session restore stays quiet.
let announced: number | null = null;
usePlayer.subscribe((s) => {
  const { trackId, playing } = s.deck;
  if (!playing || trackId === null || trackId === announced) return;
  const track = s.tracks[trackId];
  if (track === undefined) {
    want(trackId);
    return;
  }
  announced = trackId;
  const title = track?.title ?? t('player.unknownTrack');
  usePlayer.setState({
    announcement: track?.artist
      ? t('player.announce', { title, artist: track.artist })
      : t('player.announceTitle', { title }),
  });
});
