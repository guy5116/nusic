// electron-updater itself (6.8.11), fed through the net client with a scripted transport: no
// network. NSIS downloads run on every OS; the AppImage install needs a POSIX shell.
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as nodeModule from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import config from '../../electron-builder.config.mjs';
import { APP_OWNER, APP_SLUG, REPO_URL } from '../shared/constants';
import { createNetClient, type NetLogRow } from './net/client';
import { createInstaller, type InstallerDeps, type ReleaseInfo } from './update-installer';

const ASSETS = 'https://release-assets.githubusercontent.com/github-production-release-asset/1';
const b64 = (bytes: Buffer): string => createHash('sha512').update(bytes).digest('base64');
const yml = (version: string, name: string, bytes: Buffer, extra = ''): string =>
  [
    `version: ${version}`,
    'files:',
    `  - url: ${name}`,
    `    sha512: ${b64(bytes)}`,
    `    size: ${bytes.length}`,
    extra,
    `path: ${name}`,
    `sha512: ${b64(bytes)}`,
    "releaseDate: '2026-12-18T10:00:00.000Z'",
  ].join('\n');

/** github.com redirects each release file to its asset host, as GitHub does (ADR-090). */
function setup(o: {
  files: Record<string, string | Buffer>;
  kind?: 'appimage' | 'nsis';
  offline?: () => boolean;
  installOnQuit?: boolean;
  diskFloor?: number;
}) {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-update-'));
  const userData = join(dir, 'userData');
  mkdirSync(userData);
  const configPath = join(dir, 'app-update.yml');
  writeFileSync(
    configPath,
    'owner: guy5116\nrepo: nusic\nprovider: github\nupdaterCacheDirName: nusic-updater\n',
  );
  const rows: NetLogRow[] = [];
  const quits: ((code: number) => void)[] = [];
  const relaunched: string[] = [];
  let asked = 0;
  const offline = o.offline ?? (() => false);
  const http = createNetClient({
    transport: (req) => {
      const name = decodeURIComponent(new URL(req.url).pathname.split('/').pop() ?? '');
      const body = o.files[name];
      if (req.url.startsWith(`${REPO_URL}/releases/download/`) && body !== undefined)
        return Promise.resolve({
          status: 302,
          headers: { location: `${ASSETS}/${encodeURIComponent(name)}?sig=x` },
          body: (async function* () {})(),
        });
      return Promise.resolve({
        status: body === undefined ? 404 : 200,
        headers: {},
        body: (async function* () {
          const bytes = Buffer.from(body ?? 'Not Found');
          // In two chunks, so progress shows a step between.
          yield bytes.subarray(0, bytes.length >> 1);
          await Promise.resolve();
          yield bytes.subarray(bytes.length >> 1);
        })(),
      });
    },
    isOffline: offline,
    record: (r) => rows.push(r),
    sleep: () => Promise.resolve(),
  });
  const deps: InstallerDeps = {
    http,
    kind: o.kind ?? 'nsis',
    version: '1.2.3',
    isOffline: offline,
    userData,
    configPath,
    onQuit: (handler) => quits.push(handler),
    installOnQuit: () => {
      asked += 1;
      return o.installOnQuit === true;
    },
    relaunch: (path) => relaunched.push(path),
    diskFloor: () => o.diskFloor ?? 0,
    arch: 'x64',
  };
  const installer = createInstaller(deps);
  return { installer, deps, dir, userData, rows, quits, relaunched, asked: () => asked };
}

const SETUP = 'Nusic-1.3.0-win-x64-setup.exe';
const exe = Buffer.from('MZ pretend installer '.repeat(50));

