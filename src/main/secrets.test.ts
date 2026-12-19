import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { linuxPasswordStore, SecretStore, type Encryptor } from './secrets';

const xor = (b: Buffer): Buffer => Buffer.from(b.map((x) => x ^ 0x5a));
const fake = (
  backend = 'gnome_libsecret',
  available = true,
  rotate = false,
): Encryptor & { writes: number } => {
  const f = {
    writes: 0,
    isAvailable: () => Promise.resolve(available),
    encrypt: (s: string) => {
      f.writes++;
      return Promise.resolve(xor(Buffer.from(s)));
    },
    decrypt: (b: Buffer) => Promise.resolve({ result: xor(b).toString(), shouldReEncrypt: rotate }),
    backend: () => backend,
  };
  return f;
};

describe('SecretStore', () => {
  it('round-trips secrets through the encryptor and never writes plaintext', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    const store = new SecretStore(file, fake());
    expect((await store.set('spotify.refresh', 'r-123-very-secret')).ok).toBe(true);
    expect(await store.get('spotify.refresh')).toBe('r-123-very-secret');
    expect(readFileSync(file).toString()).not.toContain('very-secret');
    await store.delete('spotify.refresh');
    expect(await store.get('spotify.refresh')).toBeUndefined();
  });

  it('keeps every value when several services save at once', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    const store = new SecretStore(file, fake());
    await Promise.all([
      store.set('spotify.refresh', 'a'),
      store.set('remote.devices', 'b'),
      store.set('lastfm.session', 'c'),
      store.delete('gone'),
    ]);
    expect(
      await Promise.all(
        ['spotify.refresh', 'remote.devices', 'lastfm.session'].map((n) => store.get(n)),
      ),
    ).toEqual(['a', 'b', 'c']);
  });

  it('re-encrypts after a key rotation, in turn with other writes', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    await new SecretStore(file, fake()).set('k', 'v');
    const rotating = fake('gnome_libsecret', true, true);
    const store = new SecretStore(file, rotating);
    expect(await store.get('k')).toBe('v');
    // A set queued behind the rewrite keeps both: the rewrite re-reads, never writes a stale copy.
    expect((await store.set('k2', 'w')).ok).toBe(true);
    expect(rotating.writes).toBe(2);
    expect(await new SecretStore(file, fake()).get('k')).toBe('v');
    expect(await new SecretStore(file, fake()).get('k2')).toBe('w');
  });

  // Audit S2-2 (ADR-582): a launch that couldn't decrypt the file treated it as empty, and its
  // first write replaced every other sign-in for good.
  it('never writes over a file it cannot read, and sets it aside only when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-sec-'));
    const file = join(dir, 'secrets.bin');
    const good = new SecretStore(file, fake());
    await good.set('spotify', 'refresh-token-aaaaaaaa');
    await good.set('scrobble.lastfm', 'session-bbbbbbbb');
    await good.set('remote.devices', '[{"paired":true}]');

    // One launch where decrypt fails (the keyring locked, another password store).
    const locked = { ...fake(), decrypt: () => Promise.reject(new Error('keyring locked')) };
    const hiccup = new SecretStore(file, locked);
    expect(await hiccup.get('spotify')).toBeUndefined();
    expect(hiccup.unreadable).toBe(true);
    expect(await hiccup.set('scrobble.listenbrainz', 'token-cccccccc')).toEqual({
      ok: false,
      error: { code: 'SECRETS_UNREADABLE', messageKey: 'error.secrets.unreadable' },
    });
    expect((await hiccup.delete('spotify')).ok).toBe(false);

    // The keyring is back: everything is still there.
    const after = new SecretStore(file, fake());
    expect(await after.get('spotify')).toBe('refresh-token-aaaaaaaa');
    expect(await after.get('scrobble.lastfm')).toBe('session-bbbbbbbb');
    expect(await after.get('remote.devices')).toBe('[{"paired":true}]');
    expect(after.unreadable).toBe(false);

    // The user starts over: the file is renamed, never deleted, and new sign-ins save again.
    expect((await hiccup.setAside(1234)).ok).toBe(true);
    expect(hiccup.unreadable).toBe(false);
    expect((await hiccup.set('scrobble.listenbrainz', 'token-cccccccc')).ok).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['secrets.bin', 'secrets.bin.unreadable-1234']);
    const kept = new SecretStore(join(dir, 'secrets.bin.unreadable-1234'), fake());
    expect(await kept.get('spotify')).toBe('refresh-token-aaaaaaaa');
  });

  // A write's own read decides: a get that reads fine meanwhile doesn't let it write over a file
  // that write couldn't read (a flaky keyring).
  it('writes nothing after its read failed, whatever a concurrent read found', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    await new SecretStore(file, fake()).set('spotify', 'kept');
    let open = (): void => undefined;
    const gate = new Promise<void>((r) => {
      open = r;
    });
    let calls = 0;
    const flaky: Encryptor = {
      ...fake(),
      decrypt: async (b: Buffer) => {
        const first = ++calls === 1;
        await gate;
        if (first) throw new Error('keyring locked');
        return { result: xor(b).toString(), shouldReEncrypt: false };
      },
    };
    const store = new SecretStore(file, flaky);
    const write = store.set('remote', 'new');
    await vi.waitFor(() => {
      expect(calls).toBe(1);
    });
    const read = store.get('spotify');
    await vi.waitFor(() => {
      expect(calls).toBe(2);
    });
    open();
    expect(await read).toBe('kept');
    expect(await write).toMatchObject({ ok: false, error: { code: 'SECRETS_UNREADABLE' } });
    expect(await new SecretStore(file, fake()).get('spotify')).toBe('kept');
  });

  // Audit S2-3 (ADR-581): a failed write rejected though the type promises a Result, and the
  // callers that fire and forget (the remote, Spotify and Last.fm sign-in) ended the app.
  it('resolves a failed Result when the file cannot be written', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    const full = {
      ...fake(),
      encrypt: () => Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' })),
    };
    const store = new SecretStore(file, full);
    const failed = {
      ok: false,
      error: { code: 'SECRETS_WRITE_FAILED', messageKey: 'error.secrets.writeFailed' },
    };
    expect(await store.set('remote.devices', '[]')).toEqual(failed);
    expect(await store.delete('remote.devices')).toEqual(failed);
  });

  // The audit's own probe, inverted: the folder is read-only.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'resolves a failed Result when its folder is read-only',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nusic-sec-'));
      chmodSync(dir, 0o500);
      try {
        const r = await new SecretStore(join(dir, 'secrets.bin'), fake()).set('a', 'b');
        expect(r.ok ? null : r.error.code).toBe('SECRETS_WRITE_FAILED');
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );

  it('refuses to store when encryption is unavailable and flags basic_text as weak', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    expect(await new SecretStore(file, fake('basic_text', false)).set('a', 'b')).toMatchObject({
      ok: false,
    });
    expect(new SecretStore(file, fake('basic_text')).weak).toBe(true);
    expect(new SecretStore(file, fake()).weak).toBe(false);
  });
});

