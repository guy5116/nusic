// Playlist files and pasted lists (phase-3 §3.1): what the parser utility reads out of one, the
// draft the import view shows before anything is saved, and the sessions a draft becomes.
// Entries are matched against the library only; a path or URL in one is never opened or fetched
// (security.md threat 19).
import { z } from 'zod';

/** Bigger files are refused unread (security.md threat 17). */
export const FILE_MAX_BYTES = 32 * 1024 * 1024;
/** Entries one playlist keeps (Spotify's own limit); the rest are counted, not kept. */
export const ITEMS_MAX = 10_000;
/** Playlists one file may hold (a Spotify export has one per playlist). */
export const LISTS_MAX = 1_000;
/**
 * Pages one API read may request, whatever the server says is left: 10,000 songs at 100 a page.
 * Stops a server that keeps promising more pages of skipped entries.
 */
export const PAGES_MAX = 100;
/** Entries one file may hold across its playlists. */
export const FILE_ITEMS_MAX = 100_000;
/** Characters a pasted list may hold. */
export const PASTE_MAX = 1_000_000;
export const CSV_COLUMNS_MAX = 64;
/** Characters a value keeps (a title, a cell). */
export const FIELD_MAX = 1000;
export const LOCATION_MAX = 4096;
/** CSV rows the column screen shows. */
export const SAMPLE_ROWS = 5;

/**
 * `spotify` is the account data export (a file); `spotify-api` a connected account (3.4);
 * `itunes` an Apple Music or iTunes library or playlist export (3.5).
 */
export const FORMATS = [
  'csv',
  'spotify',
  'spotify-api',
  'm3u',
  'xspf',
  'jspf',
  'text',
  'itunes',
  'deezer',
  'lastfm',
  'listenbrainz',
] as const;
/** Lists read from a service's API rather than a file: their sessions name no file (3.4, 3.5). */
export const API_FORMATS = ['spotify-api', 'deezer', 'lastfm', 'listenbrainz'] as const;
export type ApiFormat = (typeof API_FORMATS)[number];
/** The file types the open dialog offers. */
export const IMPORT_EXTENSIONS = [
  'csv',
  'tsv',
  'txt',
  'json',
  'm3u',
  'm3u8',
  'xspf',
  'jspf',
  'xml',
] as const;
export const FormatSchema = z.enum(FORMATS);
export type Format = z.infer<typeof FormatSchema>;

const str = z.string().max(FIELD_MAX);
const count = z.number().int().nonnegative();
export const ISRC = /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/u;
export const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** One entry as the file gave it (tag text: NFC, no controls, bounded). */
export const ImportItemSchema = z.object({
  title: str,
  artists: z.array(str).max(50),
  album: str.nullable(),
  durationMs: count.max(86_400_000).nullable(),
  isrc: z.string().regex(ISRC).nullable(),
  /** A MusicBrainz recording ID. */
  mbid: z.string().regex(MBID).nullable(),
  /** A path or URL the file named: compared with library paths, never opened or fetched. */
  location: z.string().max(LOCATION_MAX).nullable(),
});
export type ImportItem = z.infer<typeof ImportItemSchema>;

export const ParsedListSchema = z.object({
  /** The playlist's own name, if the file has one. */
  name: str.nullable(),
  /** A Spotify export's saved songs ("Liked Songs"), which has no name of its own. */
  liked: z.boolean(),
  items: z.array(ImportItemSchema).max(ITEMS_MAX),
  /** Entries left out: over the cap, or not songs (podcast episodes). */
  skipped: count,
});
export type ParsedList = z.infer<typeof ParsedListSchema>;

/** A CSV before its columns are chosen: header and rows of text. */
export const TableSchema = z.object({
  header: z.array(str).max(CSV_COLUMNS_MAX),
  rows: z.array(z.array(str).max(CSV_COLUMNS_MAX)).max(ITEMS_MAX),
  skipped: count,
});
export type Table = z.infer<typeof TableSchema>;

/** The parser utility's answer for one file or pasted list. */
export const ParsedSchema = z.union([
  z.object({ format: z.literal('csv'), table: TableSchema }),
  z
    .object({
      format: FormatSchema.exclude(['csv', ...API_FORMATS]),
      lists: z.array(ParsedListSchema).min(1).max(LISTS_MAX),
    })
    .refine((p) => p.lists.reduce((n, l) => n + l.items.length, 0) <= FILE_ITEMS_MAX),
]);
export type Parsed = z.infer<typeof ParsedSchema>;

export const CSV_FIELDS = ['title', 'artist', 'album', 'duration', 'isrc'] as const;
export type CsvField = (typeof CSV_FIELDS)[number];
const column = z
  .number()
  .int()
  .min(0)
  .max(CSV_COLUMNS_MAX - 1);
/** Which column holds what; only the title is required. */
export const CsvMappingSchema = z.object({
  title: column,
  artist: column.nullable(),
  album: column.nullable(),
  duration: column.nullable(),
  isrc: column.nullable(),
});
export type CsvMapping = z.infer<typeof CsvMappingSchema>;

/** A file read and waiting for the user to confirm: nothing is saved yet. */
export const DraftSchema = z.object({
  token: z.string().regex(/^[0-9a-f]{32}$/u),
  /** The file's name (never its folder), or '' for a pasted list. */
  source: z.string().max(260),
  format: FormatSchema,
  lists: z.array(z.object({ name: str, count, skipped: count })).max(LISTS_MAX),
  /** A CSV's header, first rows and the columns guessed from its header (null: none fit). */
  csv: z
    .object({
      header: z.array(str).max(CSV_COLUMNS_MAX),
      sample: z.array(z.array(str).max(CSV_COLUMNS_MAX)).max(SAMPLE_ROWS),
      mapping: CsvMappingSchema.nullable(),
    })
    .nullable(),
});
export type Draft = z.infer<typeof DraftSchema>;

/** `matching`: the library check; `searching`: YouTube, for the songs the library lacks (3.2). */
export const SESSION_STATUSES = ['matching', 'searching', 'done', 'canceled'] as const;
/** Sessions the import view lists, newest first. */
export const SESSIONS_LISTED = 100;

/** An import as the import view lists it. */
export const SessionRowSchema = z.object({
  id: z.string().max(100),
  name: str,
  format: FormatSchema,
  source: z.string().max(260),
  status: z.enum(SESSION_STATUSES),
  createdAt: z.number().int(),
  total: count,
  /** Matched to a song in the library. */
  owned: count,
  /** Found on YouTube with confidence: ready to download (matching.md §5). */
  auto: count,
  /** Found on YouTube, waiting for the user's review (3.3). */
  review: count,
  /** Not found: a ghost row in the playlist. */
  missing: count,
  /** Downloaded since: its row is the track now. */
  downloaded: count,
  /** Not checked against the library, or not searched for, yet. */
  pending: count,
  /** The playlist it fills; null once deleted. */
  playlistId: z.number().int().positive().nullable(),
});
export type SessionRow = z.infer<typeof SessionRowSchema>;
