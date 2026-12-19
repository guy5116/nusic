// The bundled Milkdrop presets (ADR-479, ADR-556). A preset ships only when its author's terms are
// clear; the evidence is in docs/milkdrop-presets.md. butterchurn-presets' MIT licence is its
// packager's, not the preset authors', and none of its main pack's 100 qualified, so none ship and
// Milkdrop isn't offered. To add one: record its evidence there, import its converted JSON here,
// and raise MILKDROP_PRESETS.
export const PRESETS: readonly (readonly [name: string, preset: object])[] = [];

/** The preset shown for the 1-based `preset` setting after `steps` auto-cycle steps. */
export function presetAt(preset: number, steps: number): number {
  return (preset - 1 + steps) % PRESETS.length;
}
