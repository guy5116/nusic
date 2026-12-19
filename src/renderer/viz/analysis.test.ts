import { describe, expect, it } from 'vitest';
import { Analysis, Column, bandLevel, logBands, maxFlashesPerSecond, pace } from './analysis';

const FPS = 60;
const seconds = (s: number): number[] =>
  Array.from({ length: s * FPS }, (_, i) => (i * 1000) / FPS);

/** A square wave between `lo` and `hi` at `hz`, sampled at 60 Hz for 3 s. */
function square(hz: number, lo: number, hi: number): { t: number[]; l: number[] } {
  const t = seconds(3);
  return { t, l: t.map((ms) => (Math.floor((ms / 1000) * hz * 2) % 2 ? lo : hi)) };
}

describe('log bands', () => {
  it('rise from 30 Hz to 16 kHz without gaps', () => {
    const bands = logBands(64, 48_000, 1024);
    const hz = 48_000 / 2 / 1024;
    expect((bands[0]?.[0] ?? 0) * hz).toBeCloseTo(30);
    expect((bands.at(-1)?.[1] ?? 0) * hz).toBeCloseTo(16_000);
    for (let i = 1; i < bands.length; i++) expect(bands[i]?.[0]).toBe(bands[i - 1]?.[1]);
  });

  it('stop at the top bin when the rate is low', () => {
    const top = logBands(32, 22_050, 1024).at(-1)?.[1] ?? 0;
    expect(top).toBeLessThanOrEqual(1023);
  });

  it('read a narrow band between bins and a wide one as its loudest', () => {
    expect(bandLevel([0, 1, 0.5], [0.5, 1.5])).toBeCloseTo(1);
    expect(bandLevel([0, 1, 0.5], [1.25, 1.75])).toBeCloseTo(0.75);
    expect(bandLevel([0.2, 0.9, 0.1, 0.4], [0, 4])).toBeCloseTo(0.9);
  });
});

describe('flash counting (WCAG 2.3.1)', () => {
  it('counts each pair of opposing changes of 0.1 or more as a flash', () => {
    const five = square(5, 0.1, 0.5);
    expect(maxFlashesPerSecond(five.t, five.l)).toBe(5);
    const two = square(2, 0.1, 0.5);
    expect(maxFlashesPerSecond(two.t, two.l)).toBe(2);
  });

  it('ignores changes under 0.1, slow drifts and flicker that stays above 0.8', () => {
    const small = square(10, 0.3, 0.38);
    expect(maxFlashesPerSecond(small.t, small.l)).toBe(0);
    const t = seconds(3);
    expect(
      maxFlashesPerSecond(
        t,
        t.map((ms) => ms / 3000),
      ),
    ).toBe(0);
    const bright = square(10, 0.85, 1);
    expect(maxFlashesPerSecond(bright.t, bright.l)).toBe(0);
  });

  it('counts gentler turns with a smaller step', () => {
    const faint = square(6, 0.03, 0.04);
    expect(maxFlashesPerSecond(faint.t, faint.l)).toBe(0);
    expect(maxFlashesPerSecond(faint.t, faint.l, 0.005)).toBe(6);
  });
});

/** A deterministic random source, so a failure can be replayed. */
function seeded(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

/**
 * The bars visualizer's light in a 3×3 grid, worked out from the bar heights: bars fill 70% of
 * their slot and stand on the bottom edge, at full contrast (white on black, no scrim).
 */
function tiles(bars: Float32Array): number[] {
  const out = new Array<number>(9).fill(0);
  const n = bars.length;
  for (let i = 0; i < n; i++) {
    const col = Math.min(2, Math.floor((i / n) * 3));
    const h = (bars[i] ?? 0) * 0.9;
    for (let row = 0; row < 3; row++) {
      // Rows from the top; the bottom row is lit first.
      const from = (2 - row) / 3;
      const lit = Math.min(1, Math.max(0, (h - from) * 3));
      out[row * 3 + col] = (out[row * 3 + col] ?? 0) + (lit * 0.7 * 3) / n;
    }
  }
  return out;
}

describe('the bars light no part of the screen faster than 3 Hz', () => {
  const signals: Record<string, (ms: number, hz: number, random: () => number) => number[]> = {
    // Loud across the spectrum, then silent.
    gated: (ms, hz, r) =>
      Array.from({ length: 1024 }, () =>
        Math.floor((ms / 1000) * hz * 2) % 2 ? 0 : 0.8 + 0.2 * r(),
      ),
    // The lows, then the highs.
    alternate: (ms, hz) => {
      const lows = Math.floor((ms / 1000) * hz * 2) % 2 === 0;
      return Array.from({ length: 1024 }, (_, i) => ((lows ? i < 18 : i > 85) ? 0.95 : 0));
    },
    // A new spectrum every frame.
    random: (_ms, _hz, r) => Array.from({ length: 1024 }, () => r()),
  };

  for (const [name, signal] of Object.entries(signals))
    for (const hz of [3.5, 5, 8, 12, 20])
      for (const count of [16, 48, 96])
        it(`${name} at ${String(hz)} Hz, ${String(count)} bars`, () => {
          const a = new Analysis(count);
          const random = seeded(7);
          const t = seconds(4);
          const lum: number[][] = Array.from({ length: 9 }, () => []);
          for (const ms of t) {
            a.update(signal(ms, hz, random), 48_000, 1 / FPS);
            tiles(a.bars).forEach((v, k) => lum[k]?.push(v));
          }
          for (const series of lum) expect(maxFlashesPerSecond(t, series)).toBeLessThanOrEqual(3);
        });
});

describe('a spectrogram column', () => {
  it('holds each band on the envelope: a 4 Hz strobe or faster moves a row by under 0.1', () => {
    for (const hz of [4, 6, 10, 20]) {
      const c = new Column(64);
      const loud = new Float32Array(1024).fill(1);
      const quiet = new Float32Array(1024);
      const seen: number[] = [];
      for (const ms of seconds(3)) {
        c.update(Math.floor((ms / 1000) * hz * 2) % 2 ? quiet : loud, 48_000, 1 / FPS);
        if (ms > 1500) seen.push(c.values[10] ?? 0);
      }
      expect(Math.max(...seen) - Math.min(...seen), `${String(hz)} Hz`).toBeLessThan(0.1);
    }
  });
});

describe('the frame-rate cap', () => {
  /** Frames drawn in 10 s on a display at `hz`, with ±0.5 ms of jitter, under a cap. */
  function drawn(hz: number, cap: number): number {
    let due = 0;
    let n = 0;
    let seed = 1;
    for (let k = 0; k < hz * 10; k++) {
      seed = (seed * 16_807) % 2_147_483_647;
      const now = (k * 1000) / hz + (seed / 2_147_483_647 - 0.5);
      const next = pace(due, now, 1000 / cap);
      if (next === null) continue;
      due = next;
      n++;
    }
    return n;
  }

  it('draws at most the cap, and the display rate when it is lower', () => {
    for (const hz of [60, 75, 120, 144, 165, 240])
      for (const cap of [15, 30, 55, 60, 100, 120, 144]) {
        const n = drawn(hz, cap);
        expect(n, `${String(hz)} Hz, cap ${String(cap)}`).toBeLessThanOrEqual(cap * 10 + 1);
        expect(n, `${String(hz)} Hz, cap ${String(cap)}`).toBeGreaterThanOrEqual(
          Math.min(hz, cap) * 10 * 0.9,
        );
      }
  });
});
