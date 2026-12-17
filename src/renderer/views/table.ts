// The track table's pure logic (ADR-010): multi-select and column widths.
import type { ColumnId } from '../../shared/library';

// Selection: click, Ctrl/⌘+click and Shift+click and their keys. Keys and the anchor are track
// IDs, never row indexes, so a selection survives a sort or a reload of the list.

export interface Selection {
  readonly keys: ReadonlySet<number>;
  /** The track a Shift-extension starts from. */
  readonly anchor: number | null;
}

export const noSelection: Selection = { keys: new Set(), anchor: null };

export type SelectMode = 'replace' | 'toggle' | 'extend';

export function select(
  sel: Selection,
  ids: readonly number[],
  index: number,
  mode: SelectMode,
): Selection {
  const id = ids[index];
  if (id === undefined) return sel;
  if (mode === 'toggle') {
    const keys = new Set(sel.keys);
    if (keys.has(id)) keys.delete(id);
    else keys.add(id);
    return { keys, anchor: id };
  }
  if (mode === 'extend') {
    const at = sel.anchor === null ? -1 : ids.indexOf(sel.anchor);
    // An anchor that left the list starts the range at the clicked row.
    if (at < 0) return { keys: new Set([id]), anchor: id };
    return {
      keys: new Set(ids.slice(Math.min(at, index), Math.max(at, index) + 1)),
      anchor: sel.anchor,
    };
  }
  return { keys: new Set([id]), anchor: id };
}

export const selectAll = (sel: Selection, ids: readonly number[]): Selection => ({
  keys: new Set(ids),
  anchor: sel.anchor,
});

/** The selected tracks in list order. */
export const selectedIds = (sel: Selection, ids: readonly number[]): number[] =>
  sel.keys.size === 0 ? [] : ids.filter((id) => sel.keys.has(id));

/** What a context menu or drag on row `index` acts on: the selection if it includes the row. */
export function actionTarget(sel: Selection, ids: readonly number[], index: number): number[] {
  const id = ids[index];
  if (id === undefined) return [];
  return sel.keys.has(id) ? selectedIds(sel, ids) : [id];
}

// Column widths are px only (ADR-010: per-row fr/minmax tracks cost ~2 ms a scroll frame).
// Fixed columns have a default width; flexible ones share what is left by weight.

const FIXED: Partial<Record<ColumnId, number>> = {
  year: 64,
  track: 56,
  duration: 72,
  plays: 64,
  rating: 88,
  loved: 56,
  added: 120,
};
const FLEX: Partial<Record<ColumnId, { weight: number; min: number }>> = {
  title: { weight: 2.2, min: 160 },
  artist: { weight: 1.5, min: 120 },
  album: { weight: 1.5, min: 120 },
  genre: { weight: 0.8, min: 96 },
};

/** px widths for `columns`, given user widths and the row's inner width and column gap. */
export function resolveWidths(
  columns: readonly ColumnId[],
  set: Partial<Record<ColumnId, number>>,
  inner: number,
  gap: number,
): number[] {
  const fixed = columns.map((c) => set[c] ?? FIXED[c] ?? null);
  const taken = fixed.reduce<number>((s, w) => s + (w ?? 0), 0);
  const free = inner - taken - gap * Math.max(0, columns.length - 1);
  const weights = columns.reduce(
    (s, c, i) => s + (fixed[i] === null ? (FLEX[c]?.weight ?? 1) : 0),
    0,
  );
  return columns.map((c, i) => {
    const w = fixed[i];
    if (w !== null && w !== undefined) return w;
    const flex = FLEX[c] ?? { weight: 1, min: 96 };
    return Math.max(flex.min, Math.floor((free * flex.weight) / weights));
  });
}
