// The tool manager end to end against a scripted transport: generated zips with real
// checksums, GitHub's redirect to its asset host, and fake tools that are shell scripts.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EventPayload } from '../../shared/ipc/contract';
import { createNetClient, type TransportRequest } from '../net/client';
import { readInstall } from './layout';
import { DAY_MS, distroOf, ToolManager, type ToolManagerDeps, type ToolOptions } from './manager';
import { resetVerified } from './verify';
import { makeZip, type ZipSpec } from './zip.fixture';

// Files under a "system" folder pass the ownership rule here, as root-owned ones would.
vi.mock('./ownership', async (importOriginal) => {
  const real = await importOriginal<typeof import('./ownership')>();
  return {
    ...real,
    checkSystemBinary: async (p: string) =>
      p.includes('/system/') && existsSync(p) ? { ok: true, path: p } : real.checkSystemBinary(p),
  };
});

const POSIX = process.platform !== 'win32';
const WORKER = fileURLToPath(new URL('./tree.ts', import.meta.url));
const ASSET_HOST = 'https://release-assets.githubusercontent.com/asset/';

type Route = { status?: number; body?: string | Buffer; location?: string };

let base: string;
let routes: Map<string, Route>;
let calls: string[];
let notices: EventPayload<'app.notice'>[];
let consent: boolean[];
let answer: boolean;
let offline: boolean;
let clock: number;
let options: ToolOptions;

function harness(extra: Partial<ToolManagerDeps> = {}): ToolManager {
  const http = createNetClient({
    transport: (req: TransportRequest) => {
      calls.push(req.url);
      const r = routes.get(req.url) ?? { status: 404, body: 'no' };
      const body = Buffer.from(r.body ?? '');
      return Promise.resolve({
        status: r.status ?? 200,
        headers: r.location ? { location: r.location } : {},
        body: (async function* () {
          await Promise.resolve();
          yield body;
        })(),
      });
    },
    isOffline: () => offline,
    sleep: () => Promise.resolve(),
  });
  return new ToolManager({
    userData: base,
    http,
    isOffline: () => offline,
    options: () => options,
    confirm: () => {
      consent.push(answer);
      return Promise.resolve(answer);
    },
    notify: (n) => notices.push(n),
    changed: () => undefined,
    workerFile: WORKER,
    display: (p) => p,
    target: { platform: 'linux', arch: 'x64' },
    now: () => clock,
    distroIds: () => Promise.resolve(['cachyos', 'arch']),
    ...extra,
  });
}

const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** A GitHub download: github.com redirects to the asset host, which serves the bytes. */
function asset(repo: string, tag: string, name: string, body: string | Buffer): void {
  const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
  const target = `${ASSET_HOST}${sha(Buffer.from(`${repo}${tag}${name}`))}`;
  routes.set(url, { status: 302, location: target });
  routes.set(target, { body });
}

/** A fake unpacked yt-dlp release: the zip, SHA2-256SUMS and the API's latest-release answer. */
function ytdlpRelease(version: string, opts: { files?: ZipSpec[]; tamper?: boolean } = {}): void {
  const zip = makeZip([
    { name: 'yt-dlp_linux', data: `#!/bin/sh\necho ${version}\n`, mode: 0o100755 },
    { name: '_internal/', mode: 0o040755 },
    { name: '_internal/base_library.zip', data: 'python stdlib' },
    ...(opts.files ?? []),
  ]);
  const served = opts.tamper ? Buffer.concat([zip, Buffer.from('x')]) : zip;
  routes.set('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', {
    body: JSON.stringify({
      tag_name: version,
      assets: [{ name: 'yt-dlp_linux.zip', size: served.length }],
    }),
  });
  asset('yt-dlp/yt-dlp', version, 'SHA2-256SUMS', `${sha(zip)}  yt-dlp_linux.zip\n`);
  asset('yt-dlp/yt-dlp', version, 'yt-dlp_linux.zip', served);
}

function denoRelease(version: string): void {
  const zip = makeZip([
    { name: 'deno', data: `#!/bin/sh\necho "deno ${version} (stable)"\n`, mode: 0o100755 },
  ]);
  const name = 'deno-x86_64-unknown-linux-gnu.zip';
  routes.set('https://api.github.com/repos/denoland/deno/releases/latest', {
    body: JSON.stringify({ tag_name: `v${version}`, assets: [{ name, size: zip.length }] }),
  });
  asset('denoland/deno', `v${version}`, `${name}.sha256sum`, `${sha(zip)}  ${name}\n`);
  asset('denoland/deno', `v${version}`, name, zip);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'nusic-tools-'));
  routes = new Map();
  calls = [];
  notices = [];
  consent = [];
  answer = true;
  offline = false;
  clock = 1_000 * DAY_MS;
  options = { channel: 'stable', ffmpegBuild: 'yt-dlp', autoUpdate: false, paths: {} };
  resetVerified();
});