// XDG paths are colon-separated; Windows temp paths (C:\…) can't express them, and the check is Linux-only.
describe.runIf(process.platform === 'linux')('linuxPasswordStore', () => {
  const withProvider = () => {
    const d = mkdtempSync(join(tmpdir(), 'nusic-xdg-'));
    mkdirSync(join(d, 'dbus-1', 'services'), { recursive: true });
    writeFileSync(join(d, 'dbus-1', 'services', 'org.freedesktop.secrets.service'), '');
    return d;
  };

  it('selects libsecret on unrecognized desktops when a provider is installed', () => {
    expect(
      linuxPasswordStore({ XDG_CURRENT_DESKTOP: 'Hyprland', XDG_DATA_DIRS: withProvider() }, false),
    ).toBe('gnome-libsecret');
    expect(
      linuxPasswordStore({ XDG_CURRENT_DESKTOP: 'niri', XDG_DATA_DIRS: withProvider() }, false),
    ).toBe('gnome-libsecret');
  });

  it('leaves known desktops, explicit switches and provider-less systems alone', () => {
    expect(
      linuxPasswordStore({ XDG_CURRENT_DESKTOP: 'KDE', XDG_DATA_DIRS: withProvider() }, false),
    ).toBeUndefined();
    expect(
      linuxPasswordStore({ XDG_CURRENT_DESKTOP: 'Hyprland', XDG_DATA_DIRS: withProvider() }, true),
    ).toBeUndefined();
    expect(
      linuxPasswordStore(
        { XDG_CURRENT_DESKTOP: 'Hyprland', XDG_DATA_DIRS: mkdtempSync(join(tmpdir(), 'x-')) },
        false,
      ),
    ).toBeUndefined();
  });
});
