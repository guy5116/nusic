import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectNotices, KEPT, packageDir, prodClosure } from './licenses';

const root = resolve(import.meta.dirname, '..');

describe('license notices', () => {
  it('maps module ids to their owning package', () => {
    expect(packageDir('/a/node_modules/react-dom/cjs/x.js?commonjs-proxy')).toBe(
      '/a/node_modules/react-dom',
    );
    expect(packageDir('\0/a/node_modules/x/node_modules/@scope/p/i.css')).toBe(
      '/a/node_modules/x/node_modules/@scope/p',
    );
    expect(packageDir('C:\\a\\node_modules\\zod\\index.js')).toBe('C:/a/node_modules/zod');
    expect(packageDir('/a/src/renderer/main.tsx')).toBeUndefined();
  });

  it('collects the shipped production closure with deduplicated texts', () => {
    const dirs = prodClosure(root);
    const names = dirs.map((d) => d.split(/[\\/]node_modules[\\/]/).pop());
    expect(names).toEqual(
      expect.arrayContaining(['zod', 'better-sqlite3', 'drizzle-orm', 'i18next']),
    );
    expect(names).not.toContain('typescript');
    const notices = collectNotices([...dirs, join(root, 'node_modules/zod')]);
    expect(notices.packages.filter((p) => p.name === 'zod')).toHaveLength(1);
    for (const p of notices.packages) expect(p.license).not.toBe('UNKNOWN');
    // drizzle-orm's tarball has no LICENSE file; it gets a pointer to the SPDX text.
    const drizzle = notices.packages.find((p) => p.name === 'drizzle-orm');
    expect(notices.texts[drizzle?.text ?? -1]).toContain('spdx.org/licenses/Apache-2.0');
    // TagLib inside taglib-wasm's .wasm is LGPL; its text lives in legal/ (ADR-009).
    const taglib = notices.packages.find((p) => p.name === 'taglib-wasm');
    expect(notices.texts[taglib?.text ?? -1]).toContain('GNU LESSER GENERAL PUBLIC LICENSE');
  });

  // ADR-557: each ships one built file with other packages inside, which the plugin can't see.
  const installed = (name: string): { dir: string; key: string } => {
    const dir = join(root, 'node_modules', name);
    const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      version: string;
    };
    return { dir, key: `${name}@${version}` };
  };
  const kept = (key: string): string[] =>
    (KEPT[key]?.inside ?? []).map((p) => `${p.name}@${p.version}`).sort();

  it("keeps Webamp's copyright and a notice for every package inside its bundle", () => {
    const { dir, key } = installed('webamp');
    // Its source map names each file it took in, at pnpm paths with name and version.
    const map = JSON.parse(readFileSync(join(dir, 'built/webamp.bundle.min.mjs.map'), 'utf8')) as {
      sources: string[];
    };
    const inside = new Set<string>();
    for (const s of map.sources) {
      const m = /\.pnpm\/((?:@[^/]+\+)?[^@/]+)@([^_/]+)[^/]*\/node_modules\//.exec(s);
      if (m?.[1] && m[2]) inside.add(`${m[1].replace('+', '/')}@${m[2]}`);
    }
    expect(inside.size).toBeGreaterThan(20);
    // A Webamp upgrade fails here until its notices are kept again.
    expect(kept(key)).toEqual([...inside].sort());
    const notices = collectNotices([dir]);
    const text = notices.texts[notices.packages[0]?.text ?? -1];
    expect(text).toContain('Copyright (c) [2015] [Jordan Eldredge]');
    expect(text).toContain('--- jszip 3.10.1: (MIT OR GPL-3.0-or-later) ---');
    expect(text).toContain('Copyright (c) Meta Platforms, Inc. and affiliates.');
  });

  it("keeps a notice for every package inside butterchurn's build", () => {
    const { dir, key } = installed('butterchurn');
    // Webpack names each module it took in, in a comment.
    const built = readFileSync(join(dir, 'lib/butterchurn.js'), 'utf8');
    const inside = new Set(
      [...built.matchAll(/!\*\*\* \.\/node_modules\/((?:@[^/]+\/)?[^/]+)\//g)].map((m) => m[1]),
    );
    expect([...inside]).toEqual(['ecma-proposal-math-extensions']);
    expect(kept(key).map((k) => k.replace(/@[^@]+$/, ''))).toEqual([...inside]);
    const notices = collectNotices([dir]);
    const text = notices.texts[notices.packages[0]?.text ?? -1];
    expect(text).toContain('Copyright (c) 2013-2018 Jordan Berg');
    expect(text).toContain('--- ecma-proposal-math-extensions 0.0.2: MIT ---');
    expect(text).toContain('spdx.org/licenses/MIT');
  });
});