describe('reading a release', () => {
  it("takes the version and each file's name, SHA-512 and size from latest*.yml", async () => {
    const extra = '    isAdminRightsRequired: true\n    blockMapSize: 9\nstagingPercentage: 1';
    const s = setup({ files: { 'latest.yml': yml('1.3.0', SETUP, exe, extra) } });
    const r = await s.installer.info('v1.3.0');
    expect(r).toEqual({
      ok: true,
      value: { version: '1.3.0', files: [{ url: SETUP, sha512: b64(exe), size: exe.length }] },
    });
    expect(s.rows.map((x) => [x.host, x.purpose])).toEqual([
      ['github.com', 'update-check'],
      ['release-assets.githubusercontent.com', 'update-check'],
    ]);
    // The AppImage's metadata has its own name, by architecture as electron-builder writes it.
    const linux = setup({
      kind: 'appimage',
      files: { 'latest-linux.yml': yml('1.3.0', 'a', exe) },
    });
    expect((await linux.installer.info('v1.3.0')).ok).toBe(true);
  });

  it('refuses metadata naming paths, URLs or no checksum, and is never asked offline', async () => {
    for (const name of ['../evil.exe', 'https://evil.example/x.exe', '/abs.exe', 'a/b.exe']) {
      const s = setup({ files: { 'latest.yml': yml('1.3.0', name, exe) } });
      expect(await s.installer.info('v1.3.0')).toMatchObject({
        ok: false,
        error: { code: 'UPDATES_NO_INFO' },
      });
    }
    const unsummed = setup({
      files: { 'latest.yml': `version: 1.3.0\nfiles:\n  - url: ${SETUP}\n` },
    });
    expect((await unsummed.installer.info('v1.3.0')).ok).toBe(false);
    const missing = setup({ files: {} });
    expect(await missing.installer.info('v1.3.0')).toMatchObject({
      error: { code: 'UPDATES_NO_INFO' },
    });
    const offline = setup({
      files: { 'latest.yml': yml('1.3.0', SETUP, exe) },
      offline: () => true,
    });
    expect(await offline.installer.info('v1.3.0')).toMatchObject({
      error: { code: 'NET_OFFLINE' },
    });
    expect(offline.rows).toEqual([]);
  });
});

describe('downloading an update', () => {
  const info = (bytes: Buffer, version = '1.3.0', name = SETUP): ReleaseInfo => ({
    version,
    files: [{ url: name, sha512: b64(bytes), size: bytes.length }],
  });

  it('downloads through the net client into userData, with progress, and finds it again', async () => {
    const s = setup({ files: { [SETUP]: exe } });
    const shares: number[] = [];
    expect(await s.installer.download('v1.3.0', info(exe), (x) => shares.push(x))).toEqual({
      ok: true,
      value: undefined,
    });
    expect(shares).toEqual([0.5, 1]);
    expect(s.rows.map((x) => [x.host, x.purpose, x.bytesIn])).toEqual([
      ['github.com', 'update-download', 0],
      ['release-assets.githubusercontent.com', 'update-download', exe.length],
    ]);
    const pending = join(s.userData, 'nusic-updater', 'pending');
    expect(readFileSync(join(pending, SETUP))).toEqual(exe);
    // Nothing installs on its own: the quit handler asks the setting, which says no.
    expect(s.quits).toHaveLength(1);
    for (const quit of s.quits) quit(0);
    expect(s.asked()).toBe(1);
    expect(existsSync(join(pending, SETUP))).toBe(true);

    // A restart finds the checked download where it was, without asking again.
    const again = createInstaller({
      ...s.deps,
      http: createNetClient({
        transport: () => Promise.reject(new Error('no network expected')),
        isOffline: () => false,
      }),
    });
    expect((await again.download('v1.3.0', info(exe), () => undefined)).ok).toBe(true);
  });

  it('refuses a file whose SHA-512 differs from the metadata, and deletes it', async () => {
    const s = setup({ files: { [SETUP]: Buffer.from('MZ tampered') } });
    const tampered = info(exe);
    tampered.files[0] = { url: SETUP, sha512: b64(exe), size: 11 };
    expect(await s.installer.download('v1.3.0', tampered, () => undefined)).toMatchObject({
      ok: false,
      error: { code: 'UPDATES_CHECKSUM', messageKey: 'error.updates.checksum' },
    });
    const pending = join(s.userData, 'nusic-updater', 'pending');
    expect(readdirSync(pending).filter((f) => f.endsWith('.exe'))).toEqual([]);
    expect(await s.installer.install()).toBe(false);
  });

  it('refuses a file larger than the metadata says', async () => {
    const s = setup({ files: { [SETUP]: exe } });
    const small = info(exe);
    small.files[0] = { url: SETUP, sha512: b64(exe), size: 10 };
    expect((await s.installer.download('v1.3.0', small, () => undefined)).ok).toBe(false);
  });

  it('never downloads offline, nor the same or an older version', async () => {
    const offline = setup({ files: { [SETUP]: exe }, offline: () => true });
    expect(await offline.installer.download('v1.3.0', info(exe), () => undefined)).toMatchObject({
      error: { code: 'NET_OFFLINE' },
    });
    for (const version of ['1.2.3', '1.0.0']) {
      const s = setup({ files: { [SETUP]: exe } });
      expect(
        await s.installer.download(`v${version}`, info(exe, version), () => undefined),
      ).toMatchObject({
        error: { code: 'UPDATES_NONE' },
      });
      expect(s.rows).toEqual([]);
    }
  });

  it('refuses a download that would leave less free disk space than the floor', async () => {
    const s = setup({ files: { [SETUP]: exe }, diskFloor: Number.MAX_SAFE_INTEGER });
    expect(await s.installer.download('v1.3.0', info(exe), () => undefined)).toMatchObject({
      ok: false,
      error: { code: 'UPDATES_DISK' },
    });
    expect(s.rows).toEqual([]);
  });

  it('stops when offline mode turns on mid-download', async () => {
    let off = false;
    const s = setup({ files: { [SETUP]: exe }, offline: () => off });
    const r = await s.installer.download('v1.3.0', info(exe), () => {
      off = true;
    });
    expect(r).toMatchObject({ ok: false, error: { code: 'NET_OFFLINE' } });
  });
});

