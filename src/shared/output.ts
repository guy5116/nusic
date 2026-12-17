// Output devices and the output chain (phase-4 §4.3). The engine lists devices, main resolves
// the user's choice to a sink and a device profile, and the UI shows both.
import { z } from 'zod';
import { EqPresetSchema, EqSchema } from './eq';

/** An `audiooutput` from the engine's `enumerateDevices()`, ids salted per profile (ADR-011). */
export const OutputDeviceSchema = z.object({
  id: z.string().max(200),
  label: z.string().max(300),
  group: z.string().max(200),
});
export type OutputDevice = z.output<typeof OutputDeviceSchema>;
export const DEVICES_MAX = 64;

/** The device the user chose: its id, and its label for when the id changes (ADR-243). */
export const OutputSelectionSchema = z
  .object({ id: z.string().min(1).max(200), label: z.string().max(300) })
  .nullable();
export type OutputSelection = z.output<typeof OutputSelectionSchema>;

/** Chromium's entries for the system's devices, not devices of their own. */
const SYSTEM_IDS = new Set(['', 'default', 'communications']);
export const isRealDevice = (d: OutputDevice): boolean => !SYSTEM_IDS.has(d.id);
/** device_profiles' key for the system default when the device behind it can't be told. */
export const DEFAULT_KEY = 'default';

export const ResolvedSchema = z.object({
  /** For `setSinkId`; '' is the system default. */
  sinkId: z.string().max(200),
  /** device_profiles' key: the device id, or `default` (ADR-243). */
  key: z.string().max(200),
  label: z.string().max(300),
  /** The chosen device isn't connected, so the system default plays. */
  missing: z.boolean(),
  /** Which device the system default is can't be told: one profile serves whatever it is. */
  coarse: z.boolean(),
});
export type Resolved = z.output<typeof ResolvedSchema>;

/**
 * Where to play and whose profile applies (ADR-243). The chosen device by id, else the one
 * device with its label (ids change when the profile is reset); not connected, the system
 * default. The system default's profile is the device that shares its group (Windows says so),
 * else, as on Linux, `default` as a whole.
 */
export function resolveOutput(sel: OutputSelection, devices: readonly OutputDevice[]): Resolved {
  const real = devices.filter(isRealDevice);
  if (sel) {
    const byLabel = real.filter((d) => d.label === sel.label && sel.label !== '');
    const d = real.find((x) => x.id === sel.id) ?? (byLabel.length === 1 ? byLabel[0] : undefined);
    if (d) return { sinkId: d.id, key: d.id, label: d.label, missing: false, coarse: false };
  }
  const def = devices.find((d) => d.id === 'default');
  const behind = def ? real.filter((d) => d.group === def.group && def.group !== '') : [];
  const missing = sel !== null;
  const one = behind.length === 1 ? behind[0] : undefined;
  return one
    ? { sinkId: '', key: one.id, label: one.label, missing, coarse: false }
    : { sinkId: '', key: DEFAULT_KEY, label: def?.label ?? '', missing, coarse: true };
}

/** What the Sound view shows. */
export const OutputViewSchema = z.object({
  devices: z.array(OutputDeviceSchema).max(DEVICES_MAX),
  selected: OutputSelectionSchema,
  current: ResolvedSchema,
  presets: z.array(EqPresetSchema).max(1000),
  /** The current device's EQ preset; null is off. */
  presetId: z.number().int().positive().nullable(),
});
export type OutputView = z.output<typeof OutputViewSchema>;

/** Main → engine: the sink and everything between the mix and the master volume. */
export const OutputApplySchema = z.object({
  sinkId: z.string().max(200),
  eq: EqSchema.nullable(),
  /** −1 (left only) … 1 (right only). */
  balance: z.number().min(-1).max(1),
  mono: z.boolean(),
});
export type OutputApply = z.output<typeof OutputApplySchema>;
