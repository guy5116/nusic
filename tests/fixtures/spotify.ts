// A fake Spotify Web API for contract tests, E2E and screenshots (phase-3 §3.4, ADR-180). Each
// answer has the shape the Personal tier's reference documents (checked 2026-12-17): a
// SimplifiedPlaylistObject's `items.total`, PlaylistTrackObject's `item` (one entry still uses the
// deprecated `track`), local files, an episode, a removed song, optional `external_ids`. Songs
// and accounts are made up (tests/fixtures/playlists.ts); no real credentials or audio.
import { songs, type Song } from './playlists';

/** A made-up Client ID in the dashboard's shape: 32 hex digits. */
export const CLIENT_ID = '0123456789abcdef0123456789abcdef';
export const USER = { id: 'ada.listener', name: 'Ada Listener' };
/** Made-up tokens in Spotify's shapes. */
export const ACCESS = 'BQDfakeAccessToken0000000000000000000000000000000000000000000000000000';
export const REFRESH = 'AQCfakeRefreshToken000000000000000000000000000000000000000000000000000';

export interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

interface FakeList {
  id: string;
  name: string;
  owner: { id: string; name: string };
  songs: Song[];
}

export const LISTS: readonly FakeList[] = [
  { id: '1nUsicMorningRun00000a1', name: 'Morning Run', owner: USER, songs: songs(12, 7) },
  {
    id: '1nUsicLateNightDrive0b2',
    name: 'Late Night Drive',
    owner: { id: 'mira', name: 'Mira K.' },
    songs: songs(150, 8), // two pages
  },
  { id: '1nUsicKitchenRadio000c3', name: 'Kitchen Radio', owner: USER, songs: songs(5, 9) },
  {
    id: '37i9dQZEVXcNusicWeekly4',
    name: 'Discover Weekly',
    owner: { id: 'spotify', name: 'Spotify' },
    songs: songs(30, 10),
  },
];
export const LIKED = songs(3, 11);

const userObject = (u: { id: string; name: string }) => ({
  display_name: u.name,
  external_urls: { spotify: `https://open.spotify.com/user/${u.id}` },
  href: `https://api.spotify.com/v1/users/${u.id}`,
  id: u.id,
  type: 'user',
  uri: `spotify:user:${u.id}`,
});

/** A TrackObject as the reference documents it. */
export function trackObject(s: Song, i: number, isrc = true): Record<string, unknown> {
  return {
    album: {
      album_type: 'album',
      total_tracks: 10,
      href: `https://api.spotify.com/v1/albums/al${String(i)}`,
      id: `al${String(i)}`,
      images: [],
      name: s.album,
      release_date: '2024-05-01',
      release_date_precision: 'day',
      type: 'album',
      uri: `spotify:album:al${String(i)}`,
      artists: [{ id: 'ar1', name: s.artist, type: 'artist', uri: 'spotify:artist:ar1' }],
    },
    artists: [{ id: 'ar1', name: s.artist, type: 'artist', uri: 'spotify:artist:ar1' }],
    disc_number: 1,
    duration_ms: s.durationMs,
    explicit: false,
    ...(isrc ? { external_ids: { isrc: s.isrc } } : {}),
    external_urls: { spotify: `https://open.spotify.com/track/tr${String(i)}` },
    href: `https://api.spotify.com/v1/tracks/tr${String(i)}`,
    id: `tr${String(i)}`,
    is_playable: true,
    name: s.title,
    track_number: (i % 10) + 1,
    type: 'track',
    uri: `spotify:track:tr${String(i)}`,
    is_local: false,
  };
}

/**
 * A playlist's entries. In the first list: entry 2 has no ISRC, entry 3 is a local file, entry 4
 * uses the deprecated `track` name, entry 5 is an episode and entry 6 a removed song (null).
 */
function entries(l: FakeList): Record<string, unknown>[] {
  const first = l === LISTS[0];
  return l.songs.map((s, i) => {
    const base = { added_at: '2026-03-01T10:00:00Z', added_by: userObject(l.owner) };
    if (first && i === 3)
      return {
        ...base,
        is_local: true,
        item: {
          ...trackObject(s, i, false),
          id: null,
          uri: 'spotify:local:::x:180',
          is_local: true,
        },
      };
    if (first && i === 4) return { ...base, is_local: false, track: trackObject(s, i) };
    if (first && i === 5)
      return {
        ...base,
        is_local: false,
        item: { type: 'episode', name: 'A podcast episode', duration_ms: 1_800_000 },
      };
    if (first && i === 6) return { ...base, is_local: false, item: null };
    return { ...base, is_local: false, item: trackObject(s, i, !(first && i === 2)) };
  });
}

/** What the first list reads as: songs kept, and left out (the episode and the removed one). */
export const FIRST_KEPT = (LISTS[0]?.songs.length ?? 0) - 2;

function paged(
  all: unknown[],
  path: string,
  limit: number,
  offset: number,
): Record<string, unknown> {
  const next = offset + limit < all.length;
  return {
    href: `https://api.spotify.com/v1${path}?offset=${String(offset)}&limit=${String(limit)}`,
    limit,
    next: next
      ? `https://api.spotify.com/v1${path}?offset=${String(offset + limit)}&limit=${String(limit)}`
      : null,
    offset,
    previous: null,
    total: all.length,
    items: all.slice(offset, offset + limit),
  };
}

