// Settings storage per scope (architecture.md §6). app and profile live in JSON files written
// atomically with a schema version; library and device scopes are backed by the database.
import { mkdir, readFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  settingById,
  settingList,
  type SettingId,
  type SettingScope,
  type SettingValue,
} from '../../shared/settings';
import { err, ok, type Result } from '../../shared/result';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('settings');

export interface ScopeBackend {
  load(): Promise<Record<string, unknown>>;
  save(values: Record<string, unknown>): Promise<void>;
}

export const SETTINGS_SCHEMA_VERSION = 1;
const FileSchema = z.object({
  schemaVersion: z.number().int().min(1),
  values: z.record(z.string(), z.unknown()),
});

/** Upgrades older files: index N migrates version N → N + 1. */
const migrations: ((values: Record<string, unknown>) => Record<string, unknown>)[] = [];

export function jsonFileBackend(path: string): ScopeBackend {
  return {
    async load() {
      let text: string;
      try {
        text = await readFile(path, 'utf8');
      } catch {
        return {};
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      const parsed = FileSchema.safeParse(json);
      if (!parsed.success || parsed.data.schemaVersion > SETTINGS_SCHEMA_VERSION) {
        const aside = `${path}.unreadable-${String(Date.now())}`;
        await rename(path, aside).catch(() => undefined);
        log.warn('settings file unreadable or from a newer version; moved aside', aside);
        return {};
      }
      let values = parsed.data.values;
      for (let v = parsed.data.schemaVersion; v < SETTINGS_SCHEMA_VERSION; v++)
        values = migrations[v - 1]?.(values) ?? values;
      return values;
    },
    async save(values) {
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomic(
        path,
        `${JSON.stringify({ schemaVersion: SETTINGS_SCHEMA_VERSION, values }, null, 2)}\n`,
      );
    },
  };
}

export function memoryBackend(initial: Record<string, unknown> = {}): ScopeBackend {
  let stored = { ...initial };
  return {
    load: () => Promise.resolve({ ...stored }),
    save: (values) => {
      stored = { ...values };
      return Promise.resolve();
    },
  };
}

export class SettingsStore {
  private readonly values = new Map<SettingScope, Record<string, unknown>>();

  /**
   * In safe mode (phase-6 §6.4) the settings marked `offInSafeMode` read as their defaults. They
   * can still be changed, so a broken theme or stylesheet can be turned off, but what is stored
   * only shows once Nusic starts normally.
   */
  constructor(
    private readonly backends: Record<SettingScope, ScopeBackend>,
    private readonly onChange: (id: SettingId, value: unknown) => void = () => undefined,
    private readonly safeMode = false,
  ) {}

  async load(): Promise<void> {
    for (const scope of Object.keys(this.backends) as SettingScope[]) {
      this.values.set(scope, await this.backends[scope].load());
    }
  }

  /**
   * Swaps one scope's backend (another library, output device or profile) and reloads it. It waits
   * its turn behind writes, so a write begun before never lands in the new backend.
   */
  async rebind(scope: SettingScope, backend: ScopeBackend): Promise<void> {
    await this.serial(async () => {
      const values = await backend.load();
      this.backends[scope] = backend;
      this.values.set(scope, values);
    });
    for (const s of settingList) if (s.scope === scope) this.onChange(s.id, this.get(s.id));
  }

  /** What one scope has saved, as saved: a profile's settings to copy or export. */
  snapshot(scope: SettingScope): Record<string, unknown> {
    return { ...(this.values.get(scope) ?? {}) };
  }

  private writes: Promise<unknown> = Promise.resolve();

  /** Writes run one at a time, so overlapping sets never drop each other's values. */
  private serial(fn: () => Promise<void>): Promise<void> {
    const run = this.writes.then(fn);
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** The value in effect: in safe mode, the default for settings marked `offInSafeMode`. */
  get<Id extends SettingId>(id: Id): SettingValue<Id> {
    const def = settingById.get(id);
    if (!def) throw new Error(`unknown setting ${id}`);
    if (this.safeMode && def.offInSafeMode) return def.default as SettingValue<Id>;
    return this.stored(id);
  }

  /** The value saved, safe mode or not: for read-modify-write, so safe mode never loses one. */
  stored<Id extends SettingId>(id: Id): SettingValue<Id> {
    const def = settingById.get(id);
    if (!def) throw new Error(`unknown setting ${id}`);
    const raw = this.values.get(def.scope)?.[id];
    if (raw === undefined) return def.default as SettingValue<Id>;
    const parsed = def.schema.safeParse(raw);
    return (parsed.success ? parsed.data : def.default) as SettingValue<Id>;
  }

  getAll(): Record<string, unknown> {
    return Object.fromEntries(settingList.map((s) => [s.id, this.get(s.id)]));
  }

  async set(id: string, value: unknown): Promise<Result<Record<string, never>>> {
    const def = settingById.get(id);
    if (!def) return err('SETTING_UNKNOWN', 'error.setting.unknown');
    const parsed = def.schema.safeParse(value);
    if (!parsed.success) return err('SETTING_INVALID', 'error.setting.invalid');
    const saved = await this.save(def.scope, (scoped) => ({ ...scoped, [id]: parsed.data }));
    if (!saved.ok) return saved;
    this.onChange(def.id, this.get(def.id));
    return ok({});
  }

  async reset(id: string): Promise<Result<Record<string, never>>> {
    const def = settingById.get(id);
    if (!def) return err('SETTING_UNKNOWN', 'error.setting.unknown');
    const saved = await this.save(def.scope, ({ [id]: _removed, ...scoped }) => scoped);
    if (!saved.ok) return saved;
    this.onChange(def.id, def.default);
    return ok({});
  }

  /**
   * Writes one scope's changed values, in turn with other writes. A write that fails (a full disk,
   * a read-only profile folder) is a failed Result and the value in effect stays as it was: a
   * rejection here ended the app from every `void settings.set(…)` (ADR-581).
   */
  private async save(
    scope: SettingScope,
    change: (scoped: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<Result<Record<string, never>>> {
    try {
      await this.serial(async () => {
        const scoped = change(this.values.get(scope) ?? {});
        await this.backends[scope].save(scoped);
        this.values.set(scope, scoped);
      });
      return ok({});
    } catch (e) {
      log.warn('setting not saved', scope, e);
      return err('SETTING_SAVE_FAILED', 'error.setting.saveFailed');
    }
  }
}
