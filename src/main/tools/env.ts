// The environment every tool runs with (ytdlp-runner.md §2). Built from scratch and never
// inherited, so user configs, plugins and secrets in the user's environment never reach a tool.
import { mkdir } from 'node:fs/promises';
import { join as nativeJoin, posix, win32 } from 'node:path';

/**
 * The working and temp folder of a tool run that has no job staging folder of its own: app-owned
 * and under userData, never a library folder, which a running tool would hold open (on Windows,
 * locked) and could write into (security.md §3, ADR-464).
 */
export async function toolScratch(userData: string): Promise<string> {
  const dir = nativeJoin(userData, 'toolhome', 'tmp');
  await mkdir(dir, { recursive: true });
  return dir;
}

export interface ToolEnvOptions {
  userData: string;
  /** The job's staging temp directory (a scratch folder for version checks). */
  tmpDir: string;
  /** Managed tool directories, searched first. */
  toolDirs: readonly string[];
  /** Only when the user configured one in settings. */
  proxy?: string;
  platform?: NodeJS.Platform;
}

export function toolEnv(o: ToolEnvOptions): Record<string, string> {
  const platform = o.platform ?? process.platform;
  // Separators follow the target platform, not the host, so the result is the same anywhere.
  const path = platform === 'win32' ? win32 : posix;
  const join = (...parts: string[]): string => path.join(...parts);
  const home = join(o.userData, 'toolhome');
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const systemPath =
    platform === 'win32'
      ? [join(systemRoot, 'System32'), systemRoot]
      : ['/usr/local/bin', '/usr/bin', '/bin'];
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_CACHE_HOME: join(home, 'cache'),
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'localappdata'),
    PATH: [...o.toolDirs, ...systemPath].join(path.delimiter),
    TMPDIR: o.tmpDir,
    TEMP: o.tmpDir,
    TMP: o.tmpDir,
    DENO_DIR: join(o.userData, 'tools', 'deno-cache'),
    DENO_NO_UPDATE_CHECK: '1',
    LANG: 'C.UTF-8',
    // A verified tree must not change under itself (ADR-029), and a system Python tool must
    // not load code from the user-writable site-packages under HOME (ADR-085).
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
  };
  // Windows processes cannot start sockets or the crypto provider without it (ADR-085).
  if (platform === 'win32') env.SystemRoot = systemRoot;
  if (o.proxy) {
    for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) env[k] = o.proxy;
  }
  return env;
}
