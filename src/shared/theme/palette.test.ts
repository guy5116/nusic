import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { inGamut, parseColor, type Oklch } from './color';
import { generatePalette, harmonize, ramp, randomSeeds, RAMP_STOPS, type Seeds } from './palette';
import { checkContrast, isSafeValue, THEME_TOKENS } from './theme';

const seed = fc.record({
  l: fc.double({ min: 0, max: 1, noNaN: true }),
  c: fc.double({ min: 0, max: 0.37, noNaN: true }),
  h: fc.double({ min: 0, max: 359.99, noNaN: true }),
  alpha: fc.constant(1),
});
const seeds = fc.array(seed, {
  minLength: 1,
  maxLength: 3,
}) as fc.Arbitrary<unknown> as fc.Arbitrary<Seeds>;
const scheme = fc.constantFrom('dark' as const, 'light' as const);

/** A deterministic random source (mulberry32). */
function rng(n: number): () => number {
  let a = n;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const turn = (a: number, b: number): number => ((((b - a) % 360) + 540) % 360) - 180;

describe('ramps', () => {
  it('step lightness evenly from light to dark and stay in gamut', () => {
    fc.assert(
      fc.property(seed, (s) => {
        const r = ramp(s);
        expect(r).toHaveLength(RAMP_STOPS.length);
        const steps = r.slice(1).map((c, i) => (r[i]?.l ?? 0) - c.l);
        for (const d of steps) expect(d).toBeCloseTo(0.077, 6);
        for (const c of r) {
          expect(inGamut(c)).toBe(true);
          expect(c.c).toBeLessThanOrEqual(s.c + 1e-12);
          expect(c.h).toBe(s.h);
        }
      }),
    );
  });
});

describe('generatePalette', () => {
  it('passes WCAG AA on every pair, in gamut, for any one to three seeds', () => {
    fc.assert(
      fc.property(seeds, scheme, (s, sch) => {
        const { tokens, ramps } = generatePalette(s, sch);
        expect(ramps).toHaveLength(s.length);
        expect(checkContrast(tokens)).toEqual([]);
        const t = tokens as Record<string, string>;
        for (const [name, value] of Object.entries(t)) {
          expect(name in THEME_TOKENS, name).toBe(true);
          expect(isSafeValue(value), `${name}: ${value}`).toBe(true);
          const c = parseColor(value, (n) => t[n] ?? 'oklch(0.5 0 0)');
          if (THEME_TOKENS[name as keyof typeof THEME_TOKENS] === 'color')
            expect(c && inGamut(c), `${name}: ${value}`).toBe(true);
        }
      }),
      { numRuns: 300 },
    );
  });

  it('keeps an accent that already reads well', () => {
    const amber: Oklch = { l: 0.8, c: 0.14, h: 70, alpha: 1 };
    expect(generatePalette([amber], 'dark').tokens['--accent']).toBe('oklch(0.8 0.14 70)');
    // On paper the same amber is too light for text and is darkened, hue kept.
    const light = parseColor(
      generatePalette([amber], 'light').tokens['--accent'] ?? '',
      () => undefined,
    );
    expect(light?.l).toBeLessThan(0.7);
    expect(light?.h).toBe(70);
  });

  it('builds light surfaces lighter than dark ones, with text the other way round', () => {
    const s: Seeds = [{ l: 0.6, c: 0.15, h: 250, alpha: 1 }];
    const l = (t: string | undefined): number => parseColor(t ?? '', () => undefined)?.l ?? NaN;
    const dark = generatePalette(s, 'dark').tokens;
    const light = generatePalette(s, 'light').tokens;
    expect(l(light['--surface-1'])).toBeGreaterThan(0.9);
    expect(l(dark['--surface-1'])).toBeLessThan(0.3);
    expect(l(light['--text-0'])).toBeLessThan(l(dark['--text-0']));
  });
});

describe('harmonize', () => {
  it('turns seeds 2 and 3 to a harmonic angle from seed 1, and is idempotent', () => {
    fc.assert(
      fc.property(fc.array(seed, { minLength: 1, maxLength: 3 }), (raw) => {
        const s = raw as unknown as Seeds;
        const h = harmonize(s);
        expect(h[0]).toEqual(s[0]);
        for (const other of h.slice(1)) {
          const d = Math.abs(turn(s[0].h, other.h));
          expect([0, 30, 120, 150, 180].some((a) => Math.abs(d - a) < 1e-6)).toBe(true);
          expect(inGamut(other)).toBe(true);
        }
        expect(harmonize(h).map((c) => c.h)).toEqual(h.map((c) => c.h));
      }),
    );
  });
});

describe('randomSeeds', () => {
  it('is repeatable for a given random source and stays tasteful', () => {
    expect(randomSeeds(rng(7))).toEqual(randomSeeds(rng(7)));
    for (let i = 0; i < 200; i++) {
      const s = randomSeeds(rng(i));
      expect(s.length).toBeGreaterThanOrEqual(2);
      const [accent, neutral] = s;
      expect(accent.c).toBeGreaterThan(0.05);
      expect(accent.c).toBeLessThanOrEqual(0.18);
      expect(neutral?.c).toBeLessThanOrEqual(0.03);
      // Already harmonious: harmonizing changes nothing.
      for (const [a, b] of harmonize(s).map((c, j) => [c.h, s[j]?.h ?? 0] as const))
        expect(Math.abs(turn(a, b))).toBeLessThan(1e-6);
      expect(checkContrast(generatePalette(s, i % 2 ? 'light' : 'dark').tokens)).toEqual([]);
    }
  });
});
