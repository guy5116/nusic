// library- and device-scope settings live in the database (architecture.md §6), so they travel
// with a portable library and follow the active output device.
import type Database from 'better-sqlite3';
import { DEFAULT_KEY } from '../../shared/output';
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

/**
 * One output device's profile (phase-4 §4.3): its volume cap and EQ preset. Profiles key on the
 * device id. A device whose id changed (a reset profile salts ids anew, ADR-011) takes over the
 * one other profile with its label, unless that profile's device is `connected` too: then they
 * are two devices (ADR-243).
 */
export function deviceSettingsBackend(
  sqlite: Database.Database,
  deviceKey: string,
  label = '',
  connected: readonly string[] = [],
): ScopeBackend {
  type Row = { volume_cap: number | null; eq_preset_id: number | null };
  const read = (): Row | undefined =>
    sqlite
      .prepare('SELECT volume_cap, eq_preset_id FROM device_profiles WHERE device_key = ?')
      .get(deviceKey) as Row | undefined;
  return {
    load() {
      let row = read();
      if (!row && label !== '') {
        const named = sqlite
          .prepare('SELECT device_key FROM device_profiles WHERE label = ? AND device_key <> ?')
          .pluck()
          .all(label, DEFAULT_KEY) as string[];
        const [only] = named;
        if (named.length === 1 && only !== undefined && !connected.includes(only)) {
          sqlite
            .prepare('UPDATE device_profiles SET device_key = ? WHERE device_key = ?')
            .run(deviceKey, only);
          row = read();
        }
      }
      const out: Record<string, unknown> = {};
      if (row?.volume_cap != null) out['device.volumeCap'] = row.volume_cap;
      if (row?.eq_preset_id != null) out['device.eqPreset'] = row.eq_preset_id;
      return Promise.resolve(out);
    },
    save(values) {
      const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);
      sqlite
        .prepare(
          `INSERT INTO device_profiles (device_key, label, volume_cap, eq_preset_id, last_seen_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(device_key) DO UPDATE SET label = excluded.label,
             volume_cap = excluded.volume_cap, eq_preset_id = excluded.eq_preset_id,
             last_seen_at = excluded.last_seen_at`,
        )
        .run(
          deviceKey,
          label === '' ? null : label,
          num(values['device.volumeCap']),
          num(values['device.eqPreset']),
          Date.now(),
        );
      return Promise.resolve();
    },
  };
}
