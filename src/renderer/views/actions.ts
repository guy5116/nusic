// What the browse views do with tracks, always through registered commands (architecture.md §5).
import { t } from '../../shared/i18n';
import type { ListSource, TrackRow } from '../../shared/library';
import { CONTEXT_MAX, type ContextSource } from '../../shared/player';
import { runCommand } from '../commands';
import type { MenuEntry } from '../ui/ContextMenu';

type Origin = 'menu' | 'keybinding';

/** Activating a track in a list: the list as displayed becomes the context (architecture.md §8). */
export function playList(
  source: ContextSource,
  ids: readonly number[],
  index: number,
  origin: Origin = 'menu',
): void {
  if (ids.length === 0) return;
  // ponytail: a list over the context cap (100,000) plays from the activated track on.
  const start = ids.length > CONTEXT_MAX ? index : 0;
  runCommand(
    'queue.playContext',
    { source, trackIds: ids.slice(start, start + CONTEXT_MAX), index: index - start },
    origin,
  );
}

export function playNext(ids: readonly number[], origin: Origin = 'menu'): void {
  if (ids.length > 0) runCommand('queue.playNext', { trackIds: ids.slice(0, CONTEXT_MAX) }, origin);
}

export function addToQueue(ids: readonly number[], origin: Origin = 'menu'): void {
  if (ids.length > 0) runCommand('queue.add', { trackIds: ids.slice(0, CONTEXT_MAX) }, origin);
}

export const goTo = (view: string): void => {
  runCommand('nav.go', { view });
};

/** Play, play next and add to queue, plus "go to" for a single track. */
export function trackMenu(ids: readonly number[], play: () => void, row?: TrackRow): MenuEntry[] {
  const entries: MenuEntry[] = [
    { id: 'play', label: t('menu.play'), run: play },
    {
      id: 'playNext',
      label: t('cmd.queue.playNext'),
      run: () => {
        playNext(ids);
      },
    },
    {
      id: 'add',
      label: t('cmd.queue.add'),
      run: () => {
        addToQueue(ids);
      },
    },
  ];
  if (!row) return entries;
  const { albumId, artistId } = row;
  return [
    ...entries,
    'separator',
    {
      id: 'album',
      label: t('menu.goToAlbum'),
      disabled: albumId === null,
      run: () => {
        if (albumId !== null) goTo(`album/${String(albumId)}`);
      },
    },
    {
      id: 'artist',
      label: t('menu.goToArtist'),
      disabled: artistId === null,
      run: () => {
        if (artistId !== null) goTo(`artist/${String(artistId)}`);
      },
    },
  ];
}

/**
 * Track drags carry one item: a JSON array of IDs plus a text summary (ADR-010). Sources set it
 * on a native `dragstart`; React Aria drop targets read it as one text item.
 */
export const TRACK_IDS_TYPE = 'application/x-nusic-track-ids';

export function setTrackDrag(data: DataTransfer, ids: readonly number[]): void {
  data.setData(TRACK_IDS_TYPE, JSON.stringify(ids));
  data.setData('text/plain', t('drag.tracks', { count: ids.length }));
  data.effectAllowed = 'copy';
}

/** The IDs in a dropped track item; anything malformed is dropped. */
export function parseTrackIds(text: string): number[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v)
      ? v.filter((x): x is number => Number.isSafeInteger(x) && (x as number) > 0)
      : [];
  } catch {
    return [];
  }
}

/** A context named by user data (album title, genre, search query); names are capped at 300. */
export const context = (
  kind: Exclude<ContextSource['kind'], 'view'>,
  name: string,
): ContextSource => ({
  kind,
  name: name.slice(0, 300),
});

/** Play, play next and add to queue for a whole collection, fetched when chosen. */
export function collectionMenu(list: ListSource, ctx: ContextSource): MenuEntry[] {
  const withIds = (run: (ids: number[]) => void) => () => {
    void window.nusic.library.list({ source: list }).then((r) => {
      if (r.ok) run(r.value.ids);
    });
  };
  return [
    {
      id: 'play',
      label: t('menu.play'),
      run: withIds((ids) => {
        playList(ctx, ids, 0);
      }),
    },
    {
      id: 'playNext',
      label: t('cmd.queue.playNext'),
      run: withIds((ids) => {
        playNext(ids);
      }),
    },
    {
      id: 'add',
      label: t('cmd.queue.add'),
      run: withIds((ids) => {
        addToQueue(ids);
      }),
    },
  ];
}

/** Genre names travel in routes as base64url UTF-8 (nav.go views are `[A-Za-z0-9_-]` segments). */
export function encodeName(name: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(name)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeName(code: string): string | null {
  try {
    const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(bin, (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}
