// Spotify import (phase-3 §3.4, ADR-180 to ADR-186): metadata only, through the user's own app in
// Spotify's Developer Dashboard, signed in with PKCE. What the UI sees: the connection's state and
// the user's playlists. The Client ID and the tokens never leave main's secret store.
import { z } from 'zod';
import { LISTS_MAX } from './playlist-import';

/** A Client ID from the Developer Dashboard: 32 hexadecimal digits (ADR-181). */
export const CLIENT_ID = /^[0-9a-f]{32}$/u;
/** A Spotify ID: base62 (ADR-180). Checked before it goes into a URL path. */
export const SPOTIFY_ID = /^[A-Za-z0-9]{1,64}$/u;
/** The redirect URI the user registers in the dashboard; Nusic binds its own port (ADR-182). */
export const DASHBOARD_REDIRECT = 'http://127.0.0.1:8000/callback';

export const SpotifyStatusSchema = z.object({
  /**
   * `off`: not connected; `waiting`: sign-in open in the browser; `connected`; `expired`: Spotify
   * ended the session (`invalid_grant`), so nothing is asked until the user connects again.
   */
  state: z.enum(['off', 'waiting', 'connected', 'expired']),
  /** The account's display name. */
  user: z.string().max(200).nullable(),
  /** `user-library-read` was granted: Liked Songs can be read. */
  liked: z.boolean(),
  /** A Client ID is stored, so connecting again needs no new one. */
  hasClientId: z.boolean(),
  /** The secret store only obfuscates (Linux `basic_text`): the connect screen warns. */
  weakStorage: z.boolean(),
  /** Saved sign-ins can't be read this launch, so nothing new is saved (ADR-582). */
  secretsUnreadable: z.boolean(),
});
export type SpotifyStatus = z.output<typeof SpotifyStatusSchema>;

/** Connecting: a pasted Client ID, or none to use the stored one; `liked` adds Liked Songs. */
export const SpotifySignInSchema = z.object({
  clientId: z.string().trim().min(1).max(100).optional(),
  liked: z.boolean().optional(),
});

/** A playlist in the picker. */
export const SpotifyPlaylistSchema = z.object({
  id: z.string().regex(SPOTIFY_ID),
  name: z.string().max(1000),
  /** The owner's display name. */
  owner: z.string().max(200).nullable(),
  /** Made by Spotify (editorial or algorithmic): apps on this tier can't read its songs. */
  spotifyOwned: z.boolean(),
  total: z.number().int().nonnegative(),
});
export type SpotifyPlaylist = z.output<typeof SpotifyPlaylistSchema>;

export const SpotifyPlaylistsSchema = z.object({
  playlists: z.array(SpotifyPlaylistSchema).max(LISTS_MAX),
});

/** `spotify.read`'s choice: playlists by ID, and Liked Songs. */
export const SpotifyReadSchema = z.object({
  ids: z.array(z.string().regex(SPOTIFY_ID)).max(LISTS_MAX),
  liked: z.boolean(),
});
