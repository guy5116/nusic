// The `data-ui` selectors are a public API (phase-6 §6.4, docs/THEMING.md): every one the windows
// set is documented, and a documented one that disappears from the UI fails here. Renames need a
// changelog entry, not just an edit to the table.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '../../..');

/** Names in the first column of THEMING.md's Selectors table. */
function documented(): Set<string> {
  const md = readFileSync(join(root, 'docs/THEMING.md'), 'utf8');
  const table = /\n## Selectors\n([\s\S]*?)\n## /.exec(md)?.[1] ?? '';
  const names = new Set<string>();
  for (const row of table.split('\n').filter((l) => l.startsWith('| `'))) {
    const first = row.split('|')[1] ?? '';
    for (const m of first.matchAll(/`([a-z0-9*-]+)`/g))
      if (m[1] && m[1] !== 'data-ui') names.add(m[1]);
  }
  return names;
}

/**
 * The names the UI and mini player set: `data-ui="…"`, a control's or view's `ui="…"` (forwarded
 * to `data-ui`), a tile's `kind="…-tile"`, `dataset.ui = '…'`, and `ui={`prefix-${…}`}` as
 * `prefix-*`.
 */
function inSource(): Set<string> {
  const names = new Set<string>();
  for (const dir of ['src/renderer', 'src/mini'])
    for (const f of readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(f) || /\.test\.tsx?$/.test(f)) continue;
      const text = readFileSync(join(root, dir, f), 'utf8');
      for (const re of [
        /\bui="([a-z0-9-]+)"/g,
        /\bkind="([a-z0-9-]+-tile)"/g,
        /\bdataset\.ui = '([a-z0-9-]+)'/g,
        /\bui=\{`([a-z0-9-]+-)\$\{/g,
      ])
        for (const m of text.matchAll(re))
          if (m[1]) names.add(m[1].endsWith('-') ? `${m[1]}*` : m[1]);
    }
  return names;
}

/** A `prefix-*` name in code stands for the names it builds, which THEMING.md may list one by one. */
const covers = (pattern: string, name: string): boolean =>
  pattern.endsWith('*') && name.startsWith(pattern.slice(0, -1));

describe('public selectors', () => {
  const docs = documented();
  const ui = inSource();

  it('are all documented in THEMING.md', () => {
    expect(docs.size).toBeGreaterThan(100);
    expect(
      [...ui].filter((n) => !docs.has(n) && ![...docs].some((d) => covers(n, d))).sort(),
    ).toEqual([]);
  });

  it('are all still in the UI: a documented one that disappears fails', () => {
    expect(
      [...docs].filter((n) => !ui.has(n) && ![...ui].some((p) => covers(p, n))).sort(),
    ).toEqual([]);
  });
});
