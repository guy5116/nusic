// `npm run test:net` (opt-in, real network): installs each managed tool into a throwaway
// userData exactly as the app does, then checks the yt-dlp flags Nusic uses against the
// installed binary's --help (rule 9) and that running it leaves its tree unchanged (ADR-029).
// Set NUSIC_RECORD_HELP=1 to refresh the recorded --help that CI checks against.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { EventPayload } from '../../src/shared/ipc/contract';
import { createNetClient, type Transport } from '../../src/main/net/client';
import { toolEnv } from '../../src/main/tools/env';
import { readInstall } from '../../src/main/tools/layout';
import { ToolManager } from '../../src/main/tools/manager';
import { verifyTreeOffThread } from '../../src/main/tools/verify';
import { helpFlags, YTDLP_FLAGS } from '../../src/main/tools/ytdlp-flags';

const WORKER = fileURLToPath(new URL('../../src/main/tools/tree.ts', import.meta.url));
const FIXTURE = fileURLToPath(new URL('../fixtures/ytdlp-help.txt', import.meta.url));

// Node's fetch stands in for Electron's net.request, which needs a running app. Redirects come
// back unfollowed, as the client expects. A generic User-Agent: this is a test run, not the app.
const transport: Transport = async (req) => {
  const res = await fetch(req.url, {
    method: req.method,
    headers: { ...req.headers, 'user-agent': 'generic-client/1.0' },
    redirect: 'manual',
    signal: req.signal,
  });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  const stream = res.body;
  return {
    status: res.status,
    headers,
    body: (async function* () {
      if (stream) for await (const chunk of stream) yield chunk;
    })(),
  };
};

const userData = mkdtempSync(join(tmpdir(), 'nusic-net-tools-'));
const notices: EventPayload<'app.notice'>[] = [];
const manager = new ToolManager({
  userData,
  http: createNetClient({ transport, isOffline: () => false }),
  isOffline: () => false,
  options: () => ({ channel: 'stable', ffmpegBuild: 'yt-dlp', autoUpdate: false, paths: {} }),
  confirm: () => Promise.resolve(true),
  notify: (n) => notices.push(n),
  changed: () => undefined,
  workerFile: WORKER,
  display: (p) => p,
});
afterAll(() => {
  manager.stop();
  console.log(`tools installed under ${userData}`);
});

const timed = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t0 = performance.now();
  const r = await fn();
  console.log(`${label}: ${(performance.now() - t0).toFixed(0)} ms`);
  return r;
};

describe('tool manager against the real releases', () => {
  it('installs yt-dlp (unpacked build)', { timeout: 600_000 }, async () => {
    await manager.start();
    const r = await timed('install yt-dlp', () => manager.install('yt-dlp', 'install'));
    expect(r).toEqual({ ok: true, value: undefined });
    const active = await readInstall(manager.toolsDir, 'yt-dlp');
    expect(active.ok).toBe(true);
    if (active.ok)
      console.log(`yt-dlp ${active.value.version}: ${String(active.value.pin.files.length)} files`);
  });

  it('installs Deno', { timeout: 600_000 }, async () => {
    const r = await timed('install deno', () => manager.install('deno', 'install'));
    expect(r).toEqual({ ok: true, value: undefined });
  });

  it(
    'finds ffmpeg and ffprobe: the system package on Linux, or installs them',
    { timeout: 600_000 },
    async () => {
      if (process.platform === 'win32') {
        expect(await manager.install('ffmpeg', 'install')).toEqual({ ok: true, value: undefined });
      }
      const ffmpeg = (await manager.status()).tools.find((t) => t.install === 'ffmpeg');
      for (const b of ffmpeg?.binaries ?? []) {
        console.log(
          `${b.binary}: ${b.found ? `${b.found.origin} ${b.found.version}` : 'not found'}`,
        );
        expect(b.found).not.toBeNull();
      }
      expect((await manager.resolve('ffprobe')).ok).toBe(true);
    },
  );

  it('yt-dlp --help lists every flag Nusic uses, and running it changes nothing', async () => {
    const exe = await timed('first resolve (verifies the tree)', () => manager.resolve('yt-dlp'));
    expect(exe.ok).toBe(true);
    if (!exe.ok) return;
    const tmpDir = join(userData, 'toolhome', 'tmp');
    mkdirSync(tmpDir, { recursive: true });
    const env = toolEnv({ userData, tmpDir, toolDirs: [] });
    const run = (args: string[]) =>
      spawnSync(exe.value, args, { env, cwd: tmpDir, encoding: 'utf8', windowsHide: true });
    const help = run(['--help']);
    expect(help.status).toBe(0);
    const listed = helpFlags(help.stdout);
    expect(YTDLP_FLAGS.filter((f) => !listed.has(f))).toEqual([]);

    const version = run(['--version']).stdout.trim();
    const starts: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      run(['--version']);
      starts.push(performance.now() - t0);
    }
    starts.sort((a, b) => a - b);
    console.log(`yt-dlp ${version} --version median ${(starts[2] ?? 0).toFixed(0)} ms`);
    if (process.env.NUSIC_RECORD_HELP)
      writeFileSync(FIXTURE, `# yt-dlp ${version} --help\n${help.stdout}`);

    const active = await readInstall(manager.toolsDir, 'yt-dlp');
    if (!active.ok) throw new Error('not installed');
    const verified = await timed('verify the yt-dlp tree after running it', () =>
      verifyTreeOffThread(active.value.root, active.value.pin.files, WORKER),
    );
    expect(verified).toEqual({ ok: true, value: undefined });
  });
});
