// The track table (phase-1 §1.3, ADR-010): @tanstack/react-virtual windows the rows; the ARIA
// grid, roving focus, keys and multi-select are written here. Following spike S6's rules: column
// widths are px (resolved in JS), the row height is one token, rows are memoized and hold no
// hooks or handlers (clicks, menus and native drags are delegated to the row group), and
// selection and focus are track IDs. Columns sort, resize, reorder and hide; their state is the
// `layout.trackColumns` setting. Rows are fetched by ID for what is on screen (ADR-060).
import { SpeakerHighIcon } from '@phosphor-icons/react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type SyntheticEvent,
} from 'react';
import { i18n, t } from '../../shared/i18n';
import {
  COLUMN_MIN_WIDTH,
  DEFAULT_COLUMNS,
  visibleColumns,
  type ColumnId,
  type TrackColumns,
  type TrackRow,
} from '../../shared/library';
import type { ContextSource } from '../../shared/player';
import { formatTime } from '../app/NowPlayingBar';
import { ensureRows, rowOf, useLibrary } from '../stores/library';
import { usePlayer } from '../stores/player';
import { setSetting, useSetting } from '../stores/settings';
import { openContextMenu, pointIn, type MenuEntry } from '../ui/ContextMenu';
import { useScrollElement, useScrollMargin } from '../ui/scroll';
import { addToQueue, playList, playNext, setTrackDrag, trackMenu } from './actions';
import {
  actionTarget,
  noSelection,
  resolveWidths,
  select,
  selectAll,
  selectedIds,
  type Selection,
} from './table';
import styles from './TrackTable.module.css';

const NUMERIC = new Set<ColumnId>(['year', 'track', 'duration', 'plays', 'added']);
/** px a resize key press moves a column edge. */
const RESIZE_STEP = 16;
/** Type-ahead keeps adding to what was typed until a pause this long (keybindings.md chords). */
const TYPE_AHEAD_MS = 800;
const FIND_BY = ['title', 'artist', 'album'] as const;
const findBy = (c: ColumnId): c is (typeof FIND_BY)[number] =>
  (FIND_BY as readonly ColumnId[]).includes(c);

/** A list's fixed row height from its token (any length, `calc` included), read on mount. */
export function rowHeight(token = '--row-height'): number {
  const probe = document.createElement('div');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.height = `var(${token})`;
  document.body.append(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return h || 36;
}

const dateFormat = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' });

function cellText(r: TrackRow, c: ColumnId): string {
  switch (c) {
    case 'title':
      return r.title;
    case 'artist':
      return r.artist || t('player.unknownArtist');
    case 'album':
      return r.album;
    case 'genre':
      return r.genre;
    case 'year':
      return r.year === null ? '' : String(r.year);
    case 'track':
      if (r.trackNo === null) return '';
      return r.discNo !== null && r.discNo > 1
        ? `${String(r.discNo)}-${String(r.trackNo)}`
        : String(r.trackNo);
    case 'duration':
      return r.durationMs === null ? '' : formatTime(r.durationMs / 1000);
    case 'plays':
      return String(r.plays);
    case 'added':
      return dateFormat.format(r.addedAt);
  }
}

const cls = (...names: (string | false)[]): string =>
  names
    .filter((n): n is string => n !== false)
    .map((n) => styles[n] ?? '')
    .join(' ');

/** The row index an event happened in (rows carry `data-index`). */
function rowIndex(e: SyntheticEvent): number | null {
  const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-index]') : null;
  return el ? Number(el.dataset.index) : null;
}

export interface TrackTableProps {
  ids: readonly number[];
  /** Accessible name of the grid. */
  label: string;
  /** The queue context when a row is played. */
  source: ContextSource;
  /** Header clicks sort (the Songs view); other lists keep their own order. */
  sortable?: boolean;
  /** Columns this list never shows (an album's own tracks don't need the album). */
  exclude?: readonly ColumnId[];
}

