import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectNotices, KEPT, packageDir, prodClosure } from './licenses';

type Inside = NonNullable<(typeof KEPT)[string]>['inside'];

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

  // ADR-557: each ships one built file with others' work inside, which the plugin can't see.
  const installed = (name: string): { dir: string; key: string; inside: Inside } => {
    const dir = join(root, 'node_modules', name);
    const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      version: string;
    };
    const key = `${name}@${version}`;
    // An upgrade finds nothing kept, and fails below until its notices are kept again.
    return { dir, key, inside: KEPT[key]?.inside ?? [] };
  };
  const textOf = (dir: string): string => {
    const notices = collectNotices([dir]);
    return notices.texts[notices.packages[0]?.text ?? -1] ?? '';
  };

  it("keeps Webamp's copyright and a notice for everything inside its bundle", () => {
    const { dir, inside } = installed('webamp');
    const map = JSON.parse(readFileSync(join(dir, 'built/webamp.bundle.min.mjs.map'), 'utf8')) as {
      sources: string[];
      sourcesContent: string[];
    };
    /** At pnpm paths, with name and version. */
    const packages = new Set<string>();
    /** By name only: Webamp's workspace packages, and those inside a bundled package. */
    const names = new Set<string>();
    /** Where Webamp's own code says it took code from. */
    const adapted = new Set<string>();
    map.sources.forEach((s, i) => {
      const pnpm = /\.pnpm\/((?:@[^/]+\+)?[^@/]+)@([^_/]+)[^/]*\/node_modules\//.exec(s);
      if (pnpm?.[1] && pnpm[2]) packages.add(`${pnpm[1].replace('+', '/')}@${pnpm[2]}`);
      // Its workspace packages sit beside its own js/ folder.
      else if (!/^(\.\.\/)+js\//.test(s)) names.add(s.replace(/^(\.\.\/)+/, '').split('/')[0] ?? s);
      const code = map.sourcesContent[i] ?? '';
      // A browserify bundle (JSZip's) maps each require to a module number.
      for (const deps of code.matchAll(/\},\{((?:"?[\w./@-]+"?:\d+,?)*)\}\]/g))
        for (const entry of (deps[1] ?? '').split(',')) {
          const n = entry.replace(/:\d+$/, '').replaceAll('"', '');
          if (n && !n.startsWith('.')) names.add(n);
        }
      for (const [, url] of code.matchAll(/^\/\/ (?:Taken|Adapted) from (https:\S+)/gm))
        if (url) adapted.add(url);
    });
    // JSZip's browser field maps readable-stream to its own one-line shim around `stream`.
    names.delete('readable-stream');
    expect(packages.size).toBeGreaterThan(20);
    const ofPackages = inside.filter((p) => !p.adaptedFrom);
    const keys = new Set(ofPackages.map((p) => `${p.name}@${p.version}`));
    expect([...packages].filter((k) => !keys.has(k))).toEqual([]);
    const versioned = new Set([...packages].map((k) => k.replace(/@[^@]+$/, '')));
    expect(
      new Set(ofPackages.filter((p) => !packages.has(`${p.name}@${p.version}`)).map((p) => p.name)),
    ).toEqual(new Set([...names].filter((n) => !versioned.has(n))));
    expect(new Set(inside.flatMap((p) => p.adaptedFrom ?? []))).toEqual(adapted);

    const text = textOf(dir);
    expect(text).toContain('Copyright (c) [2015] [Jordan Eldredge]');
    expect(text).toContain('--- jszip 3.10.1: (MIT OR GPL-3.0-or-later) ---');
    expect(text).toContain('--- pako 1.0.5: (MIT AND Zlib) ---');
    expect(text).toContain('Copyright (c) Meta Platforms, Inc. and affiliates.');
    expect(text).toContain('Copyright 2005-2013 Nullsoft, Inc.');
  });

  it("keeps a notice for everything inside butterchurn's build", () => {
    const { dir, inside } = installed('butterchurn');
    // Webpack names each module it took in, in a comment.
    const built = readFileSync(join(dir, 'lib/butterchurn.js'), 'utf8');
    const modules = new Set(
      [...built.matchAll(/!\*\*\* \.\/node_modules\/((?:@[^/]+\/)?[^/]+)\//g)].map((m) => m[1]),
    );
    expect([...modules]).toEqual(['ecma-proposal-math-extensions']);
    expect(inside.filter((p) => !p.adaptedFrom).map((p) => p.name)).toEqual([...modules]);
    // Its FFT is MilkDrop's, table for table, so Nullsoft's BSD notice goes with it.
    expect(built).toContain('initBitRevTable');
    const text = textOf(dir);
    expect(text).toContain('Copyright (c) 2013-2018 Jordan Berg');
    expect(text).toContain('--- ecma-proposal-math-extensions 0.0.2: MIT ---');
    expect(text).toContain('spdx.org/licenses/MIT');
    expect(text).toContain('--- MilkDrop 2.25c (adapted): BSD-3-Clause ---');
    expect(text).toContain('Copyright 2005-2013 Nullsoft, Inc.');
  });
});
