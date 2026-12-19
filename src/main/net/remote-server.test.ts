// The LAN remote's server (security.md §6) over real loopback sockets: the Host check, tokens,
// rate limits, size caps, what is and isn't served, and that tokens never reach the log.
import { request, type IncomingMessage } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { WireCommand, WireState } from '../../remote-web/api';
import {
  Buckets,
  LIMITS,
  REMOTE_CSP,
  startRemoteServer,
  type RemoteDevice,
  type RemoteServer,
} from './remote-server';

const OWNER = 'A'.repeat(22);
const GUEST = 'B'.repeat(22);
const HASH = 'a'.repeat(64);

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method ?? 'GET',
        path: opts.path ?? '/',
        headers: { Host: `127.0.0.1:${String(port)}`, ...opts.headers },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body });
        });
      },
    );
    req.on('error', reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

let server: RemoteServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

async function start(now = () => Date.now()) {
  const logged: string[] = [];
  const commands: { device: RemoteDevice; cmd: WireCommand }[] = [];
  const revoked = new Set<string>();
  let pushes = 0;
  const r = await startRemoteServer({
    address: '127.0.0.1',
    port: 0,
    page: new Map([
      ['/', { body: Buffer.from('<!doctype html><p>remote</p>'), type: 'text/html' }],
      ['/assets/remote.js', { body: Buffer.from('void 0'), type: 'text/javascript' }],
    ]),
    log: {
      warn: (...a: unknown[]) => {
        logged.push(a.map(String).join(' '));
      },
    },
    now,
    handlers: {
      auth: (token) =>
        revoked.has(token)
          ? null
          : token === OWNER
            ? { id: 'owner', role: 'owner' }
            : token === GUEST
              ? { id: 'guest', role: 'guest' }
              : null,
      strings: () => ({ play: 'Play' }),
      state: (device): WireState => {
        pushes++;
        return {
          role: device.role,
          current: null,
          playing: false,
          position: 0,
          upNext: [],
          requests: [],
          voting: false,
        };
      },
      search: (_d, q) => [{ id: 1, title: q, artist: 'A', album: '', art: null, durationMs: null }],
      art: (hash, size) =>
        Promise.resolve(hash === HASH && size === 64 ? Buffer.from('RIFF') : null),
      command: (device, cmd) => {
        commands.push({ device, cmd });
        return Promise.resolve(
          cmd.id === 'app.quit' ? { ok: false, code: 'CMD_FORBIDDEN' } : { ok: true },
        );
      },
    },
  });
  if (!r.ok) throw new Error(r.error.code);
  server = r.value;
  return { s: r.value, port: r.value.port, logged, commands, revoked, pushes: () => pushes };
}

describe('the remote server', () => {
  it('serves its page and strings to anyone, under its own policy and no CORS', async () => {
    const { port } = await start();
    const page = await call(port);
    expect(page.status).toBe(200);
    expect(page.body).toContain('remote');
    expect(page.headers['content-security-policy']).toBe(REMOTE_CSP);
    expect(REMOTE_CSP).toContain("script-src 'self'");
    expect(REMOTE_CSP).not.toContain('unsafe');
    expect(page.headers['x-content-type-options']).toBe('nosniff');
    expect(page.headers['referrer-policy']).toBe('no-referrer');
    expect(page.headers['access-control-allow-origin']).toBeUndefined();
    expect(page.headers['set-cookie']).toBeUndefined();
    expect((await call(port, { path: '/assets/remote.js' })).status).toBe(200);
    expect(JSON.parse((await call(port, { path: '/api/strings' })).body)).toEqual({ play: 'Play' });
    // Nothing else on disk or in the app is reachable.
    for (const path of ['/index.html', '/assets/ui.js', '/../main/index.js', '/etc/passwd'])
      expect((await call(port, { path })).status, path).toBe(404);
  });

  it('turns away a foreign Host, whatever else the request carries', async () => {
    const { port } = await start();
    for (const host of [
      `localhost:${String(port)}`,
      `evil.example:${String(port)}`,
      '127.0.0.1',
      `127.0.0.1:${String(port + 1)}`,
    ]) {
      expect((await call(port, { headers: { Host: host } })).status, host).toBe(421);
      expect(
        (await call(port, { path: '/api/state', headers: { Host: host, ...bearer(OWNER) } }))
          .status,
      ).toBe(421);
    }
  });

  it('answers 401 to a missing, malformed, wrong or revoked token', async () => {
    const { port, revoked } = await start();
    const state = (headers: Record<string, string>) =>
      call(port, { path: '/api/state', headers }).then((r) => r.status);
    expect(await state({})).toBe(401);
    expect(await state({ Authorization: OWNER })).toBe(401);
    expect(await state({ Authorization: `Basic ${OWNER}` })).toBe(401);
    expect(await state(bearer(`${OWNER}x`))).toBe(401);
    expect(await state(bearer('C'.repeat(22)))).toBe(401);
    // A token in the URL counts for nothing (it belongs in the fragment, which no request carries).
    expect((await call(port, { path: `/api/state?t=${OWNER}` })).status).toBe(401);
    expect(await state(bearer(OWNER))).toBe(200);
    revoked.add(OWNER);
    expect(await state(bearer(OWNER))).toBe(401);
    expect((await call(port, { path: '/api/state', headers: bearer(GUEST) })).body).toContain(
      '"role":"guest"',
    );
  });

  it('never writes a token, a query or an unknown path to the log', async () => {
    const { port, logged } = await start();
    await call(port, { path: '/api/state', headers: bearer('C'.repeat(22)) });
    await call(port, { path: `/api/state?t=${OWNER}` });
    await call(port, { path: `/x/${OWNER}` });
    await call(port, { path: `/api/${GUEST}`, headers: bearer(GUEST) });
    await call(port, { path: `/api/search?q=${OWNER}`, headers: bearer(OWNER) });
    await call(port, { path: '/api/state', headers: { ...bearer(OWNER), Host: 'evil.example' } });
    expect(logged.length).toBeGreaterThan(3);
    for (const line of logged) {
      expect(line).not.toContain(OWNER);
      expect(line).not.toContain(GUEST);
      expect(line).not.toContain('C'.repeat(22));
    }
  });

  it('logs a bounded number of refusals, and refuses a target it can’t parse', async () => {
    const { port, logged } = await start();
    expect((await call(port, { path: '//[' })).status).toBe(400);
    for (let i = 0; i < 40; i++) await call(port, { path: '/favicon.ico' });
    expect(logged.length).toBe(LIMITS.logs.capacity);
  });

  it('rate limits each device, and refusals by address', async () => {
    let clock = 1_000_000;
    const { port } = await start(() => clock);
    const statuses = async (n: number, headers: Record<string, string>) => {
      const out: number[] = [];
      for (let i = 0; i < n; i++)
        out.push((await call(port, { path: '/api/state', headers })).status);
      return out;
    };
    const owner = await statuses(LIMITS.device.capacity + 1, bearer(OWNER));
    expect(owner.slice(0, -1).every((s) => s === 200)).toBe(true);
    expect(owner.at(-1)).toBe(429);
    // Another device has its own budget.
    expect(await statuses(1, bearer(GUEST))).toEqual([200]);
    // Guessing tokens runs out quickly, and then the page too.
    const guesses = await statuses(LIMITS.anonymous.capacity + 1, bearer('C'.repeat(22)));
    expect(guesses.slice(0, -1).every((s) => s === 401)).toBe(true);
    expect(guesses.at(-1)).toBe(429);
    expect((await call(port)).status).toBe(429);
    // Budgets refill with time.
    clock += 10_000;
    expect(await statuses(1, bearer(OWNER))).toEqual([200]);
  });

  it('charges covers to a budget of their own, so they never starve a command', async () => {
    const { port, commands } = await start(() => 1_000_000);
    const cover = async () =>
      (await call(port, { path: `/api/art/${HASH}/64`, headers: bearer(OWNER) })).status;
    // More than the device's whole burst: the page opening, then a search.
    const covers: number[] = [];
    for (let i = 0; i <= LIMITS.art.capacity; i++) covers.push(await cover());
    expect(LIMITS.art.capacity).toBeGreaterThan(LIMITS.device.capacity);
    expect(covers.slice(0, -1).every((s) => s === 200)).toBe(true);
    expect(covers.at(-1)).toBe(429);
    const play = await call(port, {
      method: 'POST',
      path: '/api/command',
      headers: { ...bearer(OWNER), 'Content-Type': 'application/json' },
      body: '{"id":"playback.toggle","args":{}}',
    });
    expect(play.status).toBe(200);
    expect(commands).toHaveLength(1);
  });

  it('caps the URL and the body, and takes only JSON commands', async () => {
    const { port, commands } = await start();
    const post = (body: string, type = 'application/json') =>
      call(port, {
        method: 'POST',
        path: '/api/command',
        headers: { ...bearer(OWNER), 'Content-Type': type },
        body,
      });
    expect((await call(port, { path: `/api/search?q=${'x'.repeat(3000)}` })).status).toBe(414);
    const big = JSON.stringify({ id: 'queue.add', args: { trackIds: [], pad: 'x'.repeat(5000) } });
    expect((await post(big)).status).toBe(413);
    expect((await post('{"id":"playback.toggle"}', 'text/plain')).status).toBe(415);
    expect((await post('{nope')).status).toBe(400);
    expect((await post('{"id":"playback.toggle","args":{},"extra":1}')).status).toBe(400);
    expect((await call(port, { path: '/api/command', headers: bearer(OWNER) })).status).toBe(405);
    expect(commands).toEqual([]);
    const r = await post('{"id":"playback.toggle","args":{}}');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
    expect(commands).toEqual([
      { device: { id: 'owner', role: 'owner' }, cmd: { id: 'playback.toggle', args: {} } },
    ]);
    const refused = await post('{"id":"app.quit","args":{}}');
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body)).toEqual({ ok: false, code: 'CMD_FORBIDDEN' });
  });

  it('serves searches and cover thumbnails, never anything else', async () => {
    const { port } = await start();
    const found = await call(port, { path: '/api/search?q=hello', headers: bearer(GUEST) });
    expect(JSON.parse(found.body)).toMatchObject({ tracks: [{ title: 'hello' }] });
    expect(
      (await call(port, { path: `/api/search?q=${'x'.repeat(201)}`, headers: bearer(GUEST) }))
        .status,
    ).toBe(400);
    const art = (path: string) => call(port, { path, headers: bearer(GUEST) });
    const ok = await art(`/api/art/${HASH}/64`);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/webp');
    for (const path of [
      `/api/art/${HASH}/1024`,
      `/api/art/${'b'.repeat(64)}/64`,
      '/api/art/../../secrets.bin',
      `/api/art/${HASH.toUpperCase()}/64`,
      '/api/track/1',
    ])
      expect((await art(path)).status, path).toBe(404);
  });

  it('streams state, pushes it, and ends a revoked device’s streams', async () => {
    const { s, port } = await start();
    const events: string[] = [];
    const ended = new Promise<void>((resolve) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/events',
          headers: { Host: `127.0.0.1:${String(port)}`, ...bearer(OWNER) },
        },
        (res) => {
          expect(res.headers['content-type']).toContain('text/event-stream');
          res.setEncoding('utf8');
          res.on('data', (c: string) => events.push(c));
          res.on('end', resolve);
        },
      );
      req.end();
    });
    await expect.poll(() => events.join('')).toContain('event: state');
    s.push();
    await expect.poll(() => events.join('').split('event: state').length - 1).toBe(2);
    s.drop('owner');
    await ended;
  });

  it('drops a stream its client stopped reading', async () => {
    const { s, port } = await start();
    const open = (onResponse: (res: IncomingMessage) => void = () => undefined) =>
      new Promise<number>((resolve) => {
        request(
          {
            host: '127.0.0.1',
            port,
            path: '/api/events',
            headers: { Host: `127.0.0.1:${String(port)}`, ...bearer(OWNER) },
          },
          (res) => {
            onResponse(res);
            resolve(res.statusCode ?? 0);
          },
        ).end();
      });
    // Two streams that never read: the device has no stream left.
    expect(await open((res) => res.pause())).toBe(200);
    expect(await open((res) => res.pause())).toBe(200);
    expect(await open()).toBe(429);
    // Each push is small: push past the socket's buffers and the stream's cap.
    for (let i = 0; i < 60_000; i++) {
      s.push();
      if (i % 1000 === 0) await new Promise((r) => setImmediate(r));
    }
    // Both were let go, so the device may open its streams again.
    await expect.poll(() => open()).toBe(200);
  });

  it('allows two streams per device', async () => {
    const { port } = await start();
    const open = () =>
      new Promise<number>((resolve) => {
        request(
          {
            host: '127.0.0.1',
            port,
            path: '/api/events',
            headers: { Host: `127.0.0.1:${String(port)}`, ...bearer(GUEST) },
          },
          (res) => {
            resolve(res.statusCode ?? 0);
          },
        ).end();
      });
    expect([await open(), await open(), await open()]).toEqual([200, 200, 429]);
  });

  it('stops listening when closed', async () => {
    const { s, port } = await start();
    expect((await call(port)).status).toBe(200);
    await s.close();
    server = null;
    await expect(call(port)).rejects.toThrow();
  });

  it('reports a port in use', async () => {
    const { port } = await start();
    const second = await startRemoteServer({
      address: '127.0.0.1',
      port,
      page: new Map(),
      log: { warn: () => undefined },
      handlers: {} as never,
    });
    expect(second).toMatchObject({ ok: false, error: { code: 'REMOTE_PORT_IN_USE' } });
  });
});

describe('Buckets', () => {
  it('refills over time and forgets the least recent keys past its size', () => {
    const b = new Buckets(2, 1, 2);
    expect([b.take('a', 0), b.take('a', 0), b.take('a', 0)]).toEqual([true, true, false]);
    expect(b.take('a', 1000)).toBe(true);
    b.take('b', 1000);
    b.take('c', 1000); // 'a' is forgotten, and starts full again
    expect([b.take('a', 1000), b.take('a', 1000)]).toEqual([true, true]);
  });
});
