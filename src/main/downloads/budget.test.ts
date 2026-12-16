import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BACKOFF, bucketOf, burstOf, HOUR, RateBudget, SPACING } from './budget';

/** The most requests any 60-minute window holds. `times` must be ascending. */
function busiestHour(times: readonly number[]): number {
  let most = 0;
  for (let i = 0, j = 0; i < times.length; i++) {
    while ((times[i] ?? 0) - (times[j] ?? 0) >= HOUR) j++;
    most = Math.max(most, i - j + 1);
  }
  return most;
}

function clock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe('the rate budget', () => {
  it('YouTube and YouTube Music share a bucket; other sites have their own', () => {
    expect(bucketOf('youtube-music')).toBe('youtube');
    expect(bucketOf('youtube')).toBe('youtube');
    expect(bucketOf('soundcloud')).toBe('soundcloud');
  });

  it('allows a burst of five minutes’ worth, then refills the rest of the hour evenly', () => {
    const c = clock();
    const b = new RateBudget({ hourly: () => 240, now: c.now });
    expect(burstOf(240)).toBe(20);
    for (let i = 0; i < 20; i++) expect(b.take('youtube')).toBe(true);
    expect(b.take('youtube')).toBe(false);
    // 220 more per hour: one every 16.4 s.
    const wait = b.tokenWait('youtube');
    expect(wait).toBe(Math.ceil(HOUR / 220));
    c.advance(wait - 1);
    expect(b.take('youtube')).toBe(false);
    c.advance(1);
    expect(b.take('youtube')).toBe(true);
    // Another site is untouched.
    expect(b.take('soundcloud')).toBe(true);
  });

  it('spaces job starts 5–10 s apart, with jitter', () => {
    const c = clock();
    for (const r of [0, 0.5, 0.999]) {
      const b = new RateBudget({ hourly: () => 240, now: c.now, random: () => r });
      expect(b.startWait('bandcamp')).toBe(0);
      b.started('bandcamp');
      const wait = b.startWait('bandcamp');
      expect(wait).toBeGreaterThanOrEqual(SPACING.minMs);
      expect(wait).toBeLessThan(SPACING.maxMs);
      expect(wait).toBe(SPACING.minMs + r * (SPACING.maxMs - SPACING.minMs));
    }
  });

  it('backs off exponentially with jitter after a bot check, and resets after a success', () => {
    const c = clock();
    const b = new RateBudget({ hourly: () => 240, now: c.now, random: () => 1 });
    const pauses: number[] = [];
    for (let i = 0; i < 8; i++) {
      pauses.push(b.backoff('youtube') - c.now());
      expect(b.tokenWait('youtube')).toBe(pauses.at(-1));
      expect(b.resumeAt('youtube')).toBe(c.now() + (pauses.at(-1) ?? 0));
      c.advance(pauses.at(-1) ?? 0);
    }
    expect(pauses.slice(0, 4)).toEqual([1, 2, 4, 8].map((k) => k * BACKOFF.baseMs));
    expect(Math.max(...pauses)).toBe(BACKOFF.maxMs);
    expect(b.resumeAt('youtube')).toBeNull();
    b.succeeded('youtube');
    expect(b.backoff('youtube') - c.now()).toBe(BACKOFF.baseMs);
    // With the least jitter the pause is half the step.
    const low = new RateBudget({ hourly: () => 240, now: c.now, random: () => 0 });
    expect(low.backoff('youtube') - c.now()).toBe(BACKOFF.baseMs / 2);
  });

  it('a restart does not refill it: the last hour of Network Activity is replayed', () => {
    const c = clock(10 * HOUR);
    const b = new RateBudget({ hourly: () => 240, now: c.now });
    // 60 requests over the last 10 minutes, and some from long ago that no longer count.
    const recent = Array.from({ length: 60 }, (_, i) => c.now() - 10 * 60_000 + i * 10_000);
    b.replay('youtube', [c.now() - 3 * HOUR, ...recent]);
    expect(b.tokens('youtube')).toBeLessThan(1);
    expect(b.take('youtube')).toBe(false);
    // The next start keeps its spacing from the last request.
    expect(b.startWait('youtube')).toBeGreaterThan(0);
    // No history: full.
    b.replay('soundcloud', []);
    expect(b.tokens('soundcloud')).toBe(burstOf(240));
  });

  it('property: greedy use never puts more than the hourly limit in any 60-minute window', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 12, max: 300 }),
        // Gaps between attempts: mostly a busy queue, now and then a pause of up to two hours.
        fc.array(
          fc.oneof(
            { weight: 10, arbitrary: fc.integer({ min: 0, max: 30_000 }) },
            { weight: 1, arbitrary: fc.integer({ min: 1, max: 2 * HOUR }) },
          ),
          { minLength: 300, maxLength: 800, size: 'max' },
        ),
        // Where the app restarts (replays Network Activity), if it does.
        fc.option(fc.nat()),
        (hourly, gaps, restartAt) => {
          const c = clock(5 * HOUR);
          let b = new RateBudget({ hourly: () => hourly, now: c.now });
          const taken: number[] = [];
          gaps.forEach((gap, i) => {
            c.advance(gap);
            if (restartAt !== null && i === restartAt % gaps.length) {
              b = new RateBudget({ hourly: () => hourly, now: c.now });
              b.replay('youtube', taken);
            }
            // Take everything there is, like a queue of hundreds would.
            while (b.take('youtube')) taken.push(c.now());
            const wait = b.tokenWait('youtube');
            expect(wait).toBeGreaterThan(0);
            c.advance(wait);
            if (b.take('youtube')) taken.push(c.now());
          });
          expect(busiestHour(taken)).toBeLessThanOrEqual(hourly);
        },
      ),
      { numRuns: 200 },
    );
  });
});
