import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { discover, parseVersion, runVersion } from './discover';
import { toolEnv } from './env';
import { activate, versionDir, writePin } from './layout';
import { checkSystemBinary, inWindowsSystemLocation } from './ownership';
import { createManifest } from './tree';

const POSIX = process.platform !== 'win32';
let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'nusic-discover-'));
});

/** A shell script that prints `line` for --version and dumps its environment next to it. */
function fakeTool(dir: string, name: string, line: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\nenv > "$TMPDIR/env.txt"\necho "${line}"\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The first `name` on PATH that root owns, which the ownership rule should accept. */
function rootOwnedOnPath(name: string): string | undefined {
  if (!POSIX) return undefined;
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(dir, name);
    if (dir.startsWith('/') && existsSync(p)) return statSync(p).uid === 0 ? p : undefined;
  }
  return undefined;
}

describe('version detection', () => {
  it.each([
    ['yt-dlp', '2026.12.12\n', '2026.12.12'],
    ['yt-dlp', '2026.12.12.123456\n', '2026.12.12.123456'],
    [
      'ffmpeg',
      'ffmpeg version n9.1 Copyright (c) 2000-2026 the FFmpeg developers\nbuilt with gcc',
      'n9.1',
    ],
    [
      'ffprobe',
      'ffprobe version 7.1-full_build-www.gyan.dev Copyright\r\n',
      '7.1-full_build-www.gyan.dev',
    ],
    ['deno', 'deno 2.9.9 (stable, release, x86_64-unknown-linux-gnu)\nv8 13.0', '2.9.9'],
    ['ffmpeg', 'ffprobe version 1', null],
    ['yt-dlp', 'Usage: yt-dlp [OPTIONS]', null],
    ['deno', '', null],
  ] as const)('%s: %j → %s', (binary, out, version) => {
    expect(parseVersion(binary, out)).toBe(version);
  });

  it.skipIf(!POSIX)('runs --version with a scrubbed environment', async () => {
    process.env.NUSIC_TEST_SECRET = 'hunter2';
    const tool = fakeTool(join(base, 'bin'), 'deno', 'deno 1.2.3 (stable)');
    const userData = join(base, 'userData');
    expect(await runVersion('deno', tool, userData)).toEqual({ ok: true, value: '1.2.3' });
    const env = readFileSync(join(userData, 'toolhome', 'tmp', 'env.txt'), 'utf8');
    expect(env).toContain(`HOME=${join(userData, 'toolhome')}`);
    expect(env).toContain('DENO_NO_UPDATE_CHECK=1');
    expect(env).not.toContain('hunter2');
    expect(env).not.toContain(process.env.HOME ?? '/nonexistent');
    delete process.env.NUSIC_TEST_SECRET;
  });

  it.skipIf(!POSIX)('fails on a tool that hangs, errors or prints no version', async () => {
    const dir = join(base, 'bin');
    expect((await runVersion('deno', fakeTool(dir, 'a', 'hello'), base)).ok).toBe(false);
    writeFileSync(join(dir, 'b'), '#!/bin/sh\nexit 3\n');
    chmodSync(join(dir, 'b'), 0o755);
    expect((await runVersion('deno', join(dir, 'b'), base)).ok).toBe(false);
    expect((await runVersion('deno', join(dir, 'missing'), base)).ok).toBe(false);
  });

  it.skipIf(!POSIX)('kills the whole process tree when a probe times out', async () => {
    const dir = join(base, 'bin');
    mkdirSync(dir, { recursive: true });
    const tool = join(dir, 'deno');
    writeFileSync(tool, '#!/bin/sh\nsleep 30 &\necho $! > "$TMPDIR/child.pid"\nwait\n');
    chmodSync(tool, 0o755);
    const started = Date.now();
    expect((await runVersion('deno', tool, base, 300)).ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
    const grandchild = Number(readFileSync(join(base, 'toolhome', 'tmp', 'child.pid'), 'utf8'));
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(grandchild, 0)).toThrow(); // ESRCH: gone
  });
});

