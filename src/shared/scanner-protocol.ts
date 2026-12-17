// Messages between main and the scanner utility process (architecture.md §1, phase-1 §1.1).
// Main validates everything the scanner sends; one bad record never sinks its batch.
import { z } from 'zod';
import { TEMP_FILE_PREFIX } from './constants';
import { COVER_MAX_BYTES, CoverHashSchema } from './covers';
import { LyricsSchema } from './lyrics';

export const SCAN_BATCH_SIZE = 500;
/** Some filesystems round timestamps; a rescan treats closer mtimes as unchanged. */
export const MTIME_TOLERANCE_MS = 2000;
/** How often the scanner reports walk progress, so main can tell a slow walk from a hung one. */
export const WALK_BEAT_MS = 5000;
/** Longest tag string kept; the scanner truncates, main rejects anything longer. */
export const MAX_TAG_LENGTH = 1000;

/** What Chromium decodes (phase-1 §1.4). */
export const SUPPORTED_EXT: ReadonlySet<string> = new Set([
  '.mp3',
  '.m4a',
  '.aac',
  '.opus',
  '.ogg',
  '.oga',
  '.flac',
  '.wav',
]);
/**
 * What Chromium can't decode but ffmpeg can (phase-4 §4.4): indexed like any track, and played
 * from a transcode in the app cache (`fallbackOf`).
 */
export const FALLBACK_EXT: ReadonlySet<string> = new Set([
  '.wma',
  '.aif',
  '.aiff',
  '.aifc',
  '.ape',
  '.wv',
]);
/** Audio Nusic cannot play: listed as "Couldn't import", never silently. */
export const UNSUPPORTED_EXT: ReadonlySet<string> = new Set([
  '.mpc',
  '.dsf',
  '.dff',
  '.tta',
  '.ac3',
  '.amr',
  '.mka',
  '.webm',
  '.weba',
  '.spx',
  '.mid',
  '.midi',
]);

