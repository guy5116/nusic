// `npm run test:net` (opt-in, real network): the other import sources' contracts (rule 9,
// ADR-191 to ADR-193). Deezer needs no account: a public editorial playlist is read and a missing
// one refused. ListenBrainz refuses a made-up token; with the maintainer's token the playlists are
// listed and the first read. Last.fm's loved tracks need a session key, made by signing in on the
// Scrobbling page (or with pylast); so do its scrobbles, read for history import (3.7, ADR-454),
// of which the last day's are read. Nothing is written to any account.
//   NUSIC_TEST_LISTENBRAINZ_TOKEN   a ListenBrainz user token
//   NUSIC_TEST_LASTFM_KEY, NUSIC_TEST_LASTFM_SECRET, NUSIC_TEST_LASTFM_SESSION,
//   NUSIC_TEST_LASTFM_USER          a Last.fm API account and a session key for a user
import { expect, it } from 'vitest';
import { createNetClient } from '../../src/main/net/client';
import { lovedTracks, recentTracks } from '../../src/main/scrobble/lastfm';
import {
  playlistSongs,
  readError,
  userPlaylists,
  validateToken,
} from '../../src/main/scrobble/listenbrainz';
import { deezerPlaylist } from '../../src/main/sources/deezer';
import { transport } from './transport';

const http = createNetClient({ transport, isOffline: () => false });
const env = process.env;
/** A second between requests, as the app spaces them. */
const pace = () => new Promise<void>((r) => setTimeout(r, 1000));
/** Deezer's "Top Worldwide", an editorial playlist. */
const DEEZER_TOP = '3155776842';

it('Deezer reads a public playlist without signing in', async () => {
  const r = await deezerPlaylist(http, DEEZER_TOP, pace);
  if (!r.ok) throw new Error(r.error.code);
  expect(r.value.name.length).toBeGreaterThan(0);
  expect(r.value.items.length).toBeGreaterThan(10);
  expect(r.value.items.every((i) => i.title.length > 0 && i.artists.length > 0)).toBe(true);
  expect(r.value.items.filter((i) => i.isrc !== null).length).toBeGreaterThan(0);
}, 60_000);

it('Deezer answers a missing playlist as missing', async () => {
  expect(await deezerPlaylist(http, '1', pace)).toMatchObject({
    ok: false,
    error: { code: 'SOURCE_DEEZER_MISSING' },
  });
});

// Checked 2026-12-17: a listing with a made-up token is 401; a read of a missing playlist is 404
// whatever the token, which the service tells as gone.
it('ListenBrainz refuses a listing with a made-up token', async () => {
  const r = await userPlaylists(http, '00000000-0000-4000-8000-000000000000', 'rob', pace);
  expect(!r.ok && readError(r.error).code).toBe('SOURCE_LISTENBRAINZ_TOKEN');
});

it('ListenBrainz answers a missing playlist with 404', async () => {
  const r = await playlistSongs(
    http,
    '00000000-0000-4000-8000-000000000000',
    '00000000-0000-4000-8000-000000000000',
  );
  expect(!r.ok && r.error.status).toBe(404);
});

it.skipIf(!env.NUSIC_TEST_LISTENBRAINZ_TOKEN)(
  'ListenBrainz lists the token’s playlists and reads the first as JSPF',
  async () => {
    const token = env.NUSIC_TEST_LISTENBRAINZ_TOKEN ?? '';
    const user = await validateToken(http, token);
    if (!user.ok) throw new Error(user.error.code);
    const lists = await userPlaylists(http, token, user.value, pace);
    if (!lists.ok) throw new Error(lists.error.code);
    const [first] = lists.value;
    if (!first) return;
    const r = await playlistSongs(http, token, first.id);
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.items.every((i) => i.title.length > 0)).toBe(true);
  },
  60_000,
);

it.skipIf(
  !env.NUSIC_TEST_LASTFM_KEY ||
    !env.NUSIC_TEST_LASTFM_SECRET ||
    !env.NUSIC_TEST_LASTFM_SESSION ||
    !env.NUSIC_TEST_LASTFM_USER,
)(
  'Last.fm lists the loved tracks of a signed-in user',
  async () => {
    const r = await lovedTracks(
      http,
      { apiKey: env.NUSIC_TEST_LASTFM_KEY ?? '', secret: env.NUSIC_TEST_LASTFM_SECRET ?? '' },
      env.NUSIC_TEST_LASTFM_SESSION ?? '',
      env.NUSIC_TEST_LASTFM_USER ?? '',
      pace,
    );
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.items.every((i) => i.title.length > 0 && i.artists.length > 0)).toBe(true);
  },
  120_000,
);

it.skipIf(
  !env.NUSIC_TEST_LASTFM_KEY ||
    !env.NUSIC_TEST_LASTFM_SECRET ||
    !env.NUSIC_TEST_LASTFM_SESSION ||
    !env.NUSIC_TEST_LASTFM_USER,
)(
  "Last.fm reads a signed-in user's scrobbles of the last day",
  async () => {
    const to = Math.floor(Date.now() / 1000);
    const r = await recentTracks(
      http,
      { apiKey: env.NUSIC_TEST_LASTFM_KEY ?? '', secret: env.NUSIC_TEST_LASTFM_SECRET ?? '' },
      env.NUSIC_TEST_LASTFM_SESSION ?? '',
      env.NUSIC_TEST_LASTFM_USER ?? '',
      { from: to - 86_400, to },
      pace,
      () => undefined,
      new AbortController().signal,
    );
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.plays.every((p) => p.title.length > 0 && p.at >= (to - 86_400) * 1000)).toBe(
      true,
    );
  },
  120_000,
);
