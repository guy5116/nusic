// The Library Doctor's model (phase-4 §4.8), shared by main and its view: the checks, what a
// finding carries, and the limits the fixes keep to. Every value is text the UI renders as text
// (security.md threat 1); paths are relative to their folder, for display (ADR-032).
import { z } from 'zod';
import { EDIT_MAX, TagEditSchema } from './tag-edit';

export const DOCTOR_CHECKS = [
  'missing',
  'duplicates',
  'similar',
  'art',
  'albumArtist',
  'transcode',
  'clipping',
  'untagged',
  'seekHeader',
] as const;
export const CheckIdSchema = z.enum(DOCTOR_CHECKS);
export type CheckId = z.output<typeof CheckIdSchema>;

/** Findings one check lists, most important first; the count says how many there are. */
export const FINDINGS_LISTED = 2000;
/** Songs one fix changes: the tag editor's limit, since tag fixes go through it. */
export const FIX_MAX = EDIT_MAX;
/** Songs one finding shows (a split album, a duplicate group). */
export const FINDING_SONGS = 500;

/** A cover smaller than this on its shorter side is low resolution (ADR-294). */
export const LOW_ART_PX = 500;
/** Clipped this often, on average, is clipping; a loud master hits full scale far less (ADR-292). */
export const CLIPS_PER_MINUTE = 600;
/** A file this good on paper should have sound above 19.5 kHz (ADR-292). */
export const HIGH_BITRATE = 256_000;
/** The band above 19.5 kHz this far below the whole is empty: a lossy source (ADR-292). */
export const HF_EMPTY_DB = -60;

export const DoctorSongSchema = z.object({
  id: z.number().int().positive(),
  title: z.string(),
  artist: z.string(),
  album: z.string().nullable(),
  albumArtist: z.string().nullable(),
  /** The folder's name and the path inside it. */
  where: z.string(),
  durationMs: z.number().int().nullable(),
  size: z.number().int().nonnegative(),
  /** "MP3", "FLAC": the codec as the scanner read it. */
  codec: z.string().nullable(),
  bitrate: z.number().int().nullable(),
  plays: z.number().int().nonnegative(),
  /** Whether the tag editor can write this file's format (tag-writer.ts TAGGABLE). */
  taggable: z.boolean(),
});
export type DoctorSong = z.output<typeof DoctorSongSchema>;

export const FindingSchema = z.object({
  /** Stable across runs: what Ignore remembers (ADR-296). */
  key: z.string().min(1).max(300),
  /** One song, or a group; for duplicates, the copy to keep first. */
  songs: z.array(DoctorSongSchema).min(1).max(FINDING_SONGS),
  /**
   * The check's measure: when the file went missing (ms), the cover's shorter side (px, null for
   * none), clips a minute, or the band above 19.5 kHz (dB).
   */
  value: z.number().nullable(),
  /** albumArtist: the album artists its songs carry, the proposal first. */
  choices: z.array(z.string()).max(50),
  /** What the fix writes through the tag editor: names from file names, the album's best cover. */
  edits: z.array(TagEditSchema).max(FINDING_SONGS),
});
export type Finding = z.output<typeof FindingSchema>;

export const DoctorSummarySchema = z.object({
  counts: z.array(z.object({ id: CheckIdSchema, count: z.number().int().nonnegative() })),
  /** The prober reading files (hashes and seek headers): files done of those to read. */
  probe: z.object({
    running: z.boolean(),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
  }),
  /** Songs analyzed before the clipping and cutoff measures existed, and songs not analyzed yet. */
  unmeasured: z.number().int().nonnegative(),
  analyzing: z.number().int().nonnegative(),
  ignored: z.number().int().nonnegative(),
});
export type DoctorSummary = z.output<typeof DoctorSummarySchema>;

/** One song to move to the trash, and the copy its playlist entries move to (a duplicate's). */
export const TrashItemSchema = z.object({
  trackId: z.number().int().positive(),
  keep: z.number().int().positive().nullable(),
});
export type TrashItem = z.output<typeof TrashItemSchema>;
