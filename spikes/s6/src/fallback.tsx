// impl=tv: the S6 fallback for comparison. @tanstack/react-virtual for windowing, grid semantics
// and the selection model written by hand, React Aria's useDrag + DropZone for accessible DnD.
// Deliberately incomplete (see README "Fallback gaps"): enough to compare cost, not a product.
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react';
import { Button, useDrag } from 'react-aria-components';
import { sortSongs, type ColumnId, type Song } from './data';
import { marks, metrics } from './metrics';
import {
  ALL_COLS,
  cellText,
  dragItems,
  Queue,
  ROW_H,
  SONGS,
  useCommitMarks,
  type ColDef,
} from './shared';

type Dir = 'ascending' | 'descending';
// The row components read the live selection when a drag starts; a module variable keeps rows memoized.
let liveSelection: Set<number> = new Set();
// rowdrag=0 drops the per-row useDrag + drag Button, to measure what they cost per rendered row.
const ROW_DRAG = new URLSearchParams(location.search).get('rowdrag') !== '0';
const NO_DRAG = { dragProps: {}, dragButtonProps: {}, isDragging: false };
// pxcols=1 resolves fr columns to fixed px, to measure what per-row fr/minmax track sizing costs.
const PX_COLS = new URLSearchParams(location.search).get('pxcols') === '1';