export function TrackTable({
  ids,
  label,
  source,
  sortable = false,
  exclude = [],
}: TrackTableProps): React.JSX.Element {
  const settings = useSetting('layout.trackColumns');
  // Widths while a resize drag is in progress; saved on release.
  const [live, setLive] = useState<TrackColumns['widths'] | null>(null);
  const excluded = exclude.join(',');
  const columns = useMemo(
    () => visibleColumns(settings).filter((c) => !excluded.split(',').includes(c)),
    [settings, excluded],
  );
  const current = usePlayer((s) => s.queue.current);
  useLibrary((s) => s.rows); // re-render as rows arrive
  const version = useLibrary((s) => s.version); // the cache empties when the library changes
  const [rowH] = useState(() => rowHeight());
  const descId = useId();

  const [sel, setSel] = useState<Selection>(noSelection);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const count = ids.length;
  const found = focusId === null ? -1 : ids.indexOf(focusId);
  const focus = found >= 0 ? found : 0; // the row that is the tab stop

  const grid = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const scroll = useScrollElement();
  const margin = useScrollMargin(body);

  // Column tracks are px from the header row's inner width (one ResizeObserver).
  const headerRow = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ inner: 0, gap: 0 });
  useLayoutEffect(() => {
    const el = headerRow.current;
    if (!el) return;
    const measure = (): void => {
      const cs = getComputedStyle(el);
      const inner =
        el.clientWidth - Number.parseFloat(cs.paddingLeft) - Number.parseFloat(cs.paddingRight);
      const gap = Number.parseFloat(cs.columnGap) || 0;
      setBox((b) => (b.inner === inner && b.gap === gap ? b : { inner, gap }));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  const widths = live ?? settings.widths;
  const px = resolveWidths(columns, widths, box.inner, box.gap);
  const template = px.map((w) => `${String(w)}px`).join(' ');

  const v = useVirtualizer({
    count,
    getScrollElement: () => scroll,
    estimateSize: () => rowH,
    overscan: 12,
    scrollMargin: margin,
    scrollPaddingStart: rowH, // under the sticky header
    // The focused row stays mounted while scrolled away, so focus is never lost.
    rangeExtractor: (range) => {
      const r = defaultRangeExtractor(range);
      const f = focus;
      return f >= range.count || r.includes(f) ? r : [...r, f].sort((a, b) => a - b);
    },
  });
  const items = v.getVirtualItems();
  const visibleKey = items.map((it) => ids[it.index] ?? 0).join(',');
  // Visible rows are fetched when they come into view, and again after the cache was emptied
  // (a library change that leaves this list's ids as they were, such as new cover thumbnails).
  useEffect(() => {
    ensureRows(visibleKey === '' ? [] : visibleKey.split(',').map(Number));
  }, [visibleKey, version]);

  // Keyboard moves focus to the new row once it is mounted.
  const keyboard = useRef(false);
  useLayoutEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    grid.current
      ?.querySelector<HTMLElement>(`[data-index="${String(focus)}"]`)
      ?.focus({ preventScroll: true });
  });

  const changeSelection = (next: Selection): void => {
    setSel(next);
    if (next.keys.size > 1) setAnnouncement(t('table.selected', { count: next.keys.size }));
  };
  const focusRow = (index: number): void => {
    const id = ids[index];
    if (id === undefined) return;
    keyboard.current = true;
    setFocusId(id);
    v.scrollToIndex(index, { align: 'auto' });
  };
  // Type-ahead (ADR-066): jumps to the first row whose sort column (the title in lists without
  // one) starts with what was typed.
  const typed = useRef({ text: '', at: -Infinity });
  const typeAhead = (key: string): void => {
    const now = performance.now();
    const text = (now - typed.current.at < TYPE_AHEAD_MS ? typed.current.text : '') + key;
    typed.current = { text, at: now };
    const by = sortable && findBy(settings.sort.by) ? settings.sort.by : 'title';
    void window.nusic.library.find({ ids: [...ids], by, text }).then((r) => {
      if (!r.ok || r.value.id === null || typed.current.text !== text) return;
      const i = ids.indexOf(r.value.id);
      if (i < 0) return;
      changeSelection(select(sel, ids, i, 'replace'));
      focusRow(i);
    });
  };
  const play = (index: number, origin: 'menu' | 'keybinding' = 'menu'): void => {
    playList(source, ids, index, origin);
  };
  const openMenu = (index: number, at: { x: number; y: number }): void => {
    const id = ids[index];
    if (id === undefined) return;
    const next = sel.keys.has(id) ? sel : select(sel, ids, index, 'replace');
    changeSelection(next);
    setFocusId(id);
    const target = actionTarget(next, ids, index);
    const entries = trackMenu(
      target,
      () => {
        if (target.length === 1) play(index);
        else playList({ kind: 'tracks', name: '' }, target, 0);
      },
      target.length === 1 ? rowOf(id) : undefined,
    );
    openContextMenu(at, t('table.trackMenu'), entries);
  };

  const onClick = (e: MouseEvent): void => {
    const i = rowIndex(e);
    const id = i === null ? undefined : ids[i];
    if (i === null || id === undefined) return;
    const mode = e.shiftKey ? 'extend' : e.ctrlKey || e.metaKey ? 'toggle' : 'replace';
    changeSelection(select(sel, ids, i, mode));
    setFocusId(id);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (count === 0 || e.target instanceof HTMLButtonElement) return;
    if (e.target instanceof HTMLElement && e.target.role === 'separator') return;
    const f = focus;
    const mod = e.ctrlKey || e.metaKey;
    const page = Math.max(1, Math.floor((scroll?.clientHeight ?? 0) / rowH) - 2);
    const move = (to: number): void => {
      const i = Math.max(0, Math.min(count - 1, to));
      if (e.shiftKey) {
        // A first Shift+move anchors at the row that had focus.
        const base = sel.anchor === null ? { ...sel, anchor: ids[f] ?? null } : sel;
        changeSelection(select(base, ids, i, 'extend'));
      } else if (!mod) changeSelection(select(sel, ids, i, 'replace'));
      focusRow(i);
    };
    // Printable keys type ahead. Space, `/` and Q keep their bindings unless typing is under way.
    const typing = performance.now() - typed.current.at < TYPE_AHEAD_MS;
    if (e.key.length === 1 && !mod && !e.altKey && (typing || !' /qQ'.includes(e.key))) {
      typeAhead(e.key);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    switch (e.key) {
      case 'ArrowDown':
        move(f + 1);
        break;
      case 'ArrowUp':
        // From the first row, up to the column headers (the table is one tab stop).
        if (f === 0 && !e.shiftKey && !mod) headerRow.current?.querySelector('button')?.focus();
        else move(f - 1);
        break;
      case 'PageDown':
        move(f + page);
        break;
      case 'PageUp':
        move(f - page);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(count - 1);
        break;
      case 'Enter':
        play(f, 'keybinding');
        break;
      case ' ':
        if (!mod) return; // Space alone is play/pause (keybindings.md)
        changeSelection(select(sel, ids, f, 'toggle'));
        break;
      case 'a':
      case 'A':
        if (!mod) return;
        changeSelection(selectAll(sel, ids));
        break;
      case 'Escape':
        if (sel.keys.size === 0) return;
        changeSelection(noSelection);
        setAnnouncement(t('table.selected', { count: 0 }));
        break;
      // keybindings.md: Q adds the selection to the queue, Shift+Q plays it next.
      case 'q':
      case 'Q':
        if (mod || e.altKey || sel.keys.size === 0) return;
        if (e.shiftKey) playNext(selectedIds(sel, ids), 'keybinding');
        else addToQueue(selectedIds(sel, ids), 'keybinding');
        break;
      case 'ContextMenu':
      case 'F10': {
        if (e.key === 'F10' && !e.shiftKey) return;
        const el = grid.current?.querySelector(`[data-index="${String(f)}"]`);
        if (el) openMenu(f, pointIn(el));
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const sortState =
    sortable && columns.includes(settings.sort.by)
      ? t(settings.sort.desc ? 'table.sortedDesc' : 'table.sortedAsc', {
          column: t(`column.${settings.sort.by}`),
        })
      : '';

  return (
    <>
      <div
        ref={grid}
        role="grid"
        aria-label={label}
        aria-rowcount={count + 1}
        aria-colcount={columns.length}
        aria-multiselectable="true"
        aria-describedby={sortState ? descId : undefined}
        className={cls('table')}
        data-ui="track-table"
        style={{ '--cols': template } as CSSProperties}
        onKeyDown={onKeyDown}
      >
        <Header
          rowRef={headerRow}
          columns={columns}
          px={px}
          settings={settings}
          sortable={sortable}
          onResize={setLive}
          onAnnounce={setAnnouncement}
        />
        <div
          ref={body}
          role="rowgroup"
          className={cls('body')}
          style={{ height: v.getTotalSize() }}
          onClick={onClick}
          onDoubleClick={(e) => {
            const i = rowIndex(e);
            if (i !== null) play(i);
          }}
          onContextMenu={(e) => {
            const i = rowIndex(e);
            if (i === null) return;
            e.preventDefault();
            openMenu(i, { x: e.clientX, y: e.clientY });
          }}
          onDragStart={(e) => {
            const i = rowIndex(e);
            if (i !== null) setTrackDrag(e.dataTransfer, actionTarget(sel, ids, i));
          }}
        >
          {items.map((it) => {
            const id = ids[it.index];
            if (id === undefined) return null;
            return (
              <Row
                key={id}
                index={it.index}
                top={it.start - margin}
                row={rowOf(id)}
                columns={columns}
                selected={sel.keys.has(id)}
                focused={focus === it.index}
                current={current === id}
              />
            );
          })}
        </div>
      </div>
      {/* Outside the grid, which may own only rows. */}
      <div aria-live="polite" className={cls('srOnly')}>
        {announcement}
      </div>
      {sortState && (
        <span id={descId} hidden>
          {sortState}
        </span>
      )}
    </>
  );
}

interface RowProps {
  index: number;
  top: number;
  row: TrackRow | undefined;
  columns: ColumnId[];
  selected: boolean;
  focused: boolean;
  current: boolean;
}

const Row = memo(function Row({
  index,
  top,
  row,
  columns,
  selected,
  focused,
  current,
}: RowProps): React.JSX.Element {
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      tabIndex={focused ? 0 : -1}
      draggable
      data-index={index}
      data-ui="track-row"
      data-state={selected ? 'selected' : 'idle'}
      data-current={current || undefined}
      className={cls('row', 'grid')}
      style={{ transform: `translateY(${String(top)}px)` }}
    >
      {columns.map((c, ci) => (
        <div
          key={c}
          role={c === 'title' ? 'rowheader' : 'gridcell'}
          aria-colindex={ci + 1}
          className={cls('cell', NUMERIC.has(c) && 'numeric')}
        >
          {c === 'title' && current && (
            <SpeakerHighIcon className={cls('playing')} aria-label={t('table.playing')} />
          )}
          {row ? cellText(row, c) : ''}
        </div>
      ))}
    </div>
  );
});

function Header({
  rowRef,
  columns,
  px,
  settings,
  sortable,
  onResize,
  onAnnounce,
}: {
  rowRef: React.RefObject<HTMLDivElement | null>;
  columns: ColumnId[];
  px: number[];
  settings: TrackColumns;
  sortable: boolean;
  onResize: (w: TrackColumns['widths'] | null) => void;
  onAnnounce: (s: string) => void;
}): React.JSX.Element {
  const [dragging, setDragging] = useState<ColumnId | null>(null);
  const cells = useRef(new Map<ColumnId, HTMLElement>());
  const save = (next: Partial<TrackColumns>): void => {
    setSetting('layout.trackColumns', { ...settings, ...next });
  };
  const name = (c: ColumnId): string => t(`column.${c}`);

  const sortBy = (c: ColumnId, desc?: boolean): void => {
    const d = desc ?? (settings.sort.by === c ? !settings.sort.desc : false);
    save({ sort: { by: c, desc: d } });
    onAnnounce(t(d ? 'table.sortedDesc' : 'table.sortedAsc', { column: name(c) }));
  };
  const moveTo = (c: ColumnId, to: number): void => {
    const order = visibleColumns({ ...settings, hidden: [] }).filter((x) => x !== c);
    const anchor = columns[to];
    const at = anchor === undefined ? order.length : order.indexOf(anchor);
    order.splice(at < 0 ? order.length : at, 0, c);
    save({ order });
  };
  const widthOf = (c: ColumnId): number => px[columns.indexOf(c)] ?? 120;
  const resized = (c: ColumnId, w: number): TrackColumns['widths'] => ({
    ...settings.widths,
    [c]: Math.min(2000, Math.max(COLUMN_MIN_WIDTH, Math.round(w))),
  });

  const columnMenu = (c: ColumnId, at: { x: number; y: number }): void => {
    const i = columns.indexOf(c);
    const hidden = visibleColumns({ ...settings, hidden: [] }).filter(
      (x) => !columns.includes(x) && settings.hidden.includes(x),
    );
    const entries: MenuEntry[] = [
      ...(sortable
        ? [
            {
              id: 'asc',
              label: t('table.sortAsc'),
              run: () => {
                sortBy(c, false);
              },
            },
            {
              id: 'desc',
              label: t('table.sortDesc'),
              run: () => {
                sortBy(c, true);
              },
            },
            'separator' as const,
          ]
        : []),
      {
        id: 'left',
        label: t('table.moveLeft'),
        disabled: i <= 0,
        run: () => {
          moveTo(c, i - 1);
        },
      },
      {
        id: 'right',
        label: t('table.moveRight'),
        disabled: i >= columns.length - 1,
        run: () => {
          moveTo(c, i + 2);
        },
      },
      {
        id: 'hide',
        label: t('table.hide', { column: name(c) }),
        disabled: c === 'title',
        run: () => {
          save({ hidden: [...settings.hidden, c] });
        },
      },
      'separator',
      ...hidden.map((h) => ({
        id: `show-${h}`,
        label: t('table.show', { column: name(h) }),
        run: () => {
          save({ hidden: settings.hidden.filter((x) => x !== h) });
        },
      })),
      {
        id: 'reset',
        label: t('table.reset'),
        run: () => {
          save(DEFAULT_COLUMNS);
        },
      },
    ];
    openContextMenu(at, t('table.columnMenu', { column: name(c) }), entries);
  };

  /** Dragging a header past 6 px reorders; a plain click sorts. */
  const onHeaderPointerDown = (e: PointerEvent<HTMLButtonElement>, c: ColumnId): void => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const x0 = e.clientX;
    let moved = false;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => {
      if (!moved && Math.abs(m.clientX - x0) > 6) {
        moved = true;
        setDragging(c);
      }
    };
    el.onpointerup = (u) => {
      el.onpointermove = null;
      el.onpointerup = null;
      if (!moved) return;
      setDragging(null);
      // Drop before the first column whose middle is right of the pointer.
      const to = columns.findIndex((x) => {
        const r = cells.current.get(x)?.getBoundingClientRect();
        return r !== undefined && u.clientX < r.left + r.width / 2;
      });
      const from = columns.indexOf(c);
      const target = to < 0 ? columns.length : to;
      if (target !== from && target !== from + 1) moveTo(c, target);
      // The click that follows a drag must not sort.
      el.addEventListener(
        'click',
        (ev) => {
          ev.stopPropagation();
        },
        { capture: true, once: true },
      );
    };
  };

  const resizeBy = (c: ColumnId, step: number): void => {
    save({ widths: resized(c, widthOf(c) + step) });
  };
  /**
   * Header keys (headers are not tab stops; ↑ from the first row reaches them): ←/→ and
   * Home/End move between headers, Shift+←/→ resizes, ↓ returns to the rows, Shift+F10 or the
   * Menu key opens the column menu. Enter and Space sort (the button's own click).
   */
  const onHeaderKey = (e: KeyboardEvent<HTMLButtonElement>, c: ColumnId, ci: number): boolean => {
    const buttons = rowRef.current?.querySelectorAll('button');
    const go = (i: number): void => {
      buttons?.[Math.max(0, Math.min(columns.length - 1, i))]?.focus();
    };
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))
      columnMenu(c, pointIn(e.currentTarget));
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.shiftKey)
      resizeBy(c, e.key === 'ArrowRight' ? RESIZE_STEP : -RESIZE_STEP);
    else if (e.key === 'ArrowLeft') go(ci - 1);
    else if (e.key === 'ArrowRight') go(ci + 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(columns.length - 1);
    else if (e.key === 'ArrowDown')
      rowRef.current
        ?.closest('[role="grid"]')
        ?.querySelector<HTMLElement>('[role="row"][tabindex="0"]')
        ?.focus();
    else return false;
    return true;
  };

  const onResizeDown = (e: PointerEvent<HTMLDivElement>, c: ColumnId): void => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const start = widthOf(c);
    const x0 = e.clientX;
    let last = settings.widths;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => {
      last = resized(c, start + m.clientX - x0);
      onResize(last);
    };
    el.onpointerup = () => {
      el.onpointermove = null;
      el.onpointerup = null;
      onResize(null);
      save({ widths: last });
    };
  };

  return (
    <div role="rowgroup" className={cls('header')}>
      <div ref={rowRef} role="row" aria-rowindex={1} className={cls('grid', 'headerRow')}>
        {columns.map((c, ci) => {
          const sorted = sortable && settings.sort.by === c;
          return (
            <div
              key={c}
              ref={(el) => {
                if (el) cells.current.set(c, el);
                else cells.current.delete(c);
              }}
              role="columnheader"
              aria-label={name(c)}
              aria-colindex={ci + 1}
              aria-sort={
                sortable
                  ? sorted
                    ? settings.sort.desc
                      ? 'descending'
                      : 'ascending'
                    : 'none'
                  : undefined
              }
              data-ui="track-column"
              data-state={dragging === c ? 'dragging' : sorted ? 'sorted' : 'idle'}
              className={cls('column', NUMERIC.has(c) && 'numeric')}
            >
              <button
                type="button"
                className={cls('columnButton')}
                onPointerDown={(e) => {
                  onHeaderPointerDown(e, c);
                }}
                onClick={(e) => {
                  if (sortable) sortBy(c);
                  else columnMenu(c, { x: e.clientX, y: e.clientY });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  columnMenu(c, { x: e.clientX, y: e.clientY });
                }}
                tabIndex={-1}
                onKeyDown={(e) => {
                  if (onHeaderKey(e, c, ci)) {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                }}
              >
                <span className={cls('columnName')}>{name(c)}</span>
                {sorted && (
                  <span aria-hidden className={cls('arrow')}>
                    {settings.sort.desc ? '↓' : '↑'}
                  </span>
                )}
              </button>
              {/* A focusable separator: drag it, or ←/→ to resize, double-click to reset. */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={t('table.resize', { column: name(c) })}
                aria-valuenow={widthOf(c)}
                aria-valuemin={COLUMN_MIN_WIDTH}
                aria-valuemax={2000}
                tabIndex={-1}
                className={cls('resizer')}
                onPointerDown={(e) => {
                  onResizeDown(e, c);
                }}
                onDoubleClick={() => {
                  const { [c]: _, ...rest } = settings.widths;
                  save({ widths: rest });
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                  e.preventDefault();
                  e.stopPropagation();
                  resizeBy(c, e.key === 'ArrowRight' ? RESIZE_STEP : -RESIZE_STEP);
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
