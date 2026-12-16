// Shared by both implementations: data, columns, the Queue drop target, commit/paint marks.
import { useCallback, useLayoutEffect, useState } from 'react';
import { DropZone, isTextDropItem, type DropItem } from 'react-aria-components';
import { extraText, fmtDuration, generate, type ColumnId, type Song } from './data';
import { afterPaint, marks, metrics } from './metrics';

export const params = new URLSearchParams(location.search);
const N = Number(params.get('rows') ?? 50_000);
// 'per-row': one DragItem per key (React Aria's usual pattern).
// 'single': one DragItem carrying every id as JSON (proposed for Nusic).
export const PAYLOAD = params.get('payload') === 'single' ? 'single' : 'per-row';
export const ROW_H = 32;

export const ID_TYPE = 'application/x-nusic-track-id';
export const IDS_TYPE = 'application/x-nusic-track-ids';

marks.dataStart = performance.now();
export const SONGS = generate(N);
marks.dataEnd = performance.now();
export const BY_ID = new Map<number, Song>(SONGS.map((s) => [s.id, s]));

export interface ColDef {
  id: ColumnId;
  name: string;
  width: number | `${number}fr`;
  minWidth: number;
}
export const ALL_COLS: ColDef[] = [
  { id: 'title', name: 'Title', width: '2fr', minWidth: 120 },
  { id: 'artist', name: 'Artist', width: '1.5fr', minWidth: 100 },
  { id: 'album', name: 'Album', width: '1.5fr', minWidth: 100 },
  { id: 'duration', name: 'Time', width: 72, minWidth: 56 },
  { id: 'year', name: 'Year', width: 64, minWidth: 56 },
  ...(params.get('cols') === '10'
    ? ([
        { id: 'genre', name: 'Genre', width: 110, minWidth: 60 },
        { id: 'track', name: '#', width: 48, minWidth: 40 },
        { id: 'plays', name: 'Plays', width: 64, minWidth: 48 },
        { id: 'rating', name: 'Rating', width: 90, minWidth: 60 },
        { id: 'added', name: 'Added', width: 100, minWidth: 80 },
      ] satisfies ColDef[])
    : []),
];

export const cellText = (s: Song, c: ColumnId): string =>
  c === 'duration'
    ? fmtDuration(s.duration)
    : c === 'year'
      ? String(s.year)
      : c === 'title' || c === 'artist' || c === 'album'
        ? s[c]
        : extraText(s, c);

/** Drag payload for a set of track ids, in the shape React Aria's getItems / useDrag expect. */
export function dragItems(ids: Iterable<number>): Record<string, string>[] {
  const t = performance.now();
  const list = [...ids];
  const items =
    PAYLOAD === 'single'
      ? [{ [IDS_TYPE]: JSON.stringify(list), 'text/plain': `${list.length} tracks` }]
      : list.map((k) => {
          const s = BY_ID.get(k) as Song;
          return { [ID_TYPE]: String(k), 'text/plain': `${s.title} — ${s.artist}` };
        });
  metrics.drag = { keys: list.length, getItemsMs: performance.now() - t, startedAt: t };
  return items;
}

/** Updates marks.firstCommit / firstPaint / lastPaint after every commit of the calling component. */
export function useCommitMarks(): void {
  useLayoutEffect(() => {
    marks.lastCommit = performance.now();
    if (marks.firstCommit === undefined) {
      marks.firstCommit = marks.lastCommit;
      void afterPaint().then((t) => (marks.firstPaint = t));
    }
    void afterPaint().then((t) => (marks.lastPaint = t));
  });
}

/** The external drop target (stands in for the queue / a playlist in the sidebar). */
export function Queue() {
  const [drops, setDrops] = useState<string[]>([]);
  const onDrop = useCallback(async (items: DropItem[], op: string) => {
    const t = performance.now();
    const text = items.filter(isTextDropItem);
    const ids: string[] = [];
    let bytes = 0;
    const sample: Record<string, string>[] = [];
    for (const it of text) {
      const rec: Record<string, string> = {};
      for (const type of it.types) {
        const v = await it.getText(type);
        rec[type] = v.length > 120 ? `${v.slice(0, 120)}… (${v.length} chars)` : v;
        bytes += v.length;
        if (type === ID_TYPE) ids.push(v);
        if (type === IDS_TYPE) ids.push(...(JSON.parse(v) as number[]).map(String));
      }
      if (sample.length < 3) sample.push(rec);
    }
    metrics.lastDrop = {
      op,
      itemCount: items.length,
      kinds: [...new Set(items.map((i) => i.kind))],
      types: [...new Set(text.flatMap((i) => [...i.types]))],
      ids: ids.length,
      firstIds: ids.slice(0, 5),
      bytes,
      sample,
      readMs: +(performance.now() - t).toFixed(1),
      dragStartToDropMs: metrics.drag ? +(t - metrics.drag.startedAt).toFixed(1) : null,
    };
    setDrops((d) => [`${ids.length} tracks dropped (${op})`, ...d].slice(0, 5));
  }, []);
  return (
    <aside className="side">
      <DropZone
        className="queue"
        data-testid="queue"
        aria-label="Queue"
        getDropOperation={(types) =>
          types.has(ID_TYPE) || types.has(IDS_TYPE) ? 'copy' : 'cancel'
        }
        onDrop={(e) => void onDrop(e.items, e.dropOperation)}
      >
        Queue — drop tracks here
        <ul>
          {drops.map((d, i) => (
            <li key={i}>{d}</li>
          ))}
        </ul>
      </DropZone>
    </aside>
  );
}
