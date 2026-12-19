import { afterEach, describe, expect, it, vi } from 'vitest';
import { BEAT_PERIOD_MS, BeatMeter, glowOf, lowEnergy, paced } from './beat';
import { maxFlashesPerSecond } from './analysis';

afterEach(() => {
  vi.useRealTimers();
});

describe('the beat glow', () => {
  it('hears the bass up to about 150 Hz and nothing above', () => {
    const freq = new Uint8Array(1024);
    // 48 kHz: 23.4 Hz a bin, so bins 1–6.
    freq.fill(255, 1, 7);
    expect(lowEnergy(freq, 48_000)).toBe(1);
    freq.fill(0, 1, 7).fill(255, 7);
    expect(lowEnergy(freq, 48_000)).toBe(0);
    expect(glowOf(0)).toBe(0);
    expect(glowOf(1)).toBe(1);
  });

  it('runs at most once a period, the last poke included', () => {
    vi.useFakeTimers();
    let runs = 0;
    const p = paced(
      BEAT_PERIOD_MS,
      () => {
        runs += 1;
      },
      Date.now,
    );
    p.poke();
    expect(runs).toBe(1);
    // Pokes at 60 Hz for two seconds.
    for (let i = 0; i < 120; i++) {
      vi.advanceTimersByTime(1000 / 60);
      p.poke();
    }
    expect(runs).toBeLessThanOrEqual(7);
    expect(runs).toBeGreaterThanOrEqual(6);
    p.cancel();
  });

  it('never turns its light around more than 3 times a second, whatever the bass does', () => {
    vi.useFakeTimers();
    for (const hz of [3.5, 4, 6, 10, 20, 30]) {
      const meter = new BeatMeter();
      const levels: number[] = [];
      const times: number[] = [];
      const p = paced(
        BEAT_PERIOD_MS,
        () => {
          levels.push(glowOf(meter.take()));
          times.push(Date.now());
        },
        Date.now,
      );
      const loud = new Uint8Array(1024).fill(255);
      const quiet = new Uint8Array(1024);
      // A strobing kick at `hz` for four seconds, frame by frame; the glow lands on each level
      // it is given (the glide between is monotonic, so only the levels can turn around).
      const start = Date.now();
      for (let t = 0; t < 4000; t += 1000 / 60) {
        meter.add(
          Math.floor(((Date.now() - start) / 1000) * hz * 2) % 2 === 0 ? loud : quiet,
          48_000,
        );
        p.poke();
        vi.advanceTimersByTime(1000 / 60);
      }
      p.cancel();
      expect(maxFlashesPerSecond(times, levels), `${String(hz)} Hz`).toBeLessThanOrEqual(1);
    }
  });
});
