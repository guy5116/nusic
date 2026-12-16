import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectNotices, packageDir, prodClosure } from './licenses';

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
});
