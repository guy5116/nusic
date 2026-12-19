import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { APP_NAME, REPO_URL } from '../../shared/constants';
import {
  BACKOFF_CAP_MS,
  backoffMs,
  createNetClient,
  MAX_REDIRECTS,
  parseRetryAfter,
  USER_AGENT,
  type NetDeps,
  type NetLogRow,
  type TransportRequest,
  type TransportResponse,
} from './client';

type Reply = Partial<Omit<TransportResponse, 'body'>> & {
  body?: string | Uint8Array[];
  hang?: boolean;
};

/** A scripted transport: one reply per call, in order (the last one repeats). */
function harness(replies: (Reply | Error)[], extra: Partial<NetDeps> = {}) {
  const calls: TransportRequest[] = [];
  const sleeps: number[] = [];
  const rows: NetLogRow[] = [];
  let offline = false;
  const client = createNetClient({
    transport: (req) => {
      calls.push(req);
      const r = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (r instanceof Error) return Promise.reject(r);
      if (r?.hang)
        return new Promise((_, reject) => {
          req.signal.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        });
      const chunks =
        typeof r?.body === 'string' ? [new TextEncoder().encode(r.body)] : (r?.body ?? []);
      return Promise.resolve({
        status: r?.status ?? 200,
        headers: r?.headers ?? {},
        body: (async function* () {
          for (const c of chunks) {
            await Promise.resolve();
            if (req.signal.aborted) throw new Error('aborted');
            yield c;
          }
        })(),
      });
    },
    isOffline: () => offline,
    record: (row) => rows.push(row),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
    now: () => 1_000_000,
    ...extra,
  });
  return {
    client,
    calls,
    sleeps,
    rows,
    goOffline: () => {
      offline = true;
    },
  };
}

const MB = 'https://musicbrainz.org/ws/2/recording?query=secret%20song';

describe('net client: allowlist and URLs', () => {
  it('sends an honest User-Agent that callers cannot override', async () => {
    const h = harness([{ body: 'ok' }]);
    const r = await h.client.request({
      url: MB,
      purpose: 'musicbrainz',
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'x' },
    });
    expect(r.ok).toBe(true);
    expect(USER_AGENT).toBe(`${APP_NAME}/0.0.0-test (+${REPO_URL})`);
    expect(USER_AGENT).toMatch(/^Nusic\/\S+ \(\+https:\/\/\S+\)$/);
    expect(h.calls[0]?.headers).toEqual({ 'user-agent': USER_AGENT, accept: 'x' });
  });

  it.each([
    ['http://musicbrainz.org/ws', 'NET_NOT_HTTPS'],
    ['https://evil.example/ws', 'NET_BLOCKED'],
    ['https://musicbrainz.org.evil.example/', 'NET_BLOCKED'],
    ['https://sub.musicbrainz.org/', 'NET_BLOCKED'],
    ['https://musicbrainz.org./ws', 'NET_BLOCKED'],
    ['https://musicbrainz.org:8443/ws', 'NET_BLOCKED'],
    ['https://user:pw@musicbrainz.org/ws', 'NET_BLOCKED'],
    ['https://127.0.0.1/', 'NET_BLOCKED'],
    ['not a url', 'NET_BAD_URL'],
  ])('refuses %s', async (url, code) => {
    const h = harness([{}]);
    const r = await h.client.request({ url, purpose: 'musicbrainz' });
    expect(r.ok ? null : r.error.code).toBe(code);
    expect(h.calls).toHaveLength(0);
    expect(h.rows).toHaveLength(0);
  });

  it('refuses an allowlisted host used for another purpose', async () => {
    const h = harness([{}]);
    const r = await h.client.request({ url: 'https://api.spotify.com/v1/me', purpose: 'lyrics' });
    expect(r.ok ? null : r.error.code).toBe('NET_BLOCKED');
  });

  it('drops the fragment before sending', async () => {
    const h = harness([{}]);
    await h.client.request({ url: `${MB}#frag`, purpose: 'musicbrainz' });
    expect(h.calls[0]?.url).toBe(MB);
  });
});

