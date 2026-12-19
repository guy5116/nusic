// Browse views and search (phase-1 §1.3): what the UI asks main for and what it gets back.
// Lists travel as ordered track IDs; row details are fetched by ID for what is on screen
// (ADR-060), so no request ships a whole library.
import { z } from 'zod';
import { SmartRulesSchema } from './smart';

const id = z.number().int().positive();
const int = z.number().int();

/** Columns of the track tables, in their default order. */
export const columnIds = [
  'title',
  'artist',
  'album',
  'year',
  'genre',
  'track',
  'duration',
  'plays',
  'rating',
  'loved',
  'added',
] as const;
export const ColumnIdSchema = z.enum(columnIds);
export type ColumnId = z.output<typeof ColumnIdSchema>;

export const SortSchema = z.object({ by: ColumnIdSchema, desc: z.boolean() });
export type Sort = z.output<typeof SortSchema>;

/** Column widths in px; a column without one shares the free space. */
export const COLUMN_MIN_WIDTH = 48;
/**
 * The track tables' columns (the `layout.trackColumns` setting). `order` may miss columns added
 * later; they go at the end (`visibleColumns`).
 */
export const TrackColumnsSchema = z.object({
  order: z.array(ColumnIdSchema).max(columnIds.length),
  hidden: z.array(ColumnIdSchema).max(columnIds.length),
  widths: z.partialRecord(ColumnIdSchema, z.number().int().min(COLUMN_MIN_WIDTH).max(2000)),
  sort: SortSchema,
});
export type TrackColumns = z.output<typeof TrackColumnsSchema>;

export const DEFAULT_COLUMNS: TrackColumns = {
  order: [...columnIds],
  hidden: ['genre', 'track', 'plays', 'loved', 'added'],
  widths: {},
  sort: { by: 'artist', desc: false },
};

/** The visible columns in order: every known column once, the title always shown. */
export function visibleColumns(c: TrackColumns): ColumnId[] {
  const order = [...new Set([...c.order, ...columnIds])];
  return order.filter((id) => id === 'title' || !c.hidden.includes(id));
}

/**
 * How library folders notice changes (ADR-563): watched by the OS, rescanned every 15 minutes, or
 * only at launch and on Rescan.
 */
export const LIBRARY_WATCH = ['watch', 'rescan', 'manual'] as const;
export type LibraryWatch = (typeof LIBRARY_WATCH)[number];

/** A list of tracks. Only `all` (the Songs view) takes a sort; the others have a natural order. */
/** Sorts whose order keeps each album's tracks together, so the list can group by album (ADR-422). */
export const ALBUM_SORTS: ReadonlySet<ColumnId> = new Set(['artist', 'album', 'track', 'year']);

export const ListSourceSchema = z.discriminatedUnion('kind', [
  /** `groups`: also the rows where each album's run starts (`starts`), for an album sort. */
  z.object({ kind: z.literal('all'), sort: SortSchema, groups: z.boolean().optional() }),
  z.object({ kind: z.literal('album'), id }),
  z.object({ kind: z.literal('artist'), id }),
  z.object({ kind: z.literal('genre'), name: z.string().max(1000) }),
  /** `dir` is a folder inside the root, `''` or ending in `/`; subfolders are included. */
  z.object({
    kind: z.literal('folder'),
    rootId: id,
    dir: z
      .string()
      .max(4096)
      .refine((d) => d === '' || (d.endsWith('/') && !d.startsWith('/'))),
  }),
  /** A playlist's tracks in its order; items whose track is gone are left out. */
  z.object({ kind: z.literal('playlist'), id }),
]);
export type ListSource = z.output<typeof ListSourceSchema>;

export const TrackRowSchema = z.object({
  id,
  title: z.string(),
  /** Credited artists (primary and featured), joined for display. */
  artist: z.string(),
  /** The first credited artist, for "Go to artist". */
  artistId: id.nullable(),
  album: z.string(),
  albumId: id.nullable(),
  year: int.nullable(),
  genre: z.string(),
  trackNo: int.nullable(),
  discNo: int.nullable(),
  durationMs: int.nullable(),
  plays: int,
  /** 0–5 stars; 0 when unrated. */
  rating: int,
  loved: z.boolean(),
  addedAt: int,
  /** The track's cover, else its album's, once its thumbnails exist (per-row art, phase-6 §6.5). */
  art: z.string().nullable(),
});
export type TrackRow = z.output<typeof TrackRowSchema>;

export const AlbumRowSchema = z.object({
  id,
  title: z.string(),
  artist: z.string().nullable(),
  artistId: id.nullable(),
  year: int.nullable(),
  /**
   * Cover hash with thumbnails ready, or null for the placeholder. Always null until
   * milestone 1.2's covers are merged; that is the one place art connects (ADR-064).
   */
  art: z.string().nullable(),
});
export type AlbumRow = z.output<typeof AlbumRowSchema>;

