import { describe, expect, it } from 'vitest';
import { createNetClient } from '../net/client';
import {
  approxSize,
  latestRelease,
  managed,
  onlyHash,
  sumsLine,
  type SourceOptions,
} from './sources';

const H = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

/** Answers each URL from a table; records what was asked. */
function client(table: Record<string, string>) {
  const calls: string[] = [];
  const http = createNetClient({
    transport: (req) => {
      calls.push(req.url);
      const body = table[req.url];
      return Promise.resolve({
        status: body === undefined ? 404 : 200,
        headers: {},
        body: (async function* () {
          await Promise.resolve();
          yield new TextEncoder().encode(body ?? '');
        })(),
      });
    },
    isOffline: () => false,
    sleep: () => Promise.resolve(),
  });
  return { http, calls };
}

const win: SourceOptions = {
  target: { platform: 'win32', arch: 'x64' },
  channel: 'stable',
  ffmpegBuild: 'yt-dlp',
};

describe('checksum files', () => {
  it('reads sha256sum lines by asset name', () => {
    const text = `${H}  yt-dlp_linux.zip\n${H2} *yt-dlp_win.zip\r\n`;
    expect(sumsLine('yt-dlp_win.zip')(text)).toBe(H2);
    expect(sumsLine('yt-dlp_linux.zip')(text)).toBe(H);
    expect(sumsLine('yt-dlp_macos.zip')(text)).toBeNull();
    expect(sumsLine('yt-dlp')(text)).toBeNull(); // no prefix matches
  });

  it("reads a one-asset file in Deno's two formats and gyan's bare hash", () => {
    expect(onlyHash(`${H}  deno-x86_64-unknown-linux-gnu.zip\n`)).toBe(H);
    const powershell = `\r\nAlgorithm : SHA256\r\nHash      : ${H2.toUpperCase()}\r\nPath      : C:\\a\\deno.zip\r\n`;
    expect(onlyHash(powershell)).toBe(H2);
    expect(onlyHash(H)).toBe(H);
    expect(onlyHash(`${H}\n${H2}\n`)).toBeNull();
    expect(onlyHash('nothing here')).toBeNull();
  });
});

