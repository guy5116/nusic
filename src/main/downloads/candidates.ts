// Candidate search (ADR-012, ytdlp-runner.md §1): plain YouTube search through yt-dlp, one
// process, one request per target, no JavaScript runtime. Find music (phase-2 §2.6) sends the
// art-track-hinted query and the plain one; the matcher (3.2) sends its own (matching.md §3) and
// reads the same `Found` entries. Pure: arguments, parsing and Find music's order.
import { z } from 'zod';
import { QUERY_MAX, VIDEO_ID } from '../../shared/find';
import { tagText } from '../../shared/sanitize';
import { normalize } from '../library/text';
import type { CommonOptions } from './ytdlp';

/** Steers results toward art tracks (ADR-012, matching.md §3 Q1). */
export const HINT = '"provided to youtube by"';
/** How an art track's description starts: the songs YouTube Music lists (matching.md §2.5). */
const ART_TRACK = 'Provided to YouTube by';

/** NFC, no control characters, one space between words, at most 200 characters (§1). */
export const cleanQuery = (raw: string): string =>
  tagText(raw.replace(/\s+/gu, ' '), QUERY_MAX).trim();

/**
 * One process, one request per target; each target prints one JSON line. The query is the
 * fixed `ytsearch10:` prefix's argument after `--`, never an option (security.md threat 2).
 */
export const searchArgs = (
  o: Pick<CommonOptions, 'cacheDir'>,
  queries: readonly string[],
): string[] => [
  '--ignore-config',
  '--no-plugin-dirs',
  '--no-js-runtimes', // search needs none (ADR-012), and none on PATH is ever picked up
  '--cache-dir',
  o.cacheDir,
  '--socket-timeout',
  '30',
  '--extractor-args',
  'youtubetab:skip=webpage',
  '--flat-playlist',
  '-J',
  '--',
  ...queries.map((q) => `ytsearch10:${q}`),
];

/** Find music's two targets: art tracks first, then the plain query (phase-2 §2.6). */
export const findQueries = (q: string): string[] => [`${q} ${HINT}`, q];

/** A preview's 15 seconds (ADR-143): from 0:30, or from the start of a shorter video. */
export const clipSection = (durationS: number | null): string =>
  durationS !== null && durationS < 45 ? '*0-15' : '*30-45';

const text = z.string().max(10_000);
const meta = <T extends z.ZodType>(s: T) => s.nullish().catch(null);
const EntrySchema = z.object({
  id: z.string().regex(VIDEO_ID),
  title: meta(text),
  description: meta(text),
  duration: meta(z.number().nonnegative()),
  channel: meta(text),
  channel_is_verified: meta(z.boolean()),
  live_status: meta(z.string()),
  thumbnails: meta(z.array(z.object({ url: text, width: z.number().nullish() })).max(50)),
});
/** One target's page; its `id` is the target's query. */
const SearchSchema = z.object({ id: meta(text), entries: z.array(z.unknown()).max(100) });

/** One search result, as the matcher and Find music read it. */
export interface Found {
  id: string;
  title: string;
  channel: string | null;
  durationS: number | null;
  /** An art track: a YouTube Music song (ADR-012). */
  artTrack: boolean;
  /** An art track's artists from its description; else empty. */
  artists: string[];
  verified: boolean;
  /** The remote thumbnail (16:9, i.ytimg.com); the UI gets it only through the cache. */
  thumbnail: string | null;
}

/** A channel as an artist name: without " - Topic", "VEVO" or "Official" (matching.md §2.4). */
const channelName = (c: string): string =>
  c
    .replace(/ - Topic$/u, '')
    .replace(/VEVO$|\bOfficial\b/gu, '')
    .trim();

/**
 * An art track's description reads `Provided to YouTube by <label> <title> · <artist> · …
 * <album> ℗ …`, newlines gone and cut short (matching.md §2.5). Every segment between two ` · `
 * is a whole artist; the last runs into the album or was cut. With no whole one, the channel
 * stands in when the last segment starts with it ("Release - Topic" names no one), else that
 * segment up to the ℗. Cut before the first dot, only the channel is left.
 */
export function artTrackArtists(description: string, channel: string | null): string[] {
  const parts = description.split(' · ').slice(1);
  const last = parts.pop();
  const own = channel ? channelName(channel) : '';
  const named = own !== '' && own !== 'Release';
  if (last === undefined) return named ? [own] : [];
  if (parts.length > 0) return parts.map((p) => p.trim()).filter(Boolean);
  if (named && normalize(last).startsWith(normalize(own))) return [own];
  const head = last
    .split(' ℗')[0]
    ?.replace(/\s*(?:\.\.\.|…)$/u, '')
    .trim();
  return head ? [head] : [];
}

