import { isAbsolute, relative } from 'node:path';

/** True when `child` is strictly inside `root`. Both must already be realpath'd. */
export function isInside(child: string, root: string): boolean {
  const rel = relative(root, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
