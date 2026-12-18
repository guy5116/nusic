// Player schemas shared by main, the engine and the UI (architecture.md §7, §8).
import { z } from 'zod';
import { CoverHashSchema } from './covers';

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
/**
 * The sleep timer (phase-4 §4.4): playback fades out and pauses at `at` (epoch ms), or stops at
 * the end of the current track.
 */
export const SleepSchema = z.union([
  z.object({ at: z.number().int().nonnegative() }),
  z.object({ endOfTrack: z.literal(true) }),
]);
export type Sleep = z.output<typeof SleepSchema>;

export const QueueSnapshotSchema = z.object({
  current: trackId.nullable(),
  source: ContextSourceSchema.nullable(),
  shuffle: z.boolean(),
  repeat: RepeatSchema,
  manual: z.array(QueueEntrySchema),
  manualTotal: z.number().int().nonnegative(),
  upcoming: z.array(QueueEntrySchema),
  upcomingTotal: z.number().int().nonnegative(),
  /** The sleep timer; null when off. */
  sleep: SleepSchema.nullable(),
});
export type QueueSnapshot = z.output<typeof QueueSnapshotSchema>;

/** Playback speeds offered (phase-4 §4.4): 0.5–2×. */
export const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;
export const SPEED_MIN = 0.5;
export const SPEED_MAX = 2;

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
  /** Playback speed, pitch preserved (phase-4 §4.4). */
  speed: z.number().min(SPEED_MIN).max(SPEED_MAX),
  /** The A–B loop in seconds: A set and B not yet, or both; null when off. */
  loop: z
    .object({ a: z.number().nonnegative(), b: z.number().nonnegative().nullable() })
    .nullable(),
});
export type DeckState = z.output<typeof DeckStateSchema>;

export const DeckReportSchema = z.object({
  /**
   * `started`: audio is actually flowing (the element's `playing` event), unlike `play`.
   * `advanced`: the engine joined into the `next` main gave it (gapless or crossfade, ADR-220);
   * `state.trackId` is that track.
   */
  event: z.enum(['state', 'started', 'advanced', 'ended', 'error']),
  /** Echoes the `player.load` it belongs to, so main can ignore stale reports. */
  seq: z.number().int().nonnegative(),
  state: DeckStateSchema,
});
export type DeckReport = z.output<typeof DeckReportSchema>;

export const TrackSummarySchema = z.object({
  id: trackId,
  title: z.string(),
  /** The credited artists joined for display. */
  artist: z.string(),
  /** The same credits in order, for links to their artist pages. */
  artists: z.array(z.object({ id: trackId, name: z.string() })),
  album: z.string(),
  albumId: trackId.nullable(),
  /** A cover with thumbnails: the track's own, else its album's; null for the placeholder. */
  art: CoverHashSchema.nullable(),
  /** Unknown is null, never 0. */
  durationMs: z.number().int().positive().nullable(),
});
export type TrackSummary = z.output<typeof TrackSummarySchema>;

/** What the engine shows the OS through MediaSession (ADR-007). */
export const TrackMetaSchema = TrackSummarySchema.pick({
  title: true,
  artist: true,
  album: true,
  art: true,
});
export type TrackMeta = z.output<typeof TrackMetaSchema>;

/** A track as main hands it to the engine (architecture.md §7). */
export const PlayItemSchema = z.object({
  trackId,
  /** The library's duration, which wins over the element's estimate (ADR-018). */
  durationMs: z.number().int().positive().nullable(),
  /** VBR MP3 or Vorbis: positions after a seek are approximate (ADR-018, ADR-046). */
  approximateSeek: z.boolean(),
  /** For OS media controls; null for a track the library does not know. */
  meta: TrackMetaSchema.nullable(),
  /**
   * Loudness normalization in dB (phase-4 §4.2, ADR-237): set on the track's own deck, so two
   * tracks keep their levels through a crossfade. 0 when off or unmeasured.
   */
  gainDb: z.number().min(-80).max(12),
});
export type PlayItem = z.output<typeof PlayItemSchema>;

/** Crossfade lengths the setting allows, in seconds (phase-4 §4.1). */
export const CROSSFADE_MAX_SECONDS = 12;

/**
 * What plays after the current track, and how the engine joins them (ADR-220). Main decides;
 * the engine joins on its own, then reports `advanced`.
 */
export const NextSchema = z.object({
  item: PlayItemSchema,
  /** `gapless`: sample-exact on decoded buffers; `crossfade`: equal-power over `fade`; `cut`. */
  join: z.enum(['gapless', 'crossfade', 'cut']),
  /** Crossfade seconds; 0 unless `join` is `crossfade`. */
  fade: z.number().min(0).max(CROSSFADE_MAX_SECONDS),
  /** Skip silence: where the current track stops, in seconds; null for its real end. */
  outAt: z.number().nonnegative().nullable(),
  /** Skip silence: where the next track starts, in seconds. */
  inAt: z.number().nonnegative(),
});
export type Next = z.output<typeof NextSchema>;

/**
 * An OS media control action as the engine's MediaSession handler received it (ADR-007). Main
 * turns it into a command with origin `mpris` or `smtc`.
 */
export const MediaActionSchema = z.union([
  z.object({
    action: z.enum([
      'play',
      'pause',
      'stop',
      'previoustrack',
      'nexttrack',
      'seekforward',
      'seekbackward',
    ]),
  }),
  z.object({ action: z.literal('seekto'), seekTime: z.number().min(0).max(86_400) }),
]);
export type MediaAction = z.output<typeof MediaActionSchema>;

/** Sleep timer lengths offered, in minutes (phase-4 §4.4). */
export const SLEEP_MINUTES = [15, 30, 45, 60, 90, 120] as const;
/** The sleep timer fades the mix out over its last this many seconds. */
export const SLEEP_FADE_SECONDS = 15;

/** Seconds for Seek −/+ (keybindings.md); OS seek forward/backward carry no offset and use it. */
export const SEEK_STEP_SECONDS = 5;

/** A file's chapters past this many are left out; titles are cut to CHAPTER_TITLE_MAX code points. */
export const CHAPTERS_MAX = 500;
export const CHAPTER_TITLE_MAX = 200;
/** Where a chapter starts, and its title ('' when the file gives none). */
export const ChapterSchema = z.object({
  ms: z.number().int().min(0),
  title: z.string().max(CHAPTER_TITLE_MAX * 2), // UTF-16 units
});
export type Chapter = z.output<typeof ChapterSchema>;

/**
 * The waveform seek bar's data (phase-7 §7.3, ADR-480): the analyzer's peaks, one byte per 100 ms
 * (ADR-235), null until the track is analyzed; and the chapters its file holds (ADR-481).
 */
export const WaveformSchema = z.object({
  peaks: z.custom<Uint8Array>((b) => b instanceof Uint8Array).nullable(),
  chapters: z.array(ChapterSchema).max(CHAPTERS_MAX),
});
export type Waveform = z.output<typeof WaveformSchema>;

/** Perceptual volume curve (architecture.md §7). */
export function volumeGain(v: number): number {
  return v ** 3;
}