export function FallbackApp() {
  const [colOrder, setColOrder] = useState<ColumnId[]>(ALL_COLS.map((c) => c.id));
  const cols = useMemo(
    () => colOrder.map((id) => ALL_COLS.find((c) => c.id === id) as ColDef),
    [colOrder],
  );
  const [widths, setWidths] = useState<Partial<Record<ColumnId, number>>>({});
  const [sort, setSort] = useState<{ column: ColumnId; dir: Dir } | null>(null);
  const rows = useMemo(() => {
    if (!sort) return SONGS;
    const t = performance.now();
    const out = sortSongs(SONGS, sort.column, sort.dir === 'descending');
    marks.lastDataSortMs = performance.now() - t;
    return out;
  }, [sort]);
  const [sel, setSel] = useState<{ keys: Set<number>; anchor: number | null }>({
    keys: new Set(),
    anchor: null,
  });
  liveSelection = sel.keys;
  const [focus, setFocus] = useState<number | null>(null); // body row index
  const [announcement, setAnnouncement] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const focusRef = useRef<number | null>(null);
  focusRef.current = focus;

  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_H,
    overscan: 8,
    paddingStart: ROW_H, // the sticky header row
    scrollPaddingStart: ROW_H,
    // The focused row must stay in the DOM so focus is not lost while it is scrolled away.
    rangeExtractor: (range) => {
      const r = defaultRangeExtractor(range);
      const f = focusRef.current;
      return f == null || r.includes(f) ? r : [...r, f].sort((a, b) => a - b);
    },
  });

  useCommitMarks();
  useLayoutEffect(() => {
    if (focus == null) return;
    scrollRef.current
      ?.querySelector<HTMLElement>(`[data-index="${focus}"]`)
      ?.focus({ preventScroll: true });
  }, [focus]);

  const select = (keys: Set<number>, anchor: number | null) => {
    setSel({ keys, anchor });
    setAnnouncement(`${keys.size.toLocaleString('en')} items selected.`);
  };
  const range = (a: number, b: number) => {
    const out = new Set<number>();
    for (let i = Math.min(a, b); i <= Math.max(a, b); i++) out.add((rows[i] as Song).id);
    return out;
  };
  const moveTo = (i: number, e: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) => {
    const idx = Math.max(0, Math.min(rows.length - 1, i));
    if (e.shiftKey) select(range(sel.anchor ?? focus ?? idx, idx), sel.anchor ?? focus ?? idx);
    else if (!(e.ctrlKey || e.metaKey)) select(new Set([(rows[idx] as Song).id]), idx);
    setFocus(idx);
    v.scrollToIndex(idx, { align: 'auto' });
  };

  const onRowClick = (e: MouseEvent, idx: number) => {
    const id = (rows[idx] as Song).id;
    if (e.shiftKey && sel.anchor != null) select(range(sel.anchor, idx), sel.anchor);
    else if (e.ctrlKey || e.metaKey) {
      const keys = new Set(sel.keys);
      if (keys.has(id)) keys.delete(id);
      else keys.add(id);
      select(keys, idx);
    } else select(new Set([id]), idx);
    setFocus(idx);
  };

  // Rows are memoized; hand them a stable click handler that always sees current state.
  const clickRef = useRef(onRowClick);
  clickRef.current = onRowClick;
  const stableClick = useCallback((e: MouseEvent, idx: number) => clickRef.current(e, idx), []);

  const onKeyDown = (e: KeyboardEvent) => {
    const page = Math.max(1, Math.floor((scrollRef.current?.clientHeight ?? 0) / ROW_H) - 2);
    const f = focus ?? 0;
    const mod = e.ctrlKey || e.metaKey;
    switch (e.key) {
      case 'ArrowDown':
        moveTo(f + 1, e);
        break;
      case 'ArrowUp':
        moveTo(f - 1, e);
        break;
      case 'PageDown':
        moveTo(f + page, e);
        break;
      case 'PageUp':
        moveTo(f - page, e);
        break;
      case 'Home':
        if (!mod) return;
        moveTo(0, { ...e, ctrlKey: false, metaKey: false });
        break;
      case 'End':
        if (!mod) return;
        moveTo(rows.length - 1, { ...e, ctrlKey: false, metaKey: false });
        break;
      case 'a':
        if (!mod) return;
        select(new Set(rows.map((r) => r.id)), sel.anchor);
        break;
      case 'Escape':
        select(new Set(), null);
        break;
      case 'Enter':
        metrics.lastAction = focus == null ? null : rows[focus]?.id;
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const toggleSort = (c: ColDef) => {
    const dir: Dir = sort?.column === c.id && sort.dir === 'ascending' ? 'descending' : 'ascending';
    setSort({ column: c.id, dir });
    setAnnouncement(`Sorted by ${c.name}, ${dir}.`);
  };

  const template = cols
    .map((c) => {
      const w = widths[c.id];
      if (w != null) return `${w}px`;
      if (typeof c.width === 'number') return `${c.width}px`;
      return PX_COLS
        ? `${Math.round(parseFloat(c.width) * 300)}px`
        : `minmax(${c.minWidth}px, ${c.width})`;
    })
    .join(' ');

  const startResize = (e: PointerEvent<HTMLDivElement>, c: ColDef) => {
    e.stopPropagation();
    const el = e.currentTarget;
    const start = (el.parentElement as HTMLElement).getBoundingClientRect().width;
    const x0 = e.clientX;
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) =>
      setWidths((w) => ({
        ...w,
        [c.id]: Math.max(c.minWidth, Math.round(start + m.clientX - x0)),
      }));
    el.onpointerup = () => {
      el.onpointermove = null;
      el.onpointerup = null;
      metrics.resizeEnd = { ...widthsRef.current };
    };
  };
  const widthsRef = useRef(widths);
  widthsRef.current = widths;

  metrics.app = {
    selectedCount: () => sel.keys.size,
    selection: () => [...sel.keys].slice(0, 50),
    setColumns: (ids) => setColOrder(ids),
    widths: () => ({ ...widths }),
    table: () => scrollRef.current,
    sort: () => sort,
  };

  return (
    <div className="app">
      <Queue />
      <div
        ref={scrollRef}
        role="grid"
        aria-label="Songs"
        aria-rowcount={rows.length + 1}
        aria-colcount={cols.length}
        aria-multiselectable="true"
        className="table tv"
        style={{ '--cols': template } as CSSProperties}
        onKeyDown={onKeyDown}
      >
        <div role="rowgroup" className="tv-head">
          <div role="row" aria-rowindex={1} className="tv-grid">
            {cols.map((c, i) => (
              <div
                key={c.id}
                role="columnheader"
                aria-colindex={i + 1}
                aria-sort={sort?.column === c.id ? sort.dir : 'none'}
                className="col"
                onClick={() => toggleSort(c)}
              >
                <div className="col-inner">
                  <span className="col-name">
                    {c.name}
                    {sort?.column === c.id ? (sort.dir === 'ascending' ? ' ▲' : ' ▼') : ''}
                  </span>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize ${c.name}`}
                    aria-valuenow={widths[c.id]}
                    aria-valuemin={c.minWidth}
                    tabIndex={0}
                    className="resizer"
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => startResize(e, c)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                      e.preventDefault();
                      e.stopPropagation();
                      const cur =
                        widths[c.id] ??
                        (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect()
                          .width;
                      setWidths((w) => ({
                        ...w,
                        [c.id]: Math.max(
                          c.minWidth,
                          Math.round(cur + (e.key === 'ArrowRight' ? 10 : -10)),
                        ),
                      }));
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
        <div role="rowgroup" style={{ height: v.getTotalSize() - ROW_H, position: 'relative' }}>
          {v.getVirtualItems().map((it) => {
            const song = rows[it.index] as Song;
            return (
              <TvRow
                key={song.id}
                song={song}
                index={it.index}
                top={it.start - ROW_H}
                selected={sel.keys.has(song.id)}
                focused={focus === it.index}
                cols={cols}
                onClick={stableClick}
              />
            );
          })}
        </div>
      </div>
      <div data-live-announcer="true" className="sr-only">
        <div aria-live="polite">{announcement}</div>
      </div>
    </div>
  );
}

interface RowProps {
  song: Song;
  index: number;
  top: number;
  selected: boolean;
  focused: boolean;
  cols: ColDef[];
  onClick: (e: MouseEvent, idx: number) => void;
}

const TvRow = memo(function TvRow({
  song,
  index,
  top,
  selected,
  focused,
  cols,
  onClick,
}: RowProps) {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- ROW_DRAG is a module constant
  const { dragProps, dragButtonProps, isDragging } = !ROW_DRAG
    ? NO_DRAG
    : useDrag({
        getItems: () => dragItems(liveSelection.has(song.id) ? liveSelection : [song.id]),
        getAllowedDropOperations: () => ['copy'],
        hasDragButton: true,
      });
  return (
    <div
      role="row"
      aria-rowindex={index + 2}
      aria-selected={selected}
      tabIndex={focused ? 0 : -1}
      data-index={index}
      data-selected={selected || undefined}
      data-dragging={isDragging || undefined}
      className="row tv-row tv-grid"
      style={{ transform: `translateY(${top}px)` }}
      {...dragProps}
      onClick={(e) => onClick(e, index)}
    >
      {cols.map((c, ci) => (
        <div
          key={c.id}
          role={c.id === 'title' ? 'rowheader' : 'gridcell'}
          aria-colindex={ci + 1}
          className={c.id === 'duration' || c.id === 'year' ? 'cell num' : 'cell'}
        >
          {ROW_DRAG && c.id === 'title' && (
            <Button slot="drag" className="drag-handle" {...dragButtonProps}>
              ⠿
            </Button>
          )}
          {cellText(song, c.id)}
        </div>
      ))}
    </div>
  );
});
