// Spotify import against a fake Web API (phase-3 §3.4, ADR-180 to ADR-186): the PKCE sign-in and
// its request shapes, the scopes, refresh and `invalid_grant`, 401 and 429 handling, Spotify-owned
// playlists, and the answers' contracts (tests/fixtures/spotify.ts, shaped as the reference
// documents them). The browser is played by the test; nothing reaches a real host.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ACCESS,
  CLIENT_ID,
  FIRST_KEPT,
  LIKED,
  LISTS,
  REFRESH,
  spotifyAnswer,
  tokenReply,
  USER,
  type Reply,
} from '../../../tests/fixtures/spotify';
import { err, ok, type Result } from '../../shared/result';
import type { SpotifyStatus } from '../../shared/spotify';
import { createNetClient, type TransportRequest } from '../net/client';
import type { Loopback } from '../net/loopback';
import { addLogSink, redact } from '../util/logger';
import { createSpotify, SECRET, type SourcedList, type Spotify } from './service';

const REDIRECT = 'http://127.0.0.1:43210/callback';
const LIBRARY = 'user-library-read';
const BASE = ['playlist-read-private', 'playlist-read-collaborative'];

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  form: URLSearchParams;
}

describe('Spotify import', () => {
  let clock: number;
  let offline: boolean;
  let store: Map<string, string>;
  let sent: Sent[];
  let route: (req: Sent) => Reply;
  let opened: string[];
  let copied: string[];
  let notices: { key: string; params?: Record<string, string | number> | undefined }[];
  let statuses: SpotifyStatus[];
  let drafts: { lists: SourcedList[]; source: string }[];
  let callback: ((q: Record<string, string>) => void) | null;
  let listening: { state: string; closed: boolean }[];
  let logs: string[];
  let sp: Spotify;
  /** While set, secret writes wait for it. */
  let gate: Promise<void> | null;
  let deleteFails: boolean;

  addLogSink((line) => logs.push(line));

  /** Plays the listener: the test answers for the browser. */
  const listen = (opts: { state: string }): Promise<Result<Loopback>> => {
    const entry = { state: opts.state, closed: false };
    listening.push(entry);
    let settle: (r: Result<URLSearchParams>) => void = () => undefined;
    const result = new Promise<Result<URLSearchParams>>((r) => (settle = r));
    callback = (q) => {
      settle(ok(new URLSearchParams(q)));
    };
    return Promise.resolve(
      ok({
        redirectUri: REDIRECT,
        result,
        close: () => {
          entry.closed = true;
          settle({ ok: false, error: { code: 'LOOPBACK_CLOSED', messageKey: 'x' } });
        },
      }),
    );
  };

  const make = (): Spotify => {
    const http = createNetClient({
      transport: (req: TransportRequest) => {
        const s: Sent = {
          method: req.method,
          url: new URL(req.url),
          headers: req.headers,
          form: new URLSearchParams(req.body ? new TextDecoder().decode(req.body) : ''),
        };
        sent.push(s);
        const r = route(s);
        return Promise.resolve({
          status: r.status,
          headers: { 'content-type': 'application/json', ...r.headers },
          body: (async function* () {
            await Promise.resolve();
            if (r.body !== undefined) yield new TextEncoder().encode(JSON.stringify(r.body));
          })(),
        });
      },
      isOffline: () => offline,
      sleep: () => Promise.resolve(),
      now: () => clock,
    });
    return createSpotify({
      http,
      secrets: {
        weak: false,
        unreadable: false,
        get: (n) => Promise.resolve(store.get(n)),
        set: async (n, v) => {
          if (gate) await gate;
          store.set(n, v);
          return ok({});
        },
        delete: (n) => {
          if (deleteFails)
            return Promise.resolve(err('SECRETS_WRITE_FAILED', 'error.secrets.writeFailed'));
          store.delete(n);
          return Promise.resolve(ok({}));
        },
      },
      openExternal: (url) => opened.push(url),
      copy: (text) => {
        copied.push(text);
        return Promise.resolve();
      },
      isOffline: () => offline,
      changed: (st) => statuses.push(st),
      notify: (n) => notices.push({ key: n.messageKey, params: n.params }),
      draft: (lists, source) => drafts.push({ lists, source }),
      now: () => clock,
      listen,
    });
  };

  const last = (): SpotifyStatus | undefined => statuses.at(-1);
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  const apiCalls = (): Sent[] => sent.filter((s) => s.url.host === 'api.spotify.com');
  const tokenCalls = (): Sent[] => sent.filter((s) => s.url.pathname === '/api/token');

  /** Signs in through the fake browser; returns the authorize URL's query. */
  async function connect(liked = false, clientId: string | undefined = CLIENT_ID) {
    expect(await sp.signIn({ clientId, liked })).toEqual(ok({}));
    const q = new URL(opened.at(-1) ?? '').searchParams;
    callback?.({ code: 'AQBfakeAuthorizationCode000000', state: q.get('state') ?? '' });
    await settle();
    return q;
  }

  beforeEach(async () => {
    clock = 1_800_000_000_000;
    offline = false;
    store = new Map();
    deleteFails = false;
    sent = [];
    route = (s) => spotifyAnswer(s.method, s.url.href);
    opened = [];
    copied = [];
    notices = [];
    statuses = [];
    drafts = [];
    callback = null;
    listening = [];
    logs = [];
    gate = null;
    sp = make();
    await sp.start();
  });

  describe('signing in', () => {
    it('is off and sends nothing until the user connects', () => {
      expect(last()).toEqual({
        state: 'off',
        user: null,
        liked: false,
        hasClientId: false,
        weakStorage: false,
        secretsUnreadable: false,
      });
      expect(sent).toEqual([]);
    });

    it('opens the authorize page in the browser with PKCE and exactly §3.4 scopes', async () => {
      expect(await sp.signIn({ clientId: ` ${CLIENT_ID.toUpperCase()} ` })).toEqual(ok({}));
      expect(last()?.state).toBe('waiting');
      const url = new URL(opened[0] ?? '');
      expect(`${url.origin}${url.pathname}`).toBe('https://accounts.spotify.com/authorize');
      const q = url.searchParams;
      expect([...q.keys()].sort()).toEqual([
        'client_id',
        'code_challenge',
        'code_challenge_method',
        'redirect_uri',
        'response_type',
        'scope',
        'state',
      ]);
      expect(q.get('client_id')).toBe(CLIENT_ID);
      expect(q.get('response_type')).toBe('code');
      expect(q.get('redirect_uri')).toBe(REDIRECT);
      expect(q.get('code_challenge_method')).toBe('S256');
      expect(q.get('scope')?.split(' ')).toEqual(BASE);
      expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{22}$/u);
      expect(q.get('state')).toBe(listening[0]?.state); // the listener checks the same state
      expect(sent).toEqual([]); // nothing before the browser answers
    });

    it('adds user-library-read only for Liked Songs', async () => {
      await sp.signIn({ clientId: CLIENT_ID, liked: true });
      expect(new URL(opened[0] ?? '').searchParams.get('scope')?.split(' ')).toEqual([
        ...BASE,
        LIBRARY,
      ]);
    });

    it('trades the code for tokens with the verifier and no secret, then names the account', async () => {
      const q = await connect();
      const [exchange, account] = sent;
      expect(exchange?.method).toBe('POST');
      expect(exchange?.url.href).toBe('https://accounts.spotify.com/api/token');
      expect(exchange?.headers['content-type']).toBe('application/x-www-form-urlencoded');
      expect(exchange?.headers.authorization).toBeUndefined();
      const form = exchange?.form ?? new URLSearchParams();
      expect([...form.keys()].sort()).toEqual([
        'client_id',
        'code',
        'code_verifier',
        'grant_type',
        'redirect_uri',
      ]);
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('redirect_uri')).toBe(REDIRECT);
      expect(form.get('client_id')).toBe(CLIENT_ID);
      const verifier = form.get('code_verifier') ?? '';
      expect(verifier).toMatch(/^[A-Za-z0-9._~-]{43,128}$/u);
      expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
        q.get('code_challenge'),
      );
      expect(account?.url.href).toBe('https://api.spotify.com/v1/me');
      expect(account?.headers.authorization).toBe(`Bearer ${ACCESS}`);
      expect(last()).toMatchObject({ state: 'connected', user: USER.name, hasClientId: true });
      // The Client ID and refresh token only, in the secret store; never the access token.
      const secret = store.get(SECRET) ?? '';
      expect(JSON.parse(secret)).toEqual({
        clientId: CLIENT_ID,
        refresh: REFRESH,
        scopes: BASE,
        user: USER,
      });
      expect(secret).not.toContain(ACCESS);
    });

    it('refuses a Client ID of the wrong shape without opening anything', async () => {
      for (const id of ['', 'abc', `${CLIENT_ID}0`, 'g'.repeat(32), 'my client id']) {
        expect(await sp.signIn({ clientId: id })).toMatchObject({
          ok: false,
          error: { code: 'SPOTIFY_BAD_CLIENT_ID' },
        });
      }
      expect(opened).toEqual([]);
      expect(listening).toEqual([]);
    });

    it('opens nothing in offline mode', async () => {
      offline = true;
      expect(await sp.signIn({ clientId: CLIENT_ID })).toMatchObject({
        ok: false,
        error: { code: 'NET_OFFLINE' },
      });
      expect(opened).toEqual([]);
    });

    it('says so when the user refuses, and stays off', async () => {
      await sp.signIn({ clientId: CLIENT_ID });
      callback?.({ error: 'access_denied', state: 'x' });
      await settle();
      expect(notices.map((n) => n.key)).toEqual(['notice.spotify.denied']);
      expect(last()?.state).toBe('off');
      expect(sent).toEqual([]);
    });

    it('explains an account missing from the app’s user list (403)', async () => {
      route = (s) =>
        s.url.pathname === '/v1/me'
          ? { status: 403, body: { error: { status: 403, message: 'not registered' } } }
          : spotifyAnswer(s.method, s.url.href);
      await connect();
      expect(notices.map((n) => n.key)).toEqual(['notice.spotify.notListed']);
      expect(last()?.state).toBe('off');
      expect(store.has(SECRET)).toBe(false);
    });

    it('cancels: the listener closes and a late answer changes nothing', async () => {
      await sp.signIn({ clientId: CLIENT_ID });
      sp.cancelSignIn();
      expect(listening[0]?.closed).toBe(true);
      expect(last()?.state).toBe('off');
      await settle();
      expect(sent).toEqual([]);
      expect(notices).toEqual([]);
    });

    it('copies the waiting sign-in’s link, and only while it waits (ADR-189)', async () => {
      expect(await sp.copySignInLink()).toMatchObject({ ok: false });
      await sp.signIn({ clientId: CLIENT_ID });
      expect(await sp.copySignInLink()).toEqual(ok({}));
      expect(copied).toEqual([opened.at(-1)]);
      expect(copied[0]).toMatch(/^https:\/\/accounts\.spotify\.com\/authorize\?/);
      expect(notices.at(-1)?.key).toBe('notice.spotify.linkCopied');
      sp.cancelSignIn();
      expect(await sp.copySignInLink()).toMatchObject({ ok: false });
      expect(copied).toHaveLength(1);
    });

    it('a new sign-in replaces one still waiting', async () => {
      await sp.signIn({ clientId: CLIENT_ID });
      await connect(true);
      expect(listening[0]?.closed).toBe(true);
      expect(last()).toMatchObject({ state: 'connected' });
    });
  });

  describe('connected', () => {
    beforeEach(async () => {
      await connect();
      sent = [];
    });

    it('lists the playlists, marking Spotify’s own, and skips null entries', async () => {
      const r = await sp.playlists();
      expect(r.ok && r.value.playlists).toEqual(
        LISTS.map((l) => ({
          id: l.id,
          name: l.name,
          owner: l.owner.name,
          spotifyOwned: l.owner.id === 'spotify',
          total: l.songs.length,
        })),
      );
      expect(sent.map((s) => s.url.pathname + s.url.search)).toEqual([
        '/v1/me/playlists?limit=50&offset=0',
      ]);
    });

    it('reads playlists in order, every page, into a draft', async () => {
      await sp.playlists();
      sent = [];
      const [morning, late, , weekly] = LISTS;
      expect(await sp.read([morning?.id ?? '', late?.id ?? '', weekly?.id ?? ''], false)).toEqual(
        ok({}),
      );
      // Spotify's own playlist isn't even asked for; Late Night Drive takes two pages.
      expect(sent.map((s) => s.url.pathname + s.url.search)).toEqual([
        `/v1/playlists/${morning?.id ?? ''}/items?limit=100&offset=0`,
        `/v1/playlists/${late?.id ?? ''}/items?limit=100&offset=0`,
        `/v1/playlists/${late?.id ?? ''}/items?limit=100&offset=100`,
      ]);
      const [d] = drafts;
      expect(d?.source).toBe(USER.name);
      expect(d?.lists.map((l) => [l.name, l.items.length, l.skipped, l.ref])).toEqual([
        ['Morning Run', FIRST_KEPT, 2, `spotify:playlist:${morning?.id ?? ''}`],
        ['Late Night Drive', 150, 0, `spotify:playlist:${late?.id ?? ''}`],
      ]);
      const items = d?.lists[0]?.items ?? [];
      const songs = morning?.songs ?? [];
      expect(items[0]).toEqual({
        title: songs[0]?.title,
        artists: [songs[0]?.artist],
        album: songs[0]?.album,
        durationMs: songs[0]?.durationMs,
        isrc: songs[0]?.isrc,
        mbid: null,
        location: null,
      });
      expect(items[2]?.isrc).toBeNull(); // no external_ids: ISRC is optional
      expect(items[3]?.title).toBe(songs[3]?.title); // a local file is still a song
      expect(items[4]?.title).toBe(songs[4]?.title); // the deprecated `track` name
      expect(items[5]?.title).toBe(songs[7]?.title); // the episode and the removed song are out
      expect(notices).toEqual([
        {
          key: 'notice.spotify.unreadable',
          params: { count: 1, names: '“Discover Weekly”' },
        },
      ]);
    });

    it('detects a playlist Spotify won’t let it read (404) and explains the workaround', async () => {
      await sp.playlists();
      const kitchen = LISTS[2]?.id ?? '';
      route = (s) =>
        s.url.pathname.includes(kitchen)
          ? { status: 404, body: { error: { status: 404, message: 'Resource not found' } } }
          : spotifyAnswer(s.method, s.url.href);
      expect(await sp.read([kitchen], false)).toEqual(ok({}));
      expect(drafts).toEqual([]);
      expect(notices).toEqual([
        { key: 'notice.spotify.unreadable', params: { count: 1, names: '“Kitchen Radio”' } },
      ]);
    });

    it('needs user-library-read for Liked Songs', async () => {
      await sp.playlists();
      expect(await sp.read([], true)).toMatchObject({
        ok: false,
        error: { code: 'SPOTIFY_NO_LIKED' },
      });
      expect(sent.filter((s) => s.url.pathname === '/v1/me/tracks')).toEqual([]);
    });

    it('reads Liked Songs once allowed', async () => {
      route = (s) => spotifyAnswer(s.method, s.url.href, [...BASE, LIBRARY].join(' '));
      await connect(true);
      expect(last()).toMatchObject({ state: 'connected', liked: true });
      expect(await sp.read([], true)).toEqual(ok({}));
      const list = drafts[0]?.lists[0];
      expect(list).toMatchObject({ name: null, liked: true, skipped: 0 });
      expect(list?.ref).toBe(`spotify:user:${USER.id}:collection`);
      expect(list?.items.map((i) => i.title)).toEqual(LIKED.map((s) => s.title));
    });

    // A linked playlist's re-check (phase-3 §3.6): the same reads, by the session's reference,
    // with no draft and no notice; the playlist's page says what went wrong.
    it('reads a linked playlist again by its reference, quietly', async () => {
      const [morning] = LISTS;
      const r = await sp.readList(`spotify:playlist:${morning?.id ?? ''}`);
      expect(r.ok && r.value.map((i) => i.title)).toEqual(
        (morning?.songs ?? []).filter((_, i) => ![5, 6].includes(i)).map((x) => x.title),
      );
      expect(apiCalls().map((x) => x.url.pathname)).toEqual([
        `/v1/playlists/${morning?.id ?? ''}/items`,
      ]);
      expect([drafts, notices]).toEqual([[], []]);
      // Liked Songs need their scope, and only the account they belong to can read them.
      expect(await sp.readList(`spotify:user:${USER.id}:collection`)).toMatchObject({
        ok: false,
        error: { code: 'SPOTIFY_NO_LIKED' },
      });
      expect(await sp.readList('spotify:user:someone.else:collection')).toMatchObject({
        ok: false,
        error: { code: 'SPOTIFY_OTHER_ACCOUNT' },
      });
      expect((await sp.readList('spotify:album:1nUsicMorningRun00000a1')).ok).toBe(false);
      offline = true;
      expect((await sp.readList(`spotify:playlist:${morning?.id ?? ''}`)).ok).toBe(false);
      expect(apiCalls()).toHaveLength(1);
    });

    it('refreshes an expiring token with the Client ID and no secret, keeping a rotated one', async () => {
      clock += 3_600_000; // the access token has expired
      route = (s) =>
        s.url.pathname === '/api/token'
          ? tokenReply(BASE.join(' '), 'AQCrotatedRefreshToken0000000000000000000000')
          : spotifyAnswer(s.method, s.url.href);
      expect((await sp.playlists()).ok).toBe(true);
      const [refresh] = tokenCalls();
      expect(refresh?.headers.authorization).toBeUndefined();
      expect(Object.fromEntries(refresh?.form ?? [])).toEqual({
        grant_type: 'refresh_token',
        refresh_token: REFRESH,
        client_id: CLIENT_ID,
      });
      expect(JSON.parse(store.get(SECRET) ?? '{}')).toMatchObject({
        refresh: 'AQCrotatedRefreshToken0000000000000000000000',
      });
    });

    it('on invalid_grant asks to connect again, once, and never loops', async () => {
      clock += 3_600_000;
      route = (s) =>
        s.url.pathname === '/api/token'
          ? {
              status: 400,
              body: { error: 'invalid_grant', error_description: 'Refresh token revoked' },
            }
          : spotifyAnswer(s.method, s.url.href);
      expect((await sp.playlists()).ok).toBe(false);
      expect((await sp.playlists()).ok).toBe(false);
      expect(tokenCalls()).toHaveLength(1);
      expect(apiCalls()).toEqual([]);
      expect(last()).toMatchObject({ state: 'expired', hasClientId: true, user: null });
      expect(notices.map((n) => n.key)).toEqual(['notice.spotify.expired']);
      // The Client ID stays, so connecting again needs no new one; the token is gone.
      expect(JSON.parse(store.get(SECRET) ?? '{}')).toEqual({
        clientId: CLIENT_ID,
        refresh: null,
        scopes: [],
        user: null,
      });
      route = (s) => spotifyAnswer(s.method, s.url.href);
      await connect(false, undefined);
      expect(last()).toMatchObject({ state: 'connected' });
    });

    it('a 401 refreshes once and asks again; a second 401 ends the session', async () => {
      route = (s) =>
        s.url.host === 'api.spotify.com' ? { status: 401 } : spotifyAnswer(s.method, s.url.href);
      expect(await sp.playlists()).toMatchObject({
        ok: false,
        error: { code: 'SPOTIFY_REVOKED' },
      });
      expect(sent.map((s) => s.url.pathname)).toEqual([
        '/v1/me/playlists',
        '/api/token',
        '/v1/me/playlists',
      ]);
      expect(last()?.state).toBe('expired');
      expect(notices.map((n) => n.key)).toEqual(['notice.spotify.expired']);
      sent = [];
      await sp.playlists();
      expect(sent).toEqual([]);
    });

    it('honors a long Retry-After: nothing is sent until it has passed', async () => {
      route = (s) =>
        s.url.host === 'api.spotify.com'
          ? { status: 429, headers: { 'retry-after': '120' } }
          : spotifyAnswer(s.method, s.url.href);
      expect(await sp.playlists()).toMatchObject({
        ok: false,
        error: { code: 'SPOTIFY_RATE_LIMITED' },
      });
      expect(apiCalls()).toHaveLength(1);
      route = (s) => spotifyAnswer(s.method, s.url.href);
      clock += 119_000;
      expect((await sp.playlists()).ok).toBe(false);
      expect(apiCalls()).toHaveLength(1);
      clock += 2_000;
      expect((await sp.playlists()).ok).toBe(true);
    });

    it('a long Retry-After from the token endpoint pauses too', async () => {
      clock += 3_600_000;
      route = (s) =>
        s.url.pathname === '/api/token'
          ? { status: 429, headers: { 'retry-after': '120' } }
          : spotifyAnswer(s.method, s.url.href);
      expect(await sp.playlists()).toMatchObject({
        ok: false,
        error: { code: 'SPOTIFY_RATE_LIMITED' },
      });
      expect(await sp.playlists()).toMatchObject({ ok: false });
      expect(tokenCalls()).toHaveLength(1);
      expect(last()?.state).toBe('connected');
      expect(notices.map((n) => n.key)).toEqual([
        'error.spotify.rateLimited',
        'error.spotify.rateLimited',
      ]);
    });

    it('waits out a short Retry-After and goes on', async () => {
      let first = true;
      route = (s) => {
        if (s.url.host === 'api.spotify.com' && first) {
          first = false;
          return { status: 429, headers: { 'retry-after': '2' } };
        }
        return spotifyAnswer(s.method, s.url.href);
      };
      expect((await sp.playlists()).ok).toBe(true);
      expect(apiCalls()).toHaveLength(2);
    });

    it('comes back connected after a restart, refreshing before its first request', async () => {
      sp = make();
      await sp.start();
      expect(last()).toMatchObject({ state: 'connected', user: USER.name });
      expect(sent).toEqual([]);
      expect((await sp.playlists()).ok).toBe(true);
      expect(sent.map((s) => s.url.pathname)).toEqual(['/api/token', '/v1/me/playlists']);
    });

    it('a disconnect during a sign-in’s secret write still forgets everything', async () => {
      await sp.disconnect();
      let open: () => void = () => undefined;
      gate = new Promise((r) => (open = r));
      expect((await sp.signIn({ clientId: CLIENT_ID })).ok).toBe(true);
      const q = new URL(opened.at(-1) ?? '').searchParams;
      callback?.({ code: 'AQBfakeAuthorizationCode000000', state: q.get('state') ?? '' });
      await settle(); // the write now waits at the gate
      const done = sp.disconnect();
      open();
      await done;
      await settle();
      expect(store.has(SECRET)).toBe(false);
      expect(last()).toMatchObject({ state: 'off', hasClientId: false });
    });

    it('disconnecting forgets the Client ID and tokens', async () => {
      await sp.disconnect();
      expect(store.has(SECRET)).toBe(false);
      expect(last()).toMatchObject({ state: 'off', hasClientId: false });
      expect(await sp.playlists()).toMatchObject({ ok: false });
      expect(sent).toEqual([]);
    });

    // The delete is a Result (ADR-581): a disconnect that left the sign-in on disk doesn't say done.
    it('a disconnect whose sign-in stays on disk says so', async () => {
      deleteFails = true;
      notices = [];
      await sp.disconnect();
      expect(notices.map((n) => n.key)).toEqual(['notice.secrets.notForgotten']);
    });

    it('never writes a credential to the log', async () => {
      clock += 3_600_000;
      await sp.playlists();
      await sp.read([LISTS[0]?.id ?? ''], false);
      const all = logs.join('\n');
      for (const secret of [CLIENT_ID, ACCESS, REFRESH, 'AQBfakeAuthorizationCode000000']) {
        expect(all).not.toContain(secret);
        // Registered with the logger: removed from any line, whatever surrounds it.
        expect(redact(`oops ${secret} here`)).toBe('oops [redacted] here');
      }
    });
  });
});
