import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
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

  it('re-encrypts after a key rotation', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-sec-')), 'secrets.bin');
    await new SecretStore(file, fake()).set('k', 'v');
    const rotating = fake('gnome_libsecret', true, true);
    expect(await new SecretStore(file, rotating).get('k')).toBe('v');
    expect(rotating.writes).toBe(1);
  });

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
