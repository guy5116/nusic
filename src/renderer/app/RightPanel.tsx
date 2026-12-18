import { DotsSixVerticalIcon, PlaylistIcon, XIcon } from '@phosphor-icons/react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type SyntheticEvent,
} from 'react';
import { isTextDropItem, useDrop } from 'react-aria-components';
import { t } from '../../shared/i18n';
import { UP_NEXT_LIMIT, type QueueSnapshot } from '../../shared/player';
import { runCommand } from '../commands';
import { keymapClaims } from '../keymap';
import { useListActions } from '../lists';
import { usePlayer, useTrack } from '../stores/player';
import { useUi } from '../stores/ui';
import { Button } from '../ui/controls';
import { openContextMenu, pointIn } from '../ui/ContextMenu';
import { slide } from '../ui/motion';
import { ScrollContext, useScrollElement, useScrollMargin } from '../ui/scroll';
import { addToQueue, parseTrackIds, TRACK_IDS_TYPE } from '../views/actions';
import { rowHeight } from '../views/TrackTable';
import { LyricsPanel } from './Lyrics';
import { PanelPlaceMenu, PanelResizer } from './panels';
import styles from './RightPanel.module.css';

type Entry = QueueSnapshot['manual'][number];
type Section = 'manual' | 'upcoming';
/** A queue entry by key, and the row it was last seen at. */
type At = { key: string | null; index: number };

/** Up Next rows dragged within their section. */
const QUEUE_KEYS_TYPE = 'application/x-nusic-queue-keys';
/** Entries fetched per request past the snapshot's first UP_NEXT_LIMIT (ADR-063). */
const BLOCK = UP_NEXT_LIMIT;

/**
 * Rows slide to where a move the user made here put them (phase-7 §7.5, ADR-502): a drag, Alt+↑/↓,
 * the menu or a removal. Other changes (the next song, a change from the palette) don't move them.
 */
let movedAt = -Infinity;
const MOVE_WINDOW_MS = 1000;
const expectMove = (): void => {
  movedAt = performance.now();
};

interface DropLine {
  section: Section;
  key: string;
  position: 'before' | 'after';
}

/**
 * The panel slot: Up Next or the lyrics (phase-4 §4.7), right of the content, under it or floating
 * over it (phase-6 §6.5); the app's grid places it by `data-panel-position`.
 */
export function RightPanel(): React.JSX.Element | null {
  const open = useUi((s) => s.panel);
  const { position, width, height } = useUi((s) => s.place);
  const size = {
    ...(position === 'bottom' ? {} : { width }),
    ...(position === 'right' ? {} : { height }),
  };
  const edges = (
    <>
      {position !== 'bottom' && <PanelResizer axis="x" />}
      {position !== 'right' && <PanelResizer axis="y" />}
    </>
  );
  const panel = useRef<HTMLElement>(null);
  // The panel's content scrolls inside it, so its resizable edges stay put.
  const [scroll, setScroll] = useState<HTMLElement | null>(null);
  const [line, setLine] = useState<DropLine | null>(null);
  // One drop target for the panel: tracks dropped anywhere join the queue; Up Next rows dropped
  // on a row move before or after it.
  const { dropProps, isDropTarget } = useDrop({
    ref: panel,
    getDropOperation: (types) =>
      open !== 'queue'
        ? 'cancel'
        : types.has(QUEUE_KEYS_TYPE)
          ? 'move'
          : types.has(TRACK_IDS_TYPE)
            ? 'copy'
            : 'cancel',
    onDropMove: (e) => {
      setLine(lineAt(panel.current, e.x, e.y));
    },
    onDropExit: () => {
      setLine(null);
    },
    onDrop: (e) => {
      const target = lineAt(panel.current, e.x, e.y);
      setLine(null);
      const item = e.items.find(isTextDropItem);
      if (!item) return;
      if (item.types.has(QUEUE_KEYS_TYPE)) {
        if (!target) return;
        void item.getText(QUEUE_KEYS_TYPE).then((text) => {
          const keys = parseKeys(text);
          const { key, position } = target;
          if (keys.length === 0) return;
          expectMove();
          runCommand('queue.move', { keys, target: { key, position } });
        });
      } else if (item.types.has(TRACK_IDS_TYPE)) {
        void item.getText(TRACK_IDS_TYPE).then((text) => {
          addToQueue(parseTrackIds(text));
        });
      }
    },
  });
  if (!open) return null;
  if (open === 'lyrics')
    return (
      <aside
        className={styles.panel}
        style={size}
        data-ui="right-panel"
        data-state="lyrics"
        data-position={position}
        aria-labelledby="panel-title"
      >
        {edges}
        <div className={styles.scroll}>
          <LyricsPanel />
        </div>
      </aside>
    );
  return (
    <aside
      ref={panel}
      {...dropProps}
      className={styles.panel}
      style={size}
      data-ui="right-panel"
      data-state="queue"
      data-position={position}
      data-drop-target={isDropTarget || undefined}
      aria-labelledby="panel-title"
    >
      {edges}
      <div ref={setScroll} className={styles.scroll}>
        <ScrollContext value={scroll}>
          <UpNext line={line} />
        </ScrollContext>
      </div>
    </aside>
  );
}

