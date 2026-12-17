// The listening dashboard (phase-4 §4.9, ADR-306): computed in main from the local `plays` table
// only, imported history included and counted apart.
import { z } from 'zod';

export const STATS_PERIODS = ['week', 'month', 'year', 'all'] as const;
export const StatsPeriodSchema = z.enum(STATS_PERIODS);
export type StatsPeriod = z.output<typeof StatsPeriodSchema>;
/** Each period is the last N days up to now; `all` has no start. */
export const PERIOD_DAYS: Record<StatsPeriod, number | null> = {
  week: 7,
  month: 30,
  year: 365,
  all: null,
};

/** Rows per top list: under the 200 rows past which a list must be virtualized. */
export const TOP_MAX = 100;

const count = z.number().int().nonnegative();

export const TopRowSchema = z.object({
  /** The song, artist or album in the library; null when the library no longer has it. */
  id: z.number().int().positive().nullable(),
  name: z.string(),
  /** A song's artists or an album's artist; null for an artist. */
  sub: z.string().nullable(),
  plays: count,
  /** How many of those plays came from imported history. */
  imported: count,
});
export type TopRow = z.output<typeof TopRowSchema>;

export const StatsSchema = z.object({
  period: StatsPeriodSchema,
  plays: count,
  /** Plays in the period that came from imported history. */
  imported: count,
  /** Time listened in the period, plays and skips alike. */
  listenedMs: count,
  /** Days in a row with a play, in local time: the run up to today (or yesterday), the longest. */
  streak: z.object({ current: count, longest: count }),
  /** Plays by local weekday (0 = Sunday) and hour. */
  hours: z.array(z.array(count).length(24)).length(7),
  tracks: z.array(TopRowSchema).max(TOP_MAX),
  artists: z.array(TopRowSchema).max(TOP_MAX),
  albums: z.array(TopRowSchema).max(TOP_MAX),
});
export type Stats = z.output<typeof StatsSchema>;
