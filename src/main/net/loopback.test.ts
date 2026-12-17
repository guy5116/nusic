// The OAuth callback listener (phase-3 exit criterion: it rejects a wrong `state`, a second
// request, and anything after its timeout; ADR-182).
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { listenOnce, type Loopback } from './loopback';

const STATE = 'Yq3vX8c2bT0kPZr4mN6aLw';

/** One request by hand, so the test controls the Host header. */
function get(
  uri: string,
  path: string,
  opts: { host?: string; method?: string } = {},
): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  const u = new URL(uri);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: u.port,
        path,
        method: opts.method ?? 'GET',
        headers: { host: opts.host ?? u.host },
        agent: false,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body, headers: res.headers });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('the OAuth callback listener', () => {
  let lb: Loopback | null = null;
  afterEach(() => {
    lb?.close();
    lb = null;
  });
  const open = async (timeoutMs?: number): Promise<Loopback> => {
    const r = await listenOnce({
      state: STATE,
      page: 'Done <b>here</b>',
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    if (!r.ok) throw new Error(r.error.code);
    lb = r.value;
    return r.value;
  };

  it('binds 127.0.0.1 on a port of its own, path /callback', async () => {
    const l = await open();
    expect(l.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/u);
    expect(Number(new URL(l.redirectUri).port)).toBeGreaterThan(0);
  });

  it('accepts the one request whose state matches, then closes', async () => {
    const l = await open();
    const r = await get(l.redirectUri, `/callback?code=abc123&state=${STATE}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toBe("default-src 'none'");
    expect(r.body).toContain('Done &#60;b&#62;here&#60;/b&#62;'); // never markup
    const got = await l.result;
    expect(got.ok && got.value.get('code')).toBe('abc123');
    // A second request finds nothing listening.
    await expect(get(l.redirectUri, `/callback?code=other&state=${STATE}`)).rejects.toThrow();
  });

  it('rejects a wrong state and keeps waiting for the right one', async () => {
    const l = await open();
    for (const q of ['?code=evil&state=wrong', '?code=evil', `?code=evil&state=${STATE}x`]) {
      const r = await get(l.redirectUri, `/callback${q}`);
      expect(r.status).toBe(404);
      expect(r.body).not.toContain('evil');
    }
    const r = await get(l.redirectUri, `/callback?code=good&state=${STATE}`);
    expect(r.status).toBe(200);
    const got = await l.result;
    expect(got.ok && got.value.get('code')).toBe('good');
  });

  it('answers any other path, method or Host with a 404', async () => {
    const l = await open();
    const q = `?code=x&state=${STATE}`;
    expect((await get(l.redirectUri, `/${q}`)).status).toBe(404);
    expect((await get(l.redirectUri, `/callback/x${q}`)).status).toBe(404);
    expect((await get(l.redirectUri, `/callback${q}`, { method: 'POST' })).status).toBe(404);
    // A page on another name that resolves here (DNS rebinding) sends its own Host.
    const port = new URL(l.redirectUri).port;
    for (const host of [`evil.example:${port}`, `localhost:${port}`, '127.0.0.1'])
      expect((await get(l.redirectUri, `/callback${q}`, { host })).status).toBe(404);
    // None of them was taken: the real callback still works.
    expect((await get(l.redirectUri, `/callback${q}`)).status).toBe(200);
    expect((await l.result).ok).toBe(true);
  });

  it('gives up after its timeout and refuses everything after', async () => {
    const l = await open(50);
    const got = await l.result;
    expect(got).toMatchObject({ ok: false, error: { code: 'LOOPBACK_TIMEOUT' } });
    await expect(get(l.redirectUri, `/callback?code=late&state=${STATE}`)).rejects.toThrow();
  });

  it('stops when canceled', async () => {
    const l = await open();
    l.close();
    expect(await l.result).toMatchObject({ ok: false, error: { code: 'LOOPBACK_CLOSED' } });
    await expect(get(l.redirectUri, `/callback?code=x&state=${STATE}`)).rejects.toThrow();
  });
});
