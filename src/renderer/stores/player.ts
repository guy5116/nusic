// The UI's mirror of playback: deck state from the engine port, the queue from main, and
// display metadata for track IDs, fetched in batches.
import { useEffect } from 'react';
import { create } from 'zustand';
import { DeckMessageSchema } from '../../shared/engine-protocol';
import { PORT_MESSAGE } from '../../shared/ipc/contract';
import type { DeckState, QueueSnapshot, TrackSummary } from '../../shared/player';

interface PlayerStore {
  deck: DeckState;
  queue: QueueSnapshot;
  /** `null` once looked up and unknown. */
  tracks: Partial<Record<number, TrackSummary | null>>;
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
  },
  tracks: {},
}));

// Deck state over the engine port; a recreated engine brings a new port.
let port: MessagePort | undefined;
window.addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== window || e.data !== PORT_MESSAGE) return;
  const next = e.ports[0];
  if (!next) return;
  port?.close();
  port = next;
  port.onmessage = (m: MessageEvent<unknown>) => {
    const parsed = DeckMessageSchema.safeParse(m.data);
    if (parsed.success) usePlayer.setState({ deck: parsed.data.state });
  };
});

let changed = false;
window.nusic.on('player.changed', (queue) => {
  changed = true;
  usePlayer.setState({ queue });
});
void window.nusic.player.snapshot({}).then((r) => {
  if (r.ok && !changed) usePlayer.setState({ queue: r.value });
});

// ponytail: summaries are cached for the session; invalidate on `library.changed` once 1.1 emits it.
const requested = new Set<number>();
const wanted = new Set<number>();
let scheduled = false;

async function fetchWanted(): Promise<void> {
  scheduled = false;
  const ids = [...wanted].slice(0, 500);
  for (const id of ids) wanted.delete(id);
  if (wanted.size > 0) schedule();
  const r = await window.nusic.library.trackSummaries({ ids });
  usePlayer.setState((s) => {
    const tracks = { ...s.tracks };
    for (const id of ids) tracks[id] = null;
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
    if (id === null || requested.has(id)) return;
    requested.add(id);
    wanted.add(id);
    schedule();
  }, [id]);
  return track;
}
