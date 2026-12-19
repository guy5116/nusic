// Scrobbling against fake ListenBrainz and Last.fm servers (phase-4 §4.9, ADR-300 to ADR-305):
// the scrobble rule, the queue across restarts and outages, refusals, and the contracts of both
// APIs (request shapes, signatures, recorded answers). Nothing here reaches a real host.
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import { err, ok } from '../../shared/result';
import { isScrobble, type ScrobbleService, type ScrobbleStatus } from '../../shared/scrobble';
import { openDatabase } from '../db/database';
import { LibraryRepo } from '../library/repo';
import { createNetClient, type TransportRequest } from '../net/client';
import type { Listen } from '../player/listens';
import { addLogSink } from '../util/logger';
import { sign } from './lastfm';
import { createScrobbler, SIGN_IN_POLL_MS, type Scrobbler, type SecretsLike } from './service';

const TOKEN = '6d1c9a0e-2b7f-4c3a-9e15-0f2a7c4d8b31';
const API_KEY = '0123456789abcdef0123456789abcdef';
const SECRET = 'fedcba9876543210fedcba9876543210';
const SESSION = 'd580d57f32848f5dcf574d1ce18d78b2';
const LB = 'https://api.listenbrainz.org/1';
const LF = 'https://ws.audioscrobbler.com/2.0/';

type Reply = { status: number; body?: unknown };
type Handler = (req: TransportRequest, body: string) => Reply;

describe('isScrobble', () => {
  it('needs a track over 30 s, heard for half of it or 4 minutes', () => {
    expect(isScrobble(100_000, 200_000)).toBe(true);
    expect(isScrobble(99_999, 200_000)).toBe(false);
    expect(isScrobble(240_000, 3_600_000)).toBe(true);
    expect(isScrobble(239_999, 3_600_000)).toBe(false);
    expect(isScrobble(30_000, 30_000)).toBe(false); // not over 30 s
    expect(isScrobble(16_000, 31_000)).toBe(true);
    expect(isScrobble(600_000, null)).toBe(false);
  });
});

