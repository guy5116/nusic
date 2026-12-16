// Where each managed tool comes from (phase-2 §2.1, ADR-090, ADR-092): the newest release on the
// chosen channel, downloaded by its versioned URL and checked against the SHA-256 its project
// publishes beside it. Asset and executable names were read from the releases of 2026-12.
import { z } from 'zod';
import { err, ok, type Result } from '../../shared/result';
import type { NetClient } from '../net/client';
import type { InstallName } from './layout';

export type Channel = 'stable' | 'nightly';
export type FfmpegBuild = 'yt-dlp' | 'gyan';

export interface Target {
  platform: NodeJS.Platform;
  arch: string;
}

export interface SourceOptions {
  target: Target;
  channel: Channel;
  ffmpegBuild: FfmpegBuild;
}

export interface Release {
  install: InstallName;
  version: string;
  /** The archive, by its versioned URL. */
  url: string;
  checksumUrl: string;
  /** The archive's SHA-256 as the checksum file states it, or null. */
  checksum: (text: string) => string | null;
  /** An archive path → its path inside the install, or null to leave it out. */
  map: (path: string) => string | null;
  /** Binary → path inside the install. */
  executables: Record<string, string>;
  /** Download cap: the size the release lists, or a ceiling when it lists none. */
  maxBytes: number;
}

const MB = 1024 * 1024;
/** Same rule as layout.ts's version names, so a tag can name an install folder. */
const TAG = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const key = (t: Target): string => `${t.platform}-${t.arch}`;

/** `<sha256>  <name>` lines (sha256sum's format), as yt-dlp and FFmpeg-Builds publish. */
export function sumsLine(asset: string): (text: string) => string | null {
  return (text) => {
    for (const line of text.split(/\r?\n/)) {
      const m = /^([0-9a-fA-F]{64})[ \t]+\*?(.+?)\s*$/.exec(line);
      if (m?.[2] === asset) return (m[1] ?? '').toLowerCase();
    }
    return null;
  };
}

