// Spotify's Web API as checked on 2026-12-17 against the Personal tier's reference (ADR-180):
// metadata only, never audio. Sign-in is the Authorization Code flow with PKCE and no client
// secret; every request goes through the net client (purpose `spotify`). Answers are checked with
// lenient schemas: unknown fields pass, a deprecated name (`track`, `tracks`) is read when the
// current one (`item`, `items`) is missing, and ISRC is optional.
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { FIELD_MAX, ITEMS_MAX, LISTS_MAX, type ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import type { SpotifyPlaylist } from '../../shared/spotify';
import { isrcOf } from '../import/formats';
import type { NetClient, NetError } from '../net/client';

export const ACCOUNTS = 'https://accounts.spotify.com';
export const API = 'https://api.spotify.com/v1';
/** §3.4's scopes; `user-library-read` only when Liked Songs is imported. */
export const SCOPES = ['playlist-read-private', 'playlist-read-collaborative'] as const;
export const LIKED_SCOPE = 'user-library-read';
/** Spotify's own user: editorial and algorithmic playlists, which apps here can't read. */
export const SPOTIFY_USER = 'spotify';
/** Page sizes: each endpoint's maximum. */
const PLAYLISTS_PAGE = 50;
const ITEMS_PAGE = 100;
const SAVED_PAGE = 50;

/** A PKCE pair: a 86-character verifier (43–128 allowed) and its S256 challenge. */
export function pkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(64).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

/** The page the user's browser opens to allow access. */
export function authorizeUrl(p: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
  scopes: readonly string[];
}): string {
  const q = new URLSearchParams({
    client_id: p.clientId,
    response_type: 'code',
    redirect_uri: p.redirectUri,
    state: p.state,
    scope: p.scopes.join(' '),
    code_challenge_method: 'S256',
    code_challenge: p.challenge,
  });
  return `${ACCOUNTS}/authorize?${q.toString()}`;
}

export interface Tokens {
  access: string;
  refresh: string;
  /** Epoch ms. */
  expiresAt: number;
  scopes: string[];
}

const token = z.string().min(1).max(4096);
const TokenSchema = z.object({
  access_token: token,
  token_type: z.string().max(50),
  expires_in: z.number().int().positive(),
  refresh_token: token.optional(),
  scope: z.string().max(2000).optional(),
});

/** A POST to the token endpoint; 400 and 401 (`invalid_grant`, `invalid_client`) are `refused`. */
async function tokenCall(
  http: Pick<NetClient, 'json'>,
  form: Record<string, string>,
): Promise<Result<z.output<typeof TokenSchema>, NetError> | { ok: false; refused: true }> {
  const r = await http.json(
    {
      url: `${ACCOUNTS}/api/token`,
      purpose: 'spotify',
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
    },
    TokenSchema,
  );
  if (!r.ok && (r.error.status === 400 || r.error.status === 401))
    return { ok: false, refused: true };
  return r;
}

const tokensOf = (
  t: z.output<typeof TokenSchema>,
  refresh: string,
  scopes: string[],
  now: number,
): Tokens => ({
  access: t.access_token,
  refresh,
  expiresAt: now + t.expires_in * 1000,
  scopes: t.scope === undefined ? scopes : t.scope.split(' ').filter(Boolean),
});

/** The code from the callback, for tokens. Refused: the code expired or doesn't fit the verifier. */
export async function exchangeCode(
  http: Pick<NetClient, 'json'>,
  p: { clientId: string; code: string; redirectUri: string; verifier: string; now: number },
): Promise<Result<Tokens>> {
  const r = await tokenCall(http, {
    grant_type: 'authorization_code',
    code: p.code,
    redirect_uri: p.redirectUri,
    client_id: p.clientId,
    code_verifier: p.verifier,
  });
  if ('refused' in r) return err('SPOTIFY_REFUSED', 'error.spotify.refused');
  if (!r.ok) return r;
  if (!r.value.refresh_token) return err('NET_BAD_BODY', 'error.net.badBody');
  return ok(tokensOf(r.value, r.value.refresh_token, [], p.now));
}

