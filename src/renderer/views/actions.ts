// What the browse views do with tracks, always through registered commands (architecture.md §5).
import { t } from '../../shared/i18n';
import type { ItemTarget, ListSource, PlaylistRow, TrackRow } from '../../shared/library';
import { CONTEXT_MAX, type ContextSource } from '../../shared/player';
import { runCommand } from '../commands';
import { usePlaylists } from '../stores/playlists';
import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import type { MenuEntry, Submenu } from '../ui/ContextMenu';

type Origin = 'menu' | 'keybinding';

/** Activating a track in a list: the list as displayed becomes the context (architecture.md §8). */
export function playList(
  source: ContextSource,
  ids: readonly number[],
  index: number,
  origin: Origin = 'menu',
): void {
  // A playlist row whose track is gone is 0: it never plays, and the others skip it.
  if (ids[index] === 0) return;
  if (ids.includes(0)) {
    index = ids.slice(0, index).filter((id) => id > 0).length;
    ids = ids.filter((id) => id > 0);
  }
  if (index >= ids.length) return;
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

/** "Remove from library": the database only; the files stay (phase-4 §4.9). */
export function removeFromLibrary(ids: readonly number[], origin: Origin = 'menu'): void {
  if (ids.length > 0)
    runCommand('track.removeFromLibrary', { trackIds: ids.slice(0, CONTEXT_MAX) }, origin);
}

/** "Delete file…": to the OS trash, after main's native confirmation. */
export function deleteFiles(ids: readonly number[], origin: Origin = 'menu'): void {
  if (ids.length > 0)
    runCommand('track.deleteFile', { trackIds: ids.slice(0, CONTEXT_MAX) }, origin);
}

export const goTo = (view: string): void => {
  runCommand('nav.go', { view });
};

export function addToPlaylist(id: number, ids: readonly number[], at?: ItemTarget): void {
  if (ids.length > 0)
    runCommand('playlist.add', {
      id,
      trackIds: ids.slice(0, CONTEXT_MAX),
      ...(at === undefined ? {} : { at }),
    });
}

type WithIds = (run: (ids: number[]) => void) => () => void;

/** Playlists in the "Add to playlist" submenu: a menu is not virtualized (ADR-079). */
const MENU_PLAYLISTS = 25;

/**
 * "Add to playlist": a new playlist, then the most recently changed playlists. Every playlist
 * takes songs dropped on it in the sidebar. `withIds` supplies the tracks. Smart playlists fill
 * themselves, so they are not offered.
 */
function addToPlaylistMenu(withIds: WithIds): Submenu {
  const lists = usePlaylists
    .getState()
    .list.filter((p) => p.kind !== 'smart')
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MENU_PLAYLISTS);
  return {
    id: 'addTo',
    label: t('playlist.addTo'),
    entries: [
      {
        id: 'new',
        label: t('playlist.newWith'),
        run: withIds((trackIds) => {
          useUi.getState().askName({ kind: 'create', trackIds: trackIds.slice(0, CONTEXT_MAX) });
        }),
      },
      ...(lists.length > 0 ? ['separator' as const] : []),
      ...lists.map((p) => ({
        id: `playlist-${String(p.id)}`,
        label: p.name,
        run: withIds((trackIds) => {
          addToPlaylist(p.id, trackIds);
        }),
      })),
    ],
  };
}

/** Love (or unlove) and 0–5 stars for `ids`; `row` says what a single track has now. */
function rateMenu(ids: readonly number[], row?: TrackRow): MenuEntry[] {
  const trackIds = ids.slice(0, CONTEXT_MAX);
  const loved = row?.loved ?? false;
  return [
    {
      id: 'love',
      label: t(loved ? 'menu.unlove' : 'menu.love'),
      run: () => {
        runCommand('track.love', { trackIds, loved: !loved });
      },
    },
    {
      id: 'rating',
      label: t('menu.rating'),
      entries: ([5, 4, 3, 2, 1, 0] as const).map((rating) => ({
        id: `rating-${String(rating)}`,
        label:
          rating === 0
            ? t('menu.noRating')
            : `${'★'.repeat(rating)}  ${t('menu.stars', { count: rating })}`,
        run: () => {
          runCommand('track.rate', { trackIds, rating });
        },
      })),
    },
  ];
}

