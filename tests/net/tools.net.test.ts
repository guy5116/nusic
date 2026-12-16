// `npm run test:net` (opt-in, real network): installs each managed tool into a throwaway
// userData exactly as the app does, then checks the yt-dlp flags Nusic uses against the
// installed binary's --help (rule 9) and that running it leaves its tree unchanged (ADR-029).
// Set NUSIC_RECORD_HELP=1 to refresh the recorded --help that CI checks against.
// Then the download contract (ADR-100): the runner resolves, downloads, tags and files one short
// CC0 recording from the Internet Archive, and every output format it relies on must parse.
// Set NUSIC_RECORD_YTDLP=1 to refresh the fake yt-dlp's ok.resolve and ok.download from it.
// The audio stays in the temp folder (rule 10).
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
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
import { fileInto } from '../../src/main/downloads/filing';
import { trackInfo } from '../../src/main/downloads/metadata';
import { downloadUrl, resolveUrl } from '../../src/main/downloads/runner';
import { createFfmpegTagWriter } from '../../src/main/tags/ffmpeg-tag-writer';
import { downloadArgs, isLive, isPlaylist, resolveArgs } from '../../src/main/downloads/ytdlp';
import { parseFile } from 'music-metadata';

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
    const r = await timed('install yt-dlp', () => manager.install('yt-dlp'));
    expect(r).toEqual({ ok: true, value: undefined });
    const active = await readInstall(manager.toolsDir, 'yt-dlp');
    expect(active.ok).toBe(true);
    if (active.ok)
      console.log(`yt-dlp ${active.value.version}: ${String(active.value.pin.files.length)} files`);
  });

  it('installs Deno', { timeout: 600_000 }, async () => {
    const r = await timed('install deno', () => manager.install('deno'));
    expect(r).toEqual({ ok: true, value: undefined });
  });

  it(
    'finds ffmpeg and ffprobe: the system package on Linux, or installs them',
    { timeout: 600_000 },
    async () => {
      if (process.platform === 'win32') {
        expect(await manager.install('ffmpeg')).toEqual({ ok: true, value: undefined });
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

// "Musopen - The Complete Chopin Collection", CC0 1.0 (licenseurl on the item): 32 s, 730 KB.
const CC0_TRACK = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';
const SCENARIOS = fileURLToPath(new URL('../fixtures/fake-tools/scenarios', import.meta.url));
const COVER = readFileSync(
  fileURLToPath(new URL('../fixtures/generated/audio/cover.jpg', import.meta.url)),
);

describe('download contract (ytdlp-runner.md, against the installed yt-dlp)', () => {
  it('resolves, downloads, tags and files one CC0 recording', { timeout: 300_000 }, async () => {
    const [ytdlp, ffmpeg] = [await manager.resolve('yt-dlp'), await manager.resolve('ffmpeg')];
    if (!ytdlp.ok || !ffmpeg.ok) throw new Error('tools missing');
    const staging = join(userData, 'staging', 'contract');
    const tmp = join(staging, '.tmp');
    mkdirSync(tmp, { recursive: true });
    const ctx = {
      cwd: staging,
      env: toolEnv({ userData, tmpDir: tmp, toolDirs: [] }),
      signal: new AbortController().signal,
    };
    const o = {
      deno: null,
      cacheDir: join(userData, 'cache', 'yt-dlp'),
      ffmpegDir: join(ffmpeg.value, '..'),
      staging,
      tmp,
      format: 'mp3',
      mp3Quality: 'v0',
    } as const;

    const resolved = await timed('resolve', () =>
      resolveUrl(ytdlp.value, resolveArgs(o, CC0_TRACK), ctx),
    );
    if (!resolved.ok) throw new Error(resolved.error.code);
    expect([isPlaylist(resolved.value), isLive(resolved.value)]).toEqual([false, false]);
    expect(resolved.value.duration).toBeCloseTo(32.35, 0);

    const raw: string[] = [];
    const stages = new Set<string>();
    const done = await timed('download', () =>
      downloadUrl(ytdlp.value, downloadArgs(o, CC0_TRACK), {
        ...ctx,
        durationS: resolved.value.duration ?? null,
        onStage: (stage) => stages.add(stage),
        onRaw: (line, stream) => raw.push(`${stream} ${line}`),
      }),
    );
    if (!done.ok) throw new Error(done.error.code);
    expect([...stages]).toEqual(['downloading', 'postprocessing']);
    const meta = trackInfo(done.value);
    expect([meta.title, meta.artists]).toEqual(['Prelude Op. 28 no. 14', ['aaron@musopen.org']]);
    const staged = readdirSync(staging).filter((f) => f.endsWith('.mp3'));
    expect(staged).toHaveLength(1);
    // A file in an Internet Archive item has no thumbnail: ThumbnailsConvertor still runs (before
    // the download, ADR-126) and nothing is written, so the job gets no cover. The fake yt-dlp's
    // scenarios with a `thumb` line cover the thumbnail path.
    expect(readdirSync(staging).filter((f) => /\.(?:jpe?g|png|webp)$/u.test(f))).toEqual([]);

    // The tasks window's square crop needs Electron; the test embeds a generated cover as it is.
    const audio = join(staging, staged[0] ?? '');
    const tag = await createFfmpegTagWriter({ tools: manager, userData }).write(
      audio,
      {
        title: meta.title,
        artists: meta.artists,
        album: meta.album,
        albumArtists: meta.albumArtists,
        track: null,
        disc: null,
        year: meta.year,
        genres: meta.genres,
        cover: { data: COVER, mime: 'image/jpeg', width: 0, height: 0 },
        custom: { NUSIC_SOURCE: done.value.webpage_url ?? CC0_TRACK },
      },
      { within: staging, id3v2Version: 4, signal: ctx.signal, timeoutMs: 60_000 },
    );
    expect(tag.ok).toBe(true);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nusic-net-library-')));
    const artist = meta.artists[0] ?? '';
    const filed = await fileInto(root, [artist, 'Singles'], meta.title, 'mp3', audio);
    expect(filed).toMatchObject({
      ok: true,
      value: { rel: 'aaron@musopen.org/Singles/Prelude Op. 28 no. 14.mp3' },
    });
    const tags = await parseFile(join(root, ...(filed.ok ? filed.value.rel.split('/') : [])), {
      duration: true,
    });
    expect([tags.common.title, tags.common.artist]).toEqual([meta.title, artist]);
    expect(tags.common.picture?.[0]?.data.byteLength).toBe(COVER.byteLength);
    expect(tags.format.duration).toBeCloseTo(32.35, 0);

    const missing = await resolveUrl(
      ytdlp.value,
      resolveArgs(o, 'https://archive.org/details/nusic-no-such-item-2026'),
      ctx,
    );
    expect(missing).toMatchObject({ ok: false, error: { code: 'UNAVAILABLE' } });

    // YouTube, resolve only (no audio): Deno under the scrubbed env solves the challenges.
    // jNQXAC9IVRw ("Me at the zoo") is long-lived; only its metadata is fetched (ADR-108).
    const deno = await manager.resolve('deno');
    if (!deno.ok) throw new Error('deno missing');
    const yt = await timed('resolve a YouTube video with Deno', () =>
      resolveUrl(
        ytdlp.value,
        resolveArgs({ ...o, deno: deno.value }, 'https://www.youtube.com/watch?v=jNQXAC9IVRw'),
        ctx,
      ),
    );
    if (!yt.ok) throw new Error(`YouTube resolve: ${yt.error.code}`);
    expect([isPlaylist(yt.value), isLive(yt.value), yt.value.id]).toEqual([
      false,
      false,
      'jNQXAC9IVRw',
    ]);

    if (process.env.NUSIC_RECORD_YTDLP) {
      // Parsed fields only: the raw -J output carries the site's session cookies.
      const staged0 = staged[0] ?? '';
      writeFileSync(
        join(SCENARIOS, 'ok.resolve'),
        `out ${JSON.stringify(resolved.value)}\nexit 0\n`,
      );
      writeFileSync(
        join(SCENARIOS, 'ok.download'),
        [
          `audio ${staged0}`,
          // The real download takes a moment after the thumbnail; the fake's would not, and its
          // two pipes would race (ADR-101, ADR-126).
          ...raw
            .filter((l) => / NUSIC_/.test(l))
            .flatMap((l) => (l.includes('ThumbnailsConvertor finished') ? [l, 'sleep 0.2'] : [l])),
          'exit 0',
          '',
        ]
          .join('\n')
          .replaceAll(staging, '@STAGING@'),
      );
    }
  });
});
