import { describe, expect, it } from 'vitest';
import { REPO_URL } from '../shared/constants';
import type { EventPayload } from '../shared/ipc/contract';
import { err, ok, type Result } from '../shared/result';
import { createNetClient, type NetLogRow } from './net/client';
import type { JsonFile } from './player/session';
import { DAY_MS } from './tools/manager';
import type { Installer, ReleaseInfo } from './update-installer';
import {
  compareSemver,
  createUpdates,
  installKind,
  RELEASES_API,
  type InstallKind,
  type UpdatesFile,
} from './updates';

/** A scripted installer: each download ends when the test calls `finish`. */
function fakeInstaller(o: { info?: Result<ReleaseInfo>; download?: Result<void> } = {}) {
  const calls: string[] = [];
  let finish: () => void = () => undefined;
  let progress: (share: number) => void = () => undefined;
  const installer: Installer = {
    info: (tag) => {
      calls.push(`info ${tag}`);
      return Promise.resolve(
        o.info ?? ok({ version: tag.slice(1), files: [{ url: 'x', sha512: '', size: 1 }] }),
      );
    },
    download: (tag, _info, p) => {
      calls.push(`download ${tag}`);
      progress = p;
      return new Promise((resolve) => {
        finish = () => {
          resolve(o.download ?? ok(undefined));
        };
      });
    },
    install: () => {
      calls.push('install');
      return Promise.resolve(true);
    },
  };
  return {
    installer,
    calls,
    progress: (share: number) => {
      progress(share);
    },
    finish: () => {
      finish();
    },
  };
}

