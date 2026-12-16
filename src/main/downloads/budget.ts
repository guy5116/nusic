// The rate budget (phase-2 §2.3, services.md): one token bucket per site, with YouTube and
// YouTube Music sharing one. Every yt-dlp run (search, resolve, download) takes a token. The
// bucket holds a burst of five minutes' worth of the hourly limit and refills the rest evenly,
// so no 60-minute window ever sees more than the limit: a window gets at most the burst plus an
// hour's refill, which is the limit (ADR-111). Job starts against a site are also spaced 5–10 s
// apart with jitter, and a bot check or HTTP 429 pauses the site with exponential backoff.
// Pure: the clock and the randomness are injected, so tests run it on a simulated clock.

export const HOUR = 3_600_000;
/** yt-dlp's own guidance: 5–10 seconds between downloads. */
export const SPACING = { minMs: 5_000, maxMs: 10_000 };
/** The first pause after a bot check or 429, doubling up to the cap with each one in a row. */
export const BACKOFF = { baseMs: 5 * 60_000, maxMs: 2 * HOUR };

export { bucketOf } from '../../shared/downloads';

/** Five minutes' worth of the hourly limit, at least one request. */
export const burstOf = (hourly: number): number => Math.max(1, Math.floor(hourly / 12));

interface Bucket {
  tokens: number;
  /** When `tokens` was last brought up to date. */
  at: number;
  /** Spacing: the earliest next job start. */
  nextStart: number;
  /** Backoff: the site is paused until then. */
  resumeAt: number;
  /** Bot checks and 429s in a row. */
  strikes: number;
}

export interface BudgetOptions {
  /** Requests per hour per bucket (the `downloads.hourlyLimit` setting). */
  hourly: () => number;
  now?: () => number;
  random?: () => number;
  spacing?: { minMs: number; maxMs: number };
}

export class RateBudget {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly spacing: { minMs: number; maxMs: number };

  constructor(private readonly o: BudgetOptions) {
    this.now = o.now ?? Date.now;
    this.random = o.random ?? Math.random;
    this.spacing = o.spacing ?? SPACING;
  }

  /** Refill per millisecond: the hour's limit less the burst, spread over the hour. */
  private rate(): number {
    const hourly = this.o.hourly();
    return (hourly - burstOf(hourly)) / HOUR;
  }

  private bucket(key: string): Bucket {
    const now = this.now();
    const burst = burstOf(this.o.hourly());
    let b = this.buckets.get(key);
    if (!b) {
      b = { tokens: burst, at: now, nextStart: 0, resumeAt: 0, strikes: 0 };
      this.buckets.set(key, b);
    }
    if (now > b.at) b.tokens = Math.min(burst, b.tokens + (now - b.at) * this.rate());
    b.at = Math.max(b.at, now);
    return b;
  }

  /** Milliseconds until one request may go against `key`; 0 means now. */
  tokenWait(key: string): number {
    const b = this.bucket(key);
    const paused = Math.max(0, b.resumeAt - this.now());
    const refill = b.tokens >= 1 ? 0 : Math.ceil((1 - b.tokens) / this.rate());
    return Math.max(paused, refill);
  }

  /** Takes a token if one is there; false means wait `tokenWait` and ask again. */
  take(key: string): boolean {
    if (this.tokenWait(key) > 0) return false;
    this.bucket(key).tokens -= 1;
    return true;
  }

  /** Milliseconds until a job may start against `key`: spacing, backoff and a token. */
  startWait(key: string): number {
    const b = this.bucket(key);
    return Math.max(this.tokenWait(key), b.nextStart - this.now());
  }

  /** A job started against `key`: the next one waits 5–10 s. */
  started(key: string): void {
    const { minMs, maxMs } = this.spacing;
    this.bucket(key).nextStart = this.now() + minMs + this.random() * (maxMs - minMs);
  }

  /** The site asked to slow down: pause it, longer each time in a row. Returns when it resumes. */
  backoff(key: string): number {
    const b = this.bucket(key);
    const step = Math.min(BACKOFF.maxMs, BACKOFF.baseMs * 2 ** b.strikes);
    b.strikes += 1;
    b.resumeAt = Math.max(
      b.resumeAt,
      Math.round(this.now() + step / 2 + (this.random() * step) / 2),
    );
    return b.resumeAt;
  }

  /** A download went through: the next backoff starts from the base again. */
  succeeded(key: string): void {
    this.bucket(key).strikes = 0;
  }

  /** When the site resumes after a backoff, or null when it is not paused. */
  resumeAt(key: string): number | null {
    const b = this.bucket(key);
    return b.resumeAt > this.now() ? b.resumeAt : null;
  }

  /** The sites paused after a backoff. */
  paused(): string[] {
    const now = this.now();
    return [...this.buckets].filter(([, b]) => b.resumeAt > now).map(([key]) => key);
  }

  /** Tokens available now (may be fractional, or negative after a replay). */
  tokens(key: string): number {
    return this.bucket(key).tokens;
  }

  /**
   * Restores a bucket after a restart from the requests of the last hour (Network Activity's
   * yt-dlp rows), so quitting never refills it. The bucket is taken as empty an hour ago, which
   * keeps the hourly bound across the restart; with no history it is full again.
   */
  replay(key: string, times: readonly number[]): void {
    const now = this.now();
    const rate = this.rate();
    const burst = burstOf(this.o.hourly());
    let tokens = 0;
    let at = now - HOUR;
    for (const t of [...times].filter((x) => x > at && x <= now).sort((a, b) => a - b)) {
      tokens = Math.min(burst, tokens + (t - at) * rate) - 1;
      at = t;
    }
    tokens = Math.min(burst, tokens + (now - at) * rate);
    const last = Math.max(...times.filter((x) => x <= now), -Infinity);
    this.buckets.set(key, {
      tokens,
      at: now,
      nextStart: last + this.spacing.minMs,
      resumeAt: 0,
      strikes: 0,
    });
  }
}
