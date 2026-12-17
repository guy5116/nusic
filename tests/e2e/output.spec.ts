// EQ and output (phase-4 §4.3): no clipping under a +12 dB boost, balance and mono, the
// engine's device list (ADR-011), and per-device profiles that follow the output device
// (ADR-243). Chromium's fake devices (`--use-fake-device-for-media-stream`) give every machine,
// CI included, two labeled outputs and a microphone.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { CommandArgs, CommandId } from '../../src/shared/commands';
import {
  BUILTIN_PRESETS,
  GRAPHIC_FREQS,
  graphic,
  preampOf,
  type Eq,
  type Filter,
} from '../../src/shared/eq';
import { engineWindow, launch, uiWindow } from './launch';

const FAKE_DEVICES = ['--use-fake-device-for-media-stream'];

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let engine: Page;
const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-output-'));

test.beforeAll(async () => {
  app = await launch({ userData, args: FAKE_DEVICES });
  ui = await uiWindow(app);
  engine = await engineWindow(app);
});

test.afterAll(async () => {
  await app.close();
});

async function run<Id extends CommandId>(cmd: Id, args: CommandArgs<Id>): Promise<void> {
  const r = await ui.evaluate(
    ([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'palette' }),
    [cmd, args] as const,
  );
  expect(r).toEqual({ ok: true, value: {} });
}

const view = async () => {
  const r = await ui.evaluate(() => window.nusic.output.get({}));
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
};
const output = () => engine.evaluate(() => window.nusicEngineDebug.state().output);
const volumeCap = () =>
  ui.evaluate(async () => {
    const r = await window.nusic.settings.getAll({});
    return r.ok ? r.value['device.volumeCap'] : null;
  });
const gains = (eq: { filters: Filter[] } | null | undefined) =>
  eq?.filters.map((f) => f.gain) ?? null;

/** An EQ as the engine gets it: the preset's filters and its auto-preamp. */
const withPreamp = (filters: Filter[]): Eq => ({
  filters,
  preampDb: preampOf({ filters, preampDb: 0 }),
});

const render = (o: Parameters<Window['nusicEngineDebug']['renderOutput']>[0]) =>
  engine.evaluate((x) => window.nusicEngineDebug.renderOutput(x), o);
const plain = { eq: null, balance: 0, mono: false, rate: 48_000 } as const;

test('the engine lists labeled outputs and never microphones (ADR-011)', async () => {
  const r = await engine.evaluate(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    let gum = 'resolved';
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => {
        t.stop();
      });
    } catch (e) {
      gum = (e as Error).name;
    }
    return {
      outputs: devices.filter((d) => d.kind === 'audiooutput').map((d) => d.label),
      inputs: devices.filter((d) => d.kind === 'audioinput').map((d) => d.label),
      gum,
    };
  });
  expect(r.outputs.length).toBeGreaterThan(1);
  expect(r.outputs.every((l) => l !== '')).toBe(true);
  // The fake microphone is there, and stays anonymous.
  expect(r.inputs.length).toBeGreaterThan(0);
  expect(r.inputs.every((l) => l === '')).toBe(true);
  expect(r.gum).toBe('NotAllowedError');
});

test('a +12 dB EQ boost never clips at the output (auto-preamp plus limiter, measured)', async () => {
  const every = withPreamp(graphic(GRAPHIC_FREQS.map(() => 12)));
  const shelves = withPreamp([
    { type: 'lowshelf', freq: 105, gain: 12, q: 0.7 },
    { type: 'peaking', freq: 3000, gain: 12, q: 0.5 },
    { type: 'highshelf', freq: 10_000, gain: 12, q: 0.7 },
  ]);
  const cases: { name: string; eq: Eq; freq: number }[] = [
    ...GRAPHIC_FREQS.map((f, i) => ({
      name: `${String(f)} Hz band`,
      eq: withPreamp(graphic(GRAPHIC_FREQS.map((_, j) => (j === i ? 12 : 0)))),
      freq: f,
    })),
    { name: 'every band, noise', eq: every, freq: 0 },
    ...[20, 105, 3000, 10_000, 20_000].map((f) => ({
      name: `shelves at ${String(f)} Hz`,
      eq: shelves,
      freq: f,
    })),
  ];
  // Full scale in, measured where the limiter hands over: auto-preamp and limiter alone keep
  // every sample under full scale; the ceiling after them (ADR-245) has nothing to clip.
  const peak = async (eq: Eq, freq: number, ceiling = false) =>
    Math.max(...(await render({ ...plain, eq, freq, amp: 1, input: 'stereo', ceiling })).peak);
  for (const c of cases) expect(await peak(c.eq, c.freq), c.name).toBeLessThan(1);
  // Without the auto-preamp the same boosts do reach full scale: the check above can fail.
  const loud = { filters: every.filters, preampDb: 0 };
  expect(await peak(loud, 0)).toBeGreaterThan(1);
  // As heard, the ceiling keeps anything under full scale: no preamp at all, or a filter that
  // raises noise's peaks with no gain at any frequency (the shelves reach 1.03 here, ADR-245).
  expect(await peak(loud, 0, true)).toBeLessThan(1);
  expect(await peak(shelves, 0, true)).toBeLessThan(1);
  // And the EQ works: +12 dB at 1 kHz with −12 dB of preamp leaves 1 kHz level and cuts the rest.
  const eq = withPreamp(graphic(GRAPHIC_FREQS.map((f) => (f === 1000 ? 12 : 0))));
  expect(eq.preampDb).toBeCloseTo(-12, 6);
  const at1k = await render({ ...plain, eq, freq: 1000, amp: 0.25, input: 'stereo' });
  const at31 = await render({ ...plain, eq, freq: 31, amp: 0.25, input: 'stereo' });
  // Against no EQ, since the limiter's own makeup gain lifts everything a little.
  const level = (await render({ ...plain, freq: 1000, amp: 0.25, input: 'stereo' })).rms[0] ?? 0;
  expect((at1k.rms[0] ?? 0) / level).toBeCloseTo(1, 1);
  expect((at31.rms[0] ?? 0) / level).toBeCloseTo(1 / 4, 1);
});

