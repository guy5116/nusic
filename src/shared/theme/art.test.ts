// Dynamic color (phase-6 §6.3): k-means palettes from cover pixels, and an art layer that never
// makes a built-in theme unreadable, whatever the cover (ADR-401).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { contrast, inGamut, luminance, parseColor, toSrgb } from './color';
import { artLayer, extractPalette, SwatchesSchema, type Swatch } from './art';
import {
  BUILTIN_THEMES,
  checkContrast,
  cssTokens,
  isSafeValue,
  resolveTokens,
  schemesOf,
  ThemeFileSchema,
} from './theme';

const base = cssTokens(
  readFileSync(join(import.meta.dirname, '../../renderer/theme/tokens.css'), 'utf8'),
);
const variants = [...BUILTIN_THEMES.keys()].flatMap((id) =>
  schemesOf(id).map((scheme) => [id, scheme, { ...base, ...resolveTokens(id, scheme) }] as const),
);
const nightshift = variants[0]?.[2] ?? base;

/** An RGBA image of `n` pixels per color. */
function image(...parts: [rgb: [number, number, number, number?], n: number][]): Uint8ClampedArray {
  const px: number[] = [];
  for (const [[r, g, b, a = 255], n] of parts) for (let i = 0; i < n; i++) px.push(r, g, b, a);
  return new Uint8ClampedArray(px);
}
const color = (tokens: Record<string, string>, name: string) =>
  parseColor(tokens[name] ?? '', (n) => tokens[n]);

describe('extractPalette', () => {
  it('finds the colors of the art and their share, largest first', () => {
    const swatches = extractPalette(image([[220, 40, 40], 600], [[40, 60, 200], 400]));
    expect(swatches).toHaveLength(2);
    const [red, blue] = swatches;
    expect(red?.weight).toBeCloseTo(0.6, 5);
    expect(blue?.weight).toBeCloseTo(0.4, 5);
    expect(red?.h).toBeGreaterThan(20);
    expect(red?.h).toBeLessThan(35);
    expect(blue?.h).toBeGreaterThan(255);
    expect(blue?.h).toBeLessThan(275);
    expect(SwatchesSchema.safeParse(swatches).success).toBe(true);
  });

  it('gives a small vivid patch a cluster of its own, and skips transparent pixels', () => {
    const swatches = extractPalette(
      image(
        [[90, 90, 90], 900],
        [[100, 100, 100], 900],
        [[30, 220, 60], 100],
        [[255, 0, 0, 0], 500],
      ),
    );
    const vivid = swatches.toSorted((a, b) => b.c - a.c)[0];
    expect(vivid?.weight).toBeCloseTo(100 / 1900, 5);
    expect(vivid?.h).toBeGreaterThan(130);
    expect(vivid?.h).toBeLessThan(150);
    expect(swatches.reduce((s, x) => s + x.weight, 0)).toBeCloseTo(1, 9);
    expect(extractPalette(image([[0, 0, 0, 0], 10]))).toEqual([]);
  });

  it('is repeatable and returns at most eight valid swatches for any pixels', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 4, maxLength: 4 * 300 }), (bytes) => {
        const px = bytes.slice(0, bytes.length - (bytes.length % 4));
        const a = extractPalette(px);
        expect(extractPalette(px)).toEqual(a);
        expect(SwatchesSchema.safeParse(a).success).toBe(true);
      }),
      { numRuns: 100 },
    );
  });
});

const swatch = fc.record({
  l: fc.double({ min: 0, max: 1, noNaN: true }),
  c: fc.double({ min: 0, max: 0.37, noNaN: true }),
  h: fc.double({ min: 0, max: 359.99, noNaN: true }),
  weight: fc.double({ min: 0, max: 1, noNaN: true }),
});
const palette = fc.array(swatch, { minLength: 1, maxLength: 8 });