describe('the scrubbed environment', () => {
  it('is built from scratch per ytdlp-runner.md §2', () => {
    const env = toolEnv({
      userData: '/u',
      tmpDir: '/u/staging/1/tmp',
      toolDirs: ['/u/tools/deno/2'],
      platform: 'linux',
    });
    expect(env).toEqual({
      HOME: '/u/toolhome',
      USERPROFILE: '/u/toolhome',
      XDG_CONFIG_HOME: '/u/toolhome/config',
      XDG_CACHE_HOME: '/u/toolhome/cache',
      APPDATA: '/u/toolhome/appdata',
      LOCALAPPDATA: '/u/toolhome/localappdata',
      PATH: '/u/tools/deno/2:/usr/local/bin:/usr/bin:/bin',
      TMPDIR: '/u/staging/1/tmp',
      TEMP: '/u/staging/1/tmp',
      TMP: '/u/staging/1/tmp',
      DENO_DIR: '/u/tools/deno-cache',
      DENO_NO_UPDATE_CHECK: '1',
      LANG: 'C.UTF-8',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: '1',
    });
  });

  it('adds SystemRoot on Windows and a proxy only when configured', () => {
    const win = toolEnv({ userData: '/u', tmpDir: '/t', toolDirs: [], platform: 'win32' });
    expect(win.SystemRoot).toBeTruthy();
    expect(win.PATH).toMatch(/System32;/);
    expect(win.HTTPS_PROXY).toBeUndefined();
    const proxied = toolEnv({ userData: '/u', tmpDir: '/t', toolDirs: [], proxy: 'http://p:3128' });
    expect([proxied.HTTP_PROXY, proxied.https_proxy]).toEqual(['http://p:3128', 'http://p:3128']);
  });
});

describe('the ownership rule', () => {
  it.skipIf(!POSIX)(
    'refuses a binary the user owns, even read-only, and one in a writable folder',
    async () => {
      const tool = fakeTool(join(base, 'bin'), 'ffmpeg', 'ffmpeg version 1');
      expect(await checkSystemBinary(tool)).toEqual({ ok: false, reason: 'writable' });
      chmodSync(tool, 0o555);
      chmodSync(join(base, 'bin'), 0o555);
      expect(await checkSystemBinary(tool)).toEqual({ ok: false, reason: 'writable' });
      chmodSync(join(base, 'bin'), 0o755);
      expect(await checkSystemBinary(join(base, 'nope'))).toEqual({ ok: false, reason: 'missing' });
      expect(await checkSystemBinary(base)).toEqual({ ok: false, reason: 'not-file' });
    },
  );

  const sh = rootOwnedOnPath('sh');
  it.skipIf(!sh)(
    'accepts a root-owned system binary, resolved through a user symlink',
    async () => {
      const link = join(base, 'sh-link');
      symlinkSync(sh ?? '', link);
      const verdict = await checkSystemBinary(link);
      expect(verdict.ok).toBe(true);
      expect(verdict.ok && verdict.path).not.toBe(link);
    },
  );

  it('on Windows, trusts only Program Files, never the Windows folder or the profile', () => {
    const env = {
      ProgramFiles: 'C:\\Program Files',
      'ProgramFiles(x86)': 'C:\\Program Files (x86)',
      SystemRoot: 'C:\\Windows',
    };
    const home = 'C:\\Users\\me';
    expect(inWindowsSystemLocation('C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe', env, home)).toBe(
      true,
    );
    expect(inWindowsSystemLocation('c:\\program files (x86)\\x\\deno.exe', env, home)).toBe(true);
    expect(
      inWindowsSystemLocation(
        'D:\\Program Files\\x.exe',
        { ProgramFiles: 'D:\\Program Files\\' },
        home,
      ),
    ).toBe(true);
    expect(inWindowsSystemLocation('C:\\Windows\\System32\\x.exe', env, home)).toBe(false);
    expect(inWindowsSystemLocation('C:\\Windows\\Temp\\ffmpeg.exe', env, home)).toBe(false);
    expect(
      inWindowsSystemLocation(
        'C:\\Users\\me\\x.exe',
        { ProgramFiles: 'C:\\Users\\me' },
        'C:\\Other',
      ),
    ).toBe(false);
    expect(inWindowsSystemLocation('C:\\Program Files Evil\\ffmpeg.exe', env, home)).toBe(false);
    expect(inWindowsSystemLocation('C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe', env, home)).toBe(
      false,
    );
    expect(inWindowsSystemLocation('C:\\Users\\me\\scoop\\shims\\ffmpeg.exe', env, home)).toBe(
      false,
    );
    expect(
      inWindowsSystemLocation(
        'C:\\Program Files\\x.exe',
        { ...env, ProgramFiles: 'C:\\Users\\me' },
        home,
      ),
    ).toBe(false);
    expect(inWindowsSystemLocation('C:\\Program Files\\x.exe', {}, home)).toBe(false);
  });
});

