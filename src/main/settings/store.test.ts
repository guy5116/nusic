import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS, NETWORK_SERVICES } from '../../shared/integrations';
import { MILKDROP_PRESETS } from '../../shared/layout';
import { PRIVACY_CHOICES } from '../../shared/onboarding';
import { settingById, settingList } from '../../shared/settings';
import { DEFAULT_THEME } from '../../shared/theme/theme';
import { jsonFileBackend, memoryBackend, SettingsStore, type ScopeBackend } from './store';

const fresh = (dir = mkdtempSync(join(tmpdir(), 'nusic-settings-'))) => ({
  dir,
  store: new SettingsStore({
    app: jsonFileBackend(join(dir, 'settings.json')),
    profile: jsonFileBackend(join(dir, 'profiles', 'Default.json')),
    library: memoryBackend(),
    device: memoryBackend(),
  }),
});

describe('SettingsStore', () => {
  it('returns defaults, persists valid values per scope, and reloads them', async () => {
    const { dir, store } = fresh();
    await store.load();
    expect(store.get('window.titlebar')).toBe('custom');
    expect((await store.set('window.titlebar', 'none')).ok).toBe(true);
    expect((await store.set('playback.crossfadeSeconds', 4)).ok).toBe(true);
    const file = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
      schemaVersion: number;
      values: Record<string, unknown>;
    };
    expect(file).toEqual({ schemaVersion: 1, values: { 'window.titlebar': 'none' } });
    const again = fresh(dir).store;
    await again.load();
    expect(again.get('window.titlebar')).toBe('none');
    expect(again.get('playback.crossfadeSeconds')).toBe(4);
  });

  it('rejects invalid values and unknown ids', async () => {
    const { store } = fresh();
    await store.load();
    expect(await store.set('playback.crossfadeSeconds', 99)).toMatchObject({
      ok: false,
      error: { code: 'SETTING_INVALID' },
    });
    expect(await store.set('nope', 1)).toMatchObject({
      ok: false,
      error: { code: 'SETTING_UNKNOWN' },
    });
  });

  it('reads the theme, stylesheets and integrations as defaults in safe mode, keeping them', async () => {
    const { dir, store } = fresh();
    await store.load();
    await store.set('appearance.theme', 'paper');
    await store.set('appearance.customCssFile', '/home/u/mine.css');
    await store.set('lyrics.online', true);
    await store.set('window.titlebar', 'none');
    const seen: [string, unknown][] = [];
    const safe = new SettingsStore(
      {
        app: jsonFileBackend(join(dir, 'settings.json')),
        profile: jsonFileBackend(join(dir, 'profiles', 'Default.json')),
        library: memoryBackend(),
        device: memoryBackend(),
      },
      (id, value) => seen.push([id, value]),
      true,
    );
    await safe.load();
    expect(safe.get('appearance.theme')).toBe('nightshift');
    expect(safe.get('appearance.customCssFile')).toBeNull();
    expect(safe.get('lyrics.online')).toBe(false);
    expect(safe.getAll()['appearance.theme']).toBe('nightshift');
    // The layout and window chrome go back to their defaults too (ADR-420).
    expect(safe.get('window.titlebar')).toBe('custom');
    expect(safe.stored('window.titlebar')).toBe('none');
    // Read-modify-write reads what is saved, so safe mode doesn't drop it.
    expect(safe.stored('appearance.theme')).toBe('paper');
    // A change is stored for the next normal start; windows are told what shows now.
    expect((await safe.set('appearance.customCssFile', null)).ok).toBe(true);
    expect((await safe.set('appearance.theme', 'vapor')).ok).toBe(true);
    expect(seen).toEqual([
      ['appearance.customCssFile', null],
      ['appearance.theme', 'nightshift'],
    ]);
    const normal = fresh(dir).store;
    await normal.load();
    expect(normal.get('appearance.theme')).toBe('vapor');
    expect(normal.get('appearance.customCssFile')).toBeNull();
    expect(normal.get('lyrics.online')).toBe(true);
  });

  it('turns safe-mode integrations off: the default of each is off or empty', () => {
    const off = settingList.filter((d) => d.offInSafeMode);
    expect(off.length).toBeGreaterThan(10);
    // Layout, window chrome, type, icons, motion, visualizers and the skin go back to their defaults
    // instead (ADR-420).
    const LOOK = [
      'appearance.fontPairing',
      'appearance.fontUi',
      'appearance.fontDisplay',
      'appearance.fontSize',
      'appearance.tabularNumerals',
      'appearance.iconWeight',
      'appearance.motion',
      // Visualizers (ADR-473): off by default.
      'visualizer.stage',
      'visualizer.bar',
      'appearance.skin',
    ];
    const look = (d: (typeof settingList)[number]): boolean =>
      d.category === 'layout' || d.category === 'window' || LOOK.includes(d.id);
    for (const d of off.filter((x) => !look(x)))
      expect([false, null, '', DEFAULT_THEME, '{}']).toContainEqual(
        typeof d.default === 'object' && d.default !== null ? JSON.stringify(d.default) : d.default,
      );
    // Each of those resets, so a broken layout can't lock the window up. Kept: what a view edits
    // in place (columns and sort, art size, the time toggle) and the pins (library scope).
    const kept = ['layout.trackColumns', 'layout.albumArtSize', 'layout.showRemainingTime'];
    expect(
      settingList
        .filter((d) => look(d) && d.scope !== 'library' && !kept.includes(d.id))
        .filter((d) => !d.offInSafeMode)
        .map((d) => d.id),
    ).toEqual([]);
  });

  it('turns off in safe mode every switch that sends or shares (ADR-412, ADR-541)', () => {
    // Every boolean of the integrations and scrobbling categories, the dashboard's integrations
    // and network services, each one onboarding asks about, and background tool updates.
    const ids = new Set<string>([
      ...settingList
        .filter((d) => d.category === 'integrations' || d.category === 'scrobbling')
        .filter((d) => typeof d.default === 'boolean')
        .map((d) => d.id),
      ...INTEGRATIONS.map((i) => i.setting),
      ...PRIVACY_CHOICES,
      ...NETWORK_SERVICES.flatMap((s) => ('setting' in s ? [s.setting] : [])),
      'tools.autoUpdate',
    ]);
    expect(ids.size).toBeGreaterThanOrEqual(10);
    expect([...ids].filter((id) => settingById.get(id)?.offInSafeMode !== true)).toEqual([]);
  });

  it('resets to the default', async () => {
    const { store } = fresh();
    await store.load();
    await store.set('playback.crossfadeSeconds', 3);
    await store.reset('playback.crossfadeSeconds');
    expect(store.get('playback.crossfadeSeconds')).toBe(0);
  });

  it('moves a corrupt or newer-version file aside and falls back to defaults', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-settings-'));
    writeFileSync(join(dir, 'settings.json'), '{ not json');
    const { store } = fresh(dir);
    await store.load();
    expect(store.get('window.titlebar')).toBe('custom');
    expect(readdirSync(dir).some((f) => f.startsWith('settings.json.unreadable-'))).toBe(true);

    const dir2 = mkdtempSync(join(tmpdir(), 'nusic-settings-'));
    writeFileSync(
      join(dir2, 'settings.json'),
      JSON.stringify({ schemaVersion: 99, values: { 'window.titlebar': 'none' } }),
    );
    const s2 = fresh(dir2).store;
    await s2.load();
    expect(s2.get('window.titlebar')).toBe('custom');
  });

  it('ignores stored values that no longer validate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-settings-'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ schemaVersion: 1, values: { 'window.titlebar': 'sideways' } }),
    );
    const { store } = fresh(dir);
    await store.load();
    expect(store.get('window.titlebar')).toBe('custom');
  });

  it('reads Milkdrop choices stored before its presets were cut as values in range (ADR-556)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-settings-'));
    const { store } = fresh(dir);
    mkdirSync(join(dir, 'profiles'));
    writeFileSync(
      join(dir, 'profiles', 'Default.json'),
      JSON.stringify({
        schemaVersion: 1,
        values: {
          'visualizer.stage': 'milkdrop',
          'visualizer.bar': 'milkdrop',
          'visualizer.milkdropPreset': 57,
        },
      }),
    );
    await store.load();
    expect(store.get('visualizer.stage')).toBe(MILKDROP_PRESETS > 0 ? 'milkdrop' : 'none');
    expect(store.get('visualizer.bar')).toBe(MILKDROP_PRESETS > 0 ? 'milkdrop' : 'none');
    expect(store.get('visualizer.milkdropPreset')).toBe(MILKDROP_PRESETS >= 57 ? 57 : 1);
    // And none can be set while no preset ships.
    expect((await store.set('visualizer.stage', 'milkdrop')).ok).toBe(MILKDROP_PRESETS > 0);
    expect((await store.set('visualizer.milkdropPreset', 2)).ok).toBe(MILKDROP_PRESETS >= 2);
  });
});

