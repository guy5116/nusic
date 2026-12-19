// Scrobbling (phase-4 §4.9, ADR-300 to ADR-305). Off until the user connects a service with their
// own credentials, which live only in the secret store. A listen that meets the scrobble rule is
// queued in `scrobble_queue` in the same transaction that records it, for each service turned on;
// a row is deleted only once the service has taken it, so nothing is lost across restarts or
// outages, and one sender per service means nothing is sent twice by Nusic.
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import {
  isScrobble,
  MBID,
  SCROBBLE_SERVICES,
  ScrobbleSchema,
  type Scrobble,
  type ScrobbleService,
  type ScrobbleState,
  type ScrobbleStatus,
  type SignIn,
} from '../../shared/scrobble';
import type { NetClient } from '../net/client';
import type { Listen } from '../player/listens';
import { logger, redactValue } from '../util/logger';
import * as lastfm from './lastfm';
import * as listenbrainz from './listenbrainz';
import type { SendOutcome } from './send';

const log = logger('scrobble');

/** One request a second at most, per service (ListenBrainz asks for it). */
export const SPACING_MS = 1_000;
/** Waits after failures double from this, up to the cap. */
export const BACKOFF_MS = 30_000;
export const BACKOFF_CAP_MS = 30 * 60_000;
/** Scrobbles Last.fm ignored for the daily limit wait this long. */
export const DAILY_LIMIT_WAIT_MS = 60 * 60_000;
/** Last.fm sign-in: how often to ask whether the user allowed access, and for how long. */
export const SIGN_IN_POLL_MS = 3_000;
export const SIGN_IN_TIMEOUT_MS = 3 * 60_000;

const CredsSchema = {
  listenbrainz: z.object({ token: z.string().min(1), user: z.string() }),
  lastfm: z.object({
    apiKey: z.string().min(1),
    secret: z.string().min(1),
    session: z.string().min(1),
    user: z.string(),
  }),
};
export type Creds = { [S in ScrobbleService]: z.output<(typeof CredsSchema)[S]> };
const secretName = (s: ScrobbleService): string => `scrobble.${s}`;
const BATCH: Record<ScrobbleService, number> = {
  listenbrainz: listenbrainz.LISTENBRAINZ_BATCH,
  lastfm: lastfm.LASTFM_BATCH,
};

export interface SecretsLike {
  readonly weak: boolean;
  readonly unreadable: boolean;
  get(name: string): Promise<string | undefined>;
  set(name: string, value: string): Promise<Result<Record<string, never>>>;
  delete(name: string): Promise<Result<Record<string, never>>>;
}

export interface ScrobblerDeps {
  sqlite: Database.Database;
  http: Pick<NetClient, 'request' | 'json'>;
  secrets: SecretsLike;
  /** The service's setting (`scrobble.listenbrainz`, `scrobble.lastfm`). */
  enabled(s: ScrobbleService): boolean;
  setEnabled(s: ScrobbleService, on: boolean): void;
  /** Opens a page in the user's browser (Last.fm sign-in). */
  openExternal(url: string): void;
  changed(status: ScrobbleStatus): void;
  notify(n: EventPayload<'app.notice'>): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Runs `fn` after `ms`; returns a cancel. */
  schedule?: (ms: number, fn: () => void) => () => void;
}

export interface Scrobbler {
  /** Loads the stored credentials and sends what waits. */
  start(): Promise<void>;
  /** In the listen's transaction: queues it for every service turned on, if it counts. */
  recorded(l: Listen): void;
  /** A setting or the network changed: send what is due. */
  kick(): void;
  status(): ScrobbleStatus;
  signIn(input: SignIn): Promise<Result<Record<string, never>>>;
  disconnect(s: ScrobbleService): Promise<void>;
  /** Stops waiting for the Last.fm sign-in; what was connected before stays as it was. */
  cancelSignIn(): void;
  /** Stops timers and sign-in; the queue stays for the next start. */
  stop(): void;
  /** Resolves when no send is running (tests). */
  idle(): Promise<void>;
  /** The stored connection, for the import sources that read with it (3.5, ADR-192). */
  credentials<S extends ScrobbleService>(s: S): Creds[S] | null;
}

interface Row {
  id: number;
  payload_json: string;
  attempts: number;
}

interface ServiceState {
  creds: Creds[ScrobbleService] | null;
  rejected: boolean;
  problem: ScrobbleState['problem'];
  /** No sending before this (backoff after a failure). */
  retryAt: number;
  backoff: number;
  lastRequest: number;
  sending: Promise<void> | null;
  wake: (() => void) | null;
}

