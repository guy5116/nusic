// The LAN remote (phase-5 §5.5, security.md §6): turning on, pairing, revoking and party mode,
// over the real server and the real dispatcher, with the rest of the app faked. It sits in
// src/main/net because it makes HTTP requests, which the lint rule allows only here.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { WireState, WireTrack } from '../../remote-web/api';
import type { RemotePairing } from '../../shared/remote';
import { dispatch, setDispatchTransport } from '../commands/dispatcher';
import { SecretStore } from '../secrets';
import {
  createRemote,
  DEVICES_SECRET,
  hashToken,
  ipv4Interfaces,
  loadPage,
  registerRemoteCommands,
  type Remote,
  type RemoteQuestion,
} from '../remote/service';

const forwarded: string[] = [];
setDispatchTransport({
  forward: (_target, id) => {
    forwarded.push(id);
    return true;
  },
  showUi: () => Promise.resolve(true),
});

const track = (id: number): WireTrack => ({
  id,
  title: `Song ${String(id)}`,
  artist: 'Artist',
  album: 'Album',
  art: null,
  durationMs: 60_000,
});

function setup(
  opts: {
    answer?: boolean;
    autoApprove?: boolean;
    voting?: boolean;
    store?: Pick<SecretStore, 'get' | 'set' | 'unreadable'>;
  } = {},
) {
  const secrets = new Map<string, string>();
  const asked: RemoteQuestion[] = [];
  const pairings: RemotePairing[] = [];
  const enqueued: number[][] = [];
  const notices: string[] = [];
  const timers: { ms: number; fn: () => void }[] = [];
  const settings = { voting: opts.voting ?? false, autoApprove: opts.autoApprove ?? false };
  let clock = 1_000_000;
  const remote = createRemote({
    secrets: opts.store ?? {
      get: (n) => Promise.resolve(secrets.get(n)),
      set: (n, v) => {
        secrets.set(n, v);
        return Promise.resolve({ ok: true, value: {} });
      },
      unreadable: false,
    },
    settings: {
      address: () => '127.0.0.1',
      port: () => 0,
      autoOffHours: () => 8,
      autoApprove: () => settings.autoApprove,
      requestsPerHour: () => 3,
      voting: () => settings.voting,
    },
    interfaces: () => [{ name: 'lo', address: '127.0.0.1' }],
    page: () => Promise.resolve(new Map()),
    strings: () => ({}),
    tracks: (ids) => ids.filter((id) => id < 100).map(track),
    search: () => [1, 2, 3],
    art: () => Promise.resolve(null),
    dispatch,
    playing: () => ({ trackId: 1, playing: true, position: 12, upNext: [2, 3] }),
    enqueue: (ids) => enqueued.push(ids),
    ask: (q) => {
      asked.push(q);
      return Promise.resolve(opts.answer ?? true);
    },
    changed: () => undefined,
    pairing: (p) => pairings.push(p),
    notify: (n) => notices.push(n.messageKey),
    log: { warn: () => undefined, info: () => undefined },
    now: () => clock,
    schedule: (ms, fn) => {
      timers.push({ ms, fn });
      return () => undefined;
    },
  });
  registerRemoteCommands(remote);
  current = remote;
  const tokenOf = (p: RemotePairing | undefined): string =>
    /#t=(.+)$/.exec(p?.url ?? '')?.[1] ?? '';
  return {
    remote,
    secrets,
    asked,
    pairings,
    enqueued,
    notices,
    timers,
    settings,
    tokenOf,
    tick: (ms: number) => (clock += ms),
  };
}

let current: Remote | null = null;
afterEach(async () => {
  await current?.stop();
  current = null;
});