describe('installing an NSIS update (ADR-542)', () => {
  // electron-updater 6.8.11's fallbacks when the installer won't start: elevate.exe from the app's
  // resources on EACCES or UNKNOWN, Electron's shell.openPath on ENOENT. Both are planted here, so
  // either one taken shows.
  // eslint-disable-next-line no-restricted-syntax -- stubs electron for electron-updater's require; no network
  const req = nodeModule.createRequire;
  const fromUpdater = req(req(import.meta.url).resolve('electron-updater'));
  const electronId = fromUpdater.resolve('electron');
  const real = fromUpdater.cache[electronId];
  const resources = mkdtempSync(join(tmpdir(), 'nusic-resources-'));
  const elevated = join(resources, 'elevated');
  writeFileSync(join(resources, 'elevate.exe'), `#!/bin/sh\ntouch '${elevated}'\n`, {
    mode: 0o755,
  });
  const openPath = vi.fn(() => Promise.resolve(''));
  // Electron's Node defines it read-only but configurable; plain Node doesn't define it.
  const resourcesPath = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
  afterEach(() => {
    if (real) fromUpdater.cache[electronId] = real;
    else Reflect.deleteProperty(fromUpdater.cache, electronId);
    if (resourcesPath) Object.defineProperty(process, 'resourcesPath', resourcesPath);
    else Reflect.deleteProperty(process, 'resourcesPath');
  });

  async function downloaded() {
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true });
    fromUpdater.cache[electronId] = {
      id: electronId,
      filename: electronId,
      loaded: true,
      exports: { shell: { openPath } },
    } as unknown as NodeJS.Module;
    const s = setup({ files: { [SETUP]: exe } });
    const files = [{ url: SETUP, sha512: b64(exe), size: exe.length }];
    expect((await s.installer.download('v1.3.0', { version: '1.3.0', files }, () => {})).ok).toBe(
      true,
    );
    return { ...s, file: join(s.userData, 'nusic-updater', 'pending', SETUP) };
  }

  it('runs nothing else when the installer will not start (EACCES or UNKNOWN), and says so', async () => {
    // Not an executable: EACCES on POSIX, UNKNOWN or EFTYPE on Windows.
    const s = await downloaded();
    expect(await s.installer.install()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(existsSync(elevated)).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });

  it('never opens the file when the installer is missing (ENOENT), and says so', async () => {
    const s = await downloaded();
    rmSync(s.file);
    expect(await s.installer.install()).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(openPath).not.toHaveBeenCalled();
    expect(existsSync(elevated)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('says the install started when it did', async () => {
    const s = await downloaded();
    const ran = `${s.file}.ran`;
    writeFileSync(s.file, `#!/bin/sh\ntouch '${ran}'\n`);
    chmodSync(s.file, 0o755);
    expect(await s.installer.install()).toBe(true);
    await vi.waitFor(() => {
      expect(existsSync(ran)).toBe(true);
    });
    expect(openPath).not.toHaveBeenCalled();
    expect(existsSync(elevated)).toBe(false);
  });
});

describe.skipIf(process.platform === 'win32')('installing an AppImage', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });
  const NEW = 'Nusic-1.3.0-linux-x86_64.AppImage';
  // Run once by the install with APPIMAGE_EXIT_AFTER_INSTALL, as electron-builder's AppRun is.
  const image = Buffer.from('#!/bin/sh\necho "$APPIMAGE_EXIT_AFTER_INSTALL $PATH" > "$0.ran"\n');

  async function downloaded(installOnQuit = false) {
    const s = setup({ kind: 'appimage', files: { [NEW]: image }, installOnQuit });
    const old = join(s.dir, 'Nusic-1.2.3-linux-x86_64.AppImage');
    writeFileSync(old, 'old version');
    vi.stubEnv('APPIMAGE', old);
    const info = {
      version: '1.3.0',
      files: [{ url: NEW, sha512: b64(image), size: image.length }],
    };
    expect((await s.installer.download('v1.3.0', info, () => undefined)).ok).toBe(true);
    return { ...s, old };
  }

  it('replaces the file only on Restart to update, then starts the new one after exit', async () => {
    const s = await downloaded();
    expect(readFileSync(s.old, 'utf8')).toBe('old version');
    const path = process.env.PATH;
    expect(await s.installer.install()).toBe(true);
    expect(existsSync(s.old)).toBe(false);
    expect(readFileSync(join(s.dir, NEW))).toEqual(image);
    // electron-updater's `mv` and the new file ran with only the system's PATH, then it is back.
    expect(readFileSync(join(s.dir, `${NEW}.ran`), 'utf8')).toBe('true /usr/bin:/bin\n');
    expect(process.env.PATH).toBe(path);
    expect(s.relaunched).toEqual([join(s.dir, NEW)]);
  });

  it('never installs an earlier update while a later one downloads, or after it failed', async () => {
    const s = await downloaded(true);
    // 1.3.1's file isn't there (404); electron-updater empties its folder before it tries.
    const later = {
      version: '1.3.1',
      files: [
        { url: 'Nusic-1.3.1-linux-x86_64.AppImage', sha512: b64(Buffer.from('1.3.1')), size: 9 },
      ],
    };
    const under = s.installer.download('v1.3.1', later, () => undefined);
    for (const quit of s.quits) quit(0);
    expect(readFileSync(s.old, 'utf8')).toBe('old version');
    expect((await under).ok).toBe(false);
    for (const quit of s.quits) quit(0);
    expect(await s.installer.install()).toBe(false);
    expect(readFileSync(s.old, 'utf8')).toBe('old version');
  });

  it('installs at quit only when the user turned that on', async () => {
    const off = await downloaded(false);
    for (const quit of off.quits) quit(0);
    expect(readFileSync(off.old, 'utf8')).toBe('old version');
    vi.unstubAllEnvs();
    const on = await downloaded(true);
    for (const quit of on.quits) quit(0);
    expect(existsSync(on.old)).toBe(false);
    expect(readFileSync(join(on.dir, NEW))).toEqual(image);
    expect(on.relaunched).toEqual([]);
  });
});

describe('packaging (ADR-525)', () => {
  it('release builds write update metadata for the repository the updater reads', () => {
    expect(config.publish).toEqual({ provider: 'github', owner: APP_OWNER, repo: APP_SLUG });
    expect(REPO_URL).toBe(`https://github.com/${APP_OWNER}/${APP_SLUG}`);
    // Uploading is never implicit.
    const script = readFileSync(join(import.meta.dirname, '../../scripts/package.mjs'), 'utf8');
    expect(script).toContain("['--publish', 'never']");
  });
});