export function createScrobbler(deps: ScrobblerDeps): Scrobbler {
  const db = deps.sqlite;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const schedule =
    deps.schedule ??
    ((ms: number, fn: () => void) => {
      const t = setTimeout(fn, ms);
      return () => {
        clearTimeout(t);
      };
    });
  const svc = Object.fromEntries(
    SCROBBLE_SERVICES.map((s): [ScrobbleService, ServiceState] => [
      s,
      {
        creds: null,
        rejected: false,
        problem: null,
        retryAt: 0,
        backoff: 0,
        lastRequest: -Infinity,
        sending: null,
        wake: null,
      },
    ]),
  ) as Record<ScrobbleService, ServiceState>;
  /** The Last.fm sign-in waiting for the browser; a new one or a disconnect ends it. */
  let signInRun = 0;
  let waiting = false;
  /** Cancels the wait before the next ask; the sign-in then never resumes. */
  let cancelPoll = (): void => undefined;
  let stopped = false;

  const meta = db.prepare(
    `SELECT t.title, t.duration_ms AS durationMs, t.track_no AS trackNo,
       t.mb_recording_id AS mbid, t.isrc, al.title AS album, r.name AS albumArtist
     FROM tracks t LEFT JOIN albums al ON al.id = t.album_id
       LEFT JOIN artists r ON r.id = al.album_artist_id
     WHERE t.id = ?`,
  );
  const credits = db.prepare(
    `SELECT a.name, ta.role FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
     WHERE ta.track_id = ? AND ta.role != 'remixer' ORDER BY ta.position`,
  );
  const insert = db.prepare(
    'INSERT INTO scrobble_queue (service, payload_json, created_at) VALUES (?, ?, ?)',
  );
  const due = db.prepare(
    `SELECT id, payload_json, attempts FROM scrobble_queue
     WHERE service = ? AND next_attempt_at <= ? ORDER BY id LIMIT ?`,
  );
  const nextDue = db
    .prepare('SELECT min(next_attempt_at) FROM scrobble_queue WHERE service = ?')
    .pluck();
  const pending = db.prepare('SELECT count(*) FROM scrobble_queue WHERE service = ?').pluck();
  const remove = db.prepare(
    'DELETE FROM scrobble_queue WHERE id IN (SELECT value FROM json_each(?))',
  );
  const holdBack = db.prepare(
    `UPDATE scrobble_queue SET next_attempt_at = ?, attempts = attempts + ?
     WHERE id IN (SELECT value FROM json_each(?))`,
  );
  const dropAll = db.prepare('DELETE FROM scrobble_queue WHERE service = ?');

  /** "A & B feat. C": the credit as tags write it, which both services read. */
  function artistOf(trackId: number): string {
    const rows = credits.all(trackId) as { name: string; role: string }[];
    const names = (role: string): string[] =>
      rows.filter((r) => r.role === role).map((r) => r.name);
    const featured = names('featured');
    return `${names('primary').join(' & ')}${featured.length ? ` feat. ${featured.join(', ')}` : ''}`;
  }

  function scrobbleOf(l: Listen): Scrobble | null {
    type Meta = {
      title: string | null;
      durationMs: number | null;
      trackNo: number | null;
      mbid: string | null;
      isrc: string | null;
      album: string | null;
      albumArtist: string | null;
    };
    const m = meta.get(l.trackId) as Meta | undefined;
    if (!m || !isScrobble(l.msListened, m.durationMs)) return null;
    // Optional fields the library has in a shape the services don't take are left out.
    const s = ScrobbleSchema.safeParse({
      at: l.startedAt,
      title: m.title,
      artist: artistOf(l.trackId),
      album: m.album || null,
      albumArtist: m.albumArtist || null,
      durationMs: m.durationMs,
      trackNo: m.trackNo !== null && m.trackNo > 0 ? m.trackNo : null,
      mbid: m.mbid !== null && MBID.test(m.mbid) ? m.mbid : null,
      isrc: m.isrc && m.isrc.length <= 20 ? m.isrc : null,
    });
    return s.success ? s.data : null; // no title or no artist: neither service takes it
  }

  function state(s: ScrobbleService): ScrobbleState {
    const v = svc[s];
    return {
      service: s,
      state:
        s === 'lastfm' && waiting
          ? 'waiting'
          : v.creds === null
            ? 'off'
            : v.rejected
              ? 'rejected'
              : 'connected',
      user: v.creds?.user ?? null,
      pending: pending.get(s) as number,
      problem: v.problem,
    };
  }
  const status = (): ScrobbleStatus => ({
    services: SCROBBLE_SERVICES.map(state),
    weakStorage: deps.secrets.weak,
    secretsUnreadable: deps.secrets.unreadable,
  });
  const publish = (): void => {
    deps.changed(status());
  };

  const ready = (s: ScrobbleService): boolean =>
    !stopped && deps.enabled(s) && svc[s].creds !== null && !svc[s].rejected;

  async function send(s: ScrobbleService, batch: Scrobble[]): Promise<SendOutcome> {
    const c = svc[s].creds;
    if (!c) return { kind: 'auth' };
    if ('token' in c) return listenbrainz.submitListens(deps.http, c.token, batch);
    return lastfm.scrobble(deps.http, c, c.session, batch);
  }

  /** Applies a send's outcome to the rows sent; false stops this round. */
  function settle(s: ScrobbleService, rows: Row[], out: SendOutcome): boolean {
    const v = svc[s];
    const ids = (rs: Row[]): string => JSON.stringify(rs.map((r) => r.id));
    switch (out.kind) {
      case 'sent': {
        const held = rows.filter((_, i) => out.retry.includes(i));
        db.transaction(() => {
          remove.run(ids(rows.filter((r) => !held.includes(r))));
          if (held.length) holdBack.run(now() + DAILY_LIMIT_WAIT_MS, 0, ids(held));
        })();
        v.problem = null;
        v.backoff = 0;
        return true;
      }
      case 'refused':
        // A batch is sent again one by one; a single scrobble refused as it is goes.
        if (rows.length === 1) {
          log.warn(`${s} refused a scrobble; dropped it`);
          remove.run(ids(rows));
        } else holdBack.run(0, 1, ids(rows));
        return true;
      case 'auth':
        v.rejected = true;
        log.warn(`${s} refused the stored credentials`);
        deps.notify({ level: 'warning', messageKey: `notice.scrobble.${s}.rejected` });
        return false;
      case 'later':
        if (!out.offline) {
          v.problem = out.rateLimited ? 'rateLimited' : 'unreachable';
          v.backoff = Math.min(BACKOFF_CAP_MS, v.backoff ? v.backoff * 2 : BACKOFF_MS);
          v.retryAt = now() + Math.max(v.backoff, out.retryAfterMs ?? 0);
        }
        return false;
    }
  }

  async function round(s: ScrobbleService): Promise<void> {
    const v = svc[s];
    while (ready(s) && now() >= v.retryAt) {
      const rows = due.all(s, now(), BATCH[s]) as Row[];
      const first = rows[0];
      if (!first) break;
      // After a refusal, each of the batch's scrobbles goes alone, so one bad one can't hold
      // back the rest.
      const batch = first.attempts > 0 ? [first] : rows.filter((r) => r.attempts === 0);
      const read = batch.map((r) => {
        try {
          return ScrobbleSchema.parse(JSON.parse(r.payload_json));
        } catch {
          return null;
        }
      });
      const unreadable = batch.filter((_, i) => read[i] === null);
      if (unreadable.length) {
        log.warn(`dropped ${String(unreadable.length)} unreadable queued scrobbles`);
        remove.run(JSON.stringify(unreadable.map((r) => r.id)));
        continue;
      }
      const wait = v.lastRequest + SPACING_MS - now();
      if (wait > 0) await sleep(wait);
      if (!ready(s)) break;
      v.lastRequest = now();
      const out = await send(
        s,
        read.filter((x) => x !== null),
      );
      // A disconnect while this was out dropped the rows; nothing is left to settle.
      if (svc[s].creds === null) break;
      if (!settle(s, batch, out)) break;
    }
  }

  /** Sends what is due, then sleeps until the next row or retry is due. */
  function flush(s: ScrobbleService): Promise<void> {
    const v = svc[s];
    if (v.sending) return v.sending;
    v.wake?.();
    v.wake = null;
    v.sending = round(s)
      .catch((e: unknown) => {
        log.error(`${s} send failed`, e);
      })
      .finally(() => {
        v.sending = null;
        publish();
        if (!ready(s)) return;
        const next = Math.max(v.retryAt, (nextDue.get(s) as number | null) ?? Infinity);
        if (Number.isFinite(next) && next > now())
          v.wake = schedule(next - now(), () => {
            v.wake = null;
            void flush(s);
          });
      });
    return v.sending;
  }

  function kick(): void {
    for (const s of SCROBBLE_SERVICES) void flush(s);
  }

  async function store<S extends ScrobbleService>(
    s: S,
    creds: Creds[S],
  ): Promise<Result<Record<string, never>>> {
    for (const value of Object.values(creds)) redactValue(value);
    const saved = await deps.secrets.set(secretName(s), JSON.stringify(creds));
    if (!saved.ok) return saved;
    const v = svc[s];
    v.creds = creds;
    v.rejected = false;
    v.problem = null;
    v.retryAt = 0;
    v.backoff = 0;
    // Connecting signs in; only the switch sends (ADR-197).
    publish();
    kick();
    return ok({});
  }

  /** Asks Last.fm, every few seconds, whether the user has allowed the token yet. */
  async function awaitSession(run: number, key: lastfm.LastfmKey, token: string): Promise<void> {
    const until = now() + SIGN_IN_TIMEOUT_MS;
    let problem: string | null = 'notice.scrobble.lastfm.timeout';
    while (run === signInRun && now() < until) {
      await new Promise<void>((resolve) => {
        cancelPoll = schedule(SIGN_IN_POLL_MS, resolve);
      });
      if (run !== signInRun) return;
      const r = await lastfm.getSession(deps.http, key, token);
      if (run !== signInRun) return;
      if (r.ok) {
        waiting = false;
        const stored = await store('lastfm', { ...key, session: r.value.key, user: r.value.name });
        problem = stored.ok ? null : stored.error.messageKey;
        break;
      }
      if (r.error.code !== 'SCROBBLE_NOT_YET' && r.error.code !== 'NET_FAILED') {
        problem = r.error.messageKey;
        break;
      }
    }
    if (run !== signInRun) return;
    waiting = false;
    publish();
    if (problem) deps.notify({ level: 'warning', messageKey: problem });
  }

  return {
    async start() {
      for (const s of SCROBBLE_SERVICES) {
        const raw = await deps.secrets.get(secretName(s));
        if (raw === undefined) continue;
        try {
          const creds = CredsSchema[s].parse(JSON.parse(raw));
          for (const value of Object.values(creds)) redactValue(value);
          svc[s].creds = creds;
        } catch {
          log.warn(`stored ${s} credentials are unreadable; connect again`);
        }
      }
      publish();
      kick();
    },
    recorded(l) {
      const on = SCROBBLE_SERVICES.filter((s) => deps.enabled(s) && svc[s].creds !== null);
      if (!on.length) return;
      const s = scrobbleOf(l);
      if (!s) return;
      const payload = JSON.stringify(s);
      for (const service of on) insert.run(service, payload, now());
      // After the transaction that called this has committed.
      queueMicrotask(kick);
    },
    kick,
    status,
    async signIn(input) {
      if (input.service === 'listenbrainz') {
        redactValue(input.token);
        const user = await listenbrainz.validateToken(deps.http, input.token);
        if (!user.ok) return user;
        return store('listenbrainz', { token: input.token, user: user.value });
      }
      const key = { apiKey: input.apiKey.toLowerCase(), secret: input.secret.toLowerCase() };
      for (const value of Object.values(key)) redactValue(value);
      const run = ++signInRun;
      const token = await lastfm.getToken(deps.http, key);
      if (run !== signInRun) return err('SCROBBLE_CANCELED', 'error.scrobble.canceled');
      if (!token.ok) return token;
      redactValue(token.value);
      waiting = true;
      publish();
      deps.openExternal(lastfm.authUrl(key.apiKey, token.value));
      void awaitSession(run, key, token.value);
      return ok({});
    },
    cancelSignIn() {
      signInRun++;
      cancelPoll();
      waiting = false;
      publish();
    },
    async disconnect(s) {
      if (s === 'lastfm') {
        signInRun++;
        cancelPoll();
        waiting = false;
      }
      const v = svc[s];
      v.wake?.();
      v.wake = null;
      v.creds = null;
      v.rejected = false;
      v.problem = null;
      const dropped = dropAll.run(s).changes;
      deps.setEnabled(s, false);
      const r = await deps.secrets.delete(secretName(s));
      publish();
      deps.notify(
        r.ok
          ? {
              level: 'info',
              messageKey: `notice.scrobble.${s}.disconnected`,
              params: { count: dropped },
            }
          : { level: 'warning', messageKey: 'notice.secrets.notForgotten' },
      );
    },
    stop() {
      stopped = true;
      signInRun++;
      cancelPoll();
      for (const s of SCROBBLE_SERVICES) svc[s].wake?.();
    },
    async idle() {
      for (const s of SCROBBLE_SERVICES) await svc[s].sending;
    },
    credentials: <S extends ScrobbleService>(s: S) => svc[s].creds as Creds[S] | null,
  };
}