function call(
  url: string,
  token: string,
  path: string,
  body?: object,
): Promise<{ status: number; body: string }> {
  const u = new URL(path, url);
  return new Promise((resolve, reject) => {
    const req = request(
      u,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (text += c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: text });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const run = async (url: string, token: string, id: string, args: object = {}) => {
  const r = await call(url, token, '/api/command', { id, args });
  return { status: r.status, ...(JSON.parse(r.body) as { ok: boolean; code?: string }) };
};

async function paired(s: ReturnType<typeof setup>, role: 'owner' | 'guest') {
  expect((await dispatch('remote.pair', { role }, 'menu')).ok).toBe(true);
  const status = await s.remote.status();
  const url = status.running?.url ?? '';
  return { url, token: s.tokenOf(s.pairings.at(-1)) };
}

describe('the LAN remote', () => {
  it('stays off when the native question is answered Cancel', async () => {
    const s = setup({ answer: false });
    expect((await dispatch('remote.enable', {}, 'palette')).ok).toBe(true);
    expect(s.asked).toEqual([
      { kind: 'enable', address: '127.0.0.1', name: 'lo', port: 0, hours: 8 },
    ]);
    expect((await s.remote.status()).running).toBeNull();
    // Pairing asks to turn it on first, and shows no code when that is declined.
    expect((await dispatch('remote.pair', { role: 'owner' }, 'menu')).ok).toBe(true);
    expect(s.pairings).toEqual([]);
  });

  it('turns on with a token shown once and only its hash kept in the secret store', async () => {
    const s = setup();
    const { url, token } = await paired(s, 'owner');
    expect(s.asked.map((q) => q.kind)).toEqual(['enable', 'pair']);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(s.pairings[0]).toMatchObject({ role: 'owner', n: 1 });
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const stored = s.secrets.get(DEVICES_SECRET) ?? '';
    expect(stored).not.toContain(token);
    expect(stored).toContain(hashToken(token));
    const status = await s.remote.status();
    expect(status.devices).toMatchObject([{ role: 'owner', n: 1 }]);
    expect(JSON.stringify(status)).not.toContain(token);
    const state = JSON.parse((await call(url, token, '/api/state')).body) as WireState;
    expect(state).toMatchObject({
      role: 'owner',
      current: { id: 1, title: 'Song 1' },
      playing: true,
      upNext: [{ id: 2 }, { id: 3 }],
    });
  });

  it('runs what an owner may through the dispatcher, as origin remote, and nothing else', async () => {
    const s = setup();
    const { url, token } = await paired(s, 'owner');
    expect(await run(url, token, 'playback.toggle')).toMatchObject({ status: 200, ok: true });
    expect(forwarded).toContain('playback.toggle');
    for (const id of ['queue.clear', 'app.quit', 'remote.pair', 'party.approve', 'library.rescan'])
      expect(
        await run(url, token, id, id === 'remote.pair' ? { role: 'owner' } : {}),
      ).toMatchObject({ status: 403, ok: false, code: 'CMD_FORBIDDEN' });
    expect(await run(url, token, 'party.request', { trackId: 1 })).toMatchObject({ status: 403 });
    expect(await run(url, token, 'queue.add', { trackIds: ['x'] })).toMatchObject({
      status: 400,
      code: 'CMD_INVALID_ARGS',
    });
  });

  it('revokes a device: its token gets 401 from then on', async () => {
    const s = setup();
    const { url, token } = await paired(s, 'owner');
    const id = (await s.remote.status()).devices[0]?.id ?? '';
    expect((await call(url, token, '/api/state')).status).toBe(200);
    expect((await dispatch('remote.revoke', { id }, 'menu')).ok).toBe(true);
    expect((await call(url, token, '/api/state')).status).toBe(401);
    expect(s.secrets.get(DEVICES_SECRET)).toBe('[]');
  });

  it('pairs no more than 200 devices', async () => {
    const s = setup();
    const many = Array.from({ length: 200 }, (_, i) => ({
      id: i.toString(16).padStart(32, '0'),
      role: 'guest',
      n: i + 1,
      hash: hashToken(String(i)),
      createdAt: 1,
      lastSeenAt: null,
    }));
    s.secrets.set(DEVICES_SECRET, JSON.stringify(many));
    expect(await dispatch('remote.pair', { role: 'owner' }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'REMOTE_TOO_MANY' },
    });
    expect((await s.remote.status()).devices).toHaveLength(200);
  });

  it('remembers devices across restarts, and stops when turned off', async () => {
    const s = setup();
    const { url, token } = await paired(s, 'owner');
    expect((await dispatch('remote.disable', {}, 'tray')).ok).toBe(true);
    expect((await s.remote.status()).running).toBeNull();
    await expect(call(url, token, '/api/state')).rejects.toThrow();
    expect((await dispatch('remote.enable', {}, 'palette')).ok).toBe(true);
    const again = (await s.remote.status()).running?.url ?? '';
    expect((await call(again, token, '/api/state')).status).toBe(200);
  });

  // Audit S2-3 (ADR-581): a failed secret write rejected, `saving` stayed rejected, and every
  // later save chained off it: nothing was written again, so a revoked phone came back paired.
  it('saves again after one secret write fails', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-remote-')), 'secrets.bin');
    let failNext = false;
    const store = new SecretStore(file, {
      isAvailable: () => Promise.resolve(true),
      encrypt: (plain) => {
        if (!failNext) return Promise.resolve(Buffer.from(plain));
        failNext = false;
        return Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }));
      },
      decrypt: (b) => Promise.resolve({ result: b.toString(), shouldReEncrypt: false }),
      backend: () => 'gnome_libsecret',
    });
    const s = setup({ store });
    expect((await s.remote.pair('owner')).ok).toBe(true);
    const [first] = (await s.remote.status()).devices;
    failNext = true;
    expect(await s.remote.pair('owner')).toMatchObject({
      ok: false,
      error: { code: 'SECRETS_WRITE_FAILED' },
    });
    expect((await s.remote.status()).devices).toHaveLength(1);
    expect((await s.remote.revoke(first?.id ?? '')).ok).toBe(true);
    // What the next launch reads: the revoked phone is gone.
    expect(JSON.parse((await store.get(DEVICES_SECRET)) ?? 'null')).toEqual([]);
  });

  it('turns itself off after the hours set', async () => {
    const s = setup();
    const { url, token } = await paired(s, 'owner');
    expect((await s.remote.status()).running?.until).toBe(1_000_000 + 8 * 3_600_000);
    // It looks at the clock every minute, so a computer that slept past the time stops at once.
    expect(s.timers.map((t) => t.ms)).toEqual([60_000]);
    s.tick(60_000);
    s.timers.at(-1)?.fn();
    expect((await s.remote.status()).running).not.toBeNull();
    s.tick(10 * 3_600_000); // asleep
    s.timers.at(-1)?.fn();
    await expect.poll(async () => (await s.remote.status()).running).toBeNull();
    await expect(call(url, token, '/api/state')).rejects.toThrow();
    expect(s.notices).toContain('notice.remote.autoOff');
  });

  describe('party mode', () => {
    it('lets a guest only request songs, which wait for the host', async () => {
      const s = setup();
      const { url, token } = await paired(s, 'guest');
      expect(s.pairings[0]).toMatchObject({ role: 'guest', n: 1 });
      for (const id of ['playback.toggle', 'queue.add', 'queue.next'])
        expect(await run(url, token, id, { trackIds: [1] })).toMatchObject({ status: 403 });
      expect(await run(url, token, 'party.request', { trackId: 5 })).toMatchObject({ ok: true });
      expect(s.enqueued).toEqual([]);
      expect(s.notices).toContain('notice.party.request');
      const [req] = (await s.remote.status()).requests;
      expect(req).toMatchObject({ trackId: 5, title: 'Song 5', guest: 1, votes: 1 });
      const state = JSON.parse((await call(url, token, '/api/state')).body) as WireState;
      expect(state.requests).toMatchObject([{ track: { id: 5 }, votes: 1, mine: true }]);
      expect((await dispatch('party.approve', { id: req?.id ?? 0 }, 'menu')).ok).toBe(true);
      expect(s.enqueued).toEqual([[5]]);
      expect((await s.remote.status()).requests).toEqual([]);
      // Declined: nothing queued.
      await run(url, token, 'party.request', { trackId: 6 });
      const second = (await s.remote.status()).requests[0]?.id ?? 0;
      expect((await dispatch('party.decline', { id: second }, 'menu')).ok).toBe(true);
      expect(s.enqueued).toEqual([[5]]);
    });

    it('names the guest from its token, never from what it sent', async () => {
      const s = setup({ voting: true });
      const a = await paired(s, 'guest');
      const b = await paired(s, 'guest');
      const bId = (await s.remote.status()).devices.find((d) => d.n === 2)?.id;
      await run(a.url, a.token, 'party.request', { trackId: 7, guest: bId });
      // B can still vote: A's request was A's.
      expect(await run(b.url, b.token, 'party.request', { trackId: 7 })).toMatchObject({
        ok: true,
      });
      expect((await s.remote.status()).requests).toMatchObject([{ guest: 1, votes: 2 }]);
      // From inside the app there is no guest to name.
      expect(await dispatch('party.request', { trackId: 7, guest: bId }, 'palette')).toMatchObject({
        ok: false,
        error: { code: 'PARTY_GUESTS_ONLY' },
      });
    });

    it('limits each guest per hour, and counts votes only when voting is on', async () => {
      const s = setup();
      const a = await paired(s, 'guest');
      const b = await paired(s, 'guest');
      for (const id of [1, 2, 3])
        expect(await run(a.url, a.token, 'party.request', { trackId: id })).toMatchObject({
          ok: true,
        });
      expect(await run(a.url, a.token, 'party.request', { trackId: 4 })).toMatchObject({
        status: 429,
        code: 'PARTY_RATE_LIMITED',
      });
      // Another guest has its own limit; without voting a second ask is refused.
      expect(await run(b.url, b.token, 'party.request', { trackId: 1 })).toMatchObject({
        code: 'PARTY_ALREADY',
      });
      expect(await run(b.url, b.token, 'party.request', { trackId: 99_999 })).toMatchObject({
        code: 'PARTY_UNKNOWN_TRACK',
      });
      // A guest sees only its own requests without voting.
      const seen = JSON.parse((await call(b.url, b.token, '/api/state')).body) as WireState;
      expect(seen.requests).toEqual([]);
      s.tick(3_600_000);
      expect(await run(a.url, a.token, 'party.request', { trackId: 4 })).toMatchObject({
        ok: true,
      });
      // With voting, everyone sees every request and the most wanted come first.
      s.settings.voting = true;
      expect(await run(b.url, b.token, 'party.request', { trackId: 3 })).toMatchObject({
        ok: true,
      });
      const voted = JSON.parse((await call(b.url, b.token, '/api/state')).body) as WireState;
      expect(voted.requests.map((r) => [r.track.id, r.votes, r.mine])).toEqual([
        [3, 2, true],
        [1, 1, false],
        [2, 1, false],
        [4, 1, false],
      ]);
      expect(await run(b.url, b.token, 'party.request', { trackId: 3 })).toMatchObject({
        code: 'PARTY_ALREADY',
      });
    });

    it('takes a removed guest’s votes away, and keeps what others asked for', async () => {
      const s = setup({ voting: true });
      const a = await paired(s, 'guest');
      const b = await paired(s, 'guest');
      await run(a.url, a.token, 'party.request', { trackId: 1 });
      await run(b.url, b.token, 'party.request', { trackId: 1 });
      await run(a.url, a.token, 'party.request', { trackId: 2 });
      const aId = (await s.remote.status()).devices.find((d) => d.n === 1)?.id ?? '';
      expect((await dispatch('remote.revoke', { id: aId }, 'menu')).ok).toBe(true);
      expect((await s.remote.status()).requests).toMatchObject([
        { trackId: 1, guest: 2, votes: 1 },
      ]);
      // Song 2 can be asked for again.
      expect(await run(b.url, b.token, 'party.request', { trackId: 2 })).toMatchObject({
        ok: true,
      });
    });

    it('queues at once with auto-approve', async () => {
      const s = setup({ autoApprove: true });
      const { url, token } = await paired(s, 'guest');
      expect(await run(url, token, 'party.request', { trackId: 8 })).toMatchObject({ ok: true });
      expect(s.enqueued).toEqual([[8]]);
      expect((await s.remote.status()).requests).toEqual([]);
    });
  });
});

