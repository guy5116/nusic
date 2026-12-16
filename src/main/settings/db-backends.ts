// library- and device-scope settings live in the database (architecture.md §6), so they travel
// with a portable library and follow the active output device.
import type Database from 'better-sqlite3';
import type { ScopeBackend } from './store';

const PREFIX = 'setting:';

export function librarySettingsBackend(sqlite: Database.Database): ScopeBackend {
  return {
    load() {
      const rows = sqlite
        .prepare('SELECT key, value FROM meta WHERE key LIKE ?')
        .all(`${PREFIX}%`) as { key: string; value: string }[];
      const out: Record<string, unknown> = {};
      for (const r of rows) {
        try {
          out[r.key.slice(PREFIX.length)] = JSON.parse(r.value);
        } catch {
          // unreadable value: fall back to the default
        }
      }
      return Promise.resolve(out);
    },
    save(values) {
      const del = sqlite.prepare('DELETE FROM meta WHERE key LIKE ?');
      const ins = sqlite.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
      sqlite.transaction(() => {
        del.run(`${PREFIX}%`);
        for (const [k, v] of Object.entries(values)) ins.run(PREFIX + k, JSON.stringify(v));
      })();
      return Promise.resolve();
    },
  };
}

/** device_profiles columns for each device-scope setting. */
const deviceColumns = { 'device.volumeCap': 'volume_cap' } as const;

export function deviceSettingsBackend(sqlite: Database.Database, deviceKey: string): ScopeBackend {
  return {
    load() {
      const row = sqlite
        .prepare('SELECT volume_cap FROM device_profiles WHERE device_key = ?')
        .get(deviceKey) as { volume_cap: number | null } | undefined;
      const out: Record<string, unknown> = {};
      if (row?.volume_cap != null) out['device.volumeCap'] = row.volume_cap;
      return Promise.resolve(out);
    },
    save(values) {
      const v = values['device.volumeCap'];
      sqlite
        .prepare(
          `INSERT INTO device_profiles (device_key, ${deviceColumns['device.volumeCap']}, last_seen_at) VALUES (?, ?, ?)
           ON CONFLICT(device_key) DO UPDATE SET volume_cap = excluded.volume_cap, last_seen_at = excluded.last_seen_at`,
        )
        .run(deviceKey, typeof v === 'number' ? v : null, Date.now());
      return Promise.resolve();
    },
  };
}
