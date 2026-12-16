// The scheduler and the rate budget on a simulated clock, over the real job store: hundreds of
// queued jobs, each taking a token per yt-dlp run as the pipeline does (phase-2 §2.3 exit
// criterion: 500 queued YouTube jobs never exceed the hourly rate).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../db/database';
import { bucketOf, HOUR, RateBudget, SPACING } from './budget';
import { JobStore } from './jobs';
import { MAX_CONCURRENCY, Scheduler, type JobContext } from './scheduler';

function busiestHour(times: readonly number[]): number {
  let most = 0;
  for (let i = 0, j = 0; i < times.length; i++) {
    while ((times[i] ?? 0) - (times[j] ?? 0) >= HOUR) j++;
    most = Math.max(most, i - j + 1);
  }
  return most;
}

function store(): JobStore {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-sched-'));
  const r = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  return new JobStore(r.value.sqlite);
}

interface Sim {
  jobs: JobStore;
  scheduler: Scheduler;
  budget: RateBudget;
  /** Every token taken, per bucket, in time order. */
  requests: Map<string, number[]>;
  /** Every job start, per bucket. */
  starts: Map<string, number[]>;
  /** The most jobs of one bucket running at once. */
  peak: Map<string, number>;
  paused: { value: boolean };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A scheduler whose jobs do what the pipeline does to the budget: a token, a resolve (2 s), a
 * token, a download (`downloadMs`), then done. `react` may end a job differently.
 */
function simulate(o: {
  jobs?: JobStore;
  hourly?: number;
  concurrency?: number;
  downloadMs?: number;
  react?: (id: string, sim: Sim) => 'done' | 'rate-limited';
}): Sim {
  const jobs = o.jobs ?? store();
  const running = new Map<string, number>();
  const sim = {
    jobs,
    requests: new Map(),
    starts: new Map(),
    peak: new Map(),
    paused: { value: false },
  } as unknown as Sim;
  const push = (m: Map<string, number[]>, k: string): void => {
    m.set(k, [...(m.get(k) ?? []), Date.now()]);
  };
  sim.budget = new RateBudget({ hourly: () => o.hourly ?? 240 });
  sim.scheduler = new Scheduler({
    budget: sim.budget,
    queued: () => jobs.queued(),
    concurrency: () => o.concurrency ?? 2,
    blocked: () => sim.paused.value,
    run: async (id, ctx: JobContext) => {
      const job = jobs.get(id);
      if (!job) return;
      const b = bucketOf(job.source);
      push(sim.starts, b);
      running.set(b, (running.get(b) ?? 0) + 1);
      sim.peak.set(b, Math.max(sim.peak.get(b) ?? 0, running.get(b) ?? 0));
      jobs.set(id, { status: 'resolving' });
      try {
        await ctx.acquire();
        push(sim.requests, b);
        await sleep(2_000);
        await ctx.acquire();
        push(sim.requests, b);
        await sleep(o.downloadMs ?? 20_000);
        if (o.react?.(id, sim) === 'rate-limited') {
          sim.budget.backoff(b);
          jobs.requeue(id, { keep: true });
        } else {
          sim.budget.succeeded(b);
          jobs.set(id, { status: 'done' });
        }
      } catch {
        jobs.requeue(id, { keep: true }); // interrupted
      } finally {
        running.set(b, (running.get(b) ?? 1) - 1);
      }
    },
  });
  return sim;
}

/** Advances the simulated clock until no job is queued or running. */
async function drain(sim: Sim, limitMs = 24 * HOUR): Promise<number> {
  const start = Date.now();
  while (sim.jobs.queued().length > 0 || sim.scheduler.size > 0) {
    if (Date.now() - start > limitMs) throw new Error('the queue never drained');
    await vi.advanceTimersToNextTimerAsync();
  }
  return Date.now() - start;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 16), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the download scheduler on a simulated clock', () => {
  it('500 queued YouTube jobs never exceed the hourly rate, the spacing or the concurrency', async () => {
    const sim = simulate({});
    // YouTube and YouTube Music share the budget.
    sim.jobs.add(
      Array.from({ length: 500 }, (_, i) => ({
        url: `https://www.youtube.com/watch?v=${String(i)}`,
        source: i % 3 === 0 ? 'youtube-music' : 'youtube',
      })),
    );
    sim.scheduler.pump();
    const took = await drain(sim);

    const requests = sim.requests.get('youtube') ?? [];
    expect(requests).toHaveLength(1000);
    expect(busiestHour(requests)).toBeLessThanOrEqual(240);
    // The budget, not the spacing, is what paces this queue: (1000 − 20 burst) / 220 per hour.
    expect(took).toBeGreaterThan((980 / 220) * HOUR - 60_000);
    expect(took).toBeLessThan((980 / 220) * HOUR + 10 * 60_000);

    const starts = sim.starts.get('youtube') ?? [];
    expect(starts).toHaveLength(500);
    for (let i = 1; i < starts.length; i++)
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(SPACING.minMs);
    expect(sim.peak.get('youtube')).toBe(2);
    expect(sim.jobs.all().every((j) => j.status === 'done')).toBe(true);
  });

