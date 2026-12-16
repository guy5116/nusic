import { describe, expect, it } from 'vitest';
import {
  contrast,
  ensureContrast,
  formatOklch,
  inGamut,
  over,
  parseColor,
  toGamut,
  toSrgb,
  type Oklch,
} from './color';

const c = (l: number, ch = 0, h = 0, alpha = 1): Oklch => ({ l, c: ch, h, alpha });
const none = (): undefined => undefined;
const WHITE = toSrgb(c(1));
const BLACK = toSrgb(c(0));

describe('OKLCH to sRGB', () => {
  it('maps white, black and the sRGB primaries', () => {
    expect(WHITE.map((v) => +v.toFixed(4))).toEqual([1, 1, 1]);
    expect(BLACK).toEqual([0, 0, 0]);
    // CSS Color 4's reference values for sRGB red and blue.
    const red = toSrgb(c(0.62796, 0.25768, 29.2339));
    expect(red.map((v) => +v.toFixed(3))).toEqual([1, 0, 0]);
    const blue = toSrgb(c(0.45201, 0.31321, 264.052));
    expect(blue.map((v) => +v.toFixed(3))).toEqual([0, 0, 1]);
  });

  it('brings a color into gamut by lowering chroma only', () => {
    const wild = c(0.8, 0.37, 145);
    expect(inGamut(wild)).toBe(false);
    const fit = toGamut(wild);
    expect(inGamut(fit)).toBe(true);
    expect(fit.l).toBe(0.8);
    expect(fit.h).toBe(145);
    expect(fit.c).toBeLessThan(0.37);
    expect(fit.c).toBeGreaterThan(0.2);
  });
});

describe('contrast', () => {
  it('is 21:1 for black on white and 1:1 for a color on itself', () => {
    expect(contrast(WHITE, BLACK)).toBeCloseTo(21, 5);
    expect(contrast(WHITE, WHITE)).toBe(1);
  });

  it('blends translucent colors over their background first', () => {
    const half = over(c(1, 0, 0, 0.5), BLACK);
    expect(half[0]).toBeCloseTo(0.5, 5);
    expect(contrast(over(c(1, 0, 0, 0), BLACK), BLACK)).toBe(1);
  });

  it('ensureContrast moves lightness away from the background until the ratio holds', () => {
    const bg = toSrgb(c(0.26, 0.014, 60));
    const muted = c(0.62, 0.01, 80);
    expect(contrast(toSrgb(muted), bg)).toBeLessThan(4.5);
    const fixed = ensureContrast(muted, [bg], 4.5);
    expect(contrast(toSrgb(fixed), bg)).toBeGreaterThanOrEqual(4.5);
    expect(fixed.l).toBeGreaterThan(0.62);
    expect(fixed.l).toBeLessThan(0.7);
    // Already enough: unchanged. On a light background it darkens.
    expect(ensureContrast(c(0.96), [bg], 4.5)).toEqual(c(0.96));
    expect(ensureContrast(c(0.6), [WHITE], 4.5).l).toBeLessThan(0.6);
  });
});

describe('parseColor', () => {
  it('reads oklch with numbers, percentages and alpha', () => {
    expect(parseColor('oklch(0.17 0.010 60)', none)).toEqual(c(0.17, 0.01, 60));
    expect(parseColor('oklch(50% 25% 120deg / 40%)', none)).toEqual(c(0.5, 0.1, 120, 0.4));
    expect(parseColor('transparent', none)?.alpha).toBe(0);
  });

  it('follows var() through the lookup, and gives up on loops', () => {
    const tokens: Record<string, string> = {
      '--a': 'oklch(0.5 0.1 200)',
      '--b': 'var(--a)',
      '--x': 'var(--y)',
      '--y': 'var(--x)',
    };
    const lookup = (n: string): string | undefined => tokens[n];
    expect(parseColor('var(--b)', lookup)).toEqual(c(0.5, 0.1, 200));
    expect(parseColor('var(--missing)', lookup)).toBeNull();
    expect(parseColor('var(--x)', lookup)).toBeNull();
  });

  it('mixes in oklch: with transparent it keeps the color at that opacity', () => {
    const tint = parseColor('color-mix(in oklch, oklch(0.8 0.14 70) 16%, transparent)', none);
    expect(tint?.l).toBeCloseTo(0.8, 10);
    expect(tint?.c).toBeCloseTo(0.14, 10);
    expect(tint?.h).toBeCloseTo(70, 10);
    expect(tint?.alpha).toBeCloseTo(0.16, 10);
  });

  it('mixes two colors along the shorter hue arc', () => {
    const m = parseColor('color-mix(in oklch, oklch(0.4 0.1 350), oklch(0.6 0.1 10))', none);
    expect(m?.l).toBeCloseTo(0.5, 10);
    expect(Math.min(m?.h ?? 99, 360 - (m?.h ?? 99))).toBeCloseTo(0, 10);
    const weighted = parseColor('color-mix(in oklch, oklch(0 0 0) 75%, oklch(1 0 0))', none);
    expect(weighted?.l).toBeCloseTo(0.25, 10);
  });

  it('refuses everything that is not an OKLCH color', () => {
    for (const v of [
      '#fff',
      'red',
      'rgb(0 0 0)',
      'hsl(0 0% 0%)',
      'oklab(0.5 0 0)',
      'oklch(0.5 0.1)',
      'color-mix(in srgb, oklch(0.5 0 0), transparent)',
      'url(x)',
    ]) {
      expect(parseColor(v, none), v).toBeNull();
    }
  });

  it('formats back to oklch()', () => {
    expect(formatOklch(c(0.123456, 0.0201, 361))).toBe('oklch(0.123 0.02 1)');
    expect(formatOklch(c(0.5, 0, 0, 0.25))).toBe('oklch(0.5 0 0 / 0.25)');
    expect(parseColor(formatOklch(c(0.5, 0.1, 200, 0.5)), none)).toEqual(c(0.5, 0.1, 200, 0.5));
  });
});
