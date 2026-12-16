// Tool discovery (phase-2 §2.1, ADR-086): the managed install, then a user-configured path, then
// PATH. Every candidate is an absolute path. Binaries Nusic did not install must pass the
// ownership rule and report a version (`--version`, or `-version` for ffmpeg) under the scrubbed env.
// Discovery never touches the network.
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { err, ok, type Result } from '../../shared/result';
import type { ToolBinaryName } from '../../shared/tools';
import { toolEnv } from './env';
import { DETACHED, killTree } from './kill';
import { readInstall, type InstallName } from './layout';
import { checkSystemBinary } from './ownership';

export type ToolBinary = ToolBinaryName;
export type ToolOrigin = 'managed' | 'configured' | 'path';

export const INSTALL_OF: Record<ToolBinary, InstallName> = {
  'yt-dlp': 'yt-dlp',
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffmpeg',
  deno: 'deno',
};

/** ffmpeg and ffprobe reject `--version` (exit 8, banner on stderr); they take `-version`. */
const VERSION_ARG: Record<ToolBinary, string> = {
  'yt-dlp': '--version',
  ffmpeg: '-version',
  ffprobe: '-version',
  deno: '--version',
};

/** The first line of the version output, per tool. */
const VERSION_LINE: Record<ToolBinary, RegExp> = {
  'yt-dlp': /^(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)\s*$/,
  ffmpeg: /^ffmpeg version (\S+)/,
  ffprobe: /^ffprobe version (\S+)/,
  deno: /^deno (\S+)/,
};

export const VERSION_TIMEOUT_MS = 10_000;
const MAX_VERSION_OUTPUT = 256 * 1024;

export interface FoundTool {
  binary: ToolBinary;
  path: string;
  origin: ToolOrigin;
  version: string;
}

export interface Rejected {
  path: string;
  origin: ToolOrigin;
  reason:
    | 'damaged'
    | 'not-absolute'
    | 'missing'
    | 'not-file'
    | 'not-executable'
    | 'writable'
    | 'not-system-location'
    | 'no-version';
}

export interface Discovery {
  found: FoundTool | null;
  /** Candidates passed over, for Diagnostics. */
  rejected: Rejected[];
}

export interface DiscoverOptions {
  toolsDir: string;
  userData: string;
  configuredPath?: string;
  /** The PATH to search; defaults to the app's own. */
  envPath?: string;
}

export function parseVersion(binary: ToolBinary, output: string): string | null {
  const first = output.split(/\r?\n/, 1)[0] ?? '';
  return VERSION_LINE[binary].exec(first.trim())?.[1] ?? null;
}

/**
 * Runs `<path> --version` (or `-version`): argument array, no shell, hidden window, scrubbed
 * env, and a timeout that kills the whole process tree.
 */
export async function runVersion(
  binary: ToolBinary,
  path: string,
  userData: string,
  timeoutMs = VERSION_TIMEOUT_MS,
): Promise<Result<string>> {
  const tmpDir = join(userData, 'toolhome', 'tmp');
  await mkdir(tmpDir, { recursive: true });
  return new Promise((resolve) => {
    const fail = (): void => {
      resolve(err('TOOL_NO_VERSION', 'error.tool.verifyFailed'));
    };
    const child = spawn(path, [VERSION_ARG[binary]], {
      shell: false,
      windowsHide: true,
      detached: DETACHED,
      cwd: tmpDir,
      env: toolEnv({ userData, tmpDir, toolDirs: [] }),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const timer = setTimeout(() => {
      killTree(child);
      fail();
    }, timeoutMs);
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      out += chunk;
      if (out.length > MAX_VERSION_OUTPUT) killTree(child);
    });
    child.on('error', () => {
      clearTimeout(timer);
      fail();
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const version = code === 0 ? parseVersion(binary, out) : null;
      if (version) resolve(ok(version));
      else fail();
    });
  });
}

const WINDOWS = process.platform === 'win32';

export async function discover(binary: ToolBinary, opts: DiscoverOptions): Promise<Discovery> {
  const rejected: Rejected[] = [];

  // 1. Managed: trusted through its pin. It is verified (verify.ts) before it is ever run.
  const managed = await readInstall(opts.toolsDir, INSTALL_OF[binary]);
  if (!managed.ok && managed.error.code === 'TOOL_PIN_INVALID')
    rejected.push({ path: opts.toolsDir, origin: 'managed', reason: 'damaged' });
  const rel = managed.ok ? managed.value.pin.executables[binary] : undefined;
  if (managed.ok && rel) {
    return {
      found: {
        binary,
        path: join(managed.value.root, ...rel.split('/')),
        origin: 'managed',
        version: managed.value.version,
      },
      rejected,
    };
  }

  // 2 and 3: not pinned, so they must pass the ownership rule and report a version.
  const tryCandidate = async (path: string, origin: ToolOrigin): Promise<FoundTool | null> => {
    const owned = await checkSystemBinary(path);
    if (!owned.ok) {
      rejected.push({ path, origin, reason: owned.reason });
      return null;
    }
    if (!WINDOWS) {
      const runnable = await access(owned.path, constants.X_OK).then(
        () => true,
        () => false,
      );
      if (!runnable) {
        rejected.push({ path, origin, reason: 'not-executable' });
        return null;
      }
    }
    const version = await runVersion(binary, owned.path, opts.userData);
    if (!version.ok) {
      rejected.push({ path, origin, reason: 'no-version' });
      return null;
    }
    return { binary, path: owned.path, origin, version: version.value };
  };

  if (opts.configuredPath !== undefined) {
    if (!isAbsolute(opts.configuredPath)) {
      rejected.push({ path: opts.configuredPath, origin: 'configured', reason: 'not-absolute' });
    } else {
      const found = await tryCandidate(opts.configuredPath, 'configured');
      if (found) return { found, rejected };
    }
  }

  // Relative and empty PATH entries are skipped: they resolve against the working directory.
  const dirs = (opts.envPath ?? process.env.PATH ?? '')
    .split(delimiter)
    .filter((d) => d !== '' && isAbsolute(d));
  for (const dir of dirs) {
    const candidate = join(dir, WINDOWS ? `${binary}.exe` : binary);
    const exists = await access(candidate).then(
      () => true,
      () => false,
    );
    if (!exists) continue;
    const found = await tryCandidate(candidate, 'path');
    if (found) return { found, rejected };
  }
  return { found: null, rejected };
}