test('mono files reach both sides; mono averages; balance turns the other side down', async () => {
  const amp = 0.5;
  // One channel's level with nothing applied (the limiter's makeup gain included).
  const full = (await render({ ...plain, freq: 440, amp, input: 'stereo' })).rms[0] ?? 0;
  const monoFile = await render({ ...plain, freq: 440, amp, input: 'mono' });
  expect(monoFile.rms[0]).toBeCloseTo(full, 3);
  expect(monoFile.rms[1]).toBeCloseTo(full, 3);
  const leftOnly = await render({ ...plain, freq: 440, amp, input: 'left' });
  expect(leftOnly.rms[1]).toBeLessThan(1e-4);
  const mono = await render({ ...plain, mono: true, freq: 440, amp, input: 'left' });
  expect(mono.rms[0]).toBeCloseTo(full / 2, 3);
  expect(mono.rms[1]).toBeCloseTo(full / 2, 3);
  const hardLeft = await render({ ...plain, balance: -1, freq: 440, amp, input: 'stereo' });
  expect(hardLeft.rms[0]).toBeCloseTo(full, 3);
  expect(hardLeft.rms[1]).toBeLessThan(1e-4);
  const right = await render({ ...plain, balance: 0.5, freq: 440, amp, input: 'stereo' });
  expect(right.rms[0]).toBeCloseTo(full / 2, 3);
  expect(right.rms[1]).toBeCloseTo(full, 3);
});

test('each output device keeps its own EQ and volume cap (ADR-243)', async () => {
  await expect.poll(async () => (await view()).devices.length).toBeGreaterThan(1);
  const { devices, presets } = await view();
  const [one, two] = devices;
  if (!one || !two) throw new Error('two fake outputs');
  const bass = presets.find((p) => p.builtin && p.name === 'bassBoost');
  if (!bass) throw new Error('built-in presets');
  expect(presets.filter((p) => p.builtin).map((p) => p.name)).toEqual(
    BUILTIN_PRESETS.map((p) => p.name),
  );

  await run('output.select', { deviceId: one.id });
  await expect.poll(async () => (await output()).sinkId).toBe(one.id);
  await run('eq.select', { presetId: bass.id });
  const cap = await ui.evaluate(() =>
    window.nusic.settings.set({ id: 'device.volumeCap', value: 0.5 }),
  );
  expect(cap.ok).toBe(true);
  await expect.poll(async () => gains((await output()).applied?.eq)).toEqual(gains(bass));
  // Bass boost's bands overlap: its response peaks above its largest band, 6 dB.
  expect((await output()).applied?.eq?.preampDb).toBe(preampOf(bass));
  expect(preampOf(bass)).toBeLessThan(-6.5);

  await run('output.select', { deviceId: two.id });
  await expect.poll(async () => (await output()).sinkId).toBe(two.id);
  await expect.poll(async () => (await output()).applied?.eq ?? null).toBeNull();
  await expect.poll(volumeCap).toBe(1);

  await run('output.select', { deviceId: one.id });
  await expect.poll(async () => (await output()).sinkId).toBe(one.id);
  await expect.poll(async () => gains((await output()).applied?.eq)).toEqual(gains(bass));
  await expect.poll(volumeCap).toBe(0.5);

  // Editing a built-in preset makes one of the user's, which the device then uses.
  const edited = GRAPHIC_FREQS.map((_, i) => (i === 0 ? 9 : 0));
  await run('eq.edit', { kind: 'graphic', filters: graphic(edited) });
  await expect.poll(async () => gains((await output()).applied?.eq)).toEqual(edited);
  const after = await view();
  const custom = after.presets.find((p) => p.id === after.presetId);
  expect(custom).toMatchObject({ builtin: false, kind: 'graphic', name: 'Bass boost (custom)' });
  // The built-in one is untouched.
  expect(after.presets.find((p) => p.id === bass.id)?.filters).toEqual(bass.filters);
});

