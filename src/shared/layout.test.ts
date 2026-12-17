import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SIDEBAR,
  moveSidebarItem,
  NAV_ITEMS,
  PanelViewsSchema,
  sidebarItems,
  toggleSidebarItem,
  viewKey,
  type SidebarItems,
} from './layout';

const ids = (items: SidebarItems): string[] => items.map((x) => x.id);

describe('sidebar links', () => {
  it('shows every link once, in the saved order, a new one last', () => {
    expect(sidebarItems([])).toEqual(DEFAULT_SIDEBAR);
    const saved: SidebarItems = [
      { id: 'albums', hidden: true },
      { id: 'songs', hidden: false },
      { id: 'albums', hidden: false },
    ];
    const items = sidebarItems(saved);
    expect(ids(items).slice(0, 2)).toEqual(['albums', 'songs']);
    expect(items[0]?.hidden).toBe(true); // the first of a duplicate wins
    expect(new Set(ids(items)).size).toBe(NAV_ITEMS.length);
    expect(items.slice(2).every((x) => !x.hidden)).toBe(true);
  });

  it('moves a link past the next shown one, and not past either end', () => {
    const saved = toggleSidebarItem(DEFAULT_SIDEBAR, 'artists'); // songs albums [artists] genres
    expect(ids(moveSidebarItem(saved, 'albums', 1)).slice(0, 4)).toEqual([
      'songs',
      'genres',
      'artists',
      'albums',
    ]);
    expect(moveSidebarItem(saved, 'songs', -1)).toEqual(sidebarItems(saved));
    expect(ids(moveSidebarItem(saved, 'downloads', 1)).at(-1)).toBe('downloads');
    expect(ids(moveSidebarItem(saved, 'albums', -1)).slice(0, 2)).toEqual(['albums', 'songs']);
  });

  it('hides and shows a link', () => {
    const hidden = toggleSidebarItem(DEFAULT_SIDEBAR, 'stats');
    expect(hidden.find((x) => x.id === 'stats')?.hidden).toBe(true);
    expect(toggleSidebarItem(hidden, 'stats')).toEqual(DEFAULT_SIDEBAR);
  });
});

describe('panel places', () => {
  it('keys a route by its first segment', () => {
    expect(viewKey('/')).toBe('songs');
    expect(viewKey('')).toBe('songs');
    expect(viewKey('/album/12')).toBe('album');
    expect(viewKey('/folder-tree')).toBe('folder-tree');
    expect(viewKey('/settings/layout/density')).toBe('settings');
    expect(viewKey('/../x')).toBe('songs');
  });

  it('takes only known views, sizes in range, and a bounded number', () => {
    const place = { panel: 'queue', position: 'floating', width: 400, height: 300 };
    expect(PanelViewsSchema.safeParse({ album: place }).success).toBe(true);
    expect(PanelViewsSchema.safeParse({ 'Album!': place }).success).toBe(false);
    expect(PanelViewsSchema.safeParse({ album: { ...place, width: 5000 } }).success).toBe(false);
    expect(PanelViewsSchema.safeParse({ album: { ...place, position: 'left' } }).success).toBe(
      false,
    );
    const view = (i: number): string => `v${'abcdefgh'[i % 8] ?? ''}${'z'.repeat(i >> 3)}`;
    const views = (n: number): Record<string, typeof place> =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [view(i), place]));
    expect(PanelViewsSchema.safeParse(views(64)).success).toBe(true);
    expect(PanelViewsSchema.safeParse(views(65)).success).toBe(false);
  });
});
