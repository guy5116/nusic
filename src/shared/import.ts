// The import sheet (phase-2 §2.5): what main tells it about a link once the user has asked for
// it to be looked up, and the per-import choices that come back with Download.
import { z } from 'zod';
import { DOWNLOAD_FORMATS, MP3_QUALITIES } from './downloads';
import { PLAYLIST_NAME_MAX } from './library';
import { parseTemplate } from './naming';

/**
 * Sites yt-dlp downloads from that run without an extra prompt (security.md §4). A host matches
 * a domain or any subdomain of it; the first match wins, so YouTube Music comes before YouTube.
 * Everything else is "Other (experimental)".
 */
export const EXTRACTORS = [
  { id: 'youtube-music', domains: ['music.youtube.com'] },
  { id: 'youtube', domains: ['youtube.com', 'youtu.be'] },
  { id: 'soundcloud', domains: ['soundcloud.com'] },
  { id: 'bandcamp', domains: ['bandcamp.com'] },
  { id: 'internet-archive', domains: ['archive.org'] },
] as const;

export type Source = (typeof EXTRACTORS)[number]['id'] | 'other';

export const within = (host: string, domains: readonly string[]): boolean =>
  domains.some((d) => host === d || host.endsWith(`.${d}`));

export function sourceOf(host: string): Source {
  for (const x of EXTRACTORS) if (within(host, x.domains)) return x.id;
  return 'other';
}

/** The site of a link as typed, for the import sheet; `other` when it isn't a URL. */
export function siteOf(link: string): Source {
  try {
    return sourceOf(new URL(link).hostname);
  } catch {
    return 'other';
  }
}

/** Links one paste or drop can hold. */
export const MAX_LINKS = 50;
/** Entries a playlist preview lists and an import queues (security.md threat 17). */
export const MAX_ENTRIES = 5000;
export const URL_MAX = 4096;

const text = z.string().max(2000);
const count = z.number().int().nonnegative();
const seconds = z.number().nonnegative().nullable();

/** A track's tags as filing would see them, for the naming preview (src/shared/naming.ts). */
export const TrackInfoSchema = z.object({
  title: text,
  artists: z.array(text).max(100),
  album: text.nullable(),
  albumArtists: z.array(text).max(100),
  track: count.nullable(),
  trackTotal: count.nullable(),
  disc: count.nullable(),
  discTotal: count.nullable(),
  year: count.nullable(),
  genres: z.array(text).max(100),
});

export const PreviewEntrySchema = z.object({
  /** Screened by main; Download sends it back. */
  url: z.string().max(URL_MAX),
  title: text,
  durationS: seconds,
  /** Its source ID is already in the library: it starts unchecked. */
  inLibrary: z.boolean(),
});
export type PreviewEntry = z.infer<typeof PreviewEntrySchema>;

/** A cached remote thumbnail: no remote URL reaches a renderer (architecture.md §3). */
export const ThumbSchema = z.string().regex(/^nusic-media:\/\/thumb\/[0-9a-f]{64}\/[a-z]{3,4}$/);

export const PreviewSchema = z.object({
  /** The link as the sheet sent it, which keys its card. */
  link: z.string().max(URL_MAX),
  /** The screened link Download sends. */
  url: z.string().max(URL_MAX),
  source: z.string().max(40),
  /** "Other (experimental)": a site that isn't a known extractor, confirmed for this link. */
  experimental: z.boolean(),
  title: text,
  uploader: text.nullable(),
  durationS: seconds,
  /** Always `nusic-media://thumb/…`: no remote URL reaches a renderer. */
  thumb: ThumbSchema.nullable(),
  /** One item's tags, for the naming preview; null for a playlist. */
  tags: TrackInfoSchema.nullable(),
  /** The first chapter's tags as splitting would file it, when there are chapters. */
  chapterTags: TrackInfoSchema.nullable(),
  /** One item already in the library. */
  inLibrary: z.boolean(),
  /** Chapters one item could be split into. */
  chapters: count,
  /** A playlist's entries, in order; empty for one item. */
  entries: z.array(PreviewEntrySchema).max(MAX_ENTRIES),
  /** The playlist's size as the site reports it, and entries left out (another site, too many). */
  count: count.nullable(),
  skipped: count,
});
export type Preview = z.infer<typeof PreviewSchema>;

/** A naming template that parses (naming.md §1). */
export const TemplateSchema = z
  .string()
  .min(1)
  .max(500)
  .refine((s) => parseTemplate(s) !== null);

/** Per-import choices (§2.5); each defaults to its setting. */
export const ImportOptionsSchema = z.object({
  format: z.enum(DOWNLOAD_FORMATS),
  mp3Quality: z.enum(MP3_QUALITIES),
  /** A managed folder; null for the first. */
  rootId: z.number().int().positive().nullable(),
  /** One template for every file of this import; null for the library's two. */
  template: TemplateSchema.nullable(),
  splitChapters: z.boolean(),
  musicbrainz: z.boolean(),
  sponsorblock: z.boolean(),
  /** Add the finished tracks to a playlist, or to a new one with this name. */
  playlist: z
    .union([
      z.object({ id: z.number().int().positive() }),
      z.object({ name: z.string().trim().min(1).max(PLAYLIST_NAME_MAX) }),
    ])
    .nullable(),
});
export type ImportOptions = z.infer<typeof ImportOptionsSchema>;
/** What `downloads.start` takes: any choice left out is its setting's. */
export const ChosenOptionsSchema = ImportOptionsSchema.partial();
export type ChosenOptions = z.infer<typeof ChosenOptionsSchema>;
