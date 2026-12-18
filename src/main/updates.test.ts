import { describe, expect, it } from 'vitest';
import { REPO_URL } from '../shared/constants';
import type { EventPayload } from '../shared/ipc/contract';
import { createNetClient, type NetLogRow } from './net/client';
import type { JsonFile } from './player/session';
import { DAY_MS } from './tools/manager';
import {
  createUpdates,
  installKind,
  RELEASES_API,
  type InstallKind,
  type UpdatesFile,
} from './updates';

/** GitHub answering with `release` (a 404 when null); offline when asked. */
function setup(o: { release: unknown; kind?: InstallKind; offline?: boolean; enabled?: boolean }) {
  const calls: string[] = [];
  const rows: NetLogRow[] = [];
  const notices: EventPayload<'app.notice'>[] = [];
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
      isOffline: () => o.offline === true,
      file,
      notify: (n) => notices.push(n),
      now: () => now,
    });
  return {
    updates: make(),
    make,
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