describe('the scrobbler', () => {
  let dir: string;
  let db: Database.Database;
  let ids: number[];
  let clock: number;
  let offline: boolean;
  let handler: Handler;
  let requests: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: string;
    status?: number;
  }[];
  let timers: { at: number; fn: () => void }[];
  let settings: Record<ScrobbleService, boolean>;
  let store: Map<string, string>;
  let deleteFails = false;
  let notices: string[];
  let opened: string[];
  let statuses: ScrobbleStatus[];
  let logs: string[];
  let s: Scrobbler;

  const secrets: SecretsLike = {
    weak: false,
    unreadable: false,
    get: (name) => Promise.resolve(store.get(name)),
    set: (name, value) => {
      store.set(name, value);
      return Promise.resolve(ok({}));
    },
    delete: (name) => {
      if (deleteFails)
        return Promise.resolve(err('SECRETS_WRITE_FAILED', 'error.secrets.writeFailed'));
      store.delete(name);
      return Promise.resolve(ok({}));
    },
  };
  const make = (): Scrobbler => {
    const http = createNetClient({
      transport: (req) => {
        const body = req.body ? new TextDecoder().decode(req.body) : '';
        const r = handler(req, body);
        requests.push({
          url: req.url,
          method: req.method,
          headers: req.headers,
          body,
          status: r.status,
        });
        return Promise.resolve({
          status: r.status,
          headers: { 'content-type': 'application/json' },
          body: (async function* () {
            await Promise.resolve();
            if (r.body !== undefined) yield new TextEncoder().encode(JSON.stringify(r.body));
          })(),
        });
      },
      isOffline: () => offline,
      sleep: () => Promise.resolve(),
    });
    return createScrobbler({
      sqlite: db,
      http,
      secrets,
      enabled: (svc) => settings[svc],
      setEnabled: (svc, on) => {
        settings[svc] = on;
      },
      openExternal: (url) => opened.push(url),
      changed: (st) => statuses.push(st),
      notify: (n) => notices.push(n.messageKey),
      now: () => clock,
      sleep: (ms) => {
        clock += ms;
        return Promise.resolve();
      },
      schedule: (ms, fn) => {
        const t = { at: clock + ms, fn };
        timers.push(t);
        return () => {
          timers = timers.filter((x) => x !== t);
        };
      },
    });
  };
  /** Records a listen of a track as the listening module does, in its transaction. */
  const listen = (trackId: number, msListened: number, startedAt = clock): void => {
    const l: Listen = { trackId, startedAt, msListened, completed: true, skipped: false };
    db.transaction(() => {
      s.recorded(l);
    })();
  };
  const queued = (svc?: ScrobbleService): number =>
    db
      .prepare('SELECT count(*) FROM scrobble_queue WHERE @svc IS NULL OR service = @svc')
      .pluck()
      .get({ svc: svc ?? null }) as number;
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 0));
      await s.idle();
    }
  };
  /** Runs the timers due by `ms` from now. */
  const advance = async (ms: number): Promise<void> => {
    clock += ms;
    const due = timers.filter((t) => t.at <= clock);
    timers = timers.filter((t) => t.at > clock);
    for (const t of due) t.fn();
    await settle();
  };
  /** The batches ListenBrainz took. */
  const lbListens = () =>
    requests
      .filter((r) => r.url === `${LB}/submit-listens` && r.status === 200)
      .map(
        (r) => JSON.parse(r.body) as { listen_type: string; payload: { listened_at: number }[] },
      );
  /** ListenBrainz as recorded: a valid token answers with its user, listens with `ok`. */
  const listenBrainz: Handler = (req) => {
    if (req.url === `${LB}/validate-token`)
      return req.headers.authorization === `Token ${TOKEN}`
        ? {
            status: 200,
            body: { code: 200, message: 'Token valid.', valid: true, user_name: 'rob' },
          }
        : { status: 200, body: { code: 200, message: 'Token invalid.', valid: false } };
    return { status: 200, body: { status: 'ok' } };
  };
  /** Connects ListenBrainz and, unless `on` is false, switches scrobbling on as the user would. */
  const signInLb = async (on = true): Promise<void> => {
    expect(await s.signIn({ service: 'listenbrainz', token: TOKEN })).toEqual(ok({}));
    await settle();
    if (!on) return;
    settings.listenbrainz = true;
    s.kick();
    await settle();
  };

  beforeEach(async () => {
    deleteFails = false;
    dir = mkdtempSync(join(tmpdir(), 'nusic-scrobble-'));
    const o = openDatabase({
      file: join(dir, 'library.sqlite'),
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    });
    if (!o.ok) throw new Error(o.error.code);
    db = o.value.sqlite;
    db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
    new LibraryRepo(db).applyBatch(1, planRecords(planLibrary(6)).slice(0, 6), 1);
    db.prepare('UPDATE tracks SET duration_ms = 200000').run();
    ids = db.prepare('SELECT id FROM tracks ORDER BY id').pluck().all() as number[];
    clock = 1_790_000_000_000;
    offline = false;
    handler = listenBrainz;
    requests = [];
    timers = [];
    settings = { listenbrainz: false, lastfm: false };
    store = new Map();
    notices = [];
    opened = [];
    statuses = [];
    logs = [];
    addLogSink((line) => logs.push(line));
    s = make();
    await s.start();
  });
  afterEach(() => {
    s.stop();
    // No credential ever reached a log line.
    const all = logs.join('\n');
    for (const secret of [TOKEN, API_KEY, SECRET, SESSION]) expect(all).not.toContain(secret);
  });

  it('queues and sends nothing while no service is connected', async () => {
    listen(ids[0] ?? 0, 150_000);
    settings.listenbrainz = true; // on, but never connected
    listen(ids[0] ?? 0, 150_000);
    await settle();
    expect(queued()).toBe(0);
    expect(requests).toEqual([]);
    expect(s.status().services.map((x) => x.state)).toEqual(['off', 'off']);
  });

  it('ListenBrainz: checks the token, keeps it only in the secret store, and turns the service on', async () => {
    expect(await s.signIn({ service: 'listenbrainz', token: 'not-the-token' })).toMatchObject({
      ok: false,
      error: { code: 'SCROBBLE_BAD_TOKEN' },
    });
    expect(settings.listenbrainz).toBe(false);
    await signInLb(false);
    const [check] = requests;
    expect(check).toMatchObject({ url: `${LB}/validate-token`, method: 'GET' });
    expect(check?.url).not.toContain(TOKEN);
    expect(JSON.parse(store.get('scrobble.listenbrainz') ?? '')).toEqual({
      token: TOKEN,
      user: 'rob',
    });
    // Connecting signs in only; scrobbling waits for its switch (ADR-197).
    expect(settings.listenbrainz).toBe(false);
    expect(s.status().services[0]).toMatchObject({ state: 'connected', user: 'rob', pending: 0 });
    expect(JSON.stringify(statuses)).not.toContain(TOKEN);
  });

  it('sends a listen that meets the rule, as ListenBrainz takes it', async () => {
    await signInLb();
    requests = [];
    const id = ids[0] ?? 0;
    listen(id, 99_000); // under half of 200 s
    listen(id, 100_000, clock - 5_000);
    await settle();
    expect(queued()).toBe(0);
    const [req] = requests;
    expect(req).toMatchObject({ url: `${LB}/submit-listens`, method: 'POST' });
    expect(req?.headers.authorization).toBe(`Token ${TOKEN}`);
    expect(req?.headers['content-type']).toBe('application/json');
    const t = db
      .prepare(
        `SELECT t.title, al.title AS album, t.track_no AS trackNo FROM tracks t
         LEFT JOIN albums al ON al.id = t.album_id WHERE t.id = ?`,
      )
      .get(id) as { title: string; album: string; trackNo: number | null };
    const sent = JSON.parse(req?.body ?? '') as {
      listen_type: string;
      payload: { listened_at: number; track_metadata: Record<string, unknown> }[];
    };
    expect(sent.listen_type).toBe('single');
    expect(sent.payload).toHaveLength(1);
    const [p] = sent.payload;
    expect(p?.listened_at).toBe(Math.floor((clock - 5_000) / 1000));
    expect(p?.track_metadata).toMatchObject({
      track_name: t.title,
      release_name: t.album,
      additional_info: {
        submission_client: 'Nusic',
        media_player: 'Nusic',
        duration_ms: 200_000,
        ...(t.trackNo === null ? {} : { tracknumber: t.trackNo }),
      },
    });
    expect(typeof p?.track_metadata.artist_name).toBe('string');
  });

  it('never loses or duplicates a scrobble across restarts and outages', async () => {
    await signInLb();
    requests = [];
    offline = true;
    for (let i = 0; i < 3; i++) listen(ids[i] ?? 0, 150_000, clock + i * 1000);
    await settle();
    expect(queued()).toBe(3);
    expect(requests).toEqual([]);

    // Quit while offline; the next start, online, sends the three in one batch.
    s.stop();
    offline = false;
    s = make();
    await s.start();
    await settle();
    expect(queued()).toBe(0);
    expect(lbListens()).toHaveLength(1);
    expect(lbListens()[0]?.listen_type).toBe('import');
    const sent = () => lbListens().flatMap((b) => b.payload.map((p) => p.listened_at));
    expect(sent()).toHaveLength(3);

    // A server error keeps the next one; it goes, once, after the backoff.
    handler = () => ({ status: 503 });
    listen(ids[3] ?? 0, 150_000, clock + 10_000);
    await settle();
    expect(queued()).toBe(1);
    expect(s.status().services[0]?.problem).toBe('unreachable');
    // Quit before the retry: the row is still there for the next run.
    s.stop();
    handler = listenBrainz;
    s = make();
    await s.start();
    await settle();
    expect(queued()).toBe(0);
    expect(new Set(sent()).size).toBe(4);
    expect(sent()).toHaveLength(4);

    // Nothing left: another kick sends nothing.
    const before = requests.length;
    s.kick();
    await settle();
    expect(requests).toHaveLength(before);
  });

  it('after an outage waits out the backoff, then sends', async () => {
    await signInLb();
    requests = [];
    handler = () => ({ status: 500 });
    listen(ids[0] ?? 0, 150_000);
    await settle();
    const tries = requests.length;
    expect(tries).toBeGreaterThan(0);
    expect(timers).toHaveLength(1);
    handler = listenBrainz;
    await advance(10_000); // not yet
    expect(requests).toHaveLength(tries);
    await advance(30_000);
    expect(queued()).toBe(0);
    expect(s.status().services[0]?.problem).toBeNull();
  });

  it('sends a refused batch one by one, and drops only the scrobble refused alone', async () => {
    await signInLb();
    requests = [];
    offline = true;
    for (let i = 0; i < 3; i++) listen(ids[i] ?? 0, 150_000, clock + i * 1000);
    offline = false;
    const bad = Math.floor((clock + 1000) / 1000);
    handler = (req, body) => {
      const b = JSON.parse(body) as { payload: { listened_at: number }[] };
      return b.payload.length > 1 || b.payload[0]?.listened_at === bad
        ? { status: 400, body: { code: 400, error: 'Invalid listen' } }
        : listenBrainz(req, body);
    };
    s.kick();
    await settle();
    expect(queued()).toBe(0);
    const sizes = requests.map((r) => [
      (JSON.parse(r.body) as { payload: unknown[] }).payload.length,
      r.status,
    ]);
    expect(sizes).toEqual([
      [3, 400],
      [1, 200],
      [1, 400],
      [1, 200],
    ]);
  });

  it('stops sending when the service refuses the credentials, keeping the queue', async () => {
    await signInLb();
    handler = () => ({ status: 401 });
    listen(ids[0] ?? 0, 150_000);
    listen(ids[1] ?? 0, 150_000);
    await settle();
    expect(queued()).toBe(2);
    expect(s.status().services[0]?.state).toBe('rejected');
    expect(notices).toContain('notice.scrobble.listenbrainz.rejected');
    const before = requests.length;
    s.kick();
    await settle();
    expect(requests).toHaveLength(before);
  });

  it('pauses while its setting is off, and disconnecting forgets everything', async () => {
    await signInLb();
    requests = [];
    settings.listenbrainz = false;
    listen(ids[0] ?? 0, 150_000);
    await settle();
    expect(queued()).toBe(0); // off: not even queued
    settings.listenbrainz = true;
    offline = true;
    listen(ids[0] ?? 0, 150_000);
    await settle();
    expect(queued()).toBe(1);
    await s.disconnect('listenbrainz');
    expect(queued()).toBe(0);
    expect(store.has('scrobble.listenbrainz')).toBe(false);
    expect(settings.listenbrainz).toBe(false);
    expect(s.status().services[0]).toMatchObject({ state: 'off', user: null });
    expect(notices).toContain('notice.scrobble.listenbrainz.disconnected');
  });

  // The delete is a Result (ADR-581): a disconnect that left the sign-in on disk doesn't say done.
  it('a disconnect whose sign-in stays on disk says so', async () => {
    await signInLb();
    deleteFails = true;
    notices = [];
    await s.disconnect('listenbrainz');
    expect(notices).toEqual(['notice.secrets.notForgotten']);
  });

  describe('Last.fm', () => {
    /** The form fields of a request. */
    const form = (body: string): Record<string, string> =>
      Object.fromEntries(new URLSearchParams(body));
    let authorized: boolean;
    /** Last.fm as recorded: a token, then a session once the user allowed it, then scrobbles. */
    const lastFm: Handler = (_req, body) => {
      const f = form(body);
      // Every call is signed with the user's secret.
      const { api_sig: sig, ...rest } = f;
      if (sig !== sign(rest, SECRET))
        return { status: 403, body: { error: 13, message: 'Invalid method signature supplied' } };
      if (f.method === 'auth.getToken')
        return { status: 200, body: { token: 'tok-1234567890abcdef' } };
      if (f.method === 'auth.getSession')
        return authorized
          ? { status: 200, body: { session: { name: 'RJ', key: SESSION, subscriber: 0 } } }
          : {
              status: 403,
              body: {
                error: 14,
                message: 'Unauthorized Token - This token has not been authorized',
              },
            };
      if (f.method === 'track.scrobble') {
        if (f.sk !== SESSION)
          return { status: 200, body: { error: 9, message: 'Invalid session key' } };
        const n = Object.keys(f).filter((k) => k.startsWith('track[')).length;
        const item = (code: number) => ({
          artist: { corrected: '0', '#text': 'A' },
          ignoredMessage: { code: String(code), '#text': '' },
          track: { corrected: '0', '#text': 'T' },
          timestamp: '1',
        });
        const items = Array.from({ length: n }, (_, i) => item(i === 1 ? 5 : 0));
        return {
          status: 200,
          body: {
            scrobbles: {
              '@attr': { accepted: n - (n > 1 ? 1 : 0), ignored: n > 1 ? 1 : 0 },
              scrobble: n === 1 ? items[0] : items,
            },
          },
        };
      }
      return { status: 400, body: { error: 3, message: 'Invalid Method' } };
    };
    const signInLf = async (): Promise<void> => {
      expect(await s.signIn({ service: 'lastfm', apiKey: API_KEY, secret: SECRET })).toEqual(
        ok({}),
      );
      expect(s.status().services[1]?.state).toBe('waiting');
      await settle();
    };

    beforeEach(() => {
      handler = lastFm;
      authorized = false;
    });

    it('signs every call: name-sorted fields but format, then the secret, MD5', () => {
      const p = { method: 'auth.getToken', api_key: API_KEY, 'artist[0]': 'Ä', format: 'json' };
      const expected = createHash('md5')
        .update(`api_key${API_KEY}artist[0]Ämethodauth.getToken${SECRET}`, 'utf8')
        .digest('hex');
      expect(sign(p, SECRET)).toBe(expected);
    });

    it('signs in through the browser, waits for the user, and keeps the session', async () => {
      await signInLf();
      expect(opened).toEqual([
        `https://www.last.fm/api/auth/?api_key=${API_KEY}&token=tok-1234567890abcdef`,
      ]);
      for (const r of requests) {
        expect(r).toMatchObject({ url: LF, method: 'POST' });
        expect(r.headers['content-type']).toBe('application/x-www-form-urlencoded');
        expect(form(r.body)).toMatchObject({ api_key: API_KEY, format: 'json' });
        expect(r.body).not.toContain(SECRET);
      }
      await advance(SIGN_IN_POLL_MS); // not allowed yet: asks again later
      expect(s.status().services[1]?.state).toBe('waiting');
      authorized = true;
      for (let i = 0; i < 3; i++) await advance(SIGN_IN_POLL_MS);
      await settle();
      expect(s.status().services[1]).toMatchObject({ state: 'connected', user: 'RJ' });
      expect(JSON.parse(store.get('scrobble.lastfm') ?? '')).toEqual({
        apiKey: API_KEY,
        secret: SECRET,
        session: SESSION,
        user: 'RJ',
      });
      expect(settings.lastfm).toBe(false);
    });

    it('refuses a key and secret Last.fm does not know', async () => {
      handler = () => ({ status: 403, body: { error: 10, message: 'Invalid API key' } });
      expect(await s.signIn({ service: 'lastfm', apiKey: API_KEY, secret: SECRET })).toMatchObject({
        ok: false,
        error: { code: 'SCROBBLE_BAD_KEY' },
      });
      expect(opened).toEqual([]);
      expect(s.status().services[1]?.state).toBe('off');
    });

    it('scrobbles in batches with numbered fields, and holds back what the daily limit ignored', async () => {
      store.set(
        'scrobble.lastfm',
        JSON.stringify({ apiKey: API_KEY, secret: SECRET, session: SESSION, user: 'RJ' }),
      );
      settings.lastfm = true;
      s.stop();
      s = make();
      await s.start();
      offline = true;
      for (let i = 0; i < 3; i++) listen(ids[i] ?? 0, 150_000, clock + i * 1000);
      offline = false;
      requests = [];
      s.kick();
      await settle();
      const [req] = requests;
      const f = form(req?.body ?? '');
      expect(f).toMatchObject({
        method: 'track.scrobble',
        sk: SESSION,
        'timestamp[0]': String(Math.floor(clock / 1000)),
        'duration[0]': '200',
        'timestamp[2]': String(Math.floor((clock + 2000) / 1000)),
      });
      expect(f['artist[0]']).toBeTruthy();
      expect(f['track[2]']).toBeTruthy();
      expect(f['artist[3]']).toBeUndefined();
      // The second was ignored for the daily limit: it waits an hour, then goes alone.
      expect(queued('lastfm')).toBe(1);
      await advance(60 * 60_000);
      expect(queued('lastfm')).toBe(0);
      expect(form(requests.at(-1)?.body ?? '')['timestamp[0]']).toBe(
        String(Math.floor((clock - 60 * 60_000 + 1000) / 1000)),
      );
    });

    it('takes an error answer about the session as refused credentials', async () => {
      store.set(
        'scrobble.lastfm',
        JSON.stringify({ apiKey: API_KEY, secret: SECRET, session: 'f'.repeat(32), user: 'RJ' }),
      );
      settings.lastfm = true;
      s.stop();
      s = make();
      await s.start();
      listen(ids[0] ?? 0, 150_000);
      await settle();
      expect(s.status().services[1]?.state).toBe('rejected');
      expect(queued('lastfm')).toBe(1);
      // Signing in again and canceling keeps the stored sign-in and what waits.
      const stored = store.get('scrobble.lastfm');
      await signInLf();
      s.cancelSignIn();
      await advance(SIGN_IN_POLL_MS);
      expect(s.status().services[1]?.state).toBe('rejected');
      expect(queued('lastfm')).toBe(1);
      expect(store.get('scrobble.lastfm')).toBe(stored);
      expect(notices).toEqual(['notice.scrobble.lastfm.rejected']);
    });
  });
});
