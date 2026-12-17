import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database';
import { deviceSettingsBackend, librarySettingsBackend } from './db-backends';
import { memoryBackend, SettingsStore } from './store';

function db() {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-dbset-'));
  const r = openDatabase({
    file: join(dir, 'l.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'b'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  return r.value.sqlite;
}

describe('database-backed setting scopes', () => {
  it('stores library settings in meta and device settings per device', async () => {
    const sqlite = db();
    const make = (device: string) =>
      new SettingsStore({
        app: memoryBackend(),
        profile: memoryBackend(),
        library: librarySettingsBackend(sqlite),
        device: deviceSettingsBackend(sqlite, device),
      });
    const store = make('alsa:hdmi');
    await store.load();
    expect((await store.set('library.namingTemplate', '{artist}/{title}.{ext}')).ok).toBe(true);
    expect((await store.set('device.volumeCap', 0.5)).ok).toBe(true);

    const other = make('pulse:headphones');
    await other.load();
    expect(other.get('library.namingTemplate')).toBe('{artist}/{title}.{ext}');
    expect(other.get('device.volumeCap')).toBe(1);
    await other.rebind('device', deviceSettingsBackend(sqlite, 'alsa:hdmi'));
    expect(other.get('device.volumeCap')).toBe(0.5);
    expect(
      sqlite
        .prepare("SELECT value FROM meta WHERE key = 'setting:library.namingTemplate'")
        .pluck()
        .get(),
    ).toBe('"{artist}/{title}.{ext}"');
    sqlite.close();
  });

  it("keeps a device's EQ preset, and a device whose id changed finds its profile by label", async () => {
    const sqlite = db();
    const preset = Number(
      sqlite
        .prepare("INSERT INTO eq_presets (name, kind, bands_json) VALUES ('Mine', 'graphic', '[]')")
        .run().lastInsertRowid,
    );
    const store = new SettingsStore({
      app: memoryBackend(),
      profile: memoryBackend(),
      library: memoryBackend(),
      device: deviceSettingsBackend(sqlite, 'id-1', 'Headset'),
    });
    await store.load();
    await store.set('device.eqPreset', preset);
    await store.set('device.volumeCap', 0.4);

    // A reset profile salts device ids anew (ADR-011): the label finds the profile.
    await store.rebind('device', deviceSettingsBackend(sqlite, 'id-2', 'Headset'));
    expect(store.get('device.eqPreset')).toBe(preset);
    expect(store.get('device.volumeCap')).toBe(0.4);
    const keys = sqlite.prepare('SELECT device_key FROM device_profiles').pluck().all();
    expect(keys).toEqual(['id-2']);

    // A second headset with that label, while the first is connected: a profile of its own.
    await store.rebind(
      'device',
      deviceSettingsBackend(sqlite, 'id-5', 'Headset', ['id-2', 'id-5']),
    );
    expect(store.get('device.eqPreset')).toBeNull();
    expect(sqlite.prepare('SELECT device_key FROM device_profiles').pluck().all()).toEqual([
      'id-2',
    ]);

    // Two profiles with one label can't be told apart: neither is taken.
    sqlite
      .prepare("INSERT INTO device_profiles (device_key, label) VALUES ('id-3', 'Headset')")
      .run();
    await store.rebind('device', deviceSettingsBackend(sqlite, 'id-4', 'Headset'));
    expect(store.get('device.eqPreset')).toBeNull();

    // A deleted preset leaves the device with its EQ off.
    sqlite.prepare('DELETE FROM eq_presets WHERE id = ?').run(preset);
    await store.rebind('device', deviceSettingsBackend(sqlite, 'id-2', 'Headset'));
    expect(store.get('device.eqPreset')).toBeNull();
    expect(store.get('device.volumeCap')).toBe(0.4);
    sqlite.close();
  });
});
