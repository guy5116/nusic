// Player schemas shared by main, the engine and the UI (architecture.md §7, §8).
import { z } from 'zod';

const trackId = z.number().int().positive();

/** Where playback came from; `name` is user data (an album title, a search query) or a view name. */
/** A library view as a context is named by its id, which the UI localizes. */
export const ContextSourceSchema = z.union([
  z.object({ kind: z.literal('view'), name: z.enum(['songs', 'albums', 'artists', 'recent']) }),
  z.object({
    kind: z.enum(['album', 'artist', 'playlist', 'search', 'tracks', 'genre', 'folder']),
    name: z.string().max(300),
  }),
]);
export type ContextSource = z.output<typeof ContextSourceSchema>;

export const RepeatSchema = z.enum(['off', 'all', 'one']);
export type Repeat = z.output<typeof RepeatSchema>;

/** Up Next entries: `m<uid>` for the manual queue, `c<context index>` for the context. */
export const QueueKeySchema = z.string().regex(/^[mc]\d{1,9}$/);

/** Largest context accepted when activating a list. */
export const CONTEXT_MAX = 100_000;
/** Entries per section in a queue snapshot; Up Next fetches the rest in windows (ADR-063). */
export const UP_NEXT_LIMIT = 100;

export const QueueEntrySchema = z.object({ key: QueueKeySchema, trackId });

/** What the UI mirrors of main's queue. */
export const QueueSnapshotSchema = z.object({
  current: trackId.nullable(),
  source: ContextSourceSchema.nullable(),
  shuffle: z.boolean(),
  repeat: RepeatSchema,
  manual: z.array(QueueEntrySchema),
  manualTotal: z.number().int().nonnegative(),
  upcoming: z.array(QueueEntrySchema),
  upcomingTotal: z.number().int().nonnegative(),
});
export type QueueSnapshot = z.output<typeof QueueSnapshotSchema>;

/** The engine's deck as it reports it: to the UI over the port, to main over IPC. */
export const DeckStateSchema = z.object({
  trackId: trackId.nullable(),
  playing: z.boolean(),
  /** Seconds. */
  position: z.number().nonnegative(),
  /** Seconds; 0 while unknown. */
  duration: z.number().nonnegative(),
  /** Slider value 0..1 before the perceptual curve. */
  volume: z.number().min(0).max(1),
  muted: z.boolean(),
  /** The position follows a seek in a format that seeks approximately (ADR-046). */
  approximate: z.boolean(),
});
export type DeckState = z.output<typeof DeckStateSchema>;

export const DeckReportSchema = z.object({
  /** `started`: audio is actually flowing (the element's `playing` event), unlike `play`. */
  event: z.enum(['state', 'started', 'ended', 'error']),
  /** Echoes the `player.load` it belongs to, so main can ignore stale reports. */
  seq: z.number().int().nonnegative(),
  state: DeckStateSchema,
});
export type DeckReport = z.output<typeof DeckReportSchema>;

export const TrackSummarySchema = z.object({
  id: trackId,
  title: z.string(),
  artist: z.string(),
  album: z.string(),
  /** Unknown is null, never 0. */
  durationMs: z.number().int().positive().nullable(),
});
export type TrackSummary = z.output<typeof TrackSummarySchema>;

/** Perceptual volume curve (architecture.md §7). */
export function volumeGain(v: number): number {
  return v ** 3;
}
