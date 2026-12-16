// Puts the fake yt-dlp (yt-dlp.mjs and its launchers, ADR-100) where a test needs it: a plain
// folder for unit tests, or a managed install in an app's userData for E2E, pinned and verified
// exactly like a real one. Also finds the real ffmpeg the tests tag with.
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { InstallName } from '../../../src/main/tools/layout';
import { activate, writePin } from '../../../src/main/tools/layout';
import { createManifest } from '../../../src/main/tools/tree';

const here = import.meta.dirname;
const WINDOWS = process.platform === 'win32';
const exe = (name: string): string => (WINDOWS ? `${name}.exe` : name);
/** What the fake "downloads": a generated tone with its own tags and cover (testing.md §5). */
export const FAKE_AUDIO = join(here, '../generated/audio/sine-vbr-xing.mp3');
/** The Original format's files, and the thumbnail: an 800×600 JPEG, so the cover is cropped. */
const FAKE_OTHER = {
  'audio.opus': 'sine.opus',
  'audio.m4a': 'sine.m4a',
  'thumb.jpg': 'cover.jpg',
};
export const FAKE_VERSION = '2026.12.12';

let compiled: string | undefined;
/** yt-dlp.exe from launcher.cs, built once per test process by the csc.exe Windows ships. */
function windowsLauncher(): string {
  if (compiled) return compiled;
  const csc = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe',
  );
  const out = join(mkdtempSync(join(tmpdir(), 'nusic-fake-launcher-')), 'yt-dlp.exe');
  execFileSync(csc, ['/nologo', '/target:exe', `/out:${out}`, join(here, 'launcher.cs')]);
  compiled = out;
  return out;
}

/** Copies the fake, its scenarios and the audio into `dir`; returns the executable's path. */
export function fakeTree(dir: string): string {
  mkdirSync(dir, { recursive: true });
  const launcher = join(dir, exe('yt-dlp'));
  copyFileSync(WINDOWS ? windowsLauncher() : join(here, 'yt-dlp'), launcher);
  if (!WINDOWS) chmodSync(launcher, 0o755);
  copyFileSync(join(here, 'yt-dlp.mjs'), join(dir, 'yt-dlp.mjs'));
  // The tool env is scrubbed of PATH entries, so the launcher is told which Node.js to run.
  writeFileSync(join(dir, 'yt-dlp.node'), process.execPath);
  cpSync(join(here, 'scenarios'), join(dir, 'scenarios'), { recursive: true });
  copyFileSync(FAKE_AUDIO, join(dir, 'audio.mp3'));
  for (const [name, fixture] of Object.entries(FAKE_OTHER))
    copyFileSync(join(here, '../generated/audio', fixture), join(dir, name));
  return launcher;
}

/** Pins and activates the tree `fill` puts in place, as the tool manager would after a download. */
async function installManaged(
  userData: string,
  install: InstallName,
  version: string,
  executables: Record<string, string>,
  fill: (root: string) => void,
): Promise<void> {
  const toolsDir = join(userData, 'tools');
  const root = join(toolsDir, install, version);
  fill(root);
  await writePin(toolsDir, install, version, {
    schemaVersion: 1,
    executables,
    files: await createManifest(root),
  });
  const r = await activate(toolsDir, install, version);
  if (!r.ok) throw new Error(`could not activate ${install}: ${r.error.code}`);
}

/** Installs the fake as the managed yt-dlp of the app whose userData this is. */
export async function installFakeYtdlp(userData: string): Promise<void> {
  await installManaged(userData, 'yt-dlp', FAKE_VERSION, { 'yt-dlp': exe('yt-dlp') }, fakeTree);
}

/**
 * A managed Deno that is never run: YouTube links need one installed (ADR-012), and the fake
 * yt-dlp only receives its path.
 */
export async function installFakeDeno(userData: string): Promise<void> {
  await installManaged(userData, 'deno', '2.9.9', { deno: exe('deno') }, (root) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, exe('deno')), 'not run in tests\n');
  });
}

/**
 * The folder of the real ffmpeg and ffprobe the tests tag with: NUSIC_TEST_FFMPEG_DIR, else
 * /usr/bin on POSIX, else the build Chocolatey unpacked on Windows (CI's `choco install ffmpeg`).
 * CI must have one: tests skipped there would leave `[auto]` criteria unproven while green.
 */
export function testFfmpegDir(): string | null {
  const dir = findFfmpegDir();
  if (!dir && process.env.CI) throw new Error('CI found no ffmpeg for the tests that need it');
  return dir;
}

function findFfmpegDir(): string | null {
  const has = (dir: string): boolean =>
    existsSync(join(dir, exe('ffmpeg'))) && existsSync(join(dir, exe('ffprobe')));
  const given = process.env.NUSIC_TEST_FFMPEG_DIR;
  if (given) return has(given) ? given : null;
  if (!WINDOWS) return has('/usr/bin') ? '/usr/bin' : null;
  const choco = join(
    process.env.ChocolateyInstall ?? 'C:\\ProgramData\\chocolatey',
    'lib',
    'ffmpeg',
  );
  if (!existsSync(choco)) return null;
  const found = readdirSync(choco, { recursive: true, encoding: 'utf8' }).find(
    (f) => f.toLowerCase().endsWith('ffmpeg.exe') && has(dirname(join(choco, f))),
  );
  return found ? dirname(join(choco, found)) : null;
}

/**
 * Makes ffmpeg available to the app. A POSIX system ffmpeg passes the ownership rule as it is;
 * Chocolatey's sits outside Program Files and does not (security.md §3), so on Windows it is
 * copied in as a managed install, the way the tool manager installs one.
 */
export async function provideFfmpeg(userData: string): Promise<void> {
  const dir = testFfmpegDir();
  if (!dir) throw new Error('these tests need ffmpeg and ffprobe (set NUSIC_TEST_FFMPEG_DIR)');
  if (!WINDOWS) return;
  await installManaged(
    userData,
    'ffmpeg',
    'test',
    { ffmpeg: exe('ffmpeg'), ffprobe: exe('ffprobe') },
    (root) => {
      mkdirSync(root, { recursive: true });
      for (const b of ['ffmpeg', 'ffprobe']) copyFileSync(join(dir, exe(b)), join(root, exe(b)));
    },
  );
}

/** Runs the test ffmpeg (testFfmpegDir) and returns what it printed: fixtures and checks only. */
export function ffmpegSync(args: readonly string[]): string {
  const dir = testFfmpegDir();
  if (!dir) throw new Error('these tests need ffmpeg (set NUSIC_TEST_FFMPEG_DIR)');
  return execFileSync(join(dir, exe('ffmpeg')), args, { encoding: 'utf8' });
}

/** Runs the test ffmpeg and returns both streams, whatever its exit code: for failure messages. */
export function ffmpegOutput(args: readonly string[]): { stdout: string; stderr: string } {
  const dir = testFfmpegDir();
  if (!dir) throw new Error('these tests need ffmpeg (set NUSIC_TEST_FFMPEG_DIR)');
  const r = spawnSync(join(dir, exe('ffmpeg')), args, { encoding: 'utf8' });
  return { stdout: r.stdout, stderr: r.stderr };
}