/** The row under a drop point (relative to the panel), and which half of it. */
function lineAt(panel: HTMLElement | null, x: number, y: number): DropLine | null {
  if (!panel) return null;
  const r = panel.getBoundingClientRect();
  const row = document
    .elementFromPoint(r.left + x, r.top + y)
    ?.closest<HTMLElement>('[data-key][data-section]');
  const key = row?.dataset.key;
  const section = row?.dataset.section;
  if (!row || key === undefined || (section !== 'manual' && section !== 'upcoming')) return null;
  const box = row.getBoundingClientRect();
  return { section, key, position: r.top + y < box.top + box.height / 2 ? 'before' : 'after' };
}

function parseKeys(text: string): string[] {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v)
      ? v
          .filter((k): k is string => typeof k === 'string' && /^[mc]\d{1,9}$/.test(k))
          .slice(0, 1000)
      : [];
  } catch {
    return [];
  }
}

/** architecture.md §8: the playing track, then the manual queue, then the upcoming context. */
function UpNext({ line }: { line: DropLine | null }): React.JSX.Element {
  const { current, source, manual, manualTotal, upcoming, upcomingTotal } = usePlayer(
    (s) => s.queue,
  );
  const name = source?.kind === 'view' ? t(`nav.${source.name}`) : source?.name;
  const context = source ? t(`queue.context.${source.kind}`, { name }) : '';
  const empty = manualTotal + upcomingTotal === 0;
  return (
    <div className={styles.stack}>
      <header className={styles.header}>
        <h2 id="panel-title" className={styles.title}>
          {t('queue.title')}
        </h2>
        <Button
          variant="quiet"
          isDisabled={empty}
          onPress={() => {
            runCommand('queue.clear', {});
          }}
        >
          {t('queue.clear')}
        </Button>
        <PanelPlaceMenu />
        {/* Saves the playing track and Up Next, named in a dialog (ADR-077). */}
        <Button
          variant="icon"
          aria-label={t('queue.saveAsPlaylist')}
          isDisabled={current === null && empty}
          onPress={() => {
            useUi.getState().askName({ kind: 'saveQueue' });
          }}
        >
          <PlaylistIcon />
        </Button>
      </header>
      {source && (
        <p className={styles.context} data-ui="queue-context">
          {t('queue.playingFrom', { context })}
        </p>
      )}
      {current !== null && (
        <section className={styles.section} data-ui="queue-section" data-state="now">
          <h3 className={styles.heading}>{t('queue.nowPlaying')}</h3>
          <NowPlayingRow id={current} />
        </section>
      )}
      {manualTotal > 0 && (
        <section className={styles.section} data-ui="queue-section" data-state="manual">
          <h3 className={styles.heading}>{t('queue.manual')}</h3>
          <QueueList
            section="manual"
            label={t('queue.manual')}
            first={manual}
            total={manualTotal}
            line={line?.section === 'manual' ? line : null}
          />
        </section>
      )}
      {upcomingTotal > 0 && (
        <section className={styles.section} data-ui="queue-section" data-state="context">
          <h3 className={styles.heading}>{t('queue.from', { context })}</h3>
          <QueueList
            section="upcoming"
            label={t('queue.from', { context })}
            first={upcoming}
            total={upcomingTotal}
            line={line?.section === 'upcoming' ? line : null}
          />
        </section>
      )}
      {empty && <p className={styles.empty}>{t('empty.queue')}</p>}
    </div>
  );
}

