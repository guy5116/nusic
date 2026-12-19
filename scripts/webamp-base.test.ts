import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { BLANK_PNG, stripBaseSkin } from './webamp-base';

describe('stripBaseSkin (ADR-497)', () => {
  // The ES module is what Vite bundles; the CommonJS one is checked too.
  const cjs = createRequire(import.meta.url).resolve('webamp');
  it.each([cjs, cjs.replace(/\.js$/, '.mjs')])(
    "leaves none of Winamp's base skin in %s",
    (file) => {
      const code = readFileSync(file, 'utf8');
      // The bundle does carry it: hundreds of bitmaps and cursors.
      expect(code.match(/;base64,[A-Za-z0-9+/=]{40}/g)?.length).toBeGreaterThan(300);
      const out = stripBaseSkin(code);
      const left = (out.match(/;base64,[A-Za-z0-9+/=]{40,}/g) ?? []).filter(
        (m) => !BLANK_PNG.endsWith(m),
      );
      expect(left).toEqual([]);
      expect(out).not.toContain('url(data:');
      // Cursor rules keep a valid value.
      expect(out).toContain('cursor: auto}');
    },
  );
});
