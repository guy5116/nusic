// The LAN remote's wire contract (security.md §6), shared by the server in main and the page.
// Types and constants only: the page's bundle carries no code from the app.

export const API = {
  strings: '/api/strings',
  state: '/api/state',
  events: '/api/events',
  search: '/api/search',
  command: '/api/command',
  art: '/api/art/',
} as const;

/** The token's place in the pairing link: `http://<address>:<port>/#t=<token>`. */
export const TOKEN_PARAM = 't';
/** 128 bits, base64url. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
/** en.json's keys for the page live under this name; the server sends them translated. */
export const STRINGS_NS = 'remoteWeb';
/** Cover thumbnail edges the page may ask for. */
export const WIRE_ART_SIZES = [64, 256] as const;
/** Up Next entries and search results the page gets. */
export const UP_NEXT_SHOWN = 30;
export const SEARCH_SHOWN = 50;
export const QUERY_MAX = 200;

/** An owner controls playback; a guest (party mode) can only request songs. */
export type Role = 'owner' | 'guest';

/** A song as the page sees it: words and a cover hash, never a path. */
export interface WireTrack {
  id: number;
  title: string;
  artist: string;
  album: string;
  /** A cover hash for `/api/art/<hash>/<size>`; null for none. */
  art: string | null;
  durationMs: number | null;
}

export interface WireRequest {
  id: number;
  track: WireTrack;
  /** Guests who asked for it. */
  votes: number;
  /** This guest asked for it. */
  mine: boolean;
}

export interface WireState {
  role: Role;
  current: WireTrack | null;
  playing: boolean;
  /** Seconds into the current song when this state was made. */
  position: number;
  upNext: WireTrack[];
  /** Requests waiting for the host: a guest sees its own, or every one when voting is on. */
  requests: WireRequest[];
  voting: boolean;
}

export interface WireCommand {
  id: string;
  args: Record<string, unknown>;
}

/** `code` is an error code the page turns into its own words. */
export interface WireResult {
  ok: boolean;
  code?: string;
}
