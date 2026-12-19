// Spotify import (phase-3 §3.4, ADR-180 to ADR-186). Off until the user connects their own app
// from Spotify's Developer Dashboard: its Client ID, PKCE and no secret. Sign-in happens in the
// user's browser; the answer comes back to a one-shot listener on 127.0.0.1 (net/loopback.ts).
// The Client ID and refresh token live only in the secret store, the access token only in memory,
// and every one of them is registered with the logger's redaction. Playlists the user picks are
// read into an import draft, as a file would be: Spotify is a source of titles and artists only,
// never of audio (CLAUDE.md hard rules).
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import {
  FILE_ITEMS_MAX,
  ITEMS_MAX,
  type ImportItem,
  type ParsedList,
} from '../../shared/playlist-import';
import { err, ok, type AppError, type Result } from '../../shared/result';
import { CLIENT_ID, type SpotifyPlaylist, type SpotifyStatus } from '../../shared/spotify';
import type { NetClient, NetError } from '../net/client';
import { CALLBACK_TTL_MS, listenOnce, type Loopback } from '../net/loopback';
import type { SecretStore } from '../secrets';
import { logger, redactValue } from '../util/logger';
import {
  API,
  authorizeUrl,
  exchangeCode,
  likedSongs,
  LIKED_SCOPE,
  me,
  pkce,
  playlists,
  playlistSongs,
  refreshTokens,
  SCOPES,
  type Get,
  type Tokens,
} from './api';

const log = logger('spotify');

/** The secret holding the Client ID and, while connected, the refresh token and account. */
export const SECRET = 'spotify';
/** An access token this close to expiry is refreshed first. */
const EARLY_MS = 60_000;
/** A 429 without Retry-After pauses this long. */
const DEFAULT_PAUSE_MS = 60_000;

const SavedSchema = z.object({
  clientId: z.string().regex(CLIENT_ID),
  refresh: z.string().min(1).max(4096).nullable(),
  scopes: z.array(z.string().max(100)).max(20),
  user: z.object({ id: z.string().max(200), name: z.string().max(200) }).nullable(),
});
type Saved = z.output<typeof SavedSchema>;

/** A list read from Spotify, with the URI its session keeps as its source (ADR-183). */
export type SourcedList = ParsedList & { ref: string };

export interface SpotifyDeps {
  http: Pick<NetClient, 'json'>;
  secrets: Pick<SecretStore, 'weak' | 'unreadable' | 'get' | 'set' | 'delete'>;
  /** Opens the authorize page in the user's browser (never a window of the app). */
  openExternal(url: string): void;
  /** Puts text on the clipboard from main: the sign-in link never reaches a window. */
  copy(text: string): Promise<void>;
  isOffline(): boolean;
  changed(status: SpotifyStatus): void;
  notify(n: EventPayload<'app.notice'>): void;
  /** Lists read from Spotify become a draft in the import view, as a file's would. */
  draft(lists: SourcedList[], source: string): void;
  now?: () => number;
  /** How long the callback listener waits (five minutes). */
  callbackMs?: number;
  /** The callback listener (tests answer for the browser). */
  listen?: typeof listenOnce;
}

export interface Spotify {
  /** Loads what the secret store holds. Nothing is sent. */
  start(): Promise<void>;
  status(): SpotifyStatus;
  /** Opens the browser to sign in; the outcome arrives as a status change or a notice. */
  signIn(input: {
    clientId?: string | undefined;
    liked?: boolean | undefined;
  }): Promise<Result<Record<string, never>>>;
  cancelSignIn(): void;
  /** Copies the waiting sign-in's link to the clipboard, for when no browser opened (ADR-189). */
  copySignInLink(): Promise<Result<object>>;
  /** Forgets the Client ID and the tokens. */
  disconnect(): Promise<void>;
  /** The user's playlists, for the picker. */
  playlists(): Promise<Result<{ playlists: SpotifyPlaylist[] }>>;
  /** Reads the chosen playlists (and Liked Songs) into an import draft. */
  read(ids: readonly string[], liked: boolean): Promise<Result<Record<string, never>>>;
  /**
   * A linked playlist's songs read again (phase-3 §3.6), by its session's reference (ADR-183).
   * Nothing is told: the playlist's page shows what went wrong.
   */
  readList(ref: string): Promise<Result<ImportItem[]>>;
  stop(): void;
}

