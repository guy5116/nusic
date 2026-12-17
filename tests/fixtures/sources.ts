// Fake Deezer, Last.fm and ListenBrainz APIs for the other import sources (phase-3 §3.5,
// ADR-196), shaped as the live APIs answered on 2026-12-17 (Deezer, ListenBrainz) and as
// Last.fm's published API reads (ADR-192). Songs are made up (playlists.ts); the token, key and
// user are invented. Unit tests route the net client's transport here; E2E answers HTTPS with it
// on the net client's own session.
import { songs, type Song } from './playlists';

export interface Reply {
  status: number;
  body?: unknown;
}

// --- Deezer ---------------------------------------------------------------------------------

export const DEEZER_ID = '1234567890';
/** More than one page of 1,000, with an episode and an unreadable entry among them. */
export const DEEZER_SONGS = songs(1203, 11);
export const DEEZER_EPISODE_AT = 2;
export const DEEZER_NULL_AT = 1100;

const deezerTrack = (x: Song, i: number): unknown =>
  i === DEEZER_NULL_AT
    ? null
    : i === DEEZER_EPISODE_AT
      ? { id: 9, type: 'episode', title: 'Talk 1', duration: 1800 }
      : {
          id: 3_000_000 + i,
          readable: i % 7 !== 0,
          title: x.title,
          title_short: x.title,
          title_version: '',
          isrc: x.isrc,
          link: `https://www.deezer.com/track/${String(3_000_000 + i)}`,
          duration: Math.round(x.durationMs / 1000),
          rank: 1000,
          explicit_lyrics: false,
          preview: '',
          md5_image: 'abc',
          time_add: 1_794_811_449,
          artist: {
            id: 27,
            name: x.artist,
            link: 'https://www.deezer.com/artist/27',
            type: 'artist',
          },
          album: { id: 302_127, title: x.album, upc: '000000000000', type: 'album' },
          type: 'track',
        };

/** A Deezer answer: errors come with status 200, as the live API sends them. */
export function deezerAnswer(url: URL): Reply {
  const playlist = /^\/playlist\/(\d+)(\/tracks)?$/u.exec(url.pathname);
  if (playlist?.[1] !== DEEZER_ID)
    return {
      status: 200,
      body: { error: { type: 'DataException', message: 'no data', code: 800 } },
    };
  if (!playlist[2])
    return {
      status: 200,
      body: {
        id: Number(DEEZER_ID),
        title: 'Late Night Drive',
        public: true,
        nb_tracks: DEEZER_SONGS.length,
        creator: { id: 5, name: 'Night Owl', type: 'user' },
        tracks: { data: DEEZER_SONGS.slice(0, 3).map(deezerTrack) },
        type: 'playlist',
      },
    };
  const index = Number(url.searchParams.get('index') ?? 0);
  // The live API's page cap is unknown; this one sends at most 1,000.
  const limit = Math.min(1000, Number(url.searchParams.get('limit') ?? 25));
  const end = Math.min(DEEZER_SONGS.length, index + limit);
  return {
    status: 200,
    body: {
      data: DEEZER_SONGS.slice(index, end).map((x, i) => deezerTrack(x, index + i)),
      checksum: 'abc',
      total: DEEZER_SONGS.length,
      ...(end < DEEZER_SONGS.length
        ? {
            next: `https://api.deezer.com/playlist/${DEEZER_ID}/tracks?limit=${String(limit)}&index=${String(end)}`,
          }
        : {}),
    },
  };
}

// --- Last.fm --------------------------------------------------------------------------------

export const LASTFM = {
  apiKey: 'a'.repeat(32),
  secret: 'b'.repeat(32),
  session: 'c'.repeat(32),
  user: 'night_owl',
};
export const LOVED = songs(1001, 13);
export const LOVED_MBID = '0f0e0d0c-0b0a-4908-8706-050403020100';

const lovedTrack = (x: Song, i: number): unknown => ({
  name: x.title,
  mbid: i === 0 ? LOVED_MBID : '',
  url: 'https://www.last.fm/music/x/_/y',
  date: { uts: String(1_790_000_000 - i), '#text': '01 Sep 2026, 10:00' },
  artist: { url: 'https://www.last.fm/music/x', name: x.artist, mbid: '' },
  image: [{ size: 'small', '#text': '' }],
  streamable: { fulltrack: '0', '#text': '0' },
});

/** A Last.fm answer to a form-encoded POST. A page past the first 1,000 holds one track. */
export function lastfmAnswer(form: URLSearchParams): Reply {
  if (form.get('api_key') !== LASTFM.apiKey || form.get('sk') !== LASTFM.session)
    return { status: 403, body: { error: 9, message: 'Invalid session key' } };
  if (form.get('method') !== 'user.getlovedtracks' && form.get('method') !== 'user.getLovedTracks')
    return { status: 400, body: { error: 3, message: 'Invalid Method' } };
  const page = Number(form.get('page') ?? 1);
  const limit = Number(form.get('limit') ?? 50);
  const from = (page - 1) * limit;
  const slice = LOVED.slice(from, from + limit).map((x, i) => lovedTrack(x, from + i));
  return {
    status: 200,
    body: {
      lovedtracks: {
        // One track comes back as an object, as Last.fm sends it.
        track: slice.length === 1 ? slice[0] : slice,
        '@attr': {
          user: LASTFM.user,
          totalPages: String(Math.ceil(LOVED.length / limit)),
          page: String(page),
          perPage: String(limit),
          total: String(LOVED.length),
        },
      },
    },
  };
}

// --- ListenBrainz ---------------------------------------------------------------------------