/** The token endpoint's answer; `scope` as granted. */
export const tokenReply = (scope: string, refresh: string | null = REFRESH): Reply => ({
  status: 200,
  body: {
    access_token: ACCESS,
    token_type: 'Bearer',
    scope,
    expires_in: 3600,
    ...(refresh ? { refresh_token: refresh } : {}),
  },
});

const SCOPES = 'playlist-read-private playlist-read-collaborative';

/**
 * Spotify's answer to a request, by method and URL. `scope` is what the token endpoint grants
 * (add `user-library-read` for Liked Songs).
 */
export function spotifyAnswer(method: string, url: string, scope = SCOPES): Reply {
  const u = new URL(url);
  const offset = Number(u.searchParams.get('offset') ?? 0);
  const limit = Number(u.searchParams.get('limit') ?? 20);
  if (method === 'POST' && u.host === 'accounts.spotify.com' && u.pathname === '/api/token')
    return tokenReply(scope);
  if (u.host !== 'api.spotify.com') return { status: 404 };
  const path = u.pathname.replace(/^\/v1/u, '');
  if (path === '/me') return { status: 200, body: { ...userObject(USER), images: [] } };
  if (path === '/me/playlists') {
    const all = [
      ...LISTS.map((l) => ({
        collaborative: false,
        description: '',
        external_urls: { spotify: `https://open.spotify.com/playlist/${l.id}` },
        href: `https://api.spotify.com/v1/playlists/${l.id}`,
        id: l.id,
        images: [],
        name: l.name,
        owner: userObject(l.owner),
        primary_color: null,
        public: false,
        snapshot_id: 'MTAsZmFrZQ==',
        items: {
          href: `https://api.spotify.com/v1/playlists/${l.id}/items`,
          total: l.songs.length,
        },
        type: 'playlist',
        uri: `spotify:playlist:${l.id}`,
      })),
      null, // Spotify sends some entries as null
    ];
    return { status: 200, body: paged(all, path, limit, offset) };
  }
  if (path === '/me/tracks') {
    if (!scope.includes('user-library-read'))
      return {
        status: 403,
        body: { error: { status: 403, message: 'Insufficient client scope' } },
      };
    const all = LIKED.map((s, i) => ({
      added_at: '2026-02-01T08:00:00Z',
      track: trackObject(s, i),
    }));
    return { status: 200, body: paged(all, path, limit, offset) };
  }
  const m = /^\/playlists\/([A-Za-z0-9]+)\/items$/u.exec(path);
  const list = LISTS.find((l) => l.id === m?.[1]);
  if (!list)
    return { status: 404, body: { error: { status: 404, message: 'Resource not found' } } };
  // Spotify-owned editorial and algorithmic playlists answer 404 on this tier.
  if (list.owner.id === 'spotify')
    return { status: 404, body: { error: { status: 404, message: 'Resource not found' } } };
  return { status: 200, body: paged(entries(list), path, limit, offset) };
}

/** Every request the app makes against the fake, keyed `METHOD url`, with its answer. */
export function spotifyRoutes(scope = SCOPES): Record<string, Reply> {
  const api = 'https://api.spotify.com/v1';
  const urls: [string, string][] = [
    ['POST', 'https://accounts.spotify.com/api/token'],
    ['GET', `${api}/me`],
    ['GET', `${api}/me/playlists?limit=50&offset=0`],
    ['GET', `${api}/me/tracks?limit=50&offset=0`],
    ...LISTS.flatMap((l): [string, string][] =>
      Array.from({ length: Math.ceil(l.songs.length / 100) }, (_, i) => [
        'GET',
        `${api}/playlists/${l.id}/items?limit=100&offset=${String(i * 100)}`,
      ]),
    ),
  ];
  return Object.fromEntries(urls.map(([m, u]) => [`${m} ${u}`, spotifyAnswer(m, u, scope)]));
}

/** What these helpers need of Playwright's ElectronApplication. */
interface App {
  evaluate<R, A>(fn: (electron: typeof import('electron'), arg: A) => R, arg: A): Promise<R>;
}

/**
 * Answers the app's HTTPS requests from `spotifyRoutes`, in its net client's own session so
 * nothing else changes, and keeps what it would open in the browser in `globalThis.opened`.
 */
export async function installFakeSpotify(app: App, scope = SCOPES): Promise<void> {
  await app.evaluate(({ session, shell }, routes) => {
    const opened: string[] = [];
    (globalThis as { opened?: string[] }).opened = opened;
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
    session.fromPartition('nusic-net', { cache: false }).protocol.handle('https', (req) => {
      const r = routes[`${req.method} ${req.url}`] ?? { status: 404 };
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
        status: r.status,
        headers: { 'content-type': 'application/json', ...r.headers },
      });
    });
  }, spotifyRoutes(scope));
}

/** The authorize URL the app opened in the browser, once it has. */
export async function openedUrl(app: App): Promise<URL> {
  for (let i = 0; i < 200; i++) {
    const opened = await app.evaluate(
      () => (globalThis as { opened?: string[] }).opened?.at(-1),
      undefined,
    );
    if (opened) return new URL(opened);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('nothing was opened in the browser');
}

/** Plays the browser: Spotify sends it back to the app's callback with a code and the state. */
export async function answerCallback(app: App, state?: string): Promise<Response> {
  const q = (await openedUrl(app)).searchParams;
  const back = new URL(q.get('redirect_uri') ?? '');
  back.searchParams.set('code', 'AQBfakeAuthorizationCode000000');
  back.searchParams.set('state', state ?? q.get('state') ?? '');
  return fetch(back);
}