/** A file about one asset: its only SHA-256 (Deno's sha256sum or PowerShell format, gyan's bare hash). */
export function onlyHash(text: string): string | null {
  const found = new Set([...text.matchAll(/\b[0-9a-fA-F]{64}\b/g)].map((m) => m[0].toLowerCase()));
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

const GitHubRelease = z.object({
  tag_name: z.string().regex(TAG),
  draft: z.boolean().optional(),
  assets: z.array(z.object({ name: z.string(), size: z.number().int().nonnegative() })).max(500),
});
type GitHubRelease = z.infer<typeof GitHubRelease>;

const download = (repo: string, tag: string, asset: string): string =>
  `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`;

const API = 'https://api.github.com/repos';
const apiHeaders = { accept: 'application/vnd.github+json' };
const unsupported = (): Result<never> => err('TOOL_UNSUPPORTED', 'error.tool.unsupported');

async function latestOf(http: NetClient, repo: string): Promise<Result<GitHubRelease>> {
  return http.json(
    { url: `${API}/${repo}/releases/latest`, purpose: 'update-check', headers: apiHeaders },
    GitHubRelease,
  );
}

function assetSize(release: GitHubRelease, name: string): Result<number> {
  const size = release.assets.find((a) => a.name === name)?.size;
  return size === undefined ? err('TOOL_NO_RELEASE', 'error.tool.noRelease') : ok(size);
}

/** Unpacked builds (ADR-012): the zip and the executable at its root. */
const YTDLP: Record<string, [asset: string, exe: string]> = {
  'linux-x64': ['yt-dlp_linux.zip', 'yt-dlp_linux'],
  'linux-arm64': ['yt-dlp_linux_aarch64.zip', 'yt-dlp_linux_aarch64'],
  'win32-x64': ['yt-dlp_win.zip', 'yt-dlp.exe'],
  'win32-arm64': ['yt-dlp_win_arm64.zip', 'yt-dlp_arm64.exe'],
  'darwin-x64': ['yt-dlp_macos.zip', 'yt-dlp_macos'],
  'darwin-arm64': ['yt-dlp_macos.zip', 'yt-dlp_macos'],
};

const YTDLP_REPO: Record<Channel, string> = {
  stable: 'yt-dlp/yt-dlp',
  nightly: 'yt-dlp/yt-dlp-nightly-builds',
};

const DENO: Record<string, string> = {
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
};

const FFMPEG_BUILDS_ARCH: Record<string, string> = {
  'win32-x64': 'win64',
  'win32-arm64': 'winarm64',
};
const FFMPEG_BIN = /^[^/]+\/bin\/([^/]+\.(?:exe|dll))$/;
const ffmpegExecutables = { ffmpeg: 'bin/ffmpeg.exe', ffprobe: 'bin/ffprobe.exe' };

/** Nusic installs ffmpeg only on Windows; elsewhere the system's package is the source. */
export function managesFfmpeg(t: Target, build: FfmpegBuild): boolean {
  return build === 'gyan' ? key(t) === 'win32-x64' : key(t) in FFMPEG_BUILDS_ARCH;
}

export function managed(install: InstallName, o: SourceOptions): boolean {
  if (install === 'yt-dlp') return key(o.target) in YTDLP;
  if (install === 'deno') return key(o.target) in DENO;
  return managesFfmpeg(o.target, o.ffmpegBuild);
}

async function ytdlp(http: NetClient, o: SourceOptions): Promise<Result<Release>> {
  const pick = YTDLP[key(o.target)];
  if (!pick) return unsupported();
  const [asset, exe] = pick;
  const repo = YTDLP_REPO[o.channel];
  const rel = await latestOf(http, repo);
  if (!rel.ok) return rel;
  const size = assetSize(rel.value, asset);
  if (!size.ok) return size;
  const tag = rel.value.tag_name;
  return ok({
    install: 'yt-dlp',
    version: tag,
    url: download(repo, tag, asset),
    checksumUrl: download(repo, tag, 'SHA2-256SUMS'),
    checksum: sumsLine(asset),
    map: (p) => p,
    executables: { 'yt-dlp': exe },
    maxBytes: size.value,
  });
}

async function deno(http: NetClient, o: SourceOptions): Promise<Result<Release>> {
  const triple = DENO[key(o.target)];
  if (!triple) return unsupported();
  const repo = 'denoland/deno';
  const rel = await latestOf(http, repo);
  if (!rel.ok) return rel;
  const asset = `deno-${triple}.zip`;
  const size = assetSize(rel.value, asset);
  if (!size.ok) return size;
  const tag = rel.value.tag_name;
  const exe = o.target.platform === 'win32' ? 'deno.exe' : 'deno';
  return ok({
    install: 'deno',
    version: tag.replace(/^v/, ''),
    url: download(repo, tag, asset),
    checksumUrl: download(repo, tag, `${asset}.sha256sum`),
    checksum: onlyHash,
    map: (p) => (p === exe ? exe : null),
    executables: { deno: exe },
    maxBytes: size.value,
  });
}

/**
 * yt-dlp's FFmpeg-Builds: the newest dated `autobuild-*` release (never the rolling `latest`),
 * its shared win64 build, and only ffmpeg, ffprobe and their DLLs from `bin/`.
 */
async function ffmpegBuilds(http: NetClient, o: SourceOptions): Promise<Result<Release>> {
  const arch = FFMPEG_BUILDS_ARCH[key(o.target)];
  if (!arch) return unsupported();
  const repo = 'yt-dlp/FFmpeg-Builds';
  const list = await http.json(
    { url: `${API}/${repo}/releases?per_page=10`, purpose: 'update-check', headers: apiHeaders },
    z.array(GitHubRelease).max(10),
  );
  if (!list.ok) return list;
  const pattern = new RegExp(`^ffmpeg-(N-\\d+-g[0-9a-f]+)-${arch}-gpl-shared\\.zip$`);
  for (const rel of list.value) {
    if (rel.draft || !rel.tag_name.startsWith('autobuild-')) continue;
    const asset = rel.assets.find((a) => pattern.test(a.name));
    const version = asset && pattern.exec(asset.name)?.[1];
    if (!asset || !version || !rel.assets.some((a) => a.name === 'checksums.sha256')) continue;
    return ok({
      install: 'ffmpeg',
      version,
      url: download(repo, rel.tag_name, asset.name),
      checksumUrl: download(repo, rel.tag_name, 'checksums.sha256'),
      checksum: sumsLine(asset.name),
      map: (p) => {
        const name = FFMPEG_BIN.exec(p)?.[1];
        return name && name !== 'ffplay.exe' ? `bin/${name}` : null;
      },
      executables: ffmpegExecutables,
      maxBytes: asset.size,
    });
  }
  return err('TOOL_NO_RELEASE', 'error.tool.noRelease');
}

/** gyan.dev release builds (x64 only): the version file names the current release. */
async function gyan(http: NetClient, o: SourceOptions): Promise<Result<Release>> {
  if (key(o.target) !== 'win32-x64') return unsupported();
  const base = 'https://www.gyan.dev/ffmpeg/builds';
  const r = await http.request({
    url: `${base}/release-version`,
    purpose: 'update-check',
    maxBytes: 64,
  });
  if (!r.ok) return r;
  const version = new TextDecoder().decode(r.value.body).trim();
  if (!/^\d{1,3}(?:\.\d{1,3}){0,3}$/.test(version))
    return err('TOOL_NO_RELEASE', 'error.tool.noRelease');
  const url = `${base}/packages/ffmpeg-${version}-essentials_build.zip`;
  return ok({
    install: 'ffmpeg',
    version,
    url,
    checksumUrl: `${url}.sha256`,
    checksum: onlyHash,
    map: (p) => {
      const name = /^[^/]+\/bin\/(ffmpeg|ffprobe)\.exe$/.exec(p)?.[1];
      return name ? `bin/${name}.exe` : null;
    },
    executables: ffmpegExecutables,
    maxBytes: 300 * MB,
  });
}

/** The release to install for `install` on this target and channel. Network: one or two requests. */
export function latestRelease(
  install: InstallName,
  http: NetClient,
  o: SourceOptions,
): Promise<Result<Release>> {
  if (install === 'yt-dlp') return ytdlp(http, o);
  if (install === 'deno') return deno(http, o);
  return o.ffmpegBuild === 'gyan' ? gyan(http, o) : ffmpegBuilds(http, o);
}

/**
 * About how much each install downloads and takes on disk, in MB, from the releases of 2026-12.
 * Shown before consent, so no request is made to learn it.
 */
export function approxSize(
  install: InstallName,
  o: Pick<SourceOptions, 'target' | 'ffmpegBuild'>,
): { download: number; disk: number } {
  const os = o.target.platform;
  if (install === 'yt-dlp')
    return os === 'win32'
      ? { download: 24, disk: 42 }
      : os === 'darwin'
        ? { download: 56, disk: 137 }
        : { download: 42, disk: 100 };
  if (install === 'deno') return { download: 45, disk: 102 };
  return o.ffmpegBuild === 'gyan' ? { download: 120, disk: 221 } : { download: 93, disk: 197 };
}