export const LB_TOKEN = '6d1a3e0c-2f4b-4c8d-9e7f-0a1b2c3d4e5f';
export const LB_USER = 'night owl';
export const LB_LISTS = [
  { id: '11111111-1111-4111-8111-111111111111', title: 'Rainy Mornings', createdFor: false },
  { id: '22222222-2222-4222-8222-222222222222', title: 'Gone Since', createdFor: false },
  { id: '33333333-3333-4333-8333-333333333333', title: 'Weekly Jams', createdFor: true },
].map((l, i) => ({
  ...l,
  creator: l.createdFor ? 'troi-bot' : LB_USER,
  songs: songs(4 + i, 20 + i),
}));
/** Listed, but answers 404 when read: deleted since. */
export const LB_GONE = LB_LISTS[1]?.id ?? '';

const jspfOf = (l: (typeof LB_LISTS)[number], withTracks: boolean): unknown => ({
  annotation: '',
  creator: l.creator,
  date: '2026-12-15T23:03:25.723316+00:00',
  identifier: `https://listenbrainz.org/playlist/${l.id}`,
  title: l.title,
  extension: {
    'https://musicbrainz.org/doc/jspf#playlist': {
      public: true,
      creator: l.creator,
      ...(l.createdFor ? { created_for: LB_USER } : {}),
    },
  },
  track: withTracks
    ? l.songs.map((x, i) => ({
        title: x.title,
        creator: x.artist,
        album: x.album,
        duration: x.durationMs,
        identifier: [
          `https://musicbrainz.org/recording/00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        ],
        extension: { 'https://musicbrainz.org/doc/jspf#track': { added_by: l.creator } },
      }))
    : [],
});

/** A ListenBrainz answer; anything without the token is refused, as private lists would be. */
export function listenbrainzAnswer(url: URL, authorization: string | undefined): Reply {
  if (authorization !== `Token ${LB_TOKEN}`)
    return { status: 401, body: { code: 401, error: 'Invalid authorization token.' } };
  const path = decodeURIComponent(url.pathname);
  if (path === '/1/validate-token')
    return {
      status: 200,
      body: { code: 200, message: 'Token valid.', valid: true, user_name: LB_USER },
    };
  const listed = /^\/1\/user\/(.+)\/playlists(\/createdfor)?$/u.exec(path);
  if (listed?.[1] === LB_USER) {
    const mine = LB_LISTS.filter((l) => l.createdFor === Boolean(listed[2]));
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const count = Number(url.searchParams.get('count') ?? 25);
    const page = mine.slice(offset, offset + count);
    return {
      status: 200,
      body: {
        count: page.length,
        offset,
        playlist_count: mine.length,
        playlists: page.map((l) => ({ playlist: jspfOf(l, false) })),
      },
    };
  }
  const one = /^\/1\/playlist\/([0-9a-f-]{36})$/u.exec(path)?.[1];
  const l = LB_LISTS.find((x) => x.id === one);
  if (!l || l.id === LB_GONE)
    return { status: 404, body: { code: 404, error: 'Cannot find playlist' } };
  return { status: 200, body: { playlist: jspfOf(l, true) } };
}

// --- E2E and screenshots ----------------------------------------------------------------------

/** Every GET the app makes of Deezer and ListenBrainz here, answered as for the right token. */
export function sourceRoutes(): Record<string, Reply> {
  const deezer = [
    `/playlist/${DEEZER_ID}`,
    ...[0, 1000].map((i) => `/playlist/${DEEZER_ID}/tracks?index=${String(i)}&limit=1000`),
  ].map((p) => `https://api.deezer.com${p}`);
  const lb = [
    '/1/validate-token',
    ...['', '/createdfor'].map(
      (k) => `/1/user/${encodeURIComponent(LB_USER)}/playlists${k}?count=100&offset=0`,
    ),
    ...LB_LISTS.map((l) => `/1/playlist/${l.id}`),
  ].map((p) => `https://api.listenbrainz.org${p}`);
  const pairs: [string, Reply][] = [
    ...deezer.map((u): [string, Reply] => [`GET ${u}`, deezerAnswer(new URL(u))]),
    ...lb.map((u): [string, Reply] => [
      `GET ${u}`,
      listenbrainzAnswer(new URL(u), `Token ${LB_TOKEN}`),
    ]),
  ];
  return Object.fromEntries(pairs);
}

/** What these helpers need of Playwright's ElectronApplication. */
interface App {
  evaluate<R, A>(fn: (electron: typeof import('electron'), arg: A) => R, arg: A): Promise<R>;
}

/**
 * Answers the app's HTTPS requests from `sourceRoutes`, in its net client's own session so
 * nothing else changes. ListenBrainz refuses a request without the token; any other Deezer
 * playlist has no data.
 */
export async function installFakeSources(app: App): Promise<void> {
  await app.evaluate(
    ({ session }, { routes, token }) => {
      session.fromPartition('nusic-net', { cache: false }).protocol.handle('https', (req) => {
        const url = new URL(req.url);
        const refused =
          url.host === 'api.listenbrainz.org' && req.headers.get('authorization') !== token;
        const r = refused
          ? { status: 401, body: { code: 401, error: 'Invalid authorization token.' } }
          : (routes[`${req.method} ${req.url}`] ??
            (url.host === 'api.deezer.com'
              ? { status: 200, body: { error: { message: 'no data', code: 800 } } }
              : { status: 404 }));
        return new Response(r.body === undefined ? null : JSON.stringify(r.body), {
          status: r.status,
          headers: { 'content-type': 'application/json' },
        });
      });
    },
    { routes: sourceRoutes(), token: `Token ${LB_TOKEN}` },
  );
}
