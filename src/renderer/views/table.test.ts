import { describe, expect, it } from 'vitest';
import { actionTarget, noSelection, resolveWidths, select, selectAll, selectedIds } from './table';

const ids = [10, 11, 12, 13, 14];
const keys = (s: { keys: ReadonlySet<number> }): number[] => [...s.keys].sort();

describe('selection', () => {
  it('replaces, toggles and extends from the anchor', () => {
    let s = select(noSelection, ids, 1, 'replace');
    expect(keys(s)).toEqual([11]);
    s = select(s, ids, 3, 'extend');
    expect(keys(s)).toEqual([11, 12, 13]);
    s = select(s, ids, 0, 'extend'); // the anchor stays on 11
    expect(keys(s)).toEqual([10, 11]);
    s = select(s, ids, 4, 'toggle');
    expect(keys(s)).toEqual([10, 11, 14]);
    expect(s.anchor).toBe(14);
    s = select(s, ids, 4, 'toggle');
    expect(keys(s)).toEqual([10, 11]);
    expect(select(s, ids, 9, 'replace')).toBe(s);
  });

  it('keeps the anchor on its track after a re-sort', () => {
    const s = select(noSelection, ids, 1, 'replace'); // anchor 11
    const sorted = [14, 13, 12, 11, 10];
    expect(keys(select(s, sorted, 1, 'extend'))).toEqual([11, 12, 13]);
  });

  it('extends from the clicked row when the anchor is not in the list', () => {
    expect(keys(select(noSelection, ids, 2, 'extend'))).toEqual([12]);
    const gone = { keys: new Set([99]), anchor: 99 };
    expect(select(gone, ids, 2, 'extend')).toEqual({ keys: new Set([12]), anchor: 12 });
  });

  it('selects all and reports in list order', () => {
    const s = selectAll(noSelection, ids);
    expect(selectedIds(s, [...ids].reverse())).toEqual([14, 13, 12, 11, 10]);
    expect(selectedIds(noSelection, ids)).toEqual([]);
  });

  it('acts on the selection only when the row is part of it', () => {
    const s = select(select(noSelection, ids, 1, 'replace'), ids, 3, 'extend');
    expect(actionTarget(s, ids, 2)).toEqual([11, 12, 13]);
    expect(actionTarget(s, ids, 4)).toEqual([14]);
    expect(actionTarget(s, ids, 7)).toEqual([]);
  });
});

describe('column widths', () => {
  it('gives fixed columns their width and shares the rest by weight, in px', () => {
    // inner 1000, 3 gaps of 16: free = 1000 - 72 - 48 = 880; weights 2.2 / 1.5 / 1.5.
    expect(resolveWidths(['title', 'artist', 'album', 'duration'], {}, 1000, 16)).toEqual([
      372, 253, 253, 72,
    ]);
    // A user width makes a flexible column fixed.
    expect(resolveWidths(['title', 'artist'], { artist: 300 }, 1000, 16)).toEqual([684, 300]);
    // Never below a column's minimum.
    expect(resolveWidths(['title', 'artist'], {}, 100, 16)).toEqual([160, 120]);
  });
});
