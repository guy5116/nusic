// The sidebar's playlists (phase-1 §1.6, ADR-075): a virtualized listbox with one tab stop.
// Enter or a click opens a playlist; Alt+↑/↓ or a drag reorders; F2 renames; Delete deletes;
// songs dropped on a playlist are added to it. Smart playlists (phase-4 §4.5) take no songs.
import { LinkIcon, PlaylistIcon, PlusIcon, SparkleIcon } from '@phosphor-icons/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { isTextDropItem, useDrop } from 'react-aria-components';
import { useLocation } from 'wouter';
import { t } from '../../shared/i18n';
import type { PlaylistRow } from '../../shared/library';
import { runCommand } from '../commands';
import { keymapClaims } from '../keymap';
import { useListActions } from '../lists';
import { usePlaylists } from '../stores/playlists';
import { useUi } from '../stores/ui';
import { Button } from '../ui/controls';
import { openContextMenu, pointIn } from '../ui/ContextMenu';
import { addToPlaylist, parseTrackIds, playlistMenu, TRACK_IDS_TYPE } from '../views/actions';
import { rowHeight } from '../views/TrackTable';
import styles from './Sidebar.module.css';

/** A sidebar playlist dragged to a new place carries its ID. */
const PLAYLIST_TYPE = 'application/x-nusic-playlist';

/** Where a drag over the list lands: into a playlist (songs) or beside it (a playlist). */
interface DropAt {
  id: number;
  position: 'before' | 'after' | 'into';
}

