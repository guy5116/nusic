import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

/** Electron's Notification, recording what each one was made with. */
const shown: { options: Record<string, unknown>; closed: boolean }[] = [];
vi.mock('electron', () => ({
  Notification: class {
    static isSupported(): boolean {
      return true;
    }
    entry: { options: Record<string, unknown>; closed: boolean };
    constructor(options: Record<string, unknown>) {
      this.entry = { options, closed: false };
    }
    on(): void {
      // clicks aren't simulated
    }
    show(): void {
      shown.push(this.entry);
    }
    close(): void {
      this.entry.closed = true;
    }
  },
}));

import { INTEGRATIONS, integrationStates, NETWORK_SERVICES } from '../../shared/integrations';
import { PRIVACY_CHOICES } from '../../shared/onboarding';
import { settingById } from '../../shared/settings';
import type { DesktopNotice } from '../net/dbus';
import {
  createIntegrations,
  notificationArt,
  serviceText,
  systemNotifier,
  toastXml,
  type Playing,
  type TrackNotice,
} from './integrations';

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

const song = (over: Partial<Playing> = {}): Playing => ({
  trackId: 1,
  playing: true,
  title: 'Song',
  artist: 'Band',
  album: 'Record',
  titleIsFileName: false,
  art: 'a'.repeat(64),
  position: 0,
  duration: 180,
  ...over,
});

function setup(on: Partial<Record<string, boolean>> = {}, focused = false) {
  const settings: Record<string, boolean> = {
    'integrations.discord': false,
    'integrations.notifications': false,
    'integrations.nowPlayingFile': false,
    ...on,
  };
  const presence = { set: vi.fn(), stop: vi.fn() };
  const notices: TrackNotice[] = [];
  const file = { write: vi.fn(), reset: vi.fn() };
  let clock = 1_000;
  const i = createIntegrations({
    on: (id) => settings[id] === true,
    presence,
    notify: (n) => notices.push(n),
    focused: () => focused,
    file,
    now: () => (clock += 1000),
  });
  return { i, settings, presence, notices, file };
}

describe('the integrations list (for the privacy dashboard, 5.7)', () => {
  it('holds every integration setting, each a switch that starts off, with what it sends', () => {
    const settings = [...settingById.values()].filter(
      (s) => s.category === 'integrations' && !('hidden' in s && s.hidden),
    );
    expect(INTEGRATIONS.map((x) => x.setting).sort()).toEqual(settings.map((s) => s.id).sort());
    for (const x of INTEGRATIONS) {
      const s = settingById.get(x.setting);
      expect(s?.default).toBe(false);
      expect(x.sendsKey).toBe(s?.descriptionKey);
    }
    const states = integrationStates((id) => id === 'integrations.discord');
    // Without an application ID, Discord can't be on whatever its setting says.
    expect(states.find((s) => s.id === 'discord')).toMatchObject({ available: false, on: false });
    expect(states.filter((s) => s.on)).toEqual([]);
  });
});

describe('Discord', () => {
  it('shows the song while it plays and clears it on pause; off stops it', () => {
    const { i, settings, presence } = setup({ 'integrations.discord': true });
    i.update(song({ titleIsFileName: true }));
    expect(presence.set).toHaveBeenLastCalledWith({ state: 'Band' });
    i.update(song());
    expect(presence.set).toHaveBeenLastCalledWith({ details: 'Song', state: 'Band' });
    i.update(song({ playing: false }));
    expect(presence.set).toHaveBeenLastCalledWith(null);
    settings['integrations.discord'] = false;
    i.settingChanged('integrations.discord');
    expect(presence.stop).toHaveBeenCalled();
  });

  it('does nothing without a presence (no application ID), even switched on', () => {
    const i = createIntegrations({
      on: () => true,
      presence: null,
      notify: null,
      focused: () => false,
      file: { write: vi.fn(), reset: vi.fn() },
      now: Date.now,
    });
    expect(() => {
      i.update(song());
    }).not.toThrow();
  });
});

