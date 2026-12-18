// yt-dlp's command lines and output, as Nusic uses them (ytdlp-runner.md §1). Every flag here is
// in YTDLP_FLAGS, so the contract test covers it (ADR-099). Sentinel lines carry ASCII-safe JSON;
// each is validated with zod, and anything else is log text. Paths that yt-dlp prints are never
// used: the pipeline enumerates the staging folder itself (phase-2 §2.4 step 1).
import { z } from 'zod';
import type { DownloadFormat, Mp3Quality } from '../../shared/downloads';
import { MAX_ENTRIES } from '../../shared/import';

export interface CommonOptions {
  /** Managed Deno to solve YouTube's challenges, or null for no JavaScript runtime at all. */
  deno: string | null;
  cacheDir: string;
}

export interface DownloadOptions extends CommonOptions {
  /** The folder holding ffmpeg and ffprobe. */
  ffmpegDir: string;
  staging: string;
  /** yt-dlp's temp folder, inside the staging folder. */
  tmp: string;
  /** Bytes; MAX_FILESIZE unless the user confirmed a larger item (ADR-113). */
  maxFilesize?: number;
  /** Only this part (`*30-45`), for a preview clip: no thumbnail (ytdlp-runner.md §1). */
  section?: string;
}

/** yt-dlp's own size cap per download (security.md §8); past it the user is asked (ADR-113). */
export const MAX_FILESIZE = 1024 ** 3;
/** yt-dlp asks SponsorBlock about a YouTube video when told to cut its segments (services.md). */
export const SPONSORBLOCK_HOST = 'sponsor.ajay.app';

// `--no-js-runtimes` alone keeps yt-dlp from looking up a `deno` on PATH that no rule vetted.
const common = (o: CommonOptions): string[] => [
  '--ignore-config',
  '--no-plugin-dirs',
  ...(o.deno ? ['--js-runtimes', `deno:${o.deno}`] : ['--no-js-runtimes']),
  '--cache-dir',
  o.cacheDir,
  '--socket-timeout',
  '30',
];

/**
 * Resolve: what one URL is (a single item or a playlist, live or not, how long). `--no-playlist`
 * makes a watch link that also names a playlist resolve to its video (ADR-101). `items` reads
 * only a list's first entries (a followed channel's newest uploads, ADR-214).
 */
export const resolveArgs = (o: CommonOptions, url: string, items?: number): string[] => [
  ...common(o),
  '--no-playlist',
  '--flat-playlist',
  ...(items ? ['-I', `:${String(items)}`] : []),
  '-J',
  '--',
  url,
];

/** What a download is saved as and how; each job keeps what it was queued with (ADR-121). */
export interface FormatOptions {
  format: DownloadFormat;
  mp3Quality: Mp3Quality;
  /** Cut SponsorBlock's non-music sections (phase-2 §2.5): contacts sponsor.ajay.app. */
  sponsorblock?: boolean;
  /** One file per chapter (phase-2 §2.4 step 1); only for an item with chapters. */
  splitChapters?: boolean;
}

/** yt-dlp's `--audio-quality`: LAME VBR levels, or a constant bitrate. */
const QUALITY: Record<Mp3Quality, string> = { v0: '0', v2: '2', '320': '320K' };

/** The fields NUSIC_DONE carries: what the tags and the file name are built from (§2.4). */
const DONE_FIELDS = [
  'id',
  'title',
  'track',
  'artist',
  'artists',
  'album',
  'album_artist',
  'album_artists',
  'track_number',
  'disc_number',
  'genre',
  'genres',
  'release_year',
  'release_date',
  'duration',
  'channel',
  'channel_id',
  'uploader',
  'webpage_url',
  'filepath',
].join(',');

/**
 * Download one item into the staging folder, under ID-based names (ADR-004), with its thumbnail
 * for the cover. MP3 at the chosen quality (a source already in MP3 is copied, not re-encoded:
 * yt-dlp's ExtractAudio does that), or Original: the best audio stream as it is.
 */
export const downloadArgs = (o: DownloadOptions & FormatOptions, url: string): string[] => [
  ...common(o),
  '--no-playlist',
  '--ffmpeg-location',
  o.ffmpegDir,
  '--paths',
  o.staging,
  '--paths',
  `temp:${o.tmp}`,
  '--output',
  '%(id)s.%(ext)s',
  '--output',
  'thumbnail:%(id)s.%(ext)s',
  '--output',
  'chapter:%(id)s.%(section_number)03d.%(ext)s',
  '--format',
  'bestaudio/best',
  '--extract-audio',
  ...(o.format === 'mp3'
    ? ['--audio-format', 'mp3', '--audio-quality', QUALITY[o.mp3Quality]]
    : []),
  ...(o.section
    ? ['--download-sections', o.section]
    : ['--write-thumbnail', '--convert-thumbnails', 'jpg']),
  ...(o.sponsorblock ? ['--sponsorblock-remove', 'music_offtopic'] : ['--no-sponsorblock']),
  // Kept whole, a video's chapters go into the file for the waveform seek bar (ADR-483); a
  // preview clip needs none.
  ...(o.splitChapters ? ['--split-chapters'] : o.section ? [] : ['--embed-chapters']),
  // `?`: an item without a live status (most sites but YouTube) passes (ADR-101).
  '--match-filters',
  '!is_live & live_status!=?is_upcoming',
  '--max-filesize',
  String(o.maxFilesize ?? MAX_FILESIZE),
  '--no-overwrites',
  '--no-mtime',
  '--retries',
  '5',
  '--fragment-retries',
  '5',
  '--sleep-requests',
  '1',
  '--newline',
  '--progress',
  '--progress-delta',
  '0.5',
  '--progress-template',
  'download:NUSIC_PROGRESS %(progress)j',
  '--progress-template',
  'postprocess:NUSIC_PP %(progress)j',
  '--print',
  `after_move:NUSIC_DONE %(.{${DONE_FIELDS}})j`,
  // --print implies --quiet, which hides why a download was skipped (the size cap, the live
  // filter); the job's log needs those lines (ADR-146).
  '--no-quiet',
  '--',
  url,
];