export function SidebarPlaylists({ current }: { current: number | null }): React.JSX.Element {
  const list = usePlaylists((s) => s.list);
  const askName = useUi((s) => s.askName);
  const editSmart = useUi((s) => s.editSmart);
  const [, navigate] = useLocation();
  const pane = useRef<HTMLDivElement>(null);
  const [itemH] = useState(() => rowHeight('--sidebar-row-height'));
  const [focusId, setFocusId] = useState<number | null>(null);
  const [drop, setDrop] = useState<DropAt | null>(null);
  const found = list.findIndex((p) => p.id === (focusId ?? current));
  const focus = found >= 0 ? found : 0;

  const v = useVirtualizer({
    count: list.length,
    getScrollElement: () => pane.current,
    estimateSize: () => itemH,
    overscan: 10,
  });
  // Keyboard focus follows the focused playlist, also after it moved.
  const keyboard = useRef(false);
  useLayoutEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    v.scrollToIndex(focus, { align: 'auto' });
    pane.current?.querySelector<HTMLElement>(`[data-index="${String(focus)}"]`)?.focus();
  });

  const open = (p: PlaylistRow): void => {
    navigate(`/playlist/${String(p.id)}`);
  };
  const focusAt = (i: number): void => {
    const p = list[i];
    if (!p) return;
    keyboard.current = true;
    setFocusId(p.id);
    v.scrollToIndex(i, { align: 'auto' });
  };
  const move = (i: number, by: -1 | 1): void => {
    const p = list[i];
    const next = list[i + by];
    if (!p || !next) return;
    keyboard.current = true;
    setFocusId(p.id);
    runCommand('playlist.reorder', {
      id: p.id,
      target: { id: next.id, position: by < 0 ? 'before' : 'after' },
    });
  };
  const menu = (p: PlaylistRow, at: { x: number; y: number }): void => {
    setFocusId(p.id);
    openContextMenu(at, p.name, playlistMenu(p));
  };
  // The keymap's list commands: Vim, F2, Delete and Alt+↑/↓ act on the focused playlist (ADR-324).
  useListActions(pane, {
    move: (to) => {
      focusAt({ next: focus + 1, previous: focus - 1, first: 0, last: list.length - 1 }[to]);
    },
    hasSelection: () => list[focus] !== undefined,
    remove: () => {
      const p = list[focus];
      if (p) runCommand('playlist.delete', { id: p.id });
    },
    shift: (by) => {
      move(focus, by);
    },
    rename: () => {
      const p = list[focus];
      if (p) askName({ kind: 'rename', id: p.id, name: p.name });
    },
  });
  const onKeyDown = (e: KeyboardEvent): void => {
    const p = list[focus];
    if (!p || keymapClaims(e.nativeEvent)) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => {
        focusAt(focus + 1);
      },
      ArrowUp: () => {
        focusAt(focus - 1);
      },
      Home: () => {
        focusAt(0);
      },
      End: () => {
        focusAt(list.length - 1);
      },
      Enter: () => {
        open(p);
      },
      ContextMenu: () => {
        const el = pane.current?.querySelector(`[data-index="${String(focus)}"]`);
        if (el) menu(p, pointIn(el));
      },
    };
    const action = e.key === 'F10' && e.shiftKey ? keys.ContextMenu : keys[e.key];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  };

  /** The playlist under a drop point (relative to the pane), and where on it. */
  const dropAt = (x: number, y: number, songs: boolean): DropAt | null => {
    const el = pane.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const row = document
      .elementFromPoint(r.left + x, r.top + y)
      ?.closest<HTMLElement>('[role="option"][data-index]');
    const p = row && el.contains(row) ? list[Number(row.dataset.index)] : undefined;
    if (!row || !p) return null;
    if (songs) return p.kind === 'smart' ? null : { id: p.id, position: 'into' };
    const box = row.getBoundingClientRect();
    return { id: p.id, position: r.top + y < box.top + box.height / 2 ? 'before' : 'after' };
  };
  // Whether the drag over the list is a playlist (reorder) rather than songs (add).
  const reordering = useRef(false);
  const { dropProps } = useDrop({
    ref: pane,
    getDropOperation: (types) => {
      reordering.current = types.has(PLAYLIST_TYPE);
      return reordering.current ? 'move' : types.has(TRACK_IDS_TYPE) ? 'copy' : 'cancel';
    },
    onDropMove: (e) => {
      setDrop(dropAt(e.x, e.y, !reordering.current));
    },
    onDropExit: () => {
      setDrop(null);
    },
    onDrop: (e) => {
      const item = e.items.find(isTextDropItem);
      const reorder = item?.types.has(PLAYLIST_TYPE) ?? false;
      const at = dropAt(e.x, e.y, !reorder);
      setDrop(null);
      if (!item || !at) return;
      if (reorder) {
        void item.getText(PLAYLIST_TYPE).then((text) => {
          const id = Number(text);
          if (Number.isSafeInteger(id) && id > 0 && id !== at.id && at.position !== 'into')
            runCommand('playlist.reorder', { id, target: { id: at.id, position: at.position } });
        });
      } else if (item.types.has(TRACK_IDS_TYPE)) {
        void item.getText(TRACK_IDS_TYPE).then((text) => {
          addToPlaylist(at.id, parseTrackIds(text));
        });
      }
    },
  });

  return (
    <section className={styles.section} aria-labelledby="playlists-heading">
      <div className={styles.sectionHead}>
        <h2 id="playlists-heading" className={styles.sectionTitle}>
          {t('nav.playlists')}
        </h2>
        <div className={styles.sectionActions}>
          <Button
            variant="icon"
            aria-label={t('nav.newSmart')}
            onPress={() => {
              editSmart();
            }}
          >
            <SparkleIcon />
          </Button>
          <Button
            variant="icon"
            aria-label={t('nav.newPlaylist')}
            onPress={() => {
              askName({ kind: 'create' });
            }}
          >
            <PlusIcon />
          </Button>
        </div>
      </div>
      {list.length === 0 && <p className={styles.hint}>{t('nav.noPlaylists')}</p>}
      <div
        ref={pane}
        {...dropProps}
        role="listbox"
        aria-labelledby="playlists-heading"
        className={styles.playlists}
        data-ui="sidebar-playlists"
        hidden={list.length === 0}
        onKeyDown={onKeyDown}
        // Keys act on the playlist that has focus, however it got there.
        onFocus={(e) => {
          const p = list[Number((e.target as HTMLElement).dataset.index)];
          if (p && p.id !== focusId) setFocusId(p.id);
        }}
        onDragStart={(e) => {
          const row = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
          const p = list[Number(row?.dataset.index)];
          if (!p) return;
          e.dataTransfer.setData(PLAYLIST_TYPE, String(p.id));
          e.dataTransfer.effectAllowed = 'move';
        }}
      >
        <div style={{ position: 'relative', height: v.getTotalSize() }}>
          {v.getVirtualItems().map((it) => {
            const p = list[it.index];
            if (!p) return null;
            const active = p.id === current;
            return (
              <div
                key={p.id}
                role="option"
                aria-selected={active}
                aria-posinset={it.index + 1}
                aria-setsize={list.length}
                tabIndex={it.index === focus ? 0 : -1}
                draggable
                data-index={it.index}
                data-ui="sidebar-playlist"
                data-state={active ? 'active' : 'idle'}
                data-kind={p.kind}
                data-drop={drop?.id === p.id ? drop.position : undefined}
                className={styles.playlist}
                style={{ transform: `translateY(${String(it.start)}px)` }}
                onClick={() => {
                  setFocusId(p.id);
                  open(p);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  menu(p, { x: e.clientX, y: e.clientY });
                }}
              >
                {p.kind === 'smart' ? (
                  <SparkleIcon className={styles.icon} aria-hidden />
                ) : p.kind === 'linked' ? (
                  <LinkIcon className={styles.icon} aria-hidden />
                ) : (
                  <PlaylistIcon className={styles.icon} aria-hidden />
                )}
                <span className={styles.playlistName}>{p.name}</span>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
