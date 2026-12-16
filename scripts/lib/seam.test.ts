// The seam measurement finds known gaps and overlaps (spike S2's self-check, testing.md §4).
import { describe, expect, it } from 'vitest';
import { analyzeJoin, goertzel } from './seam';

describe.each([44_100, 48_000])('analyzeJoin at %i Hz', (rate) => {
  const A = 0.125;
  const w = (2 * Math.PI * 441) / rate;
  const seam = 50_000;
  const sine = (m: number): number => A * Math.sin(w * m);
  const make = (fn: (n: number) => number): Float32Array =>
    Float32Array.from({ length: 100_000 }, (_, n) => fn(n));

  it.each([
    ['clean', 0, make(sine)],
    ['gap 37', 37, make((n) => (n < seam ? sine(n) : n < seam + 37 ? 0 : sine(n - 37)))],
    ['gap 1105', 1105, make((n) => (n < seam ? sine(n) : n < seam + 1105 ? 0 : sine(n - 1105)))],
    ['lost 20', -20, make((n) => (n < seam ? sine(n) : sine(n + 20)))],
    [
      'overlap 300',
      -300,
      make((n) => (n < seam ? sine(n) : 0) + (n >= seam - 300 ? sine(n + 300) : 0)),
    ],
  ] as const)('%s', (_name, truth, y) => {
    const r = analyzeJoin(y, rate, seam);
    expect(Math.abs(r.gap - truth)).toBeLessThanOrEqual(1);
    if (truth === 0) {
      expect(r.kind).toBe('clean');
      expect(r.stepRatio).toBeLessThan(1.01);
    }
  });
});

it('goertzel picks the tone that is there', () => {
  const rate = 48_000;
  const x = Float32Array.from({ length: 960 }, (_, n) => Math.sin((2 * Math.PI * 440 * n) / rate));
  expect(goertzel(x, 0, 960, 440, rate)).toBeGreaterThan(100 * goertzel(x, 0, 960, 660, rate));
});