const text = z.string().max(10_000);
const num = z.number().nonnegative();
const texts = z.array(text).max(100);
const int = z.number().int().nonnegative();
/**
 * Every field but the ID only enriches: one that doesn't fit (a fractional track number, a
 * hundred and one genres) is dropped, never the whole line, so a finished download isn't lost.
 */
const meta = <T extends z.ZodType>(s: T) => s.nullish().catch(null);

/** One item of a playlist: flat (YouTube: an ID, a link, a title) or full (Internet Archive). */
const EntrySchema = z.object({
  id: text,
  url: meta(text),
  webpage_url: meta(text),
  title: meta(text),
  track: meta(text),
  duration: meta(num),
  channel: meta(text),
  uploader: meta(text),
});
export type Entry = z.infer<typeof EntrySchema>;

const ChapterSchema = z.object({ start_time: num, end_time: num, title: meta(text) });
export type Chapter = z.infer<typeof ChapterSchema>;

/**
 * `-J` output: one item, or a playlist with its entries. The artist and album fields feed the
 * guards, the preview card and its naming preview; `filesize` is there when the item is one file
 * (ADR-113); `chapters` say how an item splits (phase-2 §2.4 step 1). Entries that don't parse
 * are left out, and at most MAX_ENTRIES are kept.
 */
export const ResolveSchema = z.object({
  _type: z.string().optional(),
  id: text,
  title: text.nullish(),
  track: text.nullish(),
  artist: text.nullish(),
  artists: z.array(text).max(100).nullish(),
  channel: text.nullish(),
  uploader: text.nullish(),
  duration: num.nullish(),
  filesize: num.nullish(),
  is_live: z.boolean().nullish(),
  live_status: z.string().nullish(),
  webpage_url: meta(text),
  album: meta(text),
  album_artist: meta(text),
  album_artists: meta(texts),
  track_number: meta(int),
  disc_number: meta(int),
  genre: meta(text),
  genres: meta(texts),
  release_year: meta(int),
  release_date: meta(text),
  thumbnail: meta(text),
  thumbnails: meta(z.array(z.object({ url: text })).max(500)),
  playlist_count: meta(int),
  chapters: meta(z.array(ChapterSchema).max(1000)),
  entries: meta(
    z.array(z.unknown()).transform((xs) =>
      xs.slice(0, MAX_ENTRIES).flatMap((x) => {
        const e = EntrySchema.safeParse(x);
        return e.success ? [e.data] : [];
      }),
    ),
  ),
});
export type Resolved = z.infer<typeof ResolveSchema>;

export const isPlaylist = (r: Resolved): boolean => r._type === 'playlist';
export const isLive = (r: Resolved): boolean =>
  r.is_live === true || r.live_status === 'is_live' || r.live_status === 'is_upcoming';

const ProgressSchema = z.object({
  status: z.string(),
  downloaded_bytes: num.nullish(),
  total_bytes: num.nullish(),
  total_bytes_estimate: num.nullish(),
  speed: num.nullish(),
  eta: num.nullish(),
});
const PpSchema = z.object({ status: z.string(), postprocessor: z.string() });
export const DoneSchema = z.object({
  id: text,
  title: meta(text),
  track: meta(text),
  artist: meta(text),
  artists: meta(texts),
  album: meta(text),
  album_artist: meta(text),
  album_artists: meta(texts),
  track_number: meta(int),
  disc_number: meta(int),
  genre: meta(text),
  genres: meta(texts),
  release_year: meta(int),
  release_date: meta(text),
  duration: meta(num),
  channel: meta(text),
  uploader: meta(text),
  webpage_url: meta(text),
});
export type Done = z.infer<typeof DoneSchema>;

/** How far a download is: a fraction when the size is known, bytes per second, seconds left. */
export interface Progress {
  fraction: number | null;
  speed: number | null;
  eta: number | null;
}

export type Line =
  | ({ kind: 'progress'; status: string } & Progress)
  | { kind: 'pp'; status: string; name: string }
  | { kind: 'done'; info: Done }
  | { kind: 'log'; text: string };

const SENTINEL = /^NUSIC_(PROGRESS|PP|DONE) (\{.*\})\s*$/;

/** One line of output. A sentinel that does not validate is treated as plain log text. */
export function parseLine(line: string): Line {
  const m = SENTINEL.exec(line);
  const log = { kind: 'log', text: line } as const;
  if (!m?.[2]) return log;
  let json: unknown;
  try {
    json = JSON.parse(m[2]);
  } catch {
    return log;
  }
  if (m[1] === 'PROGRESS') {
    const p = ProgressSchema.safeParse(json);
    if (!p.success) return log;
    const total = p.data.total_bytes ?? p.data.total_bytes_estimate;
    const done = p.data.downloaded_bytes;
    return {
      kind: 'progress',
      status: p.data.status,
      fraction: total && done != null ? Math.min(1, done / total) : null,
      speed: p.data.speed ?? null,
      eta: p.data.eta ?? null,
    };
  }
  if (m[1] === 'PP') {
    const p = PpSchema.safeParse(json);
    return p.success ? { kind: 'pp', status: p.data.status, name: p.data.postprocessor } : log;
  }
  const d = DoneSchema.safeParse(json);
  return d.success ? { kind: 'done', info: d.data } : log;
}