export const ArtistRowSchema = z.object({ id, name: z.string() });
export type ArtistRow = z.output<typeof ArtistRowSchema>;

export const AlbumDetailSchema = AlbumRowSchema.extend({
  durationMs: int,
  genres: z.array(z.string()),
  trackIds: z.array(id),
});
export type AlbumDetail = z.output<typeof AlbumDetailSchema>;

export const ArtistDetailSchema = ArtistRowSchema.extend({
  albums: z.array(AlbumRowSchema),
  /** Most played first (local plays), at most TOP_TRACKS. */
  top: z.array(id),
  trackCount: int,
});
export type ArtistDetail = z.output<typeof ArtistDetailSchema>;

export const TOP_TRACKS = 10;
/** Track results a search returns; `trackTotal` says how many matched. */
export const SEARCH_TRACKS = 1000;
/** Albums and artists a search returns. */
export const SEARCH_GROUP = 12;

/** A song whose lyrics hold the searched words, and the words in context. */
export const LyricsHitSchema = z.object({ id, line: z.string() });
export type LyricsHit = z.output<typeof LyricsHitSchema>;

export const SearchResultSchema = z.object({
  tracks: z.array(id),
  trackTotal: int,
  albums: z.array(AlbumRowSchema),
  artists: z.array(ArtistRowSchema),
  /** At most SEARCH_GROUP, best first (phase-4 §4.7). */
  lyrics: z.array(LyricsHitSchema),
});
export type SearchResult = z.output<typeof SearchResultSchema>;

export const GenreRowSchema = z.object({ name: z.string(), count: int });
export const FolderRootSchema = z.object({
  id,
  name: z.string(),
  /** Every folder holding tracks, with its own track count (not counting subfolders). */
  dirs: z.array(z.object({ dir: z.string(), count: int })),
});
export type FolderRoot = z.output<typeof FolderRootSchema>;

// Manual playlists (phase-1 §1.6). Items have their own IDs, so a track can be in a playlist more
// than once and each occurrence is addressable (data-model.md §Playlists).

export const PLAYLIST_NAME_MAX = 200;
/** Trimmed, one line, not empty. */
export const PlaylistNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PLAYLIST_NAME_MAX)
  .regex(/^[^\p{Cc}]*$/u);

/** Playlist files Nusic writes: M3U8, or JSPF (XSPF as JSON) for the JSON backup (ADR-374). */
export const PLAYLIST_FORMATS = ['m3u8', 'jspf'] as const;
export type PlaylistFormat = (typeof PLAYLIST_FORMATS)[number];

export const PlaylistKindSchema = z.enum(['manual', 'smart', 'linked']);
export type PlaylistKind = z.output<typeof PlaylistKindSchema>;

/** `count`: a smart playlist's songs as of now (phase-4 §4.5). */
export const PlaylistRowSchema = z.object({
  id,
  name: z.string(),
  kind: PlaylistKindSchema,
  count: int,
  updatedAt: int,
});
export type PlaylistRow = z.output<typeof PlaylistRowSchema>;

/**
 * A ghost row's song (data-model.md §Playlists): an imported entry the library doesn't have, or
 * a song removed since. Stored as `ghost_json`, which may carry more (ADR-151).
 */
export const GhostSchema = z.object({
  title: z.string().max(1000),
  artists: z.array(z.string().max(1000)).max(50),
  album: z.string().max(1000).nullable(),
  durationMs: int.nonnegative().nullable(),
});
export type Ghost = z.output<typeof GhostSchema>;

export const PlaylistDetailSchema = PlaylistRowSchema.omit({ updatedAt: true }).extend({
  durationMs: int,
  /** The first item's cover with thumbnails ready, for the header; null for the placeholder. */
  art: z.string().nullable(),
  /** Item IDs in playlist order, and each item's track (null: no longer in the library). */
  itemIds: z.array(id),
  trackIds: z.array(id.nullable()),
  /** For each item without a track, the song it stands for, when known; else null. */
  ghosts: z.array(GhostSchema.nullable()),
  /** A smart playlist's rules; its items are the tracks they match now, keyed by track ID. */
  rules: SmartRulesSchema.nullable(),
});
export type PlaylistDetail = z.output<typeof PlaylistDetailSchema>;

/** Where dropped or moved items go: before or after an item. */
export const ItemTargetSchema = z.object({
  itemId: id,
  position: z.enum(['before', 'after']),
});
export type ItemTarget = z.output<typeof ItemTargetSchema>;
