// EQ and output (phase-4 §4.3). The engine lists devices; main resolves the user's choice to a
// sink and a device profile (ADR-243), keeps the EQ presets, and tells the engine what to apply.
import type Database from 'better-sqlite3';
import { BUILTIN_PRESETS, EqPresetSchema, FiltersSchema, graphic, preampOf } from '../../shared/eq';
import type { EqKind, EqPreset, Filter } from '../../shared/eq';
import { t } from '../../shared/i18n';
import {
  isRealDevice,
  resolveOutput,
  type OutputApply,
  type OutputDevice,
  type OutputView,
  type Resolved,
} from '../../shared/output';
import { err, ok } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import { deviceSettingsBackend } from '../settings/db-backends';
import type { SettingsStore } from '../settings/store';
import { logger } from '../util/logger';

const log = logger('output');

interface Row {
  id: number;
  name: string;
  kind: string;
  bands_json: string;
  preamp_db: number;
  builtin: number;
}

/** eq_presets (data-model.md): the built-in ones are kept in step with the code at start. */
export class EqPresets {
  constructor(private readonly sqlite: Database.Database) {}

  /** Built-in presets by name: added if missing, their bands rewritten (ADR-241). */
  ensureBuiltins(): void {
    const find = this.sqlite
      .prepare('SELECT id FROM eq_presets WHERE builtin = 1 AND name = ?')
      .pluck();
    const insert = this.sqlite.prepare(
      "INSERT INTO eq_presets (name, kind, bands_json, preamp_db, builtin) VALUES (?, 'graphic', ?, 0, 1)",
    );
    const update = this.sqlite.prepare('UPDATE eq_presets SET bands_json = ? WHERE id = ?');
    this.sqlite.transaction(() => {
      for (const p of BUILTIN_PRESETS) {
        const bands = JSON.stringify(graphic(p.gains));
        const id = find.get(p.name) as number | undefined;
        if (id === undefined) insert.run(p.name, bands);
        else update.run(bands, id);
      }
    })();
  }

  list(): EqPreset[] {
    const rows = this.sqlite
      .prepare('SELECT * FROM eq_presets ORDER BY builtin DESC, id')
      .all() as Row[];
    return rows.flatMap((r) => this.parse(r) ?? []);
  }

  get(id: number): EqPreset | null {
    const r = this.sqlite.prepare('SELECT * FROM eq_presets WHERE id = ?').get(id) as
      Row | undefined;
    return r ? this.parse(r) : null;
  }

  create(p: { name: string; kind: EqKind; filters: Filter[]; preampDb: number }): number {
    return Number(
      this.sqlite
        .prepare(
          'INSERT INTO eq_presets (name, kind, bands_json, preamp_db, builtin) VALUES (?, ?, ?, ?, 0)',
        )
        .run(p.name, p.kind, JSON.stringify(p.filters), p.preampDb).lastInsertRowid,
    );
  }

  setFilters(id: number, filters: Filter[]): void {
    this.sqlite
      .prepare('UPDATE eq_presets SET bands_json = ? WHERE id = ? AND builtin = 0')
      .run(JSON.stringify(filters), id);
  }

  /** Devices that used it turn their EQ off (ON DELETE SET NULL). */
  remove(id: number): void {
    this.sqlite.prepare('DELETE FROM eq_presets WHERE id = ? AND builtin = 0').run(id);
  }

  private parse(r: Row): EqPreset | null {
    let filters: unknown;
    try {
      filters = JSON.parse(r.bands_json);
    } catch {
      filters = null;
    }
    const p = EqPresetSchema.safeParse({
      id: r.id,
      name: r.name,
      kind: r.kind,
      filters: FiltersSchema.safeParse(filters).data,
      preampDb: r.preamp_db,
      builtin: r.builtin === 1,
    });
    if (!p.success) log.warn('an unreadable EQ preset is left out', r.id);
    return p.success ? p.data : null;
  }
}

/** What a preset is called: built-in names are i18n keys (ADR-241). */
export const presetName = (p: Pick<EqPreset, 'name' | 'builtin'>): string =>
  p.builtin ? t(`eq.preset.${p.name}`) : p.name;

export interface OutputDeps {
  sqlite: Database.Database;
  settings: SettingsStore;
  /** To the engine. */
  apply(p: OutputApply): void;
  /** To the UI. */
  publish(v: OutputView): void;
  /** Playback moved to another device: the volume comes back capped (security.md §8). */
  deviceChanged(): void;
}

export interface Output {
  /** The sink the engine's context should start on (ADR-243). */
  sinkId(): string;
  /** The resolved device's name ('' before any is named): what a listen records (ADR-467). */
  label(): string;
  /** The engine's device list, at start and on every change. */
  reported(devices: OutputDevice[]): Promise<void>;
  /** A setting changed: the device choice, its EQ, balance or mono. */
  settingChanged(id: string): void;
  /** A (re)loaded engine gets everything again. */
  push(): void;
  view(): OutputView;
}

