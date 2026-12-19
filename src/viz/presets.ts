// The bundled Milkdrop presets: butterchurn-presets' main pack, in its own order (ADR-479).
import pack from 'butterchurn-presets';

export const PRESETS: readonly (readonly [name: string, preset: object])[] = Object.entries(
  pack.getPresets(),
);

/** The preset shown for the 1-based `preset` setting after `steps` auto-cycle steps. */
export function presetAt(preset: number, steps: number): number {
  return (preset - 1 + steps) % PRESETS.length;
}
