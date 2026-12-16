// The Folders view's tree, built from the folders main reports (only those holding tracks).
import type { FolderRoot } from '../../shared/library';

export interface FolderNode {
  key: string;
  rootId: number;
  /** `''` for the root, else ending in `/` (a ListSource folder). */
  dir: string;
  name: string;
  level: number;
  /** Tracks here and in every subfolder. */
  count: number;
  parent: string | null;
  children: FolderNode[];
  /** 1-based position among its siblings, and how many there are (aria-posinset/setsize). */
  pos: number;
  siblings: number;
}

export function buildTree(roots: readonly FolderRoot[]): {
  roots: FolderNode[];
  byKey: Map<string, FolderNode>;
} {
  const byKey = new Map<string, FolderNode>();
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const tops = roots.map((r) => {
    const make = (dir: string, name: string, parent: FolderNode | null): FolderNode => {
      const node: FolderNode = {
        key: `${String(r.id)}:${dir}`,
        rootId: r.id,
        dir,
        name,
        level: parent ? parent.level + 1 : 0,
        count: 0,
        parent: parent?.key ?? null,
        children: [],
        pos: 1,
        siblings: 1,
      };
      byKey.set(node.key, node);
      parent?.children.push(node);
      return node;
    };
    const top = make('', r.name, null);
    const nodeFor = (dir: string): FolderNode => {
      const found = byKey.get(`${String(r.id)}:${dir}`);
      if (found) return found;
      const parentDir = dir.slice(0, dir.lastIndexOf('/', dir.length - 2) + 1);
      return make(dir, dir.slice(parentDir.length, -1), nodeFor(parentDir));
    };
    for (const d of r.dirs) nodeFor(d.dir).count += d.count;
    return top;
  });
  const finish = (n: FolderNode): number => {
    n.children.sort((a, b) => collator.compare(a.name, b.name));
    n.children.forEach((c, i) => {
      c.pos = i + 1;
      c.siblings = n.children.length;
      n.count += finish(c);
    });
    return n.count;
  };
  tops.forEach((n, i) => {
    finish(n);
    n.pos = i + 1;
    n.siblings = tops.length;
  });
  return { roots: tops, byKey };
}

/** The rows shown: every node whose ancestors are all open. */
export function visibleNodes(
  roots: readonly FolderNode[],
  open: ReadonlySet<string>,
): FolderNode[] {
  const out: FolderNode[] = [];
  const walk = (n: FolderNode): void => {
    out.push(n);
    if (open.has(n.key)) n.children.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}