  it('keeps the limit when the hourly rate is configured lower, across a restart', async () => {
    const jobs = store();
    jobs.add(
      Array.from({ length: 200 }, (_, i) => ({
        url: `https://youtu.be/${String(i)}`,
        source: 'youtube',
      })),
    );
    const first = simulate({ jobs, hourly: 60 });
    first.scheduler.pump();
    await vi.advanceTimersByTimeAsync(1.5 * HOUR);
    // Quit mid-queue: running jobs are abandoned, recovered as queued, and the budget is
    // replayed from what was requested (Network Activity in the app).
    first.scheduler.stop('quit');
    await vi.advanceTimersByTimeAsync(0);
    const before = first.requests.get('youtube') ?? [];
    jobs.recover();
    const second = simulate({ jobs, hourly: 60 });
    second.budget.replay('youtube', before);
    second.scheduler.pump();
    await drain(second);
    const all = [...before, ...(second.requests.get('youtube') ?? [])];
    expect(busiestHour(all)).toBeLessThanOrEqual(60);
    expect(jobs.all().filter((j) => j.status === 'done')).toHaveLength(200);
  });

  it('runs sites side by side, each at its own concurrency, all within the overall cap', async () => {
    const sim = simulate({ concurrency: 3, downloadMs: 120_000 });
    const sites = ['youtube', 'soundcloud', 'bandcamp', 'internet-archive'];
    sim.jobs.add(
      Array.from({ length: 40 }, (_, i) => ({
        url: `https://example.com/${String(i)}`,
        source: sites[i % sites.length] ?? 'youtube',
      })),
    );
    let most = 0;
    sim.scheduler.pump();
    while (sim.jobs.queued().length > 0 || sim.scheduler.size > 0) {
      most = Math.max(most, sim.scheduler.size);
      await vi.advanceTimersToNextTimerAsync();
    }
    expect(most).toBe(MAX_CONCURRENCY);
    for (const s of sites) expect(sim.peak.get(s)).toBeLessThanOrEqual(3);
  });

  it('a bot check pauses that site with backoff and resumes it by itself', async () => {
    const hit = { limited: false };
    const sim = simulate({
      react: (_id, s) => {
        // The third job to finish hits a bot check, once.
        if (hit.limited || s.jobs.all().filter((j) => j.status === 'done').length < 2)
          return 'done';
        hit.limited = true;
        return 'rate-limited';
      },
    });
    sim.jobs.add(
      Array.from({ length: 6 }, (_, i) => ({
        url: `https://youtu.be/${String(i)}`,
        source: 'youtube',
      })),
    );
    sim.jobs.add([{ url: 'https://soundcloud.com/a/b', source: 'soundcloud' }]);
    sim.scheduler.pump();
    while (!hit.limited) await vi.advanceTimersToNextTimerAsync();
    const pausedAt = Date.now();
    const resume = sim.budget.resumeAt('youtube');
    expect(resume).not.toBeNull();
    await drain(sim);
    // Nothing went to YouTube while it was paused, and the other site carried on.
    const yt = sim.requests.get('youtube') ?? [];
    expect(yt.filter((t) => t > pausedAt && t < (resume ?? 0))).toEqual([]);
    expect(sim.requests.get('soundcloud')).toHaveLength(2);
    expect(sim.jobs.all().every((j) => j.status === 'done')).toBe(true);
  });

  it('starts nothing while blocked; a job waiting to retry does not hold up the queue', async () => {
    const sim = simulate({});
    const [first, second] = sim.jobs.add([
      { url: 'https://youtu.be/a', source: 'youtube' },
      { url: 'https://youtu.be/b', source: 'youtube' },
    ]);
    sim.paused.value = true;
    sim.scheduler.pump();
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(sim.starts.size).toBe(0);

    sim.paused.value = false;
    sim.jobs.set(first?.id ?? '', { nextAttemptAt: Date.now() + 60_000 });
    sim.scheduler.pump();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sim.jobs.get(second?.id ?? '')?.status).toBe('done');
    expect(sim.jobs.get(first?.id ?? '')?.status).toBe('queued');
    await drain(sim);
    expect(sim.jobs.get(first?.id ?? '')?.status).toBe('done');
  });

  it('an aborted job waiting for a token lets go at once', async () => {
    const sim = simulate({ hourly: 12 }); // a burst of one token
    sim.jobs.add([
      { url: 'https://youtu.be/a', source: 'youtube' },
      { url: 'https://youtu.be/b', source: 'youtube' },
    ]);
    sim.scheduler.pump();
    await vi.advanceTimersByTimeAsync(3_000); // resolved, and waiting for its second token
    expect(sim.scheduler.size).toBe(1);
    sim.paused.value = true;
    sim.scheduler.abortAll('interrupt');
    await vi.advanceTimersByTimeAsync(0);
    expect(sim.scheduler.size).toBe(0);
    expect(sim.jobs.queued()).toHaveLength(2);
  });
});