describe('net client: redirects', () => {
  it('follows each hop by hand and checks it again', async () => {
    const h = harness([
      { status: 302, headers: { location: 'https://archive.org/a?x=1' } },
      { status: 301, headers: { location: '/b' } },
      { body: 'img' },
    ]);
    const r = await h.client.request({ url: 'https://i.ytimg.com/vi/x.jpg', purpose: 'thumbnail' });
    expect(r.ok && new TextDecoder().decode(r.value.body)).toBe('img');
    expect(h.calls.map((c) => c.url)).toEqual([
      'https://i.ytimg.com/vi/x.jpg',
      'https://archive.org/a?x=1',
      'https://archive.org/b',
    ]);
    expect(h.rows.map((row) => [row.host, row.status])).toEqual([
      ['i.ytimg.com', 302],
      ['archive.org', 301],
      ['archive.org', 200],
    ]);
  });

  it.each([
    ['https://evil.example/x', 'NET_BLOCKED'],
    ['http://archive.org/x', 'NET_NOT_HTTPS'],
    ['https://127.0.0.1/x', 'NET_BLOCKED'],
    ['https://api.spotify.com/x', 'NET_BLOCKED'],
  ])('refuses a hop to %s', async (location, code) => {
    const h = harness([{ status: 307, headers: { location } }]);
    const r = await h.client.request({ url: 'https://i.ytimg.com/x', purpose: 'thumbnail' });
    expect(r.ok ? null : r.error.code).toBe(code);
    expect(h.calls).toHaveLength(1);
  });

  it('stops after the hop limit', async () => {
    const h = harness([{ status: 302, headers: { location: 'https://archive.org/loop' } }]);
    const r = await h.client.request({ url: 'https://archive.org/loop', purpose: 'thumbnail' });
    expect(r.ok ? null : r.error.code).toBe('NET_REDIRECT');
    expect(h.calls).toHaveLength(MAX_REDIRECTS + 1);
  });

  it('refuses a redirect without a location, or after a POST', async () => {
    const a = harness([{ status: 302 }]);
    const ra = await a.client.request({ url: 'https://archive.org/x', purpose: 'thumbnail' });
    expect(ra.ok ? null : ra.error.code).toBe('NET_REDIRECT');
    const b = harness([{ status: 303, headers: { location: 'https://api.spotify.com/y' } }]);
    const rb = await b.client.request({
      url: 'https://accounts.spotify.com/api/token',
      purpose: 'spotify',
      method: 'POST',
      body: 'grant_type=x',
    });
    expect(rb.ok ? null : rb.error.code).toBe('NET_REDIRECT');
  });

  it('drops credentials when a hop changes origin', async () => {
    const h = harness([
      { status: 302, headers: { location: 'https://api.spotify.com/v1/b' } },
      { status: 302, headers: { location: 'https://accounts.spotify.com/c' } },
      {},
    ]);
    await h.client.request({
      url: 'https://api.spotify.com/v1/a',
      purpose: 'spotify',
      headers: { Authorization: 'Bearer abc', Accept: 'application/json' },
    });
    expect(h.calls.map((c) => c.headers.authorization)).toEqual([
      'Bearer abc',
      'Bearer abc',
      undefined,
    ]);
    expect(h.calls[2]?.headers.accept).toBe('application/json');
  });
});