describe('artLayer', () => {
  it('sets nothing when off, or for art with no color in it', () => {
    const vivid: Swatch[] = [{ l: 0.6, c: 0.2, h: 250, weight: 1 }];
    expect(artLayer(nightshift, vivid, 'off')).toEqual({});
    expect(artLayer(nightshift, [], 'accent')).toEqual({});
    const grey: Swatch[] = [
      { l: 0.3, c: 0.01, h: 0, weight: 0.7 },
      { l: 0.8, c: 0.02, h: 90, weight: 0.3 },
    ];
    expect(artLayer(nightshift, grey, 'accent')).toEqual({});
  });

  it('takes the most vibrant color, lightened until it reads on dark surfaces', () => {
    const art: Swatch[] = [
      { l: 0.35, c: 0.05, h: 60, weight: 0.6 }, // muddy brown, the most of the cover
      { l: 0.45, c: 0.2, h: 265, weight: 0.3 }, // deep blue: too dark to read on Nightshift
      { l: 0.9, c: 0.02, h: 90, weight: 0.1 },
    ];
    const layer = artLayer(nightshift, art, 'accent');
    expect(Object.keys(layer)).toEqual(expect.arrayContaining(['--accent', '--accent-contrast']));
    const accent = color({ ...nightshift, ...layer }, '--accent');
    expect(accent?.h).toBeCloseTo(265, 0);
    expect(accent?.l).toBeGreaterThan(0.45);
    expect(checkContrast({ ...nightshift, ...layer })).toEqual([]);
  });

  it('keeps a color that already reads, and mixes less of it into selected rows if needed', () => {
    const art: Swatch[] = [{ l: 0.8, c: 0.12, h: 150, weight: 1 }];
    const layer = artLayer(nightshift, art, 'accent');
    expect(layer['--accent']).toBe('oklch(0.8 0.12 150)');
    // Nightshift's muted text on a 16% mix of this light green is 4.49:1, so the mix drops.
    expect(checkContrast({ ...nightshift, '--accent': 'oklch(0.8 0.12 150)' })).toHaveLength(1);
    expect(layer['--selection']).toBe('color-mix(in oklch, oklch(0.8 0.12 150) 12%, transparent)');
  });

  it('tints the surfaces with the art hue at the same luminance, so text keeps its contrast', () => {
    const art: Swatch[] = [
      { l: 0.4, c: 0.15, h: 20, weight: 0.8 },
      { l: 0.75, c: 0.15, h: 200, weight: 0.2 },
    ];
    const layer = artLayer(nightshift, art, 'surfaces');
    const merged = { ...nightshift, ...layer };
    for (const s of ['--surface-0', '--surface-1', '--surface-2', '--surface-3']) {
      const tinted = color(merged, s);
      expect(tinted?.h, s).toBeCloseTo(20, 0);
      expect(tinted?.c, s).toBeGreaterThan(0.01);
      const before = luminance(toSrgb(color(nightshift, s) ?? { l: 0, c: 0, h: 0, alpha: 1 }));
      expect(luminance(toSrgb(tinted ?? { l: 0, c: 0, h: 0, alpha: 1 })) / before).toBeCloseTo(
        1,
        1,
      );
    }
    expect(checkContrast(merged)).toEqual([]);
  });

  it('holds every built-in theme to AA (Oxide to AAA) for any cover palette', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...variants),
        palette,
        fc.constantFrom('accent' as const, 'surfaces' as const),
        ([id, , tokens], swatches, strength) => {
          const layer = artLayer(tokens, swatches, strength);
          const merged = { ...tokens, ...layer };
          expect(checkContrast(merged, id === 'oxide' ? 'AAA' : 'AA')).toEqual([]);
          // Colorful art always gets an accent: the passing layer isn't the empty one.
          if (swatches.some((s) => s.weight >= 0.04 && s.c >= 0.04))
            expect(layer['--accent']).toBeDefined();
          // A layer is theme data like any other: safe values, OKLCH, inside sRGB.
          expect(ThemeFileSchema.safeParse({ format: 1, name: 'x', tokens: layer }).success).toBe(
            true,
          );
          for (const [name, value] of Object.entries(layer)) {
            expect(isSafeValue(value), name).toBe(true);
            const c = parseColor(value, () => undefined);
            expect(c && inGamut(c), `${name}: ${value}`).toBe(true);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('leaves no pair it changes failing, even over a theme that already fails one', () => {
    const weak = { ...nightshift, '--accent': 'oklch(0.645 0.05 0)' };
    expect(checkContrast(weak).length).toBeGreaterThan(0);
    fc.assert(
      fc.property(
        palette,
        fc.constantFrom('accent' as const, 'surfaces' as const),
        (swatches, strength) => {
          const merged = { ...weak, ...artLayer(weak, swatches, strength) };
          for (const f of checkContrast(merged))
            for (const n of [f.fg, f.bg, f.over])
              if (n) expect(color(merged, n), `${f.fg} on ${f.bg}: ${n}`).toEqual(color(weak, n));
        },
      ),
      { numRuns: 200 },
    );
  });

  it('puts readable ink on the accent', () => {
    fc.assert(
      fc.property(palette, (swatches) => {
        const merged = { ...nightshift, ...artLayer(nightshift, swatches, 'accent') };
        const rgb = (n: string) => toSrgb(color(merged, n) ?? { l: 0, c: 0, h: 0, alpha: 1 });
        expect(contrast(rgb('--accent-contrast'), rgb('--accent'))).toBeGreaterThanOrEqual(4.5);
      }),
      { numRuns: 100 },
    );
  });
});