const tools = (): string => join(base, 'tools');

describe('tool manager: consent and offline', () => {
  it('asks first and downloads nothing without consent', async () => {
    ytdlpRelease('2026.12.12');
    answer = false;
    const m = harness();
    expect(await m.install('yt-dlp')).toEqual({ ok: true, value: undefined });
    expect(consent).toEqual([false]);
    expect(calls).toEqual([]);
    expect((await readInstall(tools(), 'yt-dlp')).ok).toBe(false);
  });

  it('refuses every download and check offline, before asking', async () => {
    ytdlpRelease('2026.12.12');
    offline = true;
    const m = harness();
    const r = await m.install('yt-dlp');
    expect(r.ok ? null : r.error.code).toBe('NET_OFFLINE');
    const u = await m.checkUpdates(true);
    expect(u.ok ? null : u.error.code).toBe('NET_OFFLINE');
    expect(await m.checkUpdates(false)).toEqual({ ok: true, value: undefined });
    expect(consent).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('leaves ffmpeg to the system package on Linux', async () => {
    const m = harness();
    const r = await m.install('ffmpeg');
    expect(r.ok ? null : r.error.code).toBe('TOOL_UNSUPPORTED');
    expect(consent).toEqual([]);
    await m.start();
    m.stop();
    const s = await m.status();
    expect(s.tools.find((t) => t.install === 'ffmpeg')?.installable).toBe(false);
    expect(s.largest).toBe('deno'); // the largest download on Linux, said before consent
    expect(s.distro).toBe('arch');
  });

  it('picks the package manager for the ffmpeg hint', () => {
    expect(distroOf(['ubuntu', 'debian'])).toBe('debian');
    expect(distroOf(['opensuse-tumbleweed', 'suse'])).toBe('suse');
    expect(distroOf(['nixos'])).toBeNull();
  });
});

describe.skipIf(!POSIX)('tool manager: install, verify, update, rollback', () => {
  it('installs through the redirect, pins every file and activates the version', async () => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    expect(await m.install('yt-dlp')).toEqual({ ok: true, value: undefined });
    const active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && active.value.version).toBe('2026.12.12');
    expect(active.ok && active.value.pin.files.map((f) => f.path)).toEqual([
      '_internal/base_library.zip',
      'yt-dlp_linux',
    ]);
    expect(calls.some((u) => u.startsWith(ASSET_HOST))).toBe(true);
    expect(readdirSync(join(tools(), '.staging'))).toEqual([]);
    const path = await m.resolve('yt-dlp');
    expect(path).toEqual({
      ok: true,
      value: join(tools(), 'yt-dlp', '2026.12.12', 'yt-dlp_linux'),
    });
    expect(notices.map((n) => n.messageKey)).toEqual(['notice.tools.installed']);
    const s = await m.status();
    expect(s.tools[0]?.managed).toMatchObject({ version: '2026.12.12', health: 'ok' });
    expect(s.tools[0]?.binaries[0]?.found?.origin).toBe('managed');
  });

  it('refuses a download that does not match its published checksum', async () => {
    ytdlpRelease('2026.12.12', { tamper: true });
    const m = harness();
    const r = await m.install('yt-dlp');
    expect(r.ok ? null : r.error.code).toBe('TOOL_CHECKSUM_MISMATCH');
    expect((await readInstall(tools(), 'yt-dlp')).ok).toBe(false);
    expect(existsSync(join(tools(), 'yt-dlp'))).toBe(false);
    expect(readdirSync(join(tools(), '.staging'))).toEqual([]);
  });

  it('refuses a traversal entry even in an archive whose checksum matches', async () => {
    ytdlpRelease('2026.12.12', { files: [{ name: '../../escaped', data: 'x' }] });
    const m = harness();
    const r = await m.install('yt-dlp');
    expect(r.ok ? null : r.error.code).toBe('TOOL_ARCHIVE_INVALID');
    expect(existsSync(join(base, 'escaped'))).toBe(false);
    expect(existsSync(join(tools(), 'escaped'))).toBe(false);
    expect((await readInstall(tools(), 'yt-dlp')).ok).toBe(false);
  });

  it('refuses a tool that writes into its own tree when it runs (ADR-029)', async () => {
    ytdlpRelease('2026.12.12');
    const zip = makeZip([
      {
        name: 'yt-dlp_linux',
        data: '#!/bin/sh\ntouch "$(dirname "$0")/__pycache__"\necho 2026.12.12\n',
        mode: 0o100755,
      },
    ]);
    routes.set('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', {
      body: JSON.stringify({
        tag_name: '2026.12.12',
        assets: [{ name: 'yt-dlp_linux.zip', size: zip.length }],
      }),
    });
    asset('yt-dlp/yt-dlp', '2026.12.12', 'SHA2-256SUMS', `${sha(zip)}  yt-dlp_linux.zip\n`);
    asset('yt-dlp/yt-dlp', '2026.12.12', 'yt-dlp_linux.zip', zip);
    const r = await harness().install('yt-dlp');
    expect(r.ok ? null : r.error.code).toBe('TOOL_TAMPERED');
    expect((await readInstall(tools(), 'yt-dlp')).ok).toBe(false);
  });

  it.each([
    [
      'a changed file',
      (dir: string) => {
        appendFileSync(join(dir, '_internal/base_library.zip'), '!');
      },
    ],
    [
      'a missing file',
      (dir: string) => {
        rmSync(join(dir, '_internal/base_library.zip'));
      },
    ],
    [
      'an added file',
      (dir: string) => {
        writeFileSync(join(dir, '_internal/evil.pth'), 'import x');
      },
    ],
  ])('refuses to hand out a tree with %s, next session', async (_label, tamper) => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    await m.install('yt-dlp');
    expect((await m.resolve('yt-dlp')).ok).toBe(true);
    tamper(join(tools(), 'yt-dlp', '2026.12.12'));
    resetVerified(); // a new session
    const next = harness();
    await next.refresh();
    const r = await next.resolve('yt-dlp');
    expect(r.ok ? null : r.error.code).toBe('TOOL_TAMPERED');
    expect((await next.status()).tools[0]?.managed?.health).toBe('tampered');
    // Diagnostics' verify says the same, and a reinstall repairs it.
    expect((await next.verify('yt-dlp')).ok).toBe(false);
    expect((await next.install('yt-dlp')).ok).toBe(true);
    expect(consent).toEqual([true]); // only the first install asked
    resetVerified();
    expect((await next.resolve('yt-dlp')).ok).toBe(true);
  });

  it('refuses a tampered single-binary install at launch', async () => {
    denoRelease('2.9.9');
    const m = harness();
    await m.install('deno');
    appendFileSync(join(tools(), 'deno', '2.9.9', 'deno'), '# changed');
    resetVerified();
    let news = 0;
    const next = harness({
      changed: () => {
        news++;
      },
    });
    await next.start();
    next.stop();
    await vi.waitFor(
      async () => {
        expect((await next.status()).tools[2]?.managed?.health).toBe('tampered');
      },
      { timeout: 20_000, interval: 50 },
    );
    const seen = news;
    expect((await next.resolve('deno')).ok).toBe(false);
    expect((await next.resolve('deno')).ok).toBe(false);
    // No news without a change: the analysis queue retries on news (ADR-233).
    expect(news).toBe(seen);
  });

  it('a failed Verify outranks an earlier pass in the same session', async () => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    await m.install('yt-dlp');
    expect((await m.resolve('yt-dlp')).ok).toBe(true);
    appendFileSync(join(tools(), 'yt-dlp', '2026.12.12', '_internal/base_library.zip'), '!');
    expect((await m.verify('yt-dlp')).ok).toBe(false);
    const r = await m.resolve('yt-dlp');
    expect(r.ok ? null : r.error.code).toBe('TOOL_TAMPERED');
  });

  it('runs one install of a tool at a time', async () => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    const [a, b] = await Promise.all([m.install('yt-dlp'), m.install('yt-dlp')]);
    expect(a.ok).toBe(true);
    expect(b.ok ? null : b.error.code).toBe('TOOL_BUSY');
    expect(consent).toEqual([true]);
  });

  it('updates, keeps the previous version, rolls back and holds the update', async () => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    await m.install('yt-dlp');
    ytdlpRelease('2026.12.20');
    expect((await m.install('yt-dlp')).ok).toBe(true);
    let active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && [active.value.version, active.value.previous]).toEqual([
      '2026.12.20',
      '2026.12.12',
    ]);
    expect((await m.rollback('yt-dlp')).ok).toBe(true);
    active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && [active.value.version, active.value.previous]).toEqual([
      '2026.12.12',
      '2026.12.20',
    ]);
    expect(await m.resolve('yt-dlp')).toEqual({
      ok: true,
      value: join(tools(), 'yt-dlp', '2026.12.12', 'yt-dlp_linux'),
    });
    // The version rolled back from is not offered again, even with auto-update on.
    options.autoUpdate = true;
    notices = [];
    await m.checkUpdates(true);
    expect((await m.status()).tools[0]?.available).toBeNull();
    active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && active.value.version).toBe('2026.12.12');
    expect(notices).toEqual([]);
  });

  // Audit S2-4 (ADR-581): the hourly timer runs `void checkUpdates(false)`, so a failed write of
  // updates.json (a full disk, a read-only profile) rejected into main's fatal handler.
  it('goes on when updates.json cannot be written', async () => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    await m.install('yt-dlp');
    // A folder with something in it where the file goes: the write's rename fails.
    rmSync(join(tools(), 'updates.json'));
    mkdirSync(join(tools(), 'updates.json', 'held'), { recursive: true });
    ytdlpRelease('2026.12.20');
    notices = [];
    clock += DAY_MS;
    expect(await m.checkUpdates(false)).toEqual({ ok: true, value: undefined });
    expect(notices.map((n) => n.messageKey)).toEqual(['notice.tools.available']);
    expect((await m.status()).tools[0]?.available).toBe('2026.12.20');
  });

  it('checks for updates at most daily, notifies once, installs only with auto-update', async () => {
    ytdlpRelease('2026.12.12');
    const m = harness();
    await m.install('yt-dlp');
    notices = [];
    calls = [];
    await m.checkUpdates(false);
    expect(calls).toEqual(['https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest']);
    ytdlpRelease('2026.12.20');
    clock += DAY_MS / 2;
    await m.checkUpdates(false);
    expect(calls).toHaveLength(1); // not a day yet
    clock += DAY_MS;
    await m.checkUpdates(false);
    await m.checkUpdates(true);
    expect(notices).toEqual([
      {
        level: 'info',
        messageKey: 'notice.tools.available',
        params: { name: 'yt-dlp', version: '2026.12.20' },
      },
    ]);
    expect((await m.status()).tools[0]?.available).toBe('2026.12.20');
    let active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && active.value.version).toBe('2026.12.12');
    // The finding survives a restart.
    expect((await harness().status()).tools[0]).toBeDefined();
    options.autoUpdate = true;
    await m.checkUpdates(true);
    active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && active.value.version).toBe('2026.12.20');
    expect((await m.status()).tools[0]?.available).toBeNull();
  });

  it('follows the nightly channel when chosen', async () => {
    options.channel = 'nightly';
    const zip = makeZip([
      { name: 'yt-dlp_linux', data: '#!/bin/sh\necho 2026.12.14.235905\n', mode: 0o100755 },
    ]);
    routes.set('https://api.github.com/repos/yt-dlp/yt-dlp-nightly-builds/releases/latest', {
      body: JSON.stringify({
        tag_name: '2026.12.14.235905',
        assets: [{ name: 'yt-dlp_linux.zip', size: zip.length }],
      }),
    });
    const repo = 'yt-dlp/yt-dlp-nightly-builds';
    asset(repo, '2026.12.14.235905', 'SHA2-256SUMS', `${sha(zip)}  yt-dlp_linux.zip\n`);
    asset(repo, '2026.12.14.235905', 'yt-dlp_linux.zip', zip);
    expect((await harness().install('yt-dlp')).ok).toBe(true);
    const active = await readInstall(tools(), 'yt-dlp');
    expect(active.ok && active.value.version).toBe('2026.12.14.235905');
  });

  it('accepts a changed system binary: it is never hash-pinned', async () => {
    const dir = join(base, 'system');
    mkdirSync(dir);
    const ffmpeg = join(dir, 'ffmpeg');
    writeFileSync(ffmpeg, '#!/bin/sh\necho "ffmpeg version 7.1"\n', { mode: 0o755 });
    options.paths = { ffmpeg };
    const m = harness();
    await m.refresh();
    expect(await m.resolve('ffmpeg')).toEqual({ ok: true, value: ffmpeg });
    writeFileSync(ffmpeg, '#!/bin/sh\necho "ffmpeg version 7.2"\n', { mode: 0o755 }); // pacman -Syu
    expect(await m.resolve('ffmpeg')).toEqual({ ok: true, value: ffmpeg });
    await m.refresh();
    const s = await m.status();
    expect(s.tools[1]?.binaries[0]?.found).toEqual({
      path: ffmpeg,
      origin: 'configured',
      version: '7.2',
    });
    expect(existsSync(join(tools(), 'ffmpeg'))).toBe(false);
  });

  it('checks a file the user picks before it is used', async () => {
    const mine = join(base, 'home', 'yt-dlp');
    mkdirSync(join(base, 'home'));
    writeFileSync(mine, '#!/bin/sh\necho 2026.12.12\n', { mode: 0o755 });
    const r = await harness().checkChosen('yt-dlp', mine);
    expect(r.ok ? null : r.error.messageKey).toBe('tools.reason.writable');
  });

  it('clears staging left behind by a crash', async () => {
    mkdirSync(join(tools(), '.staging', 'abc'), { recursive: true });
    writeFileSync(join(tools(), '.staging', 'abc', 'download.zip'), 'partial');
    const m = harness();
    await m.start();
    m.stop();
    expect(existsSync(join(tools(), '.staging'))).toBe(false);
  });
});