describe('release sources', () => {
  it('uses the unpacked yt-dlp build and its real executable name per platform', async () => {
    const latest = JSON.stringify({
      tag_name: '2026.12.12',
      assets: [
        { name: 'yt-dlp_win.zip', size: 23971608 },
        { name: 'yt-dlp_win_arm64.zip', size: 23269836 },
      ],
    });
    const { http } = client({
      'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest': latest,
    });
    const r = await latestRelease('yt-dlp', http, win);
    expect(r.ok && r.value).toMatchObject({
      version: '2026.12.12',
      url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_win.zip',
      checksumUrl: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/SHA2-256SUMS',
      executables: { 'yt-dlp': 'yt-dlp.exe' },
      maxBytes: 23971608,
    });
    const arm = await latestRelease('yt-dlp', http, {
      ...win,
      target: { platform: 'win32', arch: 'arm64' },
    });
    expect(arm.ok && arm.value.executables).toEqual({ 'yt-dlp': 'yt-dlp_arm64.exe' });
  });

  it('refuses a tag that could not name a folder', async () => {
    const { http } = client({
      'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest': JSON.stringify({
        tag_name: '../evil',
        assets: [{ name: 'yt-dlp_win.zip', size: 1 }],
      }),
    });
    const r = await latestRelease('yt-dlp', http, win);
    expect(r.ok ? null : r.error.code).toBe('NET_BAD_BODY');
  });

  it("takes only deno from Deno's zip and strips the tag's v", async () => {
    const { http } = client({
      'https://api.github.com/repos/denoland/deno/releases/latest': JSON.stringify({
        tag_name: 'v2.9.9',
        assets: [{ name: 'deno-x86_64-pc-windows-msvc.zip', size: 44360302 }],
      }),
    });
    const r = await latestRelease('deno', http, win);
    expect(r.ok && r.value.version).toBe('2.9.9');
    expect(r.ok && r.value.checksumUrl).toBe(
      'https://github.com/denoland/deno/releases/download/v2.9.9/deno-x86_64-pc-windows-msvc.zip.sha256sum',
    );
    expect(r.ok && [r.value.map('deno.exe'), r.value.map('other')]).toEqual(['deno.exe', null]);
  });

  it("picks FFmpeg-Builds' newest dated build, never the rolling one, and only what Nusic runs", async () => {
    const release = (tag: string, n: string) => ({
      tag_name: tag,
      assets: [
        { name: 'checksums.sha256', size: 900 },
        { name: `ffmpeg-${n}-win64-gpl-shared.zip`, size: 92475251 },
        { name: `ffmpeg-${n}-win64-gpl.zip`, size: 205753915 },
      ],
    });
    const { http } = client({
      'https://api.github.com/repos/yt-dlp/FFmpeg-Builds/releases?per_page=10': JSON.stringify([
        { ...release('latest', 'master-latest') },
        release('autobuild-2026-12-16-07-14', 'N-130073-g2a475454f8'),
        release('autobuild-2026-12-15-12-39', 'N-129999-g28c10b376f'),
      ]),
    });
    const r = await latestRelease('ffmpeg', http, win);
    expect(r.ok && r.value).toMatchObject({
      version: 'N-130073-g2a475454f8',
      url: 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/autobuild-2026-12-16-07-14/ffmpeg-N-130073-g2a475454f8-win64-gpl-shared.zip',
      executables: { ffmpeg: 'bin/ffmpeg.exe', ffprobe: 'bin/ffprobe.exe' },
    });
    const map = r.ok ? r.value.map : () => null;
    const dir = 'ffmpeg-N-130073-g2a475454f8-win64-gpl-shared';
    expect(map(`${dir}/bin/ffmpeg.exe`)).toBe('bin/ffmpeg.exe');
    expect(map(`${dir}/bin/avcodec-63.dll`)).toBe('bin/avcodec-63.dll');
    expect(map(`${dir}/bin/ffplay.exe`)).toBeNull();
    expect(map(`${dir}/doc/faq.html`)).toBeNull();
    expect(map(`${dir}/bin/sub/x.dll`)).toBeNull();
  });

  it("reads gyan.dev's release version and checks it before building a URL", async () => {
    const opts: SourceOptions = { ...win, ffmpegBuild: 'gyan' };
    const good = client({ 'https://www.gyan.dev/ffmpeg/builds/release-version': '9.1\n' });
    const r = await latestRelease('ffmpeg', good.http, opts);
    expect(r.ok && [r.value.url, r.value.checksumUrl]).toEqual([
      'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip',
      'https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip.sha256',
    ]);
    expect(r.ok && r.value.map('ffmpeg-9.1-essentials_build/bin/ffprobe.exe')).toBe(
      'bin/ffprobe.exe',
    );
    expect(r.ok && r.value.map('ffmpeg-9.1-essentials_build/bin/ffplay.exe')).toBeNull();
    const bad = client({ 'https://www.gyan.dev/ffmpeg/builds/release-version': '9.1/../x' });
    const rb = await latestRelease('ffmpeg', bad.http, opts);
    expect(rb.ok ? null : rb.error.code).toBe('TOOL_NO_RELEASE');
  });

  it('manages ffmpeg only on Windows, and says Deno is the big one on Linux', () => {
    const linux = { ...win, target: { platform: 'linux' as const, arch: 'x64' } };
    expect(managed('ffmpeg', linux)).toBe(false);
    expect(managed('ffmpeg', win)).toBe(true);
    expect(
      managed('ffmpeg', {
        ...win,
        ffmpegBuild: 'gyan',
        target: { platform: 'win32', arch: 'arm64' },
      }),
    ).toBe(false);
    expect(managed('yt-dlp', { ...win, target: { platform: 'linux', arch: 'ia32' } })).toBe(false);
    expect(approxSize('deno', linux).download).toBeGreaterThan(
      approxSize('yt-dlp', linux).download,
    );
  });
});
