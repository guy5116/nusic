import { describe, expect, it } from 'vitest';
import { decodedBytes, equalPower, locate, monoSlice } from './align';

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