export function createOutput(deps: OutputDeps): Output {
  const { sqlite, settings } = deps;
  const presets = new EqPresets(sqlite);
  presets.ensureBuiltins();
  let devices: OutputDevice[] = [];
  // Until the engine lists devices, the chosen one is taken to be there: its id is stable.
  const chosen = settings.get('output.device');
  let current: Resolved = resolveOutput(chosen, chosen ? [{ ...chosen, group: '' }] : []);
  /** The engine has listed its devices once, and the real ones it listed last. */
  let listed = false;
  let realIds = '';

  const bind = (r: Resolved): Promise<void> =>
    settings.rebind(
      'device',
      deviceSettingsBackend(
        sqlite,
        r.key,
        r.label,
        devices.filter(isRealDevice).map((d) => d.id),
      ),
    );

  const selectedPreset = (): EqPreset | null => {
    const id = settings.get('device.eqPreset');
    return id === null ? null : presets.get(id);
  };

  const view = (): OutputView => ({
    devices: devices.filter(isRealDevice),
    selected: settings.get('output.device'),
    current,
    presets: presets.list(),
    presetId: selectedPreset()?.id ?? null,
  });

  const push = (): void => {
    const p = selectedPreset();
    deps.apply({
      sinkId: current.sinkId,
      eq: p && { filters: p.filters, preampDb: preampOf(p) },
      balance: settings.get('output.balance'),
      mono: settings.get('output.mono'),
    });
    deps.publish(view());
  };

  const failed = (e: unknown): void => {
    // A failed write (a full disk): the next device list or choice resolves again.
    log.error('output resolve failed', e);
  };
  // Bound now, before the first list, so the startup volume cap is the chosen device's.
  let resolving = bind(current).catch(failed);
  /** One at a time, so a burst of `devicechange`s binds profiles in order. */
  const resolve = (first = false): Promise<void> =>
    (resolving = resolving
      .then(async () => {
        const sel = settings.get('output.device');
        const r = resolveOutput(sel, devices);
        const rebind = r.key !== current.key || r.label !== current.label;
        const ids = devices
          .filter(isRealDevice)
          .map((d) => d.id)
          .sort()
          .join('\n');
        // Another device, or (coarse) a device plugged or unplugged behind the system default,
        // which PipeWire may have moved playback to. At start, only when the chosen device is
        // away: the restored volume was meant for it (ADR-253).
        const moved = first ? r.missing : r.key !== current.key || (r.coarse && ids !== realIds);
        realIds = ids;
        current = r;
        // Found by its label under a new id (a reset profile): remember the id (ADR-243).
        if (sel && !r.missing && r.key !== sel.id)
          await settings.set('output.device', { id: r.key, label: r.label });
        if (rebind) await bind(r);
        if (moved) deps.deviceChanged();
        push();
      })
      .catch(failed));

  onMainCommand('output.select', ({ deviceId }) => {
    if (deviceId === null) return settings.set('output.device', null);
    const d = devices.find((x) => x.id === deviceId && isRealDevice(x));
    if (!d) return err('OUTPUT_UNKNOWN', 'error.output.unknown');
    return settings.set('output.device', { id: d.id, label: d.label });
  });

  onMainCommand('eq.select', ({ presetId }) =>
    presetId !== null && !presets.get(presetId)
      ? err('EQ_UNKNOWN', 'error.eq.unknown')
      : settings.set('device.eqPreset', presetId),
  );

  // One edit at a time: a band drag sends one per step, and the first may make a new preset
  // that the next must find selected, not make again.
  let editing: Promise<unknown> = Promise.resolve();
  onMainCommand('eq.edit', ({ kind, filters }) => {
    const r = editing.then(() => {
      const p = selectedPreset();
      if (p && !p.builtin && p.kind === kind) {
        presets.setFilters(p.id, filters);
        push();
        return ok({});
      }
      // A built-in preset, another kind or none: the edit is a new preset of the user's (ADR-241).
      const name = p ? t('eq.customOf', { name: presetName(p) }) : t('eq.custom');
      const id = presets.create({ name, kind, filters, preampDb: 0 });
      return settings.set('device.eqPreset', id);
    });
    editing = r.catch(() => undefined);
    return r;
  });

  onMainCommand('eq.import', ({ name, filters, preampDb }) => {
    const id = presets.create({ name, kind: 'parametric', filters, preampDb });
    return settings.set('device.eqPreset', id);
  });

  onMainCommand('eq.delete', async ({ presetId }) => {
    const p = presets.get(presetId);
    if (!p || p.builtin) return err('EQ_UNKNOWN', 'error.eq.unknown');
    presets.remove(presetId);
    // The database cleared the device's preset; the store reads it again.
    if (settings.get('device.eqPreset') === presetId) await bind(current);
    push();
    return ok({});
  });

  return {
    sinkId: () => current.sinkId,
    label: () => current.label,
    reported: (list) => {
      devices = list;
      const first = !listed;
      listed = true;
      return resolve(first);
    },
    settingChanged: (id) => {
      if (id === 'output.device') void resolve();
      else if (id === 'device.eqPreset' || id === 'output.balance' || id === 'output.mono') push();
    },
    push,
    view,
  };
}
