// Other import sources (phase-3 §3.5, ADR-190 to ADR-196): the cards on Import playlists beside
// Spotify's. YouTube Music goes through the import sheet and yt-dlp; Apple Music through its
// exported files; Deezer, Last.fm and ListenBrainz are read through their APIs into an import
// draft, as a file would be. What the UI and main share about them.
import { z } from 'zod';
import { LISTS_MAX, MBID } from './playlist-import';

/** The cards `import.fromSource` opens. */
export const IMPORT_SOURCES = [
  'youtube-music',
  'apple',
  'deezer',
  'lastfm',
  'listenbrainz',
] as const;
export const ImportSourceSchema = z.enum(IMPORT_SOURCES);
export type ImportSource = z.output<typeof ImportSourceSchema>;

/**
 * A Deezer playlist's number from its link (`https://www.deezer.com/<lang>/playlist/<id>`) or
 * the number alone; null for anything else, short links included (ADR-191).
 */
export function deezerPlaylistId(link: string): string | null {
  const s = link.trim();
  if (/^\d{1,20}$/u.test(s)) return s;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  if (url.hostname !== 'www.deezer.com' && url.hostname !== 'deezer.com') return null;
  return (
    /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?playlist\/(\d{1,20})\/?$/iu.exec(url.pathname)?.[1] ?? null
  );
}

/** A ListenBrainz playlist in the picker. */
export const ListenBrainzPlaylistSchema = z.object({
  id: z.string().regex(MBID),
  name: z.string().max(1000),
  creator: z.string().max(200).nullable(),
  /** Made for the user by ListenBrainz (Weekly Jams and the like), not by them. */
  createdFor: z.boolean(),
});
export type ListenBrainzPlaylist = z.output<typeof ListenBrainzPlaylistSchema>;

export const ListenBrainzPlaylistsSchema = z.object({
  playlists: z.array(ListenBrainzPlaylistSchema).max(LISTS_MAX),
});