/**
 * New tokens. Spotify may send a new refresh token, and then the old one stops working.
 * `SPOTIFY_REVOKED` when the refresh token or the Client ID is refused: connect again (ADR-184).
 */
export async function refreshTokens(
  http: Pick<NetClient, 'json'>,
  clientId: string,
  old: Tokens,
  now: number,
): Promise<Result<Tokens>> {
  const r = await tokenCall(http, {
    grant_type: 'refresh_token',
    refresh_token: old.refresh,
    client_id: clientId,
  });
  if ('refused' in r) return err('SPOTIFY_REVOKED', 'error.spotify.revoked');
  if (!r.ok) return r;
  return ok(tokensOf(r.value, r.value.refresh_token ?? old.refresh, old.scopes, now));
}

/** A GET of an API path with the current token; the service supplies it (refresh, 401, 429). */
export type Get = <S extends z.ZodType>(
  path: string,
  schema: S,
) => Promise<Result<z.output<S>, NetError>>;

const nullish = <T extends z.ZodType>(s: T) => s.nullable().optional();
const text = (s: string | null | undefined, max = FIELD_MAX): string => tagText(s ?? '', max);

const UserSchema = z.object({ id: z.string().max(200), display_name: nullish(z.string()) });

/** The account: its ID and display name. 403 here: not on the app's user list (ADR-185). */
export async function me(get: Get): Promise<Result<{ id: string; name: string }, NetError>> {
  const r = await get('/me', UserSchema);
  if (!r.ok) return r;
  return ok({ id: r.value.id, name: text(r.value.display_name, 200) || text(r.value.id, 200) });
}

const page = <T extends z.ZodType>(item: T) =>
  z.object({
    // One unreadable entry is left out, not the page (Spotify sends null for some).
    items: z.array(item.nullable().catch(null)),
    next: nullish(z.string()),
    total: nullish(z.number().int().nonnegative()),
  });

interface Page<T> {
  items: (T | null)[];
  next?: string | null | undefined;
  total?: number | null | undefined;
}

/** Every page of a list, `size` at a time, until `next` runs out or `max` entries are in. */
async function collect<T>(
  get: Get,
  path: (offset: number) => string,
  schema: z.ZodType<Page<T>>,
  size: number,
  max: number,
): Promise<Result<{ items: (T | null)[]; total: number }, NetError>> {
  const items: (T | null)[] = [];
  let total = 0;
  for (let offset = 0; items.length < max; offset += size) {
    const r = await get(path(offset), schema);
    if (!r.ok) return r;
    items.push(...r.value.items);
    total = Math.max(total, r.value.total ?? 0, items.length);
    if (!r.value.next || r.value.items.length === 0) break;
  }
  return ok({ items: items.slice(0, max), total });
}

const PlaylistSchema = z.object({
  id: z.string(),
  name: nullish(z.string()),
  owner: nullish(z.object({ id: nullish(z.string()), display_name: nullish(z.string()) })),
  items: nullish(z.object({ total: z.number().int().nonnegative() })),
  tracks: nullish(z.object({ total: z.number().int().nonnegative() })), // deprecated name
});
const PlaylistsPage = page(PlaylistSchema);
const ID = /^[A-Za-z0-9]{1,64}$/u;

/** The playlists the user owns or follows, for the picker (`GET /me/playlists`). */
export async function playlists(get: Get): Promise<Result<SpotifyPlaylist[], NetError>> {
  const r = await collect(
    get,
    (o) => `/me/playlists?limit=${String(PLAYLISTS_PAGE)}&offset=${String(o)}`,
    PlaylistsPage,
    PLAYLISTS_PAGE,
    LISTS_MAX,
  );
  if (!r.ok) return r;
  return ok(
    r.value.items.flatMap((p) =>
      p && ID.test(p.id)
        ? [
            {
              id: p.id,
              name: text(p.name) || p.id,
              owner: text(p.owner?.display_name ?? p.owner?.id, 200) || null,
              spotifyOwned: p.owner?.id === SPOTIFY_USER,
              total: p.items?.total ?? p.tracks?.total ?? 0,
            },
          ]
        : [],
    ),
  );
}

