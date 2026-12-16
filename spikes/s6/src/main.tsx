import { marks, metrics } from './metrics';
import { useCallback, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Button,
  Cell,
  Column,
  ColumnResizer,
  ResizableTableContainer,
  Row,
  Table,
  TableBody,
  TableHeader,
  TableLayout,
  Virtualizer,
  Rect,
  useDragAndDrop,
  type ColumnProps,
  type DragAndDropHooks,
  type Key,
  type Selection,
  type SortDescriptor,
} from 'react-aria-components';
import { sortSongs, type ColumnId } from './data';
import {
  ALL_COLS,
  cellText,
  dragItems,
  params,
  Queue,
  ROW_H,
  SONGS,
  useCommitMarks,
  type ColDef,
} from './shared';
import { FallbackApp } from './fallback';
import './app.css';

type ColumnSize = NonNullable<ColumnProps['width']>;

// fix=0 reproduces the React Aria slow paths; default applies the two workarounds below.
const FIX = params.get('fix') !== '0';
// memo=0 re-creates the Table's children on every App render (what a naive component does).
const MEMO = params.get('memo') !== '0';

// Instrumented layout: counts and times TableLayout passes (each pass walks every row).
class TimedTableLayout<T> extends TableLayout<T> {
  override update(ctx: Parameters<TableLayout<T>['update']>[0]): void {
    const t = performance.now();
    super.update(ctx);
    const ms = performance.now() - t;
    marks.layoutPasses = (marks.layoutPasses ?? 0) + 1;
    marks.layoutMs = (marks.layoutMs ?? 0) + ms;
    marks.layoutMaxMs = Math.max(marks.layoutMaxMs ?? 0, ms);
  }
}

/**
 * Workaround 2: React Aria calls getKeysForDrag(rowKey) for every rendered row on every render
 * (useDraggableItem, for the "drag N items" description). It is O(selection size), so a large
 * selection makes each row render O(n). Return the stored selection Set instead (no copy, no filter).
 */
function useFastDragHooks(hooks: DragAndDropHooks): DragAndDropHooks {
  return useMemo(() => {
    const base = hooks.useDraggableCollectionState;
    if (!FIX || !base) return hooks;
    return {
      ...hooks,
      useDraggableCollectionState(props) {
        const state = base(props);
        const sm = props.selectionManager;
        // With workaround 1 there is no 'all', so selectedKeys is the stored Set: O(1).
        return Object.assign(Object.create(state) as typeof state, {
          getKeysForDrag: (key: Key) => (sm.isSelected(key) ? sm.selectedKeys : new Set([key])),
        });
      },
    };
  }, [hooks]);
}

/**
 * Workaround 3 (layout=bounded): on every scroll frame that reveals a new strip, ListLayout
 * unions the new rect into requestedRect and rebuilds, walking all N rows and re-laying out every
 * row in the union (which starts at the top), so frame cost grows with how far you have scrolled.
 * Instead lay out a window of ±2 viewports around the visible rect and rebuild only when the
 * visible rect leaves it. requestedRect, validRect, rootNodes and buildCollection are protected.
 */
class BoundedTableLayout<T> extends TimedTableLayout<T> {
  override getVisibleLayoutInfos(rect: Rect) {
    if (rect.height > 1 && this.virtualizer && !this.requestedRect.containsRect(rect)) {
      const pad = rect.height * 2;
      this.requestedRect = new Rect(
        rect.x,
        Math.max(0, rect.y - pad),
        rect.width,
        rect.height + 2 * pad,
      );
      this.validRect = new Rect();
      this.rootNodes = this.buildCollection();
      this.validRect = this.requestedRect.copy();
    }
    return super.getVisibleLayoutInfos(rect);
  }
}
const LAYOUT = params.get('layout') === 'bounded' ? BoundedTableLayout : TimedTableLayout;