describe('net client: retries, timeouts and offline', () => {
  it('backs off on 5xx with jitter, then succeeds', async () => {
    const h = harness([{ status: 503 }, { status: 502 }, { body: 'ok' }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz' });
    expect(r.ok).toBe(true);
    expect(h.sleeps).toEqual([backoffMs(0, () => 0.5), backoffMs(1, () => 0.5)]);
    expect(h.sleeps).toEqual([750, 1500]);
  });

  it('honors Retry-After when it is longer than the backoff', async () => {
    const h = harness([{ status: 429, headers: { 'retry-after': '7' } }, {}]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz' });
    expect(r.ok).toBe(true);
    expect(h.sleeps).toEqual([7000]);
  });

  it('gives up at once when Retry-After is past the cap and says how long to wait', async () => {
    const h = harness([{ status: 429, headers: { 'retry-after': '3600' } }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz' });
    expect(r.ok ? null : r.error).toMatchObject({
      code: 'NET_RATE_LIMITED',
      status: 429,
      retryAfterMs: 3_600_000,
    });
    expect(h.calls).toHaveLength(1);
    expect(h.sleeps).toEqual([]);
  });

  it('caps the backoff and stops after the retry budget', async () => {
    const h = harness([{ status: 500 }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz', retries: 8 });
    expect(r.ok ? null : r.error).toMatchObject({ code: 'NET_STATUS', status: 500 });
    expect(h.calls).toHaveLength(9);
    expect(Math.max(...h.sleeps)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
  });

  it('retries a POST only on 429', async () => {
    const a = harness([{ status: 500 }, {}]);
    const ra = await a.client.request({
      url: MB,
      purpose: 'musicbrainz',
      method: 'POST',
      body: 'x',
    });
    expect(ra.ok ? null : ra.error.code).toBe('NET_STATUS');
    expect(a.calls).toHaveLength(1);
    const b = harness([{ status: 429 }, {}]);
    const rb = await b.client.request({
      url: MB,
      purpose: 'musicbrainz',
      method: 'POST',
      body: 'x',
    });
    expect(rb.ok).toBe(true);
    expect(b.calls).toHaveLength(2);
  });

  it('does not retry other 4xx', async () => {
    const h = harness([{ status: 404 }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz' });
    expect(r.ok ? null : r.error).toMatchObject({ code: 'NET_STATUS', status: 404 });
    expect(h.calls).toHaveLength(1);
  });

  it('times out a stalled exchange and retries it', async () => {
    const h = harness([{ hang: true }]);
    const r = await h.client.request({
      url: MB,
      purpose: 'musicbrainz',
      timeoutMs: 20,
      retries: 1,
    });
    expect(r.ok ? null : r.error.code).toBe('NET_TIMEOUT');
    expect(h.calls).toHaveLength(2);
    expect(h.calls.every((c) => c.signal.aborted)).toBe(true);
    expect(h.rows.map((row) => row.status)).toEqual([null, null]);
  });

  it('reports network errors after retries', async () => {
    const h = harness([new Error('ECONNRESET')]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz', retries: 2 });
    expect(r.ok ? null : r.error.code).toBe('NET_FAILED');
    expect(h.calls).toHaveLength(3);
  });

  it('refuses all egress in offline mode, including between retries', async () => {
    const a = harness([{}]);
    a.goOffline();
    const ra = await a.client.request({ url: MB, purpose: 'musicbrainz' });
    expect(ra.ok ? null : ra.error.code).toBe('NET_OFFLINE');
    expect(a.calls).toHaveLength(0);

    const b = harness([{ status: 503 }], {
      sleep: () => {
        b.goOffline();
        return Promise.resolve();
      },
    });
    const rb = await b.client.request({ url: MB, purpose: 'musicbrainz' });
    expect(rb.ok ? null : rb.error.code).toBe('NET_OFFLINE');
    expect(b.calls).toHaveLength(1);
  });

  it('stops a transfer under way when offline mode turns on (ADR-526)', async () => {
    const chunk = new Uint8Array(1000);
    // The first chunk arrives, then the switch goes on.
    const s = harness([{ body: [chunk, chunk, chunk] }]);
    const rs = await s.client.request({
      url: MB,
      purpose: 'musicbrainz',
      toFile: join(mkdtempSync(join(tmpdir(), 'nusic-net-')), 'part'),
      onProgress: () => {
        s.goOffline();
      },
    });
    expect(rs.ok ? null : rs.error.code).toBe('NET_OFFLINE');
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.signal.aborted).toBe(true);
    expect(s.rows[0]?.bytesIn).toBe(1000);
  });
});

describe('net client: size caps and JSON', () => {
  const chunk = new Uint8Array(1000);

  it('aborts a streamed body past the cap', async () => {
    const h = harness([{ body: [chunk, chunk, chunk, chunk] }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz', maxBytes: 2500 });
    expect(r.ok ? null : r.error.code).toBe('NET_TOO_LARGE');
    expect(h.calls[0]?.signal.aborted).toBe(true);
    expect(h.rows[0]?.bytesIn).toBe(3000);
  });

  it('refuses a declared Content-Length past the cap without reading', async () => {
    const h = harness([{ headers: { 'content-length': '999999' }, body: [chunk] }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz', maxBytes: 2500 });
    expect(r.ok ? null : r.error.code).toBe('NET_TOO_LARGE');
    expect(h.rows[0]?.bytesIn).toBe(0);
  });

  it('accepts a body exactly at the cap', async () => {
    const h = harness([{ body: [chunk, chunk] }]);
    const r = await h.client.request({ url: MB, purpose: 'musicbrainz', maxBytes: 2000 });
    expect(r.ok && r.value.body.byteLength).toBe(2000);
  });

  it('streams a download into a file, starting over on a retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-net-'));
    const file = join(dir, 'asset.zip');
    const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
    const h = harness([{ status: 503, body: 'busy' }, { body: [enc('ab'), enc('cd')] }]);
    const progress: number[] = [];
    const r = await h.client.request({
      url: 'https://github.com/o/r/releases/download/1/asset.zip',
      purpose: 'tool-download',
      toFile: file,
      onProgress: (n) => progress.push(n),
    });
    expect(r.ok && r.value.body.byteLength).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('abcd');
    expect(progress).toEqual([2, 4]);

    // An oversized download stops at the cap.
    const big = harness([{ body: [chunk, chunk, chunk] }]);
    const rb = await big.client.request({
      url: MB,
      purpose: 'musicbrainz',
      toFile: file,
      maxBytes: 2500,
    });
    expect(rb.ok ? null : rb.error.code).toBe('NET_TOO_LARGE');
  });

  it('parses JSON through a schema', async () => {
    const schema = z.object({ count: z.number() });
    const good = harness([{ body: '{"count":3}' }]);
    const r = await good.client.json({ url: MB, purpose: 'musicbrainz' }, schema);
    expect(r.ok && r.value).toEqual({ count: 3 });
    expect(good.calls[0]?.headers.accept).toBe('application/json');

    for (const body of ['{"count":"3"}', 'not json']) {
      const bad = harness([{ body }]);
      const rb = await bad.client.json({ url: MB, purpose: 'musicbrainz' }, schema);
      expect(rb.ok ? null : rb.error.code).toBe('NET_BAD_BODY');
    }
  });
});

describe('net client: Network Activity rows', () => {
  it('still answers when recording a row fails', async () => {
    const h = harness([{ body: 'ok' }], {
      record: () => {
        throw new Error('database closed');
      },
    });
    expect((await h.client.request({ url: MB, purpose: 'musicbrainz' })).ok).toBe(true);
  });

  it('records host, purpose, bytes and status, never the path or query', async () => {
    const h = harness([{ body: 'hello' }]);
    await h.client.request({ url: MB, purpose: 'musicbrainz', method: 'POST', body: 'abc' });
    expect(h.rows).toEqual([
      {
        at: 1_000_000,
        host: 'musicbrainz.org',
        purpose: 'musicbrainz',
        bytesOut: 3,
        bytesIn: 5,
        status: 200,
      },
    ]);
    expect(JSON.stringify(h.rows)).not.toMatch(/secret|query|ws\/2/);
  });
});

describe('Retry-After and backoff', () => {
  it('parses seconds and HTTP dates', () => {
    expect(parseRetryAfter('120', 0)).toBe(120_000);
    expect(parseRetryAfter(new Date(1_000_000 + 5_000).toUTCString(), 1_000_000)).toBe(5_000);
    expect(parseRetryAfter('garbage', 0)).toBeUndefined();
    expect(parseRetryAfter(undefined, 0)).toBeUndefined();
  });

  it('grows exponentially within half and full of each step, capped', () => {
    for (let n = 0; n < 12; n++) {
      const step = Math.min(BACKOFF_CAP_MS, 1000 * 2 ** n);
      expect(backoffMs(n, () => 0)).toBe(step / 2);
      expect(backoffMs(n, () => 1)).toBe(step);
    }
  });
});