/** GitHub answering with `release` (a 404 when null); offline when asked. */
function setup(o: {
  release: unknown;
  kind?: InstallKind;
  offline?: boolean;
  enabled?: boolean;
  prerelease?: boolean;
  installer?: Installer;
}) {
  const calls: string[] = [];
  const rows: NetLogRow[] = [];
  const notices: EventPayload<'app.notice'>[] = [];
  const flags = { prerelease: o.prerelease === true };
  let now = 1_000_000;
  let saved: UpdatesFile | null = null;
  const file: JsonFile<UpdatesFile> = {
    read: () => Promise.resolve(saved),
    write: (v) => {
      saved = structuredClone(v);
    },
    flushed: () => Promise.resolve(),
    busy: false,
  };
  const http = createNetClient({
    transport: (req) => {
      calls.push(req.url);
      return Promise.resolve({
        status: o.release === null ? 404 : 200,
        headers: {},
        body: (async function* () {
          await Promise.resolve();
          yield new TextEncoder().encode(JSON.stringify(o.release ?? { message: 'Not Found' }));
        })(),
      });
    },
    isOffline: () => o.offline === true,
    record: (r) => rows.push(r),
    sleep: () => Promise.resolve(),
  });
  const make = () =>
    createUpdates({
      http,
      kind: o.kind ?? 'appimage',
      version: '1.2.3',
      enabled: () => o.enabled ?? true,
      prerelease: () => flags.prerelease,
      isOffline: () => o.offline === true,
      file,
      notify: (n) => notices.push(n),
      now: () => now,
      ...(o.installer ? { installer: o.installer } : {}),
    });
  return {
    updates: make(),
    make,
    flags,
    calls,
    rows,
    notices,
    saved: () => saved,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('installKind', () => {
  const kind = (
    platform: NodeJS.Platform,
    env: NodeJS.ProcessEnv = {},
    flavor = 'release',
    execPath = '/tmp/.mount_NusicX/nusic',
  ) => installKind({ packaged: true, flavor, platform, env, execPath });
  const image = { APPIMAGE: '/home/u/Nusic.AppImage', APPDIR: '/tmp/.mount_NusicX' };
  it('tells AppImage from the pacman and deb packages, and NSIS from portable', () => {
    expect(kind('linux', image)).toBe('appimage');
    expect(kind('linux')).toBe('package');
    // A package started from inside an AppImage inherits its variables, but not its mount.
    expect(kind('linux', image, 'release', '/usr/lib/nusic/nusic')).toBe('package');
    expect(kind('linux', { APPIMAGE: image.APPIMAGE })).toBe('package');
    expect(kind('win32')).toBe('nsis');
    expect(kind('win32', { PORTABLE_EXECUTABLE_DIR: 'C:\\x' })).toBe('portable');
    expect(kind('darwin')).toBe('mac');
  });
  it('never checks from development or test builds', () => {
    expect(kind('win32', {}, 'e2e')).toBe('dev');
    expect(
      installKind({ packaged: false, flavor: 'release', platform: 'win32', env: {}, execPath: '' }),
    ).toBe('dev');
  });
});

describe('the update check', () => {
  it('finds a newer release, says so once with its page, and asks at most daily', async () => {
    const s = setup({ release: { tag_name: 'v1.3.0' } });
    expect((await s.updates.check(false)).ok).toBe(true);
    expect(s.calls).toEqual([RELEASES_API]);
    expect(s.rows).toMatchObject([{ host: 'api.github.com', purpose: 'update-check' }]);
    expect(await s.updates.view()).toMatchObject({ kind: 'appimage', latest: '1.3.0' });
    expect(await s.updates.releasePage()).toBe(`${REPO_URL}/releases/tag/v1.3.0`);
    expect(s.notices).toEqual([
      {
        level: 'info',
        messageKey: 'notice.updates.available',
        params: { version: '1.3.0' },
        action: { labelKey: 'notice.updates.open', command: 'app.openReleasePage' },
      },
    ]);

    await s.updates.check(false); // within the day: nothing asked
    s.advance(DAY_MS);
    await s.updates.check(false); // asked again, but the same release isn't announced twice
    expect(s.calls).toHaveLength(2);
    expect(s.notices).toHaveLength(1);
    // A restart remembers both.
    const again = s.make();
    await again.check(false);
    expect(s.calls).toHaveLength(2);
    expect(await again.view()).toMatchObject({ latest: '1.3.0' });
  });

  it('reads no release, an older one, a draft or an odd tag as nothing newer', async () => {
    for (const release of [
      null,
      { tag_name: 'v1.2.3' },
      { tag_name: '1.0.0' },
      { tag_name: 'v9.0.0', draft: true },
      { tag_name: 'v9.0.0-beta' },
      { tag_name: 'nightly' },
    ]) {
      const s = setup({ release });
      expect((await s.updates.check(true)).ok).toBe(true);
      expect(await s.updates.view()).toMatchObject({ latest: null });
      expect(await s.updates.releasePage()).toBeNull();
      expect(s.notices).toEqual([]);
      expect(s.saved()?.lastCheck).toBe(1_000_000);
    }
  });

  it('never asks from a package install, offline, or when switched off', async () => {
    for (const o of [{ kind: 'package' as const }, { kind: 'dev' as const }, { offline: true }]) {
      const s = setup({ release: { tag_name: 'v9.0.0' }, ...o });
      expect((await s.updates.check(false)).ok).toBe(true);
      expect((await s.updates.check(true)).ok).toBe(false);
      expect(s.calls).toEqual([]);
    }
    const off = setup({ release: { tag_name: 'v9.0.0' }, enabled: false });
    await off.updates.check(false);
    expect(off.calls).toEqual([]);
    await off.updates.check(true); // Check now still works
    expect(off.calls).toHaveLength(1);
  });

  it('says a failed check only when the user asked, and waits a day after one too', async () => {
    const s = setup({ release: 'not json at all' });
    expect((await s.updates.check(false)).ok).toBe(true);
    await s.updates.check(false);
    expect(s.calls).toHaveLength(1);
    expect(await s.updates.check(true)).toMatchObject({
      ok: false,
      error: { messageKey: 'error.updates.failed' },
    });
    expect(s.saved()).toMatchObject({ lastCheck: null });
    s.advance(DAY_MS);
    await s.updates.check(false);
    expect(s.calls).toHaveLength(3);
  });

  it('builds the release page from the checked tag, escaped', async () => {
    const s = setup({ release: { tag_name: '2.0.0' } });
    await s.updates.check(true);
    expect(await s.updates.releasePage()).toBe(`${REPO_URL}/releases/tag/2.0.0`);
    // Updated past it: nothing newer, no page.
    const later = createUpdates({
      http: createNetClient({
        transport: () => Promise.reject(new Error('no network')),
        isOffline: () => true,
      }),
      kind: 'nsis',
      version: '2.0.0',
      enabled: () => true,
      prerelease: () => false,
      isOffline: () => true,
      file: {
        read: () => Promise.resolve(s.saved()),
        write: () => undefined,
        flushed: () => Promise.resolve(),
        busy: false,
      },
      notify: () => undefined,
    });
    expect(await later.view()).toMatchObject({ latest: null });
    expect(await later.releasePage()).toBeNull();
  });
});

describe('downloading and installing (ADR-521–523)', () => {
  it('downloads in the background, says it is ready, and installs only when asked', async () => {
    const f = fakeInstaller();
    const s = setup({ release: { tag_name: 'v1.3.0' }, installer: f.installer });
    expect(await s.updates.install()).toMatchObject({
      ok: false,
      error: { code: 'UPDATES_NOT_READY' },
    });
    await s.updates.check(false);
    // Told once it is ready, not before.
    expect(s.notices).toEqual([]);
    expect(await s.updates.view()).toMatchObject({ latest: '1.3.0', progress: 0, ready: false });
    await Promise.resolve();
    f.progress(0.25);
    expect(await s.updates.view()).toMatchObject({ progress: 0.25 });
    f.finish();
    await s.updates.settled();
    expect(f.calls).toEqual(['info v1.3.0', 'download v1.3.0']);
    expect(await s.updates.view()).toMatchObject({ progress: null, ready: true });
    expect(s.notices).toEqual([
      {
        level: 'info',
        messageKey: 'notice.updates.ready',
        params: { version: '1.3.0' },
        action: { labelKey: 'notice.updates.restart', command: 'app.installUpdate' },
      },
    ]);
    // Later checks leave a ready update alone; only the user's action installs it.
    s.advance(DAY_MS);
    await s.updates.check(false);
    await s.updates.settled();
    expect(f.calls).toHaveLength(2);
    expect(await s.updates.install()).toEqual({ ok: true, value: undefined });
    expect(f.calls.at(-1)).toBe('install');
  });

  it('finds the download again after a restart without reading the release again', async () => {
    const f = fakeInstaller();
    const s = setup({ release: { tag_name: 'v1.3.0' }, installer: f.installer });
    await s.updates.check(false);
    await Promise.resolve();
    f.finish();
    await s.updates.settled();
    const restarted = s.make();
    await restarted.check(false); // within the day: GitHub isn't asked
    await Promise.resolve();
    f.finish();
    await restarted.settled();
    expect(s.calls).toHaveLength(1);
    expect(f.calls).toEqual(['info v1.3.0', 'download v1.3.0', 'download v1.3.0']);
    expect(await restarted.view()).toMatchObject({ ready: true });
  });

  it('only tells, with the release page, when checks are off, and for kinds it cannot install', async () => {
    const f = fakeInstaller();
    const off = setup({ release: { tag_name: 'v1.3.0' }, installer: f.installer, enabled: false });
    await off.updates.check(true); // Check now asks, but downloads nothing
    await off.updates.settled();
    expect(f.calls).toEqual([]);
    expect(off.notices[0]).toMatchObject({ messageKey: 'notice.updates.available' });
    for (const kind of ['portable', 'mac'] as const) {
      const s = setup({ release: { tag_name: 'v1.3.0' }, kind });
      await s.updates.check(false);
      expect(s.notices[0]).toMatchObject({ messageKey: 'notice.updates.available' });
      expect(await s.updates.view()).toMatchObject({ ready: false, progress: null });
    }
  });

  it('never checks or downloads for pacman and deb packages', async () => {
    const f = fakeInstaller();
    const s = setup({ release: { tag_name: 'v9.0.0' }, kind: 'package', installer: f.installer });
    await s.updates.check(false);
    await s.updates.check(true);
    await s.updates.settled();
    expect(s.calls).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it('says a failed download, with the release page, and tries again only on Check now', async () => {
    const f = fakeInstaller({ download: err('UPDATES_CHECKSUM', 'error.updates.checksum') });
    const s = setup({ release: { tag_name: 'v1.3.0' }, installer: f.installer });
    await s.updates.check(false);
    await Promise.resolve();
    f.finish();
    await s.updates.settled();
    expect(s.notices).toEqual([
      {
        level: 'warning',
        messageKey: 'error.updates.checksum',
        params: { version: '1.3.0' },
        action: { labelKey: 'notice.updates.open', command: 'app.openReleasePage' },
      },
    ]);
    expect(await s.updates.view()).toMatchObject({ ready: false, progress: null });
    expect((await s.updates.install()).ok).toBe(false);
    s.advance(DAY_MS);
    await s.updates.check(false);
    await s.updates.settled();
    expect(f.calls.filter((c) => c.startsWith('download'))).toHaveLength(1);
    await s.updates.check(true);
    await Promise.resolve();
    f.finish();
    await s.updates.settled();
    expect(f.calls.filter((c) => c.startsWith('download'))).toHaveLength(2);
    // The daily check said nothing more; the user's own retry is answered.
    expect(s.notices).toHaveLength(2);
  });

  it('refuses metadata for another version, and leaves offline for the next try', async () => {
    const wrong = fakeInstaller({
      info: ok({ version: '1.2.0', files: [{ url: 'x', sha512: '', size: 1 }] }),
    });
    const s = setup({ release: { tag_name: 'v1.3.0' }, installer: wrong.installer });
    await s.updates.check(false);
    await s.updates.settled();
    expect(wrong.calls).toEqual(['info v1.3.0']);
    expect(s.notices[0]).toMatchObject({ level: 'warning', messageKey: 'error.updates.noInfo' });

    // Offline, a passing net failure, or electron-updater declining: quiet, tried again next hour.
    for (const code of ['NET_OFFLINE', 'NET_TIMEOUT', 'NET_FAILED', 'UPDATES_NONE']) {
      const f = fakeInstaller({ download: err(code, 'error.net.failed') });
      const o = setup({ release: { tag_name: 'v1.3.0' }, installer: f.installer });
      await o.updates.check(false);
      await Promise.resolve();
      f.finish();
      await o.updates.settled();
      expect(o.notices).toEqual([]);
      expect(o.saved()?.failed).toBeNull();
    }
    const slow = fakeInstaller({ info: err('NET_TIMEOUT', 'error.net.timeout') });
    const t = setup({ release: { tag_name: 'v1.3.0' }, installer: slow.installer });
    await t.updates.check(false);
    await t.updates.settled();
    expect(t.notices).toEqual([]);
    expect(t.saved()?.failed).toBeNull();
  });
});

describe('pre-releases (ADR-524)', () => {
  const list = [
    { tag_name: 'v1.4.0-beta.2', prerelease: true },
    { tag_name: 'v1.4.0-beta.10', prerelease: true },
    { tag_name: 'v9.0.0', draft: true },
    { tag_name: 'v1.3.0' },
  ];

  it('are offered only to those who opt in, newest by semver', async () => {
    const s = setup({ release: list, prerelease: true });
    await s.updates.check(false);
    expect(s.calls).toEqual([RELEASES_API.replace(/\/latest$/, '?per_page=20')]);
    expect(await s.updates.view()).toMatchObject({ latest: '1.4.0-beta.10' });
    // Turned off again: the saved pre-release is no longer offered.
    const off = setup({ release: { tag_name: 'v1.4.0-beta.2' } });
    await off.updates.check(false);
    expect(await off.updates.view()).toMatchObject({ latest: null });
  });

  it('installs a downloaded pre-release only while the opt-in stays on', async () => {
    const f = fakeInstaller();
    const s = setup({
      release: [{ tag_name: 'v1.4.0-beta.1', prerelease: true }],
      prerelease: true,
      installer: f.installer,
    });
    await s.updates.check(false);
    await Promise.resolve();
    f.finish();
    await s.updates.settled();
    expect(s.updates.isReady()).toBe(true);
    s.flags.prerelease = false;
    expect(s.updates.isReady()).toBe(false);
    expect(await s.updates.install()).toMatchObject({
      ok: false,
      error: { code: 'UPDATES_NOT_READY' },
    });
    expect(f.calls).not.toContain('install');
  });

  it('orders versions as semver does', () => {
    const all = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1',
      '1.10.0',
    ];
    for (let i = 1; i < all.length; i++) {
      expect(compareSemver(all[i] ?? '', all[i - 1] ?? '')).toBe(1);
      expect(compareSemver(all[i - 1] ?? '', all[i] ?? '')).toBe(-1);
    }
    expect(compareSemver('1.2.3', '1.2.3')).toBe(0);
  });
});