describe('SettingsStore write ordering', () => {
  it('keeps both values when two writes to one scope overlap', async () => {
    let saved: Record<string, unknown> = {};
    const slow: ScopeBackend = {
      load: () => Promise.resolve({}),
      save: async (v) => {
        await new Promise((r) => setTimeout(r, Math.random() * 20));
        saved = v;
      },
    };
    const store = new SettingsStore({
      app: memoryBackend(),
      profile: slow,
      library: memoryBackend(),
      device: memoryBackend(),
    });
    await store.load();
    await Promise.all([
      store.set('playback.crossfadeSeconds', 4),
      store.reset('playback.crossfadeSeconds'),
      store.set('playback.crossfadeSeconds', 6),
    ]);
    expect(store.get('playback.crossfadeSeconds')).toBe(6);
    expect(saved).toEqual({ 'playback.crossfadeSeconds': 6 });
  });

  it('saves a write begun before a rebind to the old backend, never the new one', async () => {
    let old: Record<string, unknown> = {};
    const slow: ScopeBackend = {
      load: () => Promise.resolve({}),
      save: async (v) => {
        await new Promise((r) => setTimeout(r, 20));
        old = v;
      },
    };
    const next = memoryBackend({ 'playback.crossfadeSeconds': 2 });
    const store = new SettingsStore({
      app: memoryBackend(),
      profile: slow,
      library: memoryBackend(),
      device: memoryBackend(),
    });
    await store.load();
    await Promise.all([store.set('playback.crossfadeSeconds', 8), store.rebind('profile', next)]);
    expect(old).toEqual({ 'playback.crossfadeSeconds': 8 });
    expect(await next.load()).toEqual({ 'playback.crossfadeSeconds': 2 });
    expect(store.get('playback.crossfadeSeconds')).toBe(2);
  });
});