/** Lowercased extension of the last path segment (either separator), or ''. */
export function extensionOf(path: string): string {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export const isAudioName = (path: string): boolean => {
  const ext = extensionOf(path);
  return SUPPORTED_EXT.has(ext) || FALLBACK_EXT.has(ext) || UNSUPPORTED_EXT.has(ext);
};
/** A song's lyrics sidecar: its name with `.lrc`, in any case (ADR-281). */
export const isLrcName = (path: string): boolean => extensionOf(path) === '.lrc';

/** A track's extension is one the library indexes. */
export const isTrackExt = (ext: string): boolean => SUPPORTED_EXT.has(ext) || FALLBACK_EXT.has(ext);

/**
 * What a track plays from (phase-4 §4.4): null for the file itself, else the codec of its
 * transcode. Lossless sources become FLAC, lossy ones Opus. ALAC hides in `.m4a`, so the codec
 * the scanner read (music-metadata's name) decides there.
 */
export function fallbackOf(path: string, codec: string | null): 'flac' | 'opus' | null {
  const ext = extensionOf(path);
  if (ext === '.m4a') return codec?.toUpperCase() === 'ALAC' ? 'flac' : null;
  if (!FALLBACK_EXT.has(ext)) return null;
  return ext === '.wma' && !/lossless/i.test(codec ?? '') ? 'opus' : 'flac';
}

/** A file the walk skips: macOS `._` metadata, or a file the app is mid-write on (TEMP_FILE_PREFIX). */
export const isSkippedFileName = (name: string): boolean =>
  name.startsWith('._') || name.startsWith(TEMP_FILE_PREFIX);

/**
 * A folder the walk and the watcher skip: dot-folders (the Linux and macOS trash among them), and
 * the recycle bin and system folder at the root of a Windows drive, so a file moved to the trash
 * from a library on a drive's root never comes back as a song.
 */
export const isSkippedDirName = (name: string): boolean =>
  name.startsWith('.') || /^(\$recycle\.bin|system volume information)$/i.test(name);

/** A path the walk may return as a track: playable, not in a skipped folder, not a skipped name. */
export function isTrackPath(rel: string): boolean {
  const parts = rel.split('/');
  const name = parts.at(-1) ?? '';
  return (
    isTrackExt(extensionOf(name)) &&
    !isSkippedFileName(name) &&
    parts.slice(0, -1).every((dir) => !isSkippedDirName(dir))
  );
}

const text = z.string().max(MAX_TAG_LENGTH).nullable();
const id = z.string().max(100).nullable();
const count = z.number().int().nonnegative().nullable();
const num = z.number().nullable(); // zod 4 numbers are finite
const list = z.array(z.string().max(MAX_TAG_LENGTH)).max(50);
/** A path relative to its root with `/` separators; never climbs out (main re-checks on use). */
export const RelPathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'));

export const TagsSchema = z.object({
  /** Unknown is null, never 0 (the deck would trust a zero length). */
  durationMs: z.number().int().positive().nullable(),
  container: text,
  codec: text,
  bitrate: count,
  sampleRate: count,
  channels: count,
  title: text,
  titleSort: text,
  artist: text,
  artists: list,
  artistSort: text,
  albumArtist: text,
  album: text,
  trackNo: count,
  trackTotal: count,
  discNo: count,
  discTotal: count,
  year: count,
  genres: list,
  compilation: z.boolean(),
  isrc: id,
  mbRecordingId: id,
  mbReleaseId: id,
  mbReleaseGroupId: id,
  rgTrackGain: num,
  rgTrackPeak: num,
  rgAlbumGain: num,
  rgAlbumPeak: num,
  remixers: list,
  /** Lyrics in the tags (USLT, SYLT, LYRICS, ©lyr): synced ones when there are any (ADR-281). */
  lyrics: LyricsSchema.nullable(),
});
export type Tags = z.output<typeof TagsSchema>;

export const issueReasons = [
  'unsupported',
  /** A fallback format while ffmpeg is missing (phase-4 §4.4); main lists these, not the scanner. */
  'needs_ffmpeg',
  'not_audio',
  'unreadable',
  'folder_unreadable',
  'corrupt',
  'timeout',
  'crashed',
] as const;
export const IssueReasonSchema = z.enum(issueReasons);
export type IssueReason = z.output<typeof IssueReasonSchema>;

/** An .lrc file's `<size>:<mtime>`, which a rescan compares (ADR-281). */
export const LrcSigSchema = z.string().regex(/^\d{1,16}:-?\d{1,16}$/);
export const lrcSig = (f: { size: number; mtimeMs: number }): string =>
  `${String(f.size)}:${String(f.mtimeMs)}`;

/** One scanned file: tags, or the reason it could not be imported. */
export const ScanRecordSchema = z.object({
  rel: RelPathSchema,
  size: z.number().int().nonnegative(),
  mtimeMs: z.number().int(),
  tags: TagsSchema.nullable(),
  error: IssueReasonSchema.nullable(),
  /**
   * The .lrc next to the file (same name, `.lrc`): its signature `<size>:<mtime>` and what it
   * says, null without one (ADR-281). Read only when the file parsed.
   */
  lrc: z.object({ sig: LrcSigSchema, lyrics: LyricsSchema.nullable() }).nullable().optional(),
});
export type ScanRecord = z.output<typeof ScanRecordSchema>;

/**
 * Pass 2 (phase-1 §1.2) for one track: its cover (null for none) and `art`, what the cover was
 * taken from. `tag` (embedded) is only looked at again when the file changes; `dir:<sig>` is the
 * folder images' signature, so a new or changed `cover.jpg` is picked up on the next scan.
 */
export const CoverRecordSchema = z.object({
  rel: RelPathSchema,
  art: z.string().min(1).max(64),
  hash: CoverHashSchema.nullable(),
});
export type CoverRecord = z.output<typeof CoverRecordSchema>;

/** Original cover bytes, sent once per scan for each hash main does not have yet. */
export const CoverImageSchema = z.object({
  hash: CoverHashSchema,
  bytes: z
    .custom<Uint8Array>((b) => b instanceof Uint8Array)
    .refine((b) => b.byteLength <= COVER_MAX_BYTES),
});
export type CoverImage = z.output<typeof CoverImageSchema>;
/** Image bytes per `covers` message before the scanner flushes it. */
export const COVER_BATCH_BYTES = 32 * 1024 * 1024;

export const ScannerMessageSchema = z.discriminatedUnion('t', [
  /** The walk finished. `vanished` are known files no longer there (all of them if unreachable). */
  z.object({
    t: z.literal('walked'),
    reachable: z.boolean(),
    vanished: z.array(RelPathSchema),
    total: z.number().int().nonnegative(),
    toParse: z.number().int().nonnegative(),
  }),
  /** About to parse this file (crash attribution, architecture.md §10); `pass` 2 is covers. */
  z.object({
    t: z.literal('file'),
    rel: RelPathSchema,
    size: z.number().int().nonnegative(),
    mtimeMs: z.number().int(),
    pass: z.literal(2).optional(),
  }),
  /** Records are validated one by one in main. */
  z.object({ t: z.literal('batch'), records: z.array(z.unknown()).max(SCAN_BATCH_SIZE) }),
  /** Pass 2 results; records and images are validated one by one in main. */
  z.object({
    t: z.literal('covers'),
    records: z.array(z.unknown()).max(SCAN_BATCH_SIZE),
    images: z.array(z.unknown()).max(SCAN_BATCH_SIZE),
  }),
  z.object({ t: z.literal('done') }),
  /** Still walking: folders read so far (sent every WALK_BEAT_MS). */
  z.object({ t: z.literal('walking'), dirs: z.number().int().nonnegative() }),
]);
export type ScannerMessage = z.output<typeof ScannerMessageSchema>;

/**
 * Main → scanner. `known` is every file main already has for the root: [rel, size, mtimeMs],
 * and for tracks the signature of the .lrc they were last read with (null: none).
 */
export interface ScanJob {
  t: 'scan';
  root: string;
  known: [rel: string, size: number, mtimeMs: number, lrc?: string | null][];
  /** Files in flight during an earlier crash: parsed one at a time, first. */
  isolate: string[];
  /** Pass-2 state of known tracks that may get a cover: [rel, art] (null: not looked at yet). */
  art: [rel: string, art: string | null][];
  /** Cover hashes main already stores: their bytes are not sent again. */
  covers: string[];
}