test('an AutoEQ ParametricEQ.txt imports as a parametric preset (ADR-242)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-autoeq-'));
  const file = join(dir, 'Test Headphones ParametricEQ.txt');
  writeFileSync(
    file,
    [
      'Preamp: -7.1 dB',
      'Filter 1: ON LSC Fc 105 Hz Gain 6.5 dB Q 0.70',
      'Filter 2: ON PK Fc 2900 Hz Gain -3.2 dB Q 2.24',
      'Filter 3: ON HSC Fc 10000 Hz Gain 2.0 dB Q 0.70',
      '',
    ].join('\r\n'),
  );
  await ui.evaluate(() => {
    window.location.hash = '#/sound';
  });
  await ui.locator('[data-ui="eq-import-file"]').setInputFiles(file);
  await expect.poll(async () => (await output()).applied?.eq?.filters.length).toBe(3);
  const { presets, presetId } = await view();
  expect(presets.find((p) => p.id === presetId)).toMatchObject({
    name: 'Test Headphones',
    kind: 'parametric',
    preampDb: -7.1,
  });
  expect((await output()).applied?.eq?.preampDb).toBe(-7.1);
  await expect(ui.locator('[data-ui="eq-filter"]')).toHaveCount(3);

  // Deleting it turns this device's EQ off.
  if (presetId === null) throw new Error('selected');
  await run('eq.delete', { presetId });
  await expect.poll(async () => (await output()).applied?.eq ?? null).toBeNull();
  expect((await view()).presetId).toBeNull();
});

test('a band moved on a built-in preset becomes one new preset and keeps moving (ADR-241)', async () => {
  const flat = (await view()).presets.find((p) => p.builtin && p.name === 'flat');
  if (!flat) throw new Error('built-in presets');
  await run('eq.select', { presetId: flat.id });
  await ui.evaluate(() => {
    window.location.hash = '#/sound';
  });
  // A drag from 0 dB to the top: its first step makes "Flat (custom)", and the drag must go on.
  const track = ui.locator('[data-ui="eq-band"]').first().locator('[class*="track"]');
  await track.scrollIntoViewIfNeeded();
  const box = await track.boundingBox();
  if (!box) throw new Error('the 31 Hz band');
  const x = box.x + box.width / 2;
  await ui.mouse.move(x, box.y + box.height / 2);
  await ui.mouse.down();
  for (let i = 1; i <= 10; i++)
    await ui.mouse.move(x, box.y + box.height / 2 - (i * box.height) / 20);
  await ui.mouse.up();
  await expect.poll(async () => gains((await output()).applied?.eq)?.[0]).toBe(12);
  const { presets, presetId } = await view();
  expect(presets.filter((p) => p.name === 'Flat (custom)')).toHaveLength(1);
  expect(presets.find((p) => p.id === presetId)?.name).toBe('Flat (custom)');
});

test('the engine starts on the chosen device after a restart (ADR-011, ADR-243)', async () => {
  const { selected, presets } = await view();
  if (!selected) throw new Error('a device is chosen');
  const custom = presets.find((p) => p.name === 'Bass boost (custom)');
  if (!custom) throw new Error('the edited preset');
  await run('eq.select', { presetId: custom.id });
  await app.close();
  app = await launch({ userData, args: FAKE_DEVICES });
  ui = await uiWindow(app);
  engine = await engineWindow(app);
  expect(new URL(engine.url()).searchParams.get('sink')).toBe(selected.id);
  await expect.poll(async () => (await output()).sinkId).toBe(selected.id);
  await expect
    .poll(async () => gains((await output()).applied?.eq))
    .toEqual(GRAPHIC_FREQS.map((_, i) => (i === 0 ? 9 : 0)));
  await expect.poll(volumeCap).toBe(0.5);
  expect((await output()).switches).toBe(0);
});

test('a chosen device missing at start leaves the context on the default, with no switch (ADR-011)', async () => {
  const { selected } = await view();
  if (!selected) throw new Error('a device is chosen');
  // As if the headset were unplugged while the app was closed.
  const gone = { id: 'gone-device', label: 'Gone headset' };
  const set = await ui.evaluate(
    (v) => window.nusic.settings.set({ id: 'output.device', value: v }),
    gone,
  );
  expect(set.ok).toBe(true);
  await app.close();
  app = await launch({ userData, args: FAKE_DEVICES });
  ui = await uiWindow(app);
  engine = await engineWindow(app);
  expect(new URL(engine.url()).searchParams.get('sink')).toBe(gone.id);
  await expect.poll(async () => (await view()).current.missing).toBe(true);
  await expect.poll(async () => (await output()).applied?.sinkId).toBe('');
  // Chromium fell back to the default; a setSinkId('') now would be the no-op ADR-011 forbids.
  expect(await output()).toMatchObject({ sinkId: '', switches: 0 });
  await run('output.select', { deviceId: selected.id });
  await expect.poll(async () => (await output()).sinkId).toBe(selected.id);
  expect((await output()).switches).toBe(1);
});