// Audit ST1-3 (ADR-581): a failed write rejected, and `void settings.set(…)` (the downloads'
// disk-full branch, scrobbling's switch) turned that into main's fatal error.
describe('a settings write that fails', () => {
  it('resolves a failed Result and keeps the value in effect', async () => {
    const changed: string[] = [];
    const failing: ScopeBackend = {
      load: () => Promise.resolve({}),
      save: () =>
        Promise.reject(Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' })),
    };
    const store = new SettingsStore(
      { app: failing, profile: memoryBackend(), library: memoryBackend(), device: memoryBackend() },
      (id) => changed.push(id),
    );
    await store.load();
    const set = await store.set('downloads.paused', true);
    expect(set).toEqual({
      ok: false,
      error: { code: 'SETTING_SAVE_FAILED', messageKey: 'error.setting.saveFailed' },
    });
    expect(store.get('downloads.paused')).toBe(false);
    expect((await store.reset('downloads.paused')).ok).toBe(false);
    expect(changed).toEqual([]);
    // Writes go on in turn: the next one, to another scope, still runs.
    expect((await store.set('appearance.artColor', {})).ok).toBe(true);
  });

  // The audit's own probe, inverted: the folder settings.json lives in turns read-only.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'resolves a failed Result when settings.json cannot be written',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'nusic-settings-'));
      mkdirSync(join(dir, 'conf'));
      const store = new SettingsStore({
        app: jsonFileBackend(join(dir, 'conf', 'settings.json')),
        profile: memoryBackend(),
        library: memoryBackend(),
        device: memoryBackend(),
      });
      await store.load();
      chmodSync(join(dir, 'conf'), 0o500);
      try {
        expect((await store.set('downloads.paused', true)).ok).toBe(false);
      } finally {
        chmodSync(join(dir, 'conf'), 0o700);
      }
      expect((await store.set('downloads.paused', true)).ok).toBe(true);
    },
  );
});