function NowPlayingRow({ id }: { id: number }): React.JSX.Element {
  const track = useTrack(id);
  return (
    <div className={styles.row} data-ui="queue-item" data-state="playing">
      <Meta title={track?.title} artist={track?.artist} />
    </div>
  );
}

function Meta({ title, artist }: { title?: string | undefined; artist?: string | undefined }) {
  return (
    <div className={styles.meta}>
      <span className={styles.rowTitle}>{title ?? t('player.unknownTrack')}</span>
      <span className={styles.rowArtist}>{artist || t('player.unknownArtist')}</span>
    </div>
  );
}

/**
 * A section's entries: the snapshot carries the first UP_NEXT_LIMIT; later blocks are fetched as
 * they scroll into view, and dropped whenever the queue changes (a new snapshot).
 */
function useEntries(section: Section, first: Entry[]) {
  const [loaded, setLoaded] = useState({ first, blocks: new Map<number, Entry[]>() });
  const pending = useRef({ first, blocks: new Set<number>() });
  const latest = useRef(first);
  useEffect(() => {
    latest.current = first;
  }, [first]);
  const blocks = loaded.first === first ? loaded.blocks : null;
  const at = (i: number): Entry | undefined =>
    i < BLOCK ? first[i] : blocks?.get(Math.floor(i / BLOCK))?.[i % BLOCK];
  /** Fetches the blocks covering rows `from`..`to` (called from an effect). */
  const request = (from: number, to: number): void => {
    if (pending.current.first !== first) pending.current = { first, blocks: new Set() };
    for (let b = Math.max(1, Math.floor(from / BLOCK)); b <= Math.floor(to / BLOCK); b++) {
      if (blocks?.has(b) || pending.current.blocks.has(b)) continue;
      pending.current.blocks.add(b);
      void window.nusic.player.upNext({ section, offset: b * BLOCK, limit: BLOCK }).then((r) => {
        if (!r.ok || latest.current !== first) return;
        setLoaded((s) => ({
          first,
          blocks: new Map(s.first === first ? s.blocks : []).set(b, r.value.entries),
        }));
      });
    }
  };
  return { at, request };
}