/** matching.md §2: versions that are not the song itself, found only in brackets or a suffix. */
const HARD = ['cover', 'karaoke', 'nightcore', '8d', 'sped up', 'slowed'];
const SOFT = [
  'live',
  'acoustic',
  'remix',
  'mix',
  'edit',
  'version',
  'instrumental',
  'reverb',
  'demo',
  'unplugged',
  'extended',
];
const SEP = /\s+[-–—]\s+/u;
/** A bracketed segment; a title cut short may leave the last one open. */
const BRACKET = /\(([^()]*)(?:\)|$)|\[([^[\]]*)(?:\]|$)/gu;
/** Lowercase words, no diacritics, punctuation as spaces, padded: a whole-word `includes`. */
const words = (s: string): string =>
  ` ${normalize(s)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;
const has = (text: string, phrase: string): boolean =>
  phrase.trim() !== '' && words(text).includes(words(phrase));

/**
 * The variant markers a title carries (matching.md §2 steps 2–3): only bracketed segments and
 * a dash suffix are read, so "Live and Let Die" or an artist named "Little Mix" is never one. A
 * video's "Artist - " prefix is skipped first (§2 step 4).
 */
export function variantsOf(title: string, artTrack: boolean): string[] {
  const segments = [...title.matchAll(BRACKET)].map((m) => m[1] ?? m[2] ?? '');
  const parts = title.replace(BRACKET, ' ').split(SEP);
  if (parts.length > (artTrack ? 1 : 2)) segments.push(parts.at(-1) ?? '');
  const inside = segments.join(' | ');
  return [...HARD, ...SOFT].filter((m) => has(inside, m));
}

/** The thumbnail to cache: the smallest at least 300 px wide, else the largest listed. */
function thumbnailOf(
  ts: readonly { url: string; width?: number | null | undefined }[] | null | undefined,
) {
  const list = ts ?? [];
  return (
    [...list].sort((a, b) => (a.width ?? 0) - (b.width ?? 0)).find((t) => (t.width ?? 0) >= 300)
      ?.url ??
    list.at(-1)?.url ??
    null
  );
}

/** One search's entries, live and upcoming streams left out; any entry that doesn't parse too. */
export function parseSearch(json: unknown): Found[] {
  const page = SearchSchema.safeParse(json);
  if (!page.success) return [];
  return page.data.entries.flatMap((raw): Found[] => {
    const e = EntrySchema.safeParse(raw);
    if (!e.success) return [];
    const d = e.data;
    if (d.live_status === 'is_live' || d.live_status === 'is_upcoming') return [];
    const description = d.description ?? '';
    const artTrack = description.startsWith(ART_TRACK);
    const channel = d.channel ? tagText(d.channel, 500) || null : null;
    return [
      {
        id: d.id,
        title: tagText(d.title ?? '') || d.id,
        channel,
        durationS: d.duration ?? null,
        artTrack,
        artists: artTrack
          ? artTrackArtists(tagText(description), channel).map((a) => tagText(a, 500))
          : [],
        verified: d.channel_is_verified === true,
        thumbnail: thumbnailOf(d.thumbnails),
      },
    ];
  });
}

/**
 * Find music's pages, told apart by their query: when one target failed, only the other's line
 * is printed, so the position alone can't say which it is.
 */
export function splitPages(pages: readonly unknown[]): { hinted: Found[]; plain: Found[] } {
  const hinted: Found[] = [];
  const plain: Found[] = [];
  for (const p of pages) {
    const id = SearchSchema.safeParse(p).data?.id ?? '';
    (id.endsWith(HINT) ? hinted : plain).push(...parseSearch(p));
  }
  return { hinted, plain };
}

export interface Ranked extends Found {
  /** A version the query didn't name (matching.md §2's markers). */
  variant: boolean;
}

/**
 * Find music's order (phase-2 §2.6, ADR-141): each video once; art tracks first, from the hinted
 * search, then the plain one; then other videos, the plain search's first. Within each kind, one
 * whose artist (or channel) the query names comes first, and a version the query didn't ask for
 * after the plain ones. A cover, karaoke, nightcore, 8D, sped-up or slowed version (matching.md's
 * hard rejects) the query didn't ask for goes last.
 */
export function rank(query: string, hinted: Found[], plain: Found[]): Ranked[] {
  const seen = new Set<string>();
  const once = (f: Found): boolean => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  };
  const listed = [
    ...[...hinted, ...plain].filter((f) => f.artTrack),
    ...[...plain, ...hinted].filter((f) => !f.artTrack),
  ].filter(once);
  const scored = listed.map((f, i) => {
    const unasked = variantsOf(f.title, f.artTrack).filter((m) => !has(query, m));
    const names = [...f.artists, ...(f.channel ? [channelName(f.channel)] : [])];
    const key =
      (unasked.some((m) => HARD.includes(m)) ? 8 : 0) +
      (f.artTrack ? 0 : 4) +
      (names.some((n) => has(query, n)) ? 0 : 2) +
      (unasked.length > 0 ? 1 : 0);
    return { f: { ...f, variant: unasked.length > 0 }, key, i };
  });
  return scored.sort((a, b) => a.key - b.key || a.i - b.i).map((s) => s.f);
}
