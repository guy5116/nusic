// Linked playlists, followed uploads and where a song came from (phase-3 §3.6, ADR-210 to
// ADR-217). A playlist that came from Spotify, YouTube Music, YouTube or SoundCloud keeps its
// source in `link_json`; linked, it is re-checked on a jittered schedule while Nusic runs.
import { z } from 'zod';
import { MAX_ENTRIES, sourceOf, URL_MAX } from './import';
import { ITEMS_MAX } from './playlist-import';

/** How often a linked playlist is re-checked, in hours (phase-3 §3.6: daily, at least 6 h). */
export const LINK_HOURS = { min: 6, default: 24, max: 168 } as const;
/** A followed channel's uploads outside these lengths, in seconds, are left out (ADR-214). */
export const FOLLOW_SECONDS = { min: 60, max: 900, limit: 36_000 } as const;
/** A followed channel is read this many uploads deep: its newest (ADR-214). */
export const FOLLOW_DEPTH = 50;

const at = z.number().int().nonnegative().nullable();
const seconds = z.number().int().min(0).max(FOLLOW_SECONDS.limit).nullable();

/** What a re-check found: songs added, removed and moved upstream, and when. */
export const LinkDiffSchema = z.object({
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  moved: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
});
export type LinkDiff = z.output<typeof LinkDiffSchema>;

/**
 * A playlist's `link_json` (ADR-210). `source` is a session's `spotify:` reference or a screened
 * https link; `on` while it is linked. `keys` is a yt-dlp list's last upstream order (a Spotify
 * list's is its import items); `pending` the import items a check added, looked at once matched;
 * `urls` the links a refused download left, queued again after the next check (ADR-215).
 */
export const LinkSchema = z.object({
  source: z.string().min(1).max(URL_MAX),
  on: z.boolean().default(false),
  /** A channel's or artist's uploads: additions only, length-filtered. */
  follow: z.boolean().default(false),
  hours: z.number().int().min(LINK_HOURS.min).max(LINK_HOURS.max).default(LINK_HOURS.default),
  auto: z.boolean().default(false),
  minS: seconds.default(FOLLOW_SECONDS.min),
  maxS: seconds.default(FOLLOW_SECONDS.max),
  keys: z.array(z.string().max(300)).max(MAX_ENTRIES).nullable().default(null),
  pending: z.array(z.number().int().positive()).max(ITEMS_MAX).default([]),
  urls: z.array(z.string().max(URL_MAX)).max(MAX_ENTRIES).default([]),
  checkedAt: at.default(null),
  nextAt: at.default(null),
  last: LinkDiffSchema.nullable().default(null),
  /** The last check's failure, as a message key; null when it went through. */
  error: z.string().max(100).nullable().default(null),
});
export type Link = z.output<typeof LinkSchema>;

export const LINK_SITES = ['spotify', 'youtube', 'youtube-music', 'soundcloud'] as const;
export type LinkSite = (typeof LINK_SITES)[number];

/** A playlist's link as its page shows it; null when its source can't be linked. */
export const LinkInfoSchema = z.object({
  site: z.enum(LINK_SITES),
  on: z.boolean(),
  follow: z.boolean(),
  hours: z.number().int(),
  auto: z.boolean(),
  minS: seconds,
  maxS: seconds,
  checkedAt: at,
  nextAt: at,
  checking: z.boolean(),
  last: LinkDiffSchema.nullable(),
  error: z.string().max(100).nullable(),
});
export type LinkInfo = z.output<typeof LinkInfoSchema>;

/** The changes `playlist.linkOptions` makes; each left out stays. */
export const LinkOptionsSchema = z.object({
  hours: z.number().int().min(LINK_HOURS.min).max(LINK_HOURS.max).optional(),
  auto: z.boolean().optional(),
  minS: seconds.optional(),
  maxS: seconds.optional(),
});

/** Spotify playlists and Liked Songs (ADR-183): what a session's `source_ref` says. */
const SPOTIFY_REF = /^spotify:(?:playlist:[A-Za-z0-9]{1,64}|user:[^:\s]{1,200}:collection)$/u;
const YT_CHANNEL = /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/videos)?\/?$/u;
const SC_ARTIST = /^\/[^/]+(?:\/tracks)?\/?$/u;
const SC_RESERVED = new Set(['discover', 'search', 'stream', 'upload', 'you', 'charts', 'pages']);

function parsed(source: string): URL | null {
  try {
    const u = new URL(source);
    return u.protocol === 'https:' && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

/** Where a source lives, when Nusic can re-check it; null otherwise. */
export function linkSite(source: string): LinkSite | null {
  if (SPOTIFY_REF.test(source)) return 'spotify';
  const u = parsed(source);
  if (!u) return null;
  const site = sourceOf(u.hostname);
  return site === 'youtube' || site === 'youtube-music' || site === 'soundcloud' ? site : null;
}

/**
 * A YouTube channel's or SoundCloud artist's page, as the link to read its uploads from: a
 * channel's Videos tab (its root lists tabs, and Shorts are left out), an artist's tracks. Null
 * for anything else (ADR-214).
 */
export function uploadsOf(source: string): string | null {
  const u = parsed(source);
  if (!u) return null;
  const site = sourceOf(u.hostname);
  if ((site === 'youtube' || site === 'youtube-music') && YT_CHANNEL.test(u.pathname)) {
    const path = u.pathname.replace(/\/$/u, '').replace(/\/videos$/u, '');
    return `https://www.youtube.com${path}/videos`;
  }
  if (site === 'soundcloud' && SC_ARTIST.test(u.pathname)) {
    const user = u.pathname.split('/')[1] ?? '';
    return SC_RESERVED.has(user) ? null : `https://soundcloud.com/${user}/tracks`;
  }
  return null;
}

/** One source of a downloaded song (the provenance panel): where, from which import, how sure. */
export const ProvenanceSchema = z.object({
  site: z.string().max(40),
  url: z.string().max(URL_MAX).nullable(),
  /** The import whose match it was, and the playlist that import filled. */
  importName: z.string().max(1000).nullable(),
  sessionId: z.string().max(100).nullable(),
  score: z.number().nullable(),
  toolVersion: z.string().max(100).nullable(),
  downloadedAt: at,
});
export type Provenance = z.output<typeof ProvenanceSchema>;