describe('loadPage', () => {
  it('serves the page and what it loads, and nothing else from the folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-remote-page-'));
    mkdirSync(join(dir, 'remote-web'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(
      join(dir, 'remote-web', 'index.html'),
      '<script type="module" crossorigin src="../assets/remote-web-1.js"></script>' +
        '<link rel="stylesheet" href="../assets/remote-web-1.css">',
    );
    writeFileSync(join(dir, 'assets', 'remote-web-1.js'), 'import { a } from "./chunk-2.js";');
    writeFileSync(join(dir, 'assets', 'chunk-2.js'), 'export const a = 1;');
    writeFileSync(join(dir, 'assets', 'remote-web-1.css'), 'p{}');
    writeFileSync(join(dir, 'assets', 'ui-3.js'), 'secret');
    const page = await loadPage(dir);
    expect([...page.keys()].sort()).toEqual([
      '/',
      '/assets/chunk-2.js',
      '/assets/remote-web-1.css',
      '/assets/remote-web-1.js',
    ]);
    expect(page.get('/assets/remote-web-1.css')?.type).toContain('text/css');
  });
});

describe('ipv4Interfaces', () => {
  it('lists IPv4 addresses, loopback last, and no IPv6', () => {
    expect(
      ipv4Interfaces({
        lo: [
          { family: 'IPv4', address: '127.0.0.1', internal: true },
          { family: 'IPv6', address: '::1', internal: true },
        ],
        wlan0: [
          { family: 'IPv4', address: '192.168.1.23', internal: false },
          { family: 'IPv6', address: 'fe80::1', internal: false },
        ],
        eth0: [{ family: 4, address: '10.0.0.2', internal: false }],
      }),
    ).toEqual([
      { name: 'wlan0', address: '192.168.1.23' },
      { name: 'eth0', address: '10.0.0.2' },
      { name: 'lo', address: '127.0.0.1' },
    ]);
  });
});
