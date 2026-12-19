import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { BLANK_GIF, stripPhotos } from './butterchurn-texture';

describe('stripPhotos (ADR-558)', () => {
  // lib/butterchurn.js is what Vite bundles; the minified build is checked too.
  const lib = createRequire(import.meta.url).resolve('butterchurn');
  it.each([lib, lib.replace(/\.js$/, '.min.js')])('leaves no photograph in %s', (file) => {
    const code = readFileSync(file, 'utf8');
    // The build does carry one: the clouds2 JPEG.
    expect(code.match(/data:image\/jpeg;base64,/g)).toHaveLength(1);
    const out = stripPhotos(code);
    expect(out).not.toContain('data:image/jpeg');
    // Nothing else large is left inline, and the sampler still gets an image.
    expect(out.match(/;base64,[A-Za-z0-9+/=]{100,}/g)).toBeNull();
    expect(out.split(BLANK_GIF).length).toBe(code.split(BLANK_GIF).length + 1);
  });
});