describe('discovery order', () => {
  it('prefers the managed install and does not run it', async () => {
    const tools = join(base, 'tools');
    const dir = versionDir(tools, 'ffmpeg', '7.1');
    fakeTool(join(dir, 'bin'), 'ffprobe', 'ffprobe version 7.1');
    await writePin(tools, 'ffmpeg', '7.1', {
      schemaVersion: 1,
      executables: { ffprobe: 'bin/ffprobe' },
      files: await createManifest(dir),
    });
    await activate(tools, 'ffmpeg', '7.1');
    const d = await discover('ffprobe', { toolsDir: tools, userData: base, envPath: '' });
    expect(d.found).toEqual({
      binary: 'ffprobe',
      path: join(dir, 'bin', 'ffprobe'),
      origin: 'managed',
      version: '7.1',
    });
    expect(existsSync(join(base, 'toolhome'))).toBe(false); // nothing was spawned
    // The same install does not provide ffmpeg's own binary under that name.
    expect(
      (await discover('ffmpeg', { toolsDir: tools, userData: base, envPath: '' })).found,
    ).toBeNull();
  });

  it.skipIf(!POSIX)('refuses user-writable and relative candidates and says why', async () => {
    const mine = fakeTool(join(base, 'bin'), 'yt-dlp', '2026.12.12');
    const d = await discover('yt-dlp', {
      toolsDir: join(base, 'tools'),
      userData: base,
      configuredPath: 'bin/yt-dlp',
      envPath: ['bin', '', join(base, 'bin')].join(delimiter),
    });
    expect(d.found).toBeNull();
    expect(d.rejected).toEqual([
      { path: 'bin/yt-dlp', origin: 'configured', reason: 'not-absolute' },
      { path: mine, origin: 'path', reason: 'writable' },
    ]);
  });

  it('reports a damaged managed install and falls through', async () => {
    const tools = join(base, 'tools');
    mkdirSync(join(tools, 'deno'), { recursive: true });
    writeFileSync(join(tools, 'deno', 'current.json'), '{"current":"1.0.0"}');
    const d = await discover('deno', { toolsDir: tools, userData: base, envPath: '' });
    expect(d).toEqual({
      found: null,
      rejected: [{ path: tools, origin: 'managed', reason: 'damaged' }],
    });
  });

  // Real binaries from PATH, when this machine has root-owned ones (CI on Ubuntu, Arch dev box).
  for (const binary of ['ffmpeg', 'ffprobe'] as const) {
    const real = rootOwnedOnPath(binary);
    it.skipIf(!real)(
      `finds the system ${binary} on PATH (needs a root-owned ${binary} on PATH)`,
      async () => {
        const d = await discover(binary, { toolsDir: join(base, 'tools'), userData: base });
        expect(d.found?.origin).toBe('path');
        expect(d.found?.version).toMatch(/\S/);
        expect(d.found?.path.startsWith('/')).toBe(true);
      },
    );
  }
});