/** The deletion wording everywhere (phase-4 §4.9): the database only, or the file to the trash. */
function removeMenu(ids: readonly number[]): MenuEntry[] {
  return [
    {
      id: 'removeFromLibrary',
      label: t('menu.removeFromLibrary'),
      run: () => {
        removeFromLibrary(ids);
      },
    },
    {
      id: 'deleteFile',
      label: t('menu.deleteFile'),
      run: () => {
        deleteFiles(ids);
      },
    },
  ];
}

/**
 * Play, play next, add to queue and add to playlist, rating, "go to" for a single track, and the
 * two ways out of the library.
 */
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
    addToPlaylistMenu((run) => () => {
      run([...ids]);
    }),
    {
      id: 'editTags',
      label: t('menu.editTags'),
      run: () => {
        useUi.getState().editTags([...ids]);
      },
    },
    // Where a downloaded song came from (phase-3 §3.6).
    ...(ids.length === 1 && ids[0] !== undefined
      ? [
          {
            id: 'showSource',
            label: t('menu.showSource'),
            run: () => {
              runCommand('track.showSource', { trackId: ids[0] });
            },
          },
        ]
      : []),
    'separator',
    ...rateMenu(ids, row),
  ];
  if (!row) return [...entries, 'separator', ...removeMenu(ids)];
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
    'separator',
    ...removeMenu(ids),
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

/** Play, play next, add to queue and add to playlist for a whole collection, fetched when chosen. */
export function collectionMenu(list: ListSource, ctx: ContextSource): MenuEntry[] {
  const withIds: WithIds = (run) => () => {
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
    addToPlaylistMenu(withIds),
  ];
}

/**
 * A playlist's menu (sidebar and its page): play it, then edit a smart one's rules, rename,
 * duplicate, export, delete.
 */
export function playlistMenu(p: Pick<PlaylistRow, 'id' | 'name' | 'kind'>): MenuEntry[] {
  const { id, name } = p;
  return [
    ...collectionMenu({ kind: 'playlist', id }, context('playlist', name)),
    'separator',
    ...(p.kind === 'smart'
      ? [
          {
            id: 'rules',
            label: t('playlist.editRules'),
            run: () => {
              useUi.getState().editSmart(id);
            },
          },
        ]
      : []),
    {
      id: 'rename',
      label: t('playlist.rename'),
      run: () => {
        useUi.getState().askName({ kind: 'rename', id, name });
      },
    },
    {
      id: 'duplicate',
      label: t('playlist.duplicate'),
      run: () => {
        runCommand('playlist.duplicate', { id });
      },
    },
    {
      id: 'export',
      label: t('playlist.export'),
      run: () => {
        runCommand('playlist.export', { id });
      },
    },
    {
      id: 'exportJspf',
      label: t('playlist.exportJspf'),
      run: () => {
        runCommand('playlist.export', { id, format: 'jspf' });
      },
    },
    // Pinned to the sidebar (phase-6 §6.5).
    useSettings.getState()['layout.pinnedPlaylists'].includes(id)
      ? {
          id: 'unpin',
          label: t('cmd.playlist.unpin'),
          run: () => {
            runCommand('playlist.unpin', { id });
          },
        }
      : {
          id: 'pin',
          label: t('cmd.playlist.pin'),
          run: () => {
            runCommand('playlist.pin', { id });
          },
        },
    'separator',
    {
      id: 'delete',
      label: t('playlist.deleteMenu'),
      run: () => {
        runCommand('playlist.delete', { id });
      },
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
