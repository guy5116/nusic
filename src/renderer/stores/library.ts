// The UI's side of the browse views (ADR-060): track rows cached by ID and fetched in batches for
// what is on screen, and a version that bumps when the library changes so views reload.
import { useEffect, useEffectEvent, useState } from 'react';
import { create } from 'zustand';
import type { TrackRow } from '../../shared/library';
import type { Result } from '../../shared/result';
import { showNotice } from './notices';

interface LibraryStore {
  /** Bumps on `library.changed`: lists reload. */
  version: number;
  /** Bumps when rows arrive: tables re-read the cache. */
  rows: number;
}

export const useLibrary = create<LibraryStore>()(() => ({ version: 0, rows: 0 }));

// ponytail: the cache is unbounded (about 200 bytes a row, 10 MB at 50,000); evict if it matters.
const cache = new Map<number, TrackRow>();
const inflight = new Set<number>();
/** Asked for and not in the library. */
const unknown = new Set<number>();
const wanted = new Set<number>();
let scheduled = false;
let generation = 0;

window.nusic.on('library.changed', ({ kinds }) => {
  // Playlist edits change no track rows (stores/playlists.ts reloads playlists).
  if (kinds.every((k) => k === 'playlists')) return;
  generation++;
  cache.clear();
  inflight.clear();
  unknown.clear();
  useLibrary.setState((s) => ({ version: s.version + 1, rows: s.rows + 1 }));
});

async function flush(): Promise<void> {
  scheduled = false;
  const ids = [...wanted].slice(0, 500);
  for (const id of ids) {
    wanted.delete(id);
    inflight.add(id);
  }
  if (wanted.size > 0) schedule();
  const gen = generation;
  const r = await window.nusic.library.rows({ ids });
  if (gen !== generation) return;
  for (const id of ids) inflight.delete(id);
  if (r.ok) for (const row of r.value.rows) cache.set(row.id, row);
  for (const id of ids) if (!cache.has(id)) unknown.add(id);
  useLibrary.setState((s) => ({ rows: s.rows + 1 }));
}

function schedule(): void {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => void flush());
}

/** Fetches rows not cached yet; `rowOf` returns them once they arrive. 0 (no track) is skipped. */
export function ensureRows(ids: readonly number[]): void {
  for (const id of ids)
    if (id > 0 && !cache.has(id) && !inflight.has(id) && !unknown.has(id)) wanted.add(id);
  if (wanted.size > 0) schedule();
}

export const rowOf = (id: number): TrackRow | undefined => cache.get(id);

/**
 * Loads view data and reloads it when `key` or the library changes; a response to an older key
 * is dropped. Until the first response, `undefined`; after that the last data stays while the
 * next loads, so a re-sort or a new search doesn't flash empty. Views for different items
 * (album pages) are keyed by the item so they start fresh.
 */
export function useLibraryData<T>(key: string, load: () => Promise<Result<T>>): T | undefined {
  const version = useLibrary((s) => s.version);
  const [value, setValue] = useState<T | undefined>(undefined);
  const run = useEffectEvent(load);
  useEffect(() => {
    let live = true;
    void run().then((r) => {
      if (!live) return;
      if (r.ok) setValue(r.value);
      // The view keeps what it showed; the failure is said once, as a notice.
      else showNotice({ level: 'error', messageKey: r.error.messageKey });
    });
    return () => {
      live = false;
    };
  }, [key, version]);
  return value;
}
