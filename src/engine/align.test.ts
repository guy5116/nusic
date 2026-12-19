import { describe, expect, it } from 'vitest';
import { decodedBytes, equalPower, locate, monoSlice, rms } from './align';

function noise(n: number, seed = 7): Float32Array {
  let x = seed;
  return Float32Array.from({ length: n }, () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 0x80000000 - 1;
  });
}

describe('engine DSP (ADR-008)', () => {
  it('locates 2048 frames of noise exactly, at any scale, and reports silence as 0', async () => {
    const hay = noise(20_000);
    const template = hay.slice(9_137, 9_137 + 2048).map((v) => v * 0.3);
    expect(await locate(template, hay, 8_000, 10_000, 500)).toEqual({
      lag: 9_137,
      peak: expect.closeTo(1, 6) as number,
      second: 0,
    });
    expect((await locate(new Float32Array(2048), hay, 0, 100)).peak).toBe(0);
    // Outside the window the best is a poor match: the handoff retries.
    expect((await locate(template, hay, 0, 5_000)).peak).toBeLessThan(0.2);
  });

  it('on periodic content prefers the lag nearest the estimate', async () => {
    const hay = Float32Array.from({ length: 10_000 }, (_, n) => Math.sin((2 * Math.PI * n) / 100));
    const template = hay.slice(5_000, 7_048);
    expect((await locate(template, hay, 4_700, 5_300)).lag).toBe(5_000);
  });

  it('reports the best match far from the peak, so a repeat is not taken as unique (ADR-591)', async () => {
    const hay = noise(20_000);
    const template = hay.slice(9_137, 9_137 + 2048);
    // Noise matches nowhere else.
    expect((await locate(template, hay, 0, 17_000, 4096, 400)).second).toBeLessThan(0.2);
    // The same stretch again 4 000 frames later: as good a match.
    const twice = Float32Array.from(hay);
    twice.set(template, 13_137);
    const r = await locate(template, twice, 0, 17_000, 4096, 400);
    expect([r.peak, r.second]).toEqual([expect.closeTo(1, 6), expect.closeTo(1, 6)]);
    // Within `apart` nothing counts: a sine's neighbouring periods are the same match.
    const sine = Float32Array.from({ length: 10_000 }, (_, n) => Math.sin((2 * Math.PI * n) / 100));
    expect((await locate(sine.slice(5_000, 7_048), sine, 4_700, 5_300, 4096, 400)).second).toBe(0);
  });

  it('measures a capture’s level', () => {
    expect(rms(new Float32Array(64))).toBe(0);
    expect(rms(Float32Array.of(0.5, -0.5))).toBe(0.5);
    expect(rms(new Float32Array(0))).toBe(0);
  });

  it('mixes channels to mono like the tap and budgets stereo float32', () => {
    expect(
      Array.from(monoSlice([Float32Array.of(1, 2, 3), Float32Array.of(3, 2, 1)], 1, 3)),
    ).toEqual([2, 2]);
    // 23.0 MB per stereo minute at 48 kHz (ADR-008).
    expect(decodedBytes(60, 48_000)).toBe(23_040_000);
  });

  it('crossfades at equal power', () => {
    const c = equalPower(64);
    for (let i = 0; i < 64; i++)
      expect((c.out[i] ?? 0) ** 2 + (c.in[i] ?? 0) ** 2).toBeCloseTo(1, 6);
    expect([c.out[0], c.in[0], c.out[63]]).toEqual([1, 0, expect.closeTo(0, 6)]);
  });
});