const TrackSchema = z.object({
  type: nullish(z.string()),
  name: nullish(z.string()),
  duration_ms: nullish(z.number()),
  artists: nullish(
    z.array(
      z
        .object({ name: nullish(z.string()) })
        .nullable()
        .catch(null),
    ),
  ),
  album: nullish(z.object({ name: nullish(z.string()) })),
  // Marked deprecated, then kept (March 2026); never relied on.
  external_ids: nullish(z.object({ isrc: nullish(z.string()) })),
});
type Track = z.output<typeof TrackSchema>;

/** A song as an import entry; null for an episode or an entry without a title. */
export function toItem(t: Track | null | undefined): ImportItem | null {
  const title = text(t?.name);
  if (!t || !title || (t.type != null && t.type !== 'track')) return null;
  const ms = t.duration_ms;
  return {
    title,
    artists: (t.artists ?? [])
      .map((a) => text(a?.name))
      .filter(Boolean)
      .slice(0, 50),
    album: text(t.album?.name) || null,
    durationMs: ms != null && ms > 0 && ms < 86_400_000 ? Math.round(ms) : null,
    isrc: isrcOf(t.external_ids?.isrc),
    mbid: null,
    location: null,
  };
}

/** Songs read from a list: kept, and left out (episodes, gone, past ITEMS_MAX). */
export interface Songs {
  items: ImportItem[];
  skipped: number;
}

function songs(entries: (Track | null | undefined)[], total: number): Songs {
  const items = entries.map(toItem).filter((i) => i !== null);
  return { items, skipped: total - items.length };
}

// `item` is the current name; `track` the deprecated one (February 2026 changelog).
const EntrySchema = z.object({ item: nullish(TrackSchema), track: nullish(TrackSchema) });
const EntriesPage = page(EntrySchema);

/**
 * A playlist's songs in order (`GET /playlists/{id}/items`). 403 or 404: Spotify won't let apps
 * on this tier read it, as with its own playlists (`SPOTIFY_UNREADABLE`, ADR-186).
 */
export async function playlistSongs(get: Get, id: string): Promise<Result<Songs, NetError>> {
  if (!ID.test(id)) return err('SPOTIFY_UNREADABLE', 'error.spotify.unreadable');
  const r = await collect(
    get,
    (o) => `/playlists/${id}/items?limit=${String(ITEMS_PAGE)}&offset=${String(o)}`,
    EntriesPage,
    ITEMS_PAGE,
    ITEMS_MAX,
  );
  if (!r.ok)
    return r.error.status === 403 || r.error.status === 404
      ? { ok: false, error: { ...r.error, code: 'SPOTIFY_UNREADABLE' } }
      : r;
  return ok(
    songs(
      r.value.items.map((e) => e?.item ?? e?.track),
      r.value.total,
    ),
  );
}

const SavedPage = page(z.object({ track: nullish(TrackSchema) }));

/** Liked Songs, newest first as Spotify lists them (`GET /me/tracks`, `user-library-read`). */
export async function likedSongs(get: Get): Promise<Result<Songs, NetError>> {
  const r = await collect(
    get,
    (o) => `/me/tracks?limit=${String(SAVED_PAGE)}&offset=${String(o)}`,
    SavedPage,
    SAVED_PAGE,
    ITEMS_MAX,
  );
  if (!r.ok) return r;
  return ok(
    songs(
      r.value.items.map((e) => e?.track),
      r.value.total,
    ),
  );
}