export function createSpotify(deps: SpotifyDeps): Spotify {
  const { http, secrets } = deps;
  const now = deps.now ?? Date.now;
  let saved: Saved | null = null;
  let tokens: Tokens | null = null;
  /** Spotify ended the session: shown until the user connects again or disconnects. */
  let expired = false;
  let waiting: Loopback | null = null;
  /** The authorize URL of the sign-in waiting, for when no browser opened (ADR-189). */
  let link = '';
  /** Each sign-in's number; a newer one, a cancel or a disconnect makes an older one stale. */
  let runs = 0;
  let refreshing: Promise<Result<string>> | null = null;
  /** No request before this: Spotify's Retry-After. */
  let pausedUntil = 0;
  let reading = false;
  /** The picker's last list: `read` names playlists from it. */
  let known = new Map<string, SpotifyPlaylist>();

  const connected = (): boolean => saved?.refresh != null;
  const status = (): SpotifyStatus => ({
    state: waiting ? 'waiting' : connected() ? 'connected' : expired ? 'expired' : 'off',
    user: connected() ? (saved?.user?.name ?? null) : null,
    liked: connected() && (saved?.scopes.includes(LIKED_SCOPE) ?? false),
    hasClientId: saved !== null,
    weakStorage: secrets.weak,
    secretsUnreadable: secrets.unreadable,
  });
  const publish = (): void => {
    deps.changed(status());
  };
  const remember = (s: Saved): void => {
    for (const v of [s.clientId, s.refresh]) if (v) redactValue(v);
  };
  /** Secret writes, one at a time in call order: a disconnect's delete lands after any write. */
  let writes: Promise<unknown> = Promise.resolve();
  function queued<T>(write: () => Promise<T>): Promise<T> {
    const next = writes.then(write);
    writes = next.catch(() => undefined);
    return next;
  }
  function store(s: Saved): Promise<Result<Record<string, never>>> {
    remember(s);
    return queued(() => secrets.set(SECRET, JSON.stringify(s)));
  }

  /** Spotify refused the session (`invalid_grant`): forget it once, say so once (ADR-184). */
  async function expire(): Promise<void> {
    if (!saved || !connected()) return;
    saved = { clientId: saved.clientId, refresh: null, scopes: [], user: null };
    tokens = null;
    expired = true;
    known = new Map();
    await store(saved);
    log.warn('Spotify ended the session; the user must connect again');
    publish();
    deps.notify({ level: 'warning', messageKey: 'notice.spotify.expired' });
  }

  const bearer =
    (access: string): Get =>
    (path, schema) =>
      http.json(
        {
          url: `${API}${path}`,
          purpose: 'spotify',
          headers: { authorization: `Bearer ${access}` },
        },
        schema,
      );

  async function refresh(): Promise<Result<string>> {
    const s = saved;
    if (!s?.refresh) return err('SPOTIFY_NOT_CONNECTED', 'error.spotify.notConnected');
    const r = await refreshTokens(
      http,
      s.clientId,
      tokens ?? { access: '', refresh: s.refresh, expiresAt: 0, scopes: s.scopes },
      now(),
    );
    if (saved !== s) return err('SPOTIFY_NOT_CONNECTED', 'error.spotify.notConnected');
    if (!r.ok) {
      if (r.error.code === 'SPOTIFY_REVOKED') await expire();
      return r;
    }
    redactValue(r.value.access);
    redactValue(r.value.refresh);
    tokens = r.value;
    // A new refresh token replaces the old one, which stops working.
    if (r.value.refresh !== s.refresh || r.value.scopes.join(' ') !== s.scopes.join(' ')) {
      saved = { ...s, refresh: r.value.refresh, scopes: r.value.scopes };
      await store(saved);
    }
    return ok(r.value.access);
  }

  /** The access token, refreshed when it is about to expire or `force`d; one refresh at a time. */
  function access(force: boolean): Promise<Result<string>> {
    if (!force && tokens && tokens.expiresAt - EARLY_MS > now())
      return Promise.resolve(ok(tokens.access));
    refreshing ??= refresh().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  const rateLimited = (): Result<never> => err('SPOTIFY_RATE_LIMITED', 'error.spotify.rateLimited');

  /**
   * A GET with the session's token. A 401 refreshes once and asks once more; a second 401 ends
   * the session, so nothing loops. A 429 past the net client's own wait pauses every request
   * until Retry-After has passed.
   */
  const authed: Get = async (path, schema) => {
    let tok = await access(false);
    if (!tok.ok) return tok;
    let r = await bearer(tok.value)(path, schema);
    if (!r.ok && r.error.status === 401) {
      tok = await access(true);
      if (!tok.ok) return tok;
      r = await bearer(tok.value)(path, schema);
      if (!r.ok && r.error.status === 401) {
        await expire();
        return err('SPOTIFY_REVOKED', 'error.spotify.revoked');
      }
    }
    return r;
  };
  const get: Get = async (path, schema) => {
    if (now() < pausedUntil) return rateLimited();
    const r = await authed(path, schema);
    // From the API or the token endpoint alike.
    if (!r.ok && r.error.code === 'NET_RATE_LIMITED') {
      pausedUntil = now() + (r.error.retryAfterMs ?? DEFAULT_PAUSE_MS);
      return rateLimited();
    }
    return r;
  };

  /** A failure as the user should read it; told as a notice too. */
  function fail(e: NetError | AppError): Result<never> {
    const status = 'status' in e ? e.status : undefined;
    const messageKey =
      e.code === 'NET_OFFLINE' || e.code.startsWith('SPOTIFY_')
        ? e.messageKey
        : status === 403
          ? 'error.spotify.notListed'
          : 'error.spotify.unreachable';
    // `expire` has already said so.
    if (e.code !== 'SPOTIFY_REVOKED') deps.notify({ level: 'error', messageKey });
    return err(e.code, messageKey);
  }

  /** The browser's answer, then tokens, then the account; what went wrong, as a notice key. */
  async function complete(
    run: number,
    lb: Loopback,
    clientId: string,
    verifier: string,
  ): Promise<void> {
    const stale = (): boolean => run !== runs;
    const problem = await (async (): Promise<string | null> => {
      const cb = await lb.result;
      if (!cb.ok) return cb.error.code === 'LOOPBACK_TIMEOUT' ? 'notice.spotify.timeout' : null;
      const refusal = cb.value.get('error');
      if (refusal !== null)
        return refusal === 'access_denied' ? 'notice.spotify.denied' : 'notice.spotify.failed';
      const code = cb.value.get('code');
      if (!code) return 'notice.spotify.failed';
      redactValue(code);
      const tok = await exchangeCode(http, {
        clientId,
        code,
        redirectUri: lb.redirectUri,
        verifier,
        now: now(),
      });
      if (stale()) return null;
      if (!tok.ok)
        return tok.error.code === 'NET_OFFLINE' ? 'error.net.offline' : 'notice.spotify.failed';
      redactValue(tok.value.access);
      redactValue(tok.value.refresh);
      const user = await me(bearer(tok.value.access));
      if (stale()) return null;
      // A 403 here: the account isn't on the app's user list in the dashboard (ADR-185).
      if (!user.ok)
        return user.error.status === 403 ? 'notice.spotify.notListed' : 'notice.spotify.failed';
      const next = {
        clientId,
        refresh: tok.value.refresh,
        scopes: tok.value.scopes,
        user: user.value,
      };
      const stored = await store(next);
      // Canceled while writing: put back what the user has now.
      if (stale()) {
        await (saved ? store(saved) : queued(() => secrets.delete(SECRET)));
        return null;
      }
      if (!stored.ok) return stored.error.messageKey;
      saved = next;
      tokens = tok.value;
      expired = false;
      pausedUntil = 0;
      return null;
    })();
    if (stale()) return;
    waiting = null;
    publish();
    if (problem) deps.notify({ level: 'warning', messageKey: problem });
  }

  function cancelSignIn(): void {
    runs++;
    const w = waiting;
    waiting = null;
    w?.close();
  }

  return {
    async start() {
      const raw = await secrets.get(SECRET);
      if (raw !== undefined) {
        try {
          saved = SavedSchema.parse(JSON.parse(raw));
          remember(saved);
        } catch {
          log.warn('the stored Spotify connection is unreadable; connect again');
        }
      }
      publish();
    },
    status,
    async signIn(input) {
      const clientId = (input.clientId ?? saved?.clientId ?? '').trim().toLowerCase();
      if (!CLIENT_ID.test(clientId)) return err('SPOTIFY_BAD_CLIENT_ID', 'error.spotify.clientId');
      if (deps.isOffline()) return err('NET_OFFLINE', 'error.net.offline');
      redactValue(clientId);
      cancelSignIn();
      const run = runs;
      const state = randomBytes(16).toString('base64url');
      const { verifier, challenge } = pkce();
      const lb = await (deps.listen ?? listenOnce)({
        state,
        page: t('spotify.callback'),
        timeoutMs: deps.callbackMs ?? CALLBACK_TTL_MS,
      });
      if (!lb.ok) return lb;
      if (run !== runs) {
        lb.value.close();
        return err('SPOTIFY_CANCELED', 'error.spotify.canceled');
      }
      waiting = lb.value;
      publish();
      const scopes = [...SCOPES, ...(input.liked ? [LIKED_SCOPE] : [])];
      link = authorizeUrl({
        clientId,
        redirectUri: lb.value.redirectUri,
        state,
        challenge,
        scopes,
      });
      deps.openExternal(link);
      void complete(run, lb.value, clientId, verifier);
      return ok({});
    },
    cancelSignIn() {
      cancelSignIn();
      publish();
    },
    async copySignInLink() {
      if (waiting === null) return err('SPOTIFY_NOT_WAITING', 'error.spotify.notWaiting');
      await deps.copy(link);
      deps.notify({ level: 'info', messageKey: 'notice.spotify.linkCopied' });
      return ok({});
    },
    async disconnect() {
      cancelSignIn();
      saved = null;
      tokens = null;
      expired = false;
      known = new Map();
      const r = await queued(() => secrets.delete(SECRET));
      publish();
      deps.notify(
        r.ok
          ? { level: 'info', messageKey: 'notice.spotify.disconnected' }
          : { level: 'warning', messageKey: 'notice.secrets.notForgotten' },
      );
    },
    async playlists() {
      if (!connected()) return err('SPOTIFY_NOT_CONNECTED', 'error.spotify.notConnected');
      const r = await playlists(get);
      if (!r.ok) return fail(r.error);
      known = new Map(r.value.map((p) => [p.id, p]));
      return ok({ playlists: r.value });
    },
    async read(ids, liked) {
      if (!connected() || !saved)
        return fail({ code: 'SPOTIFY_NOT_CONNECTED', messageKey: 'error.spotify.notConnected' });
      if (reading) return err('SPOTIFY_BUSY', 'error.spotify.busy');
      reading = true;
      try {
        const lists: SourcedList[] = [];
        const unreadable: string[] = [];
        // A draft holds what a file may (ADR-150): playlists past the total are left out, named.
        const left: string[] = [];
        let room = FILE_ITEMS_MAX;
        for (const id of ids) {
          const p = known.get(id);
          if (!p) continue;
          if (room <= 0) {
            left.push(p.name);
            continue;
          }
          // Spotify's own playlists answer 404 on this tier (ADR-186): not even asked.
          if (p.spotifyOwned) {
            unreadable.push(p.name);
            continue;
          }
          const r = await playlistSongs(get, id);
          if (!r.ok && r.error.code === 'SPOTIFY_UNREADABLE') {
            unreadable.push(p.name);
            continue;
          }
          if (!r.ok) return fail(r.error);
          room -= r.value.items.length;
          if (room < 0) {
            left.push(p.name);
            continue;
          }
          lists.push({ name: p.name, liked: false, ...r.value, ref: `spotify:playlist:${id}` });
        }
        if (liked && room <= 0) left.push(t('spotify.liked'));
        else if (liked) {
          if (!saved.scopes.includes(LIKED_SCOPE))
            return fail({ code: 'SPOTIFY_NO_LIKED', messageKey: 'error.spotify.noLiked' });
          const r = await likedSongs(get);
          if (!r.ok) return fail(r.error);
          const user = saved.user?.id ?? '';
          if (room >= r.value.items.length)
            lists.push({
              name: null,
              liked: true,
              ...r.value,
              ref: `spotify:user:${user}:collection`,
            });
          else left.push(t('spotify.liked'));
        }
        const names = (l: string[]): string => l.map((n) => `“${n}”`).join(', ');
        if (unreadable.length > 0)
          deps.notify({
            level: 'warning',
            messageKey: 'notice.spotify.unreadable',
            params: { count: unreadable.length, names: names(unreadable) },
          });
        if (left.length > 0)
          deps.notify({
            level: 'warning',
            messageKey: 'notice.spotify.full',
            params: { count: left.length, names: names(left) },
          });
        if (lists.length > 0) deps.draft(lists, saved.user?.name ?? '');
        return ok({});
      } finally {
        reading = false;
      }
    },
    async readList(ref) {
      const s = saved;
      if (!connected() || !s) return err('SPOTIFY_NOT_CONNECTED', 'error.spotify.notConnected');
      const id = /^spotify:playlist:([A-Za-z0-9]{1,64})$/u.exec(ref)?.[1];
      const owner = /^spotify:user:([^:\s]{1,200}):collection$/u.exec(ref)?.[1];
      // Liked Songs are the account's own: another account's sign-in can't read them.
      if (owner !== undefined && owner !== s.user?.id)
        return err('SPOTIFY_OTHER_ACCOUNT', 'error.linked.otherAccount');
      if (owner !== undefined && !s.scopes.includes(LIKED_SCOPE))
        return err('SPOTIFY_NO_LIKED', 'error.spotify.noLiked');
      if (owner === undefined && id === undefined)
        return err('SPOTIFY_UNREADABLE', 'error.spotify.unreadable');
      const r = id === undefined ? await likedSongs(get) : await playlistSongs(get, id);
      if (!r.ok) return err(r.error.code, r.error.messageKey);
      // A list cut at ITEMS_MAX would read as its oldest songs removed (ADR-211).
      if (r.value.items.length + r.value.skipped > ITEMS_MAX)
        return err('LINK_TOO_LONG', 'error.linked.tooLong');
      return ok(r.value.items);
    },
    stop() {
      cancelSignIn();
    },
  };
}