/** One section of Up Next, virtualized against the panel (ADR-010): an ARIA grid. */
function QueueList({
  section,
  label,
  first,
  total,
  line,
}: {
  section: Section;
  label: string;
  first: Entry[];
  total: number;
  line: DropLine | null;
}): React.JSX.Element {
  const [rowH] = useState(() => rowHeight('--queue-row-height'));
  const { at, request } = useEntries(section, first);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // Focus and the range anchor are kept by entry key, so they follow an entry that moves; the
  // last known row stands in while the entry is not on screen. No anchor: ranges start at focus.
  const [focusAt, setFocusAt] = useState<At>({ key: null, index: 0 });
  const [anchorAt, setAnchorAt] = useState<At | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const scroll = useScrollElement();
  const margin = useScrollMargin(body);

  const v = useVirtualizer({
    count: total,
    getScrollElement: () => scroll,
    estimateSize: () => rowH,
    overscan: 6,
    scrollMargin: margin,
    // The focused row stays mounted while scrolled away (ADR-010).
    rangeExtractor: (range) => {
      const r = defaultRangeExtractor(range);
      const f = focusAt.index;
      return f >= range.count || r.includes(f) ? r : [...r, f].sort((a, b) => a - b);
    },
  });
  const items = v.getVirtualItems();
  const lo = items[0]?.index ?? 0;
  const hi = items[items.length - 1]?.index ?? 0;
  useEffect(() => {
    request(lo, hi);
  });

  const rowOf = (p: At): number => {
    const found = p.key === null ? undefined : items.find((it) => at(it.index)?.key === p.key);
    return Math.min(found?.index ?? p.index, Math.max(0, total - 1));
  };
  const focus = rowOf(focusAt);
  const anchor = anchorAt === null ? focus : rowOf(anchorAt);
  const keyboard = useRef(false);
  useLayoutEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-index="${String(focus)}"]`)?.focus();
  });

  // Where each entry's row stood at the last render, so a row a move put elsewhere slides from
  // there. Positions are the virtualizer's, so nothing is measured.
  const was = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const now = new Map<string, number>();
    for (const it of items) {
      const key = at(it.index)?.key;
      if (key !== undefined) now.set(key, it.start);
    }
    if (performance.now() - movedAt < MOVE_WINDOW_MS)
      for (const el of body.current?.children ?? []) {
        const key = el instanceof HTMLElement ? el.dataset.key : undefined;
        const from = key === undefined ? undefined : was.current.get(key);
        const to = key === undefined ? undefined : now.get(key);
        if (from !== undefined && to !== undefined && from !== to && el instanceof HTMLElement)
          slide(el, from - to);
      }
    was.current = now;
  });

  const keysBetween = (a: number, b: number): Set<string> => {
    const out = new Set<string>();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
      const e = at(i);
      if (e) out.add(e.key);
    }
    return out;
  };
  const targets = (index: number): string[] => {
    const key = at(index)?.key;
    if (key === undefined) return [];
    return selected.has(key) ? [...selected].slice(0, 1000) : [key];
  };
  /** keybindings.md: Delete (or Vim's dd) removes the selection. */
  const remove = (): void => {
    if (selected.size === 0) return;
    expectMove();
    runCommand('queue.remove', { keys: [...selected].slice(0, 1000) }, 'keybinding');
    setSelected(new Set());
  };
  /** Alt+↑/↓ and the menu: move the entries one place, keeping focus on them. */
  const shift = (index: number, by: -1 | 1): void => {
    const keys = targets(index);
    const neighbor = at(index + by);
    if (keys.length === 0 || !neighbor || keys.includes(neighbor.key)) return;
    expectMove();
    runCommand('queue.move', {
      keys,
      target: { key: neighbor.key, position: by < 0 ? 'before' : 'after' },
    });
    keyboard.current = true;
  };
  const openMenu = (index: number, x: { x: number; y: number }): void => {
    openContextMenu(x, t('queue.itemMenu'), [
      {
        id: 'up',
        label: t('menu.moveUp'),
        disabled: index === 0,
        run: () => {
          shift(index, -1);
        },
      },
      {
        id: 'down',
        label: t('menu.moveDown'),
        disabled: index >= total - 1,
        run: () => {
          shift(index, 1);
        },
      },
      {
        id: 'remove',
        label: t('cmd.queue.remove'),
        run: () => {
          expectMove();
          runCommand('queue.remove', { keys: targets(index) });
          setSelected(new Set());
        },
      },
    ]);
  };

  const indexOf = (e: SyntheticEvent): number | null => {
    const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-index]') : null;
    return el ? Number(el.dataset.index) : null;
  };
  const onClick = (e: MouseEvent): void => {
    const i = indexOf(e);
    const key = i === null ? undefined : at(i)?.key;
    if (i === null || key === undefined) return;
    if (e.target instanceof Element && e.target.closest('[data-remove]')) {
      expectMove();
      runCommand('queue.remove', { keys: [key] });
      return;
    }
    setFocusAt({ key, index: i });
    if (e.shiftKey) setSelected(keysBetween(anchor, i));
    else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setSelected(next);
      setAnchorAt({ key, index: i });
    } else {
      setSelected(new Set([key]));
      setAnchorAt({ key, index: i });
    }
  };
  const moveTo = (to: number, extend: boolean, keep: boolean): void => {
    const i = Math.max(0, Math.min(total - 1, to));
    v.scrollToIndex(i, { align: 'auto' });
    // A row not fetched yet takes focus now; selecting it needs its key, so it waits a key press.
    const key = at(i)?.key ?? null;
    if (extend) {
      if (anchorAt === null) setAnchorAt(focusAt);
      setSelected(keysBetween(anchor, i));
    } else if (!keep) {
      setSelected(new Set(key === null ? [] : [key]));
      setAnchorAt({ key, index: i });
    }
    keyboard.current = true;
    setFocusAt({ key, index: i });
  };
  // The keymap's list commands: Vim, Delete and Alt+↑/↓ (ADR-324).
  useListActions(grid, {
    move: (to) => {
      if (total === 0) return;
      moveTo({ next: focus + 1, previous: focus - 1, first: 0, last: total - 1 }[to], false, false);
    },
    hasSelection: () => selected.size > 0,
    remove,
    shift: (by) => {
      shift(focus, by);
    },
  });
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLButtonElement || keymapClaims(e.nativeEvent)) return;
    const page = Math.max(1, Math.floor((scroll?.clientHeight ?? 0) / rowH) - 2);
    const move = (to: number): void => {
      moveTo(to, e.shiftKey, e.ctrlKey || e.metaKey);
    };
    if (e.key === 'ArrowDown') move(focus + 1);
    else if (e.key === 'ArrowUp') move(focus - 1);
    else if (e.key === 'PageDown') move(focus + page);
    else if (e.key === 'PageUp') move(focus - page);
    else if (e.key === 'Home') move(0);
    else if (e.key === 'End') move(total - 1);
    else if (e.key === 'Escape' && selected.size > 0) setSelected(new Set());
    else if (e.key === ' ' && (e.ctrlKey || e.metaKey)) {
      const key = at(focus)?.key;
      if (key === undefined) return;
      const next = new Set(selected);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setSelected(next);
      setAnchorAt({ key, index: focus });
    } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      const el = grid.current?.querySelector(`[data-index="${String(focus)}"]`);
      if (el) openMenu(focus, pointIn(el));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={grid}
      role="grid"
      aria-label={label}
      aria-rowcount={total}
      aria-multiselectable="true"
      className={styles.list}
      onKeyDown={onKeyDown}
    >
      <div
        ref={body}
        role="rowgroup"
        className={styles.body}
        style={{ height: v.getTotalSize() }}
        onClick={onClick}
        onContextMenu={(e) => {
          const i = indexOf(e);
          if (i === null) return;
          e.preventDefault();
          openMenu(i, { x: e.clientX, y: e.clientY });
        }}
        onDragStart={(e) => {
          const i = indexOf(e);
          if (i === null) return;
          const keys = targets(i);
          e.dataTransfer.setData(QUEUE_KEYS_TYPE, JSON.stringify(keys));
          e.dataTransfer.setData('text/plain', t('drag.tracks', { count: keys.length }));
          e.dataTransfer.effectAllowed = 'move';
        }}
      >
        {items.map((it) => {
          const entry = at(it.index);
          return (
            <QueueRow
              key={it.index}
              section={section}
              entry={entry}
              index={it.index}
              top={it.start - margin}
              selected={entry !== undefined && selected.has(entry.key)}
              focused={it.index === focus}
              drop={entry !== undefined && line?.key === entry.key ? line.position : null}
            />
          );
        })}
      </div>
    </div>
  );
}

const QueueRow = memo(function QueueRow({
  section,
  entry,
  index,
  top,
  selected,
  focused,
  drop,
}: {
  section: Section;
  entry: Entry | undefined;
  index: number;
  top: number;
  selected: boolean;
  focused: boolean;
  drop: 'before' | 'after' | null;
}): React.JSX.Element {
  const track = useTrack(entry?.trackId ?? null);
  const title = track?.title ?? t('player.unknownTrack');
  return (
    <div
      role="row"
      aria-rowindex={index + 1}
      aria-selected={selected}
      tabIndex={focused ? 0 : -1}
      draggable={entry !== undefined}
      data-index={index}
      data-key={entry?.key}
      data-section={section}
      data-ui="queue-item"
      data-state={selected ? 'selected' : 'idle'}
      data-drop={drop ?? undefined}
      className={styles.row}
      style={{ transform: `translateY(${String(top)}px)` }}
    >
      <div role="gridcell" className={styles.cell}>
        <DotsSixVerticalIcon className={styles.grip} aria-hidden />
        <Meta title={track?.title} artist={track?.artist} />
      </div>
      <div role="gridcell">
        <button
          type="button"
          tabIndex={-1}
          data-remove
          className={styles.remove}
          aria-label={t('queue.remove', { title })}
        >
          <XIcon />
        </button>
      </div>
    </div>
  );
});
