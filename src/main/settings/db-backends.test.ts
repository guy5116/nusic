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
});