describe('track-change notifications', () => {
  it('come once per new song while it plays, only when switched on and unseen', () => {
    const { i, settings, notices } = setup({ 'integrations.notifications': true });
    i.update(song({ playing: false })); // restored, paused: nothing
    expect(notices).toEqual([]);
    i.update(song());
    i.update(song({ position: 30 }));
    i.update(song({ playing: false }));
    i.update(song());
    expect(notices).toEqual([
      { trackId: 1, title: 'Song', body: 'Band — Record', art: 'a'.repeat(64) },
    ]);
    i.update(song({ trackId: 2, title: null, artist: null, album: 'Live', art: null }));
    expect(notices[1]).toEqual({ trackId: 2, title: 'Unknown track', body: 'Live', art: null });
    settings['integrations.notifications'] = false;
    i.update(song({ trackId: 3 }));
    expect(notices).toHaveLength(2);
  });

  it('stay away while a Nusic window has focus', () => {
    const { i, notices } = setup({ 'integrations.notifications': true }, true);
    i.update(song());
    expect(notices).toEqual([]);
  });

  it('go to the session bus on Linux, the cover as a path hint, markup shown as text', async () => {
    const sent: DesktopNotice[] = [];
    let current: number | null = 1;
    const notify = systemNotifier({
      platform: 'linux',
      appName: 'App',
      desktopEntry: 'app',
      artUrl: (hash) => Promise.resolve(`file:///cache/${hash}.jpg`),
      current: () => current,
      open: () => undefined,
      busNotify: (n) => {
        sent.push(n);
        return Promise.resolve(40 + sent.length);
      },
    });
    notify?.({ trackId: 1, title: 'A\u0000<b>', body: '<img src="x"> & Co', art: 'h' });
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toEqual({
      appName: 'App',
      replacesId: 0,
      summary: 'A<b>',
      body: '&lt;img src="x"&gt; &amp; Co',
      image: 'file:///cache/h.jpg',
      desktopEntry: 'app',
    });
    // The next replaces it; one for a song no longer playing is dropped.
    notify?.({ trackId: 1, title: 'B', body: '', art: null });
    await waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]).toMatchObject({ replacesId: 41, image: null });
    current = 2;
    notify?.({ trackId: 1, title: 'C', body: '', art: null });
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toHaveLength(2);
  });

  it('are quiet toasts on Windows naming the cover file, hostile text escaped', async () => {
    const notify = systemNotifier({
      platform: 'win32',
      appName: 'App',
      desktopEntry: 'app',
      artUrl: () => Promise.resolve('file:///C:/cache/h.jpg'),
      current: () => 1,
      open: () => undefined,
      busNotify: () => Promise.reject(new Error('not on Windows')),
    });
    notify?.({ trackId: 1, title: 'A"/><image src="http://x"/>', body: "B's & \u0007", art: 'h' });
    await waitFor(() => {
      expect(shown).toHaveLength(1);
    });
    expect(shown[0]?.options).toMatchObject({ silent: true });
    expect(shown[0]?.options.toastXml).toBe(
      toastXml('A"/><image src="http://x"/>', "B's & \u0007", 'file:///C:/cache/h.jpg'),
    );
    expect(toastXml('A"/><x', "B's & \u0007", 'file:///C:/a&b.jpg')).toBe(
      '<toast><visual><binding template="ToastGeneric"><text>A&quot;/&gt;&lt;x</text>' +
        '<text>B&apos;s &amp; </text><image placement="appLogoOverride" ' +
        'src="file:///C:/a&amp;b.jpg"/></binding></visual><audio silent="true"/></toast>',
    );
    notify?.({ trackId: 1, title: 'Next', body: '', art: null });
    await waitFor(() => {
      expect(shown).toHaveLength(2);
    });
    expect(shown[0]?.closed).toBe(true);
    expect(String(shown[1]?.options.toastXml)).not.toContain('<image');
  });

  it('keep the newest two cover files in their cache folder', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'nusic-notify-')), 'notify');
    const jpeg = vi.fn((hash: string) =>
      Promise.resolve(hash === 'none' ? null : new Uint8Array([0xff, 0xd8, 0xff])),
    );
    const art = notificationArt(dir, jpeg);
    const a = await art('a');
    expect(a).not.toBeNull();
    expect(readFileSync(fileURLToPath(a ?? ''))).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    await art('b');
    await art('a');
    expect(jpeg).toHaveBeenCalledTimes(2);
    await art('c');
    expect(readdirSync(dir).sort()).toEqual(['b.jpg', 'c.jpg']);
    expect(await art('none')).toBeNull();
    expect(existsSync(join(dir, 'none.jpg'))).toBe(false);
  });
});