function App() {
  const [colOrder, setColOrder] = useState<ColumnId[]>(ALL_COLS.map((c) => c.id));
  const [widths, setWidths] = useState<Map<Key, ColumnSize>>(
    () => new Map(ALL_COLS.map((c) => [c.id, c.width as ColumnSize])),
  );
  const cols = useMemo(
    () => colOrder.map((id) => ALL_COLS.find((c) => c.id === id) as ColDef),
    [colOrder],
  );
  const [sort, setSort] = useState<SortDescriptor | undefined>();
  const rows = useMemo(() => {
    if (!sort) return SONGS;
    const t = performance.now();
    const out = sortSongs(SONGS, sort.column as ColumnId, sort.direction === 'descending');
    marks.lastDataSortMs = performance.now() - t;
    return out;
  }, [sort]);
  const [selected, setSelected] = useState<Selection>(new Set());
  const tableRef = useRef<HTMLDivElement>(null);

  const dragCount = useRef(0);
  const { dragAndDropHooks: rawHooks } = useDragAndDrop({
    getItems: (keys) => {
      dragCount.current = keys.size;
      return dragItems(keys as Set<number>);
    },
    getAllowedDropOperations: () => ['copy'],
    renderDragPreview: () => <div className="drag-preview">{dragCount.current} tracks</div>,
  });
  const dragAndDropHooks = useFastDragHooks(rawHooks);
  // Workaround 1: never store 'all'. With 'all', SelectionManager.selectedKeys rebuilds a Set of every
  // key on each access and useDraggableCollectionState reads it once per selected key: O(n²).
  const onSelectionChange = useCallback(
    (keys: Selection) => setSelected(FIX && keys === 'all' ? new Set(rows.map((r) => r.id)) : keys),
    [rows],
  );

  useCommitMarks();

  metrics.app = {
    selectedCount: () => (selected === 'all' ? rows.length : selected.size),
    selection: () => (selected === 'all' ? 'all' : [...selected].slice(0, 50)),
    setColumns: (ids: ColumnId[]) => setColOrder(ids),
    widths: () => Object.fromEntries(widths),
    table: () => tableRef.current,
    sort: () => sort,
  };

  // The Table's children must stay referentially stable across selection/focus changes: a new
  // TableBody element makes React Aria re-walk all N rows and clone its node map (O(n) per keypress).
  const memoKey = MEMO ? [] : [Math.random()];
  const header = useMemo(
    () => (
      <TableHeader columns={cols} dependencies={[widths]}>
        {(c) => (
          <Column
            id={c.id}
            isRowHeader={c.id === 'title'}
            allowsSorting
            width={widths.get(c.id) ?? c.width}
            minWidth={c.minWidth}
            className="col"
          >
            {({ sortDirection }) => (
              <div className="col-inner">
                <span className="col-name">
                  {c.name}
                  {sortDirection ? (sortDirection === 'ascending' ? ' ▲' : ' ▼') : ''}
                </span>
                <ColumnResizer className="resizer" />
              </div>
            )}
          </Column>
        )}
      </TableHeader>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cols, widths, ...memoKey],
  );
  const body = useMemo(
    () => (
      <TableBody items={rows} dependencies={[cols]}>
        {(s) => (
          <Row id={s.id} columns={cols} className="row" textValue={s.title}>
            {(c) => (
              <Cell className={c.id === 'duration' || c.id === 'year' ? 'cell num' : 'cell'}>
                {/* React Aria Table only starts keyboard / screen-reader drags from this button. */}
                {c.id === 'title' && (
                  <Button slot="drag" className="drag-handle">
                    ⠿
                  </Button>
                )}
                {cellText(s, c.id)}
              </Cell>
            )}
          </Row>
        )}
      </TableBody>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, cols, ...memoKey],
  );

  return (
    <div className="app">
      <Queue />
      <ResizableTableContainer
        className="container"
        onResize={setWidths}
        onResizeEnd={(w) => (metrics.resizeEnd = Object.fromEntries(w))}
      >
        <Virtualizer layout={LAYOUT} layoutOptions={{ rowHeight: ROW_H, headingHeight: ROW_H }}>
          <Table
            ref={tableRef}
            aria-label="Songs"
            className="table"
            selectionMode="multiple"
            selectionBehavior="replace"
            selectedKeys={selected}
            onSelectionChange={onSelectionChange}
            {...(sort ? { sortDescriptor: sort } : {})}
            onSortChange={setSort}
            onRowAction={(key) => (metrics.lastAction = key)}
            dragAndDropHooks={dragAndDropHooks}
          >
            {header}
            {body}
          </Table>
        </Virtualizer>
      </ResizableTableContainer>
    </div>
  );
}

const root = document.getElementById('root') as HTMLElement;
marks.renderCall = performance.now();
createRoot(root).render(params.get('impl') === 'tv' ? <FallbackApp /> : <App />);
