import { describe, expect, it } from 'vitest';
import { maxFlashesPerSecond } from '../renderer/viz/analysis';
import { LIMIT_TAU_S, limitStep } from './limiter';

/** A pixel's light through the limiter's two stages, drawn at `fps` for 4 s. */
function limited(fps: number, input: (s: number) => number): number {
  const t: number[] = [];
  const l: number[] = [];
  let a = 0;
  let b = 0;
  const k = limitStep(1 / fps);
  for (let i = 0; i < 4 * fps; i++) {
    a += (input(i / fps) - a) * k;
    b += (a - b) * k;
    t.push((i * 1000) / fps);
    l.push(b);
  }
  return maxFlashesPerSecond(t, l);
}

describe('the Milkdrop luminance limiter', () => {
  it('holds a full black-to-white strobe at any rate to three flashes a second', () => {
    let worst = 0;
    for (const fps of [30, 60, 144, 240])
      for (let hz = 1; hz <= 30; hz += 0.1)
        for (const phase of [0, 0.5])
          worst = Math.max(
            worst,
            limited(fps, (s) => (Math.floor(s * hz * 2 + phase) % 2 ? 0 : 1)),
          );
    expect(worst).toBeLessThanOrEqual(3);
  });

  it('holds irregular strobes too', () => {
    let seed = 7;
    const random = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let trial = 0; trial < 200; trial++) {
      const flips: number[] = [];
      for (let s = random() * 0.1; s < 4; s += 0.04 + random() * 0.3) flips.push(s);
      const lum = (s: number): number => flips.filter((f) => f <= s).length % 2;
      expect(limited(60, lum)).toBeLessThanOrEqual(3);
    }
  });

  it('lets slow change through', () => {
    // A 1 Hz pulse still reads as one flash a second: the limiter calms, it doesn't freeze.
    expect(limited(60, (s) => (Math.floor(s * 2) % 2 ? 0 : 1))).toBe(1);
    expect(LIMIT_TAU_S).toBeLessThanOrEqual(0.25);
  });
});