describe('the now-playing file', () => {
  it('is written on song, play/pause and seek changes, only while on', () => {
    const { i, settings, file } = setup();
    i.update(song());
    expect(file.write).not.toHaveBeenCalled();
    settings['integrations.nowPlayingFile'] = true;
    i.settingChanged('integrations.nowPlayingFile');
    expect(file.write).toHaveBeenLastCalledWith(
      {
        version: 1,
        state: 'playing',
        title: 'Song',
        artist: 'Band',
        album: 'Record',
        duration: 180,
        position: 0,
        updatedAt: expect.any(Number) as number,
      },
      'a'.repeat(64),
    );
    i.update(song({ position: 0.5 })); // the clock moves it: no write
    expect(file.write).toHaveBeenCalledTimes(1);
    i.update(song({ playing: false, position: 1 }));
    expect(file.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'paused' }),
      'a'.repeat(64),
    );
    i.update(song({ trackId: null, playing: false }));
    expect(file.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'stopped' }),
      null,
    );
    i.update(song({ trackId: 2, title: 'Next' }));
    expect(file.write).toHaveBeenCalledTimes(4);
    // Turned off: one last "stopped", then nothing.
    settings['integrations.nowPlayingFile'] = false;
    i.settingChanged('integrations.nowPlayingFile');
    expect(file.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: 'stopped' }),
      null,
    );
    i.update(song({ trackId: 3 }));
    expect(file.write).toHaveBeenCalledTimes(5);
  });

  it('is rewritten when the cover or album changes mid-song', () => {
    const { i, file } = setup({ 'integrations.nowPlayingFile': true });
    i.update(song({ art: null }));
    i.update(song({ art: null, position: 0.5 }));
    expect(file.write).toHaveBeenCalledTimes(1);
    i.update(song({ position: 0.5 })); // its cover's thumbnails are ready
    expect(file.write).toHaveBeenCalledTimes(2);
    expect(file.write).toHaveBeenLastCalledWith(expect.anything(), 'a'.repeat(64));
    i.update(song({ position: 0.5, album: 'Edited' }));
    expect(file.write).toHaveBeenLastCalledWith(
      expect.objectContaining({ album: 'Edited' }),
      'a'.repeat(64),
    );
  });

  it('starts over in a new folder', () => {
    const { i, file } = setup({ 'integrations.nowPlayingFile': true });
    i.update(song());
    i.settingChanged('integrations.nowPlayingFolder');
    expect(file.reset).toHaveBeenCalled();
    expect(file.write).toHaveBeenCalledTimes(2);
  });
});

describe('the privacy dashboard’s network services (ADR-544)', () => {
  it('show each onboarding switch in onboarding’s words, and Spotify, AcoustID and the remote', () => {
    expect(NETWORK_SERVICES.map((s) => s.id)).toEqual([
      'musicbrainz',
      'lrclib',
      'sponsorblock',
      'search',
      'listenbrainz',
      'lastfm',
      'spotify',
      'deezer',
      'acoustid',
      'updates',
      'remote',
    ]);
    for (const id of PRIVACY_CHOICES) {
      const s = NETWORK_SERVICES.find((x) => 'setting' in x && x.setting === id);
      const def = settingById.get(id);
      expect(s && serviceText(s)).toEqual({
        nameKey: def?.labelKey,
        sendsKey: def?.descriptionKey,
        view: `settings/${id.replaceAll('.', '/')}`,
      });
    }
  });
});
