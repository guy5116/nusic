import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILTIN_PRESETS, graphic } from '../../shared/eq';
import type { OutputApply, OutputDevice } from '../../shared/output';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { deviceSettingsBackend } from '../settings/db-backends';
import { memoryBackend, SettingsStore } from '../settings/store';
import { createOutput, EqPresets, type Output } from './output';

function db() {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-output-'));
  const r = openDatabase({
    file: join(dir, 'l.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'b'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  return r.value.sqlite;
}

const DEVICES: OutputDevice[] = [
  { id: 'default', label: 'Default', group: 'default' },
  { id: 'hdmi', label: 'HDMI', group: 'g1' },
  { id: 'phones', label: 'Headset', group: 'g2' },
];

async function setup(sqlite = db(), app = memoryBackend()) {
  const applied: OutputApply[] = [];
  const moves = { n: 0 };
  const settings = new SettingsStore(
    {
      app,
      profile: memoryBackend(),
      library: memoryBackend(),
      device: deviceSettingsBackend(sqlite, 'default'),
    },
    (id) => {
      output.settingChanged(id);
    },
  );
  await settings.load();
  const output: Output = createOutput({
    sqlite,
    settings,
    apply: (p) => applied.push(p),
    publish: () => undefined,
    deviceChanged: () => {
      moves.n += 1;
    },
  });
  const run = async (id: string, args: unknown) => {
    const r = await dispatch(id, args, 'palette');
    expect(r).toEqual({ ok: true, value: {} });
    await settled();
  };
  // Setting changes resolve a microtask or two later.
  const settled = () => new Promise((r) => setTimeout(r, 0));
  const last = () => applied.at(-1);
  await settled();
  return { sqlite, settings, output, run, last, settled, moves };
}

describe('EQ presets', () => {
  it('keeps the built-in presets in step with the code, once each', async () => {
    const { sqlite } = await setup();
    sqlite.prepare("UPDATE eq_presets SET bands_json = '[]' WHERE builtin = 1").run();
    const presets = new EqPresets(sqlite);
    presets.ensureBuiltins();
    const builtins = presets.list().filter((p) => p.builtin);
    expect(builtins.map((p) => p.name)).toEqual(BUILTIN_PRESETS.map((p) => p.name));
    expect(builtins.map((p) => p.filters)).toEqual(BUILTIN_PRESETS.map((p) => graphic(p.gains)));
  });

  it('turns an edit of a built-in preset into one of the user’s, then edits that in place', async () => {
    const { output, run, last } = await setup();
    const bass = output.view().presets.find((p) => p.name === 'bassBoost');
    await run('eq.select', { presetId: bass?.id });
    expect(last()?.eq?.preampDb).toBeCloseTo(-7.13, 2); // the bands overlap

    await run('eq.edit', { kind: 'graphic', filters: graphic([3]) });
    const first = output.view();
    const custom = first.presets.find((p) => p.id === first.presetId);
    expect(custom).toMatchObject({ name: 'Bass boost (custom)', builtin: false });
    expect(first.presets.find((p) => p.id === bass?.id)?.filters).toEqual(bass?.filters);

    await run('eq.edit', { kind: 'graphic', filters: graphic([4]) });
    const second = output.view();
    expect(second.presetId).toBe(first.presetId);
    expect(second.presets).toHaveLength(first.presets.length);
    expect(last()?.eq?.filters[0]?.gain).toBe(4);
    expect(last()?.eq?.preampDb).toBeCloseTo(-4, 9);

    // Another kind is another preset, and deleting it turns the EQ off.
    await run('eq.edit', { kind: 'parametric', filters: graphic([4]) });
    const para = output.view();
    expect(para.presetId).not.toBe(first.presetId);
    await run('eq.delete', { presetId: para.presetId });
    expect(output.view().presetId).toBeNull();
    expect(last()?.eq).toBeNull();
  });

  it('makes one preset of a drag on a built-in, however fast its steps come', async () => {
    const { output, run, settled } = await setup();
    const before = output.view().presets.length;
    await run('eq.select', { presetId: output.view().presets[1]?.id });
    await Promise.all(
      [1, 1.5, 2, 2.5].map((g) =>
        dispatch('eq.edit', { kind: 'graphic', filters: graphic([g]) }, 'palette'),
      ),
    );
    await settled();
    const after = output.view();
    expect(after.presets).toHaveLength(before + 1);
    expect(after.presets.find((p) => p.id === after.presetId)?.filters[0]?.gain).toBe(2.5);
  });

  it('refuses to delete a built-in preset, or to select one that is gone', async () => {
    const { output } = await setup();
    const flat = output.view().presets.find((p) => p.builtin);
    expect((await dispatch('eq.delete', { presetId: flat?.id }, 'palette')).ok).toBe(false);
    expect((await dispatch('eq.select', { presetId: 9999 }, 'palette')).ok).toBe(false);
  });
});

describe('output devices (ADR-243)', () => {
  it('follows the chosen device with its own profile, and the default when it goes', async () => {
    const { output, run, last, settings, settled } = await setup();
    await output.reported(DEVICES);
    expect(output.view().devices.map((d) => d.id)).toEqual(['hdmi', 'phones']);
    expect(output.view().current).toMatchObject({ key: 'default', coarse: true });

    await run('output.select', { deviceId: 'phones' });
    expect(last()?.sinkId).toBe('phones');
    const vocal = output.view().presets.find((p) => p.name === 'vocal');
    await run('eq.select', { presetId: vocal?.id });
    await settings.set('device.volumeCap', 0.3);

    await run('output.select', { deviceId: 'hdmi' });
    expect(last()).toMatchObject({ sinkId: 'hdmi', eq: null });
    expect(settings.get('device.volumeCap')).toBe(1);

    await run('output.select', { deviceId: 'phones' });
    expect(last()?.eq?.filters).toEqual(vocal?.filters);
    expect(settings.get('device.volumeCap')).toBe(0.3);

    // Unplugged: the system default plays, under its own profile; plugged back in, the headset.
    await output.reported(DEVICES.filter((d) => d.id !== 'phones'));
    await settled();
    expect(output.view().current).toMatchObject({ sinkId: '', key: 'default', missing: true });
    expect(last()?.eq).toBeNull();
    await output.reported(DEVICES);
    await settled();
    expect(last()).toMatchObject({ sinkId: 'phones' });
    expect(last()?.eq?.filters).toEqual(vocal?.filters);
  });

  it('remembers a device found by its label under a new id', async () => {
    const app = memoryBackend({ 'output.device': { id: 'old-id', label: 'Headset' } });
    const { output, settings, settled } = await setup(db(), app);
    // Until the engine lists devices, the chosen one is taken to be there.
    expect(output.sinkId()).toBe('old-id');
    await output.reported(DEVICES);
    await settled();
    expect(settings.get('output.device')).toEqual({ id: 'phones', label: 'Headset' });
    expect(output.sinkId()).toBe('phones');
  });

  it('tells the player when playback moves to another device (ADR-253)', async () => {
    const { output, run, settled, moves } = await setup();
    // The first list is no move: the restored volume was meant for the default.
    await output.reported(DEVICES);
    expect(moves.n).toBe(0);
    await run('output.select', { deviceId: 'phones' });
    expect(moves.n).toBe(1);
    await output.reported(DEVICES.filter((d) => d.id !== 'phones'));
    await settled();
    expect(moves.n).toBe(2);
    await output.reported(DEVICES);
    await settled();
    expect(moves.n).toBe(3);

    // On the system default, a device plugged in behind it may have taken playback.
    await run('output.select', { deviceId: null });
    expect(moves.n).toBe(4);
    await output.reported(DEVICES.filter((d) => d.id !== 'hdmi'));
    await settled();
    expect(moves.n).toBe(5);
    await output.reported(DEVICES.filter((d) => d.id !== 'hdmi'));
    await settled();
    expect(moves.n).toBe(5);
  });

  it('caps the volume at start only when the chosen device is away', async () => {
    const app = memoryBackend({ 'output.device': { id: 'usb', label: 'USB DAC' } });
    const { output, settled, moves } = await setup(db(), app);
    await output.reported(DEVICES);
    await settled();
    expect(moves.n).toBe(1);
  });

  it('refuses a device that isn’t listed', async () => {
    const { output } = await setup();
    await output.reported(DEVICES);
    expect((await dispatch('output.select', { deviceId: 'nope' }, 'palette')).ok).toBe(false);
    expect((await dispatch('output.select', { deviceId: 'default' }, 'palette')).ok).toBe(false);
  });

  it('applies balance and mono', async () => {
    const { settings, last, settled } = await setup();
    await settings.set('output.balance', -0.5);
    await settings.set('output.mono', true);
    await settled();
    expect(last()).toMatchObject({ balance: -0.5, mono: true });
  });
});
