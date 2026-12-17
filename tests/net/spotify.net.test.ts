// `npm run test:net` (opt-in, real network): Spotify's Web API contract (rule 9, ADR-180, ADR-188).
// Skipped unless the maintainer names their own app's Client ID; no credential is stored or
// committed anywhere. The test then signs in for real: it prints the authorize URL, the maintainer
// opens it and allows access, and the answer comes back to the same one-shot listener the app
// uses. It reads only: the account, the playlists, one playlist of their own, a Spotify editorial
// playlist (which must be refused) and Liked Songs, then refreshes the token once.
//   NUSIC_TEST_SPOTIFY_CLIENT_ID   the Client ID of an app in the maintainer's Developer Dashboard,
//                                  with http://127.0.0.1:8000/callback registered
import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createNetClient } from '../../src/main/net/client';
import { listenOnce } from '../../src/main/net/loopback';
import {
  API,
  authorizeUrl,
  exchangeCode,
  LIKED_SCOPE,
  likedSongs,
  me,
  pkce,
  playlists,
  playlistSongs,
  refreshTokens,
  SCOPES,
  type Get,
  type Tokens,
} from '../../src/main/spotify/api';
import { transport } from './transport';

const clientId = process.env.NUSIC_TEST_SPOTIFY_CLIENT_ID?.trim().toLowerCase() ?? '';
const http = createNetClient({ transport, isOffline: () => false });
/** Today's Top Hits, an editorial playlist owned by Spotify. */
const EDITORIAL = '37i9dQZF1DXcBWIGoYBM5M';

// No account involved: a made-up Client ID and refresh token. Spotify answers 400, which the app
// reads as "sign in again" (ADR-184).
it('refuses a refresh with a made-up Client ID as a sign-in to redo', async () => {
  const made = { access: '', refresh: 'made-up', expiresAt: 0, scopes: [] };
  expect(await refreshTokens(http, '0'.repeat(32), made, Date.now())).toMatchObject({
    ok: false,
    error: { code: 'SPOTIFY_REVOKED' },
  });
});

describe.skipIf(!clientId)('Spotify Web API, signed in by the maintainer', () => {
  let tokens: Tokens;
  let get: Get;

  beforeAll(async () => {
    const state = randomBytes(16).toString('base64url');
    const { verifier, challenge } = pkce();
    const lb = await listenOnce({ state, page: 'Done: back to the terminal.' });
    if (!lb.ok) throw new Error(lb.error.code);
    const url = authorizeUrl({
      clientId,
      redirectUri: lb.value.redirectUri,
      state,
      challenge,
      scopes: [...SCOPES, LIKED_SCOPE],
    });
    console.log(`Open this in your browser and allow access (5 minutes):\n${url}`);
    const cb = await lb.value.result;
    if (!cb.ok) throw new Error(cb.error.code);
    const code = cb.value.get('code');
    if (!code) throw new Error(`no code: ${cb.value.get('error') ?? ''}`);
    const r = await exchangeCode(http, {
      clientId,
      code,
      redirectUri: lb.value.redirectUri,
      verifier,
      now: Date.now(),
    });
    if (!r.ok) throw new Error(r.error.code);
    tokens = r.value;
    get = (path, schema) =>
      http.json(
        {
          url: `${API}${path}`,
          purpose: 'spotify',
          headers: { authorization: `Bearer ${tokens.access}` },
        },
        schema,
      );
  }, 6 * 60_000);

  it('grants the scopes asked for', () => {
    expect([...tokens.scopes].sort()).toEqual([...SCOPES, LIKED_SCOPE].sort());
  });

  it('names the account', async () => {
    const r = await me(get);
    expect(r.ok && r.value.id.length > 0).toBe(true);
  });

  it('lists playlists and reads one of the user’s own', async () => {
    const r = await playlists(get);
    if (!r.ok) throw new Error(r.error.code);
    const own = r.value.find((p) => !p.spotifyOwned && p.total > 0);
    if (!own) return; // an account without playlists of its own
    const songs = await playlistSongs(get, own.id);
    if (!songs.ok) throw new Error(songs.error.code);
    expect(songs.value.items.length + songs.value.skipped).toBe(Math.min(own.total, 10_000));
    expect(songs.value.items[0]?.title).toBeTruthy();
  });

  it('is refused a Spotify editorial playlist', async () => {
    expect(await playlistSongs(get, EDITORIAL)).toMatchObject({
      ok: false,
      error: { code: 'SPOTIFY_UNREADABLE' },
    });
  });

  it('reads Liked Songs', async () => {
    const r = await likedSongs(get);
    expect(r.ok).toBe(true);
  });

  it('refreshes the token with the Client ID alone', async () => {
    const r = await refreshTokens(http, clientId, tokens, Date.now());
    expect(r.ok && r.value.access.length > 0).toBe(true);
  });
});
