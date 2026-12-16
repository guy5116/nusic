import { expect, it } from 'vitest';
import { buildTree, visibleNodes } from './tree';

it('builds folders with intermediate levels, subtree counts and natural order', () => {
  const { roots, byKey } = buildTree([
    {
      id: 1,
      name: 'Music',
      dirs: [
        { dir: '', count: 1 },
        { dir: 'B/Album 10/', count: 3 },
        { dir: 'B/Album 9/', count: 2 },
        { dir: 'a/', count: 4 },
      ],
    },
    { id: 2, name: 'Other', dirs: [{ dir: 'x/y/', count: 5 }] },
  ]);
  expect(roots.map((r) => [r.name, r.count])).toEqual([
    ['Music', 10],
    ['Other', 5],
  ]);
  const b = byKey.get('1:B/');
  expect(b).toMatchObject({ name: 'B', count: 5, level: 1, parent: '1:', pos: 2, siblings: 2 });
  expect(b?.children.map((c) => c.name)).toEqual(['Album 9', 'Album 10']);
  expect(byKey.get('2:x/')).toMatchObject({ count: 5, dir: 'x/' });

  const names = (open: string[]): string[] => visibleNodes(roots, new Set(open)).map((n) => n.name);
  expect(names([])).toEqual(['Music', 'Other']);
  expect(names(['1:', '1:B/'])).toEqual(['Music', 'a', 'B', 'Album 9', 'Album 10', 'Other']);
  expect(names(['1:B/'])).toEqual(['Music', 'Other']);
});
