// Messages between the UI and the Milkdrop frame (`nusic-viz://`, ADR-477). The frame is
// untrusted: it gets audio levels and which bundled preset to show, nothing else, and may only say
// that it is drawing or that it can't. Each side checks the other's origin and every message.
import { z } from 'zod';
import { VIZ_BINS } from './engine-protocol';
import { MILKDROP_CYCLE_MAX, MILKDROP_PRESETS } from './layout';

const samples = z.instanceof(Uint8Array).refine((a) => a.length === VIZ_BINS);

/** UI → frame, once per frame it should draw: each channel's latest samples (128 is silence). */
export const ToVizSchema = z.strictObject({
  type: z.literal('levels'),
  timeL: samples,
  timeR: samples,
  /** The preset, 1-based (`visualizer.milkdropPreset`). */
  preset: z.number().int().min(1).max(MILKDROP_PRESETS),
  /** Seconds before the next preset; 0 holds it (`visualizer.milkdropCycle`). */
  cycle: z.number().int().min(0).max(MILKDROP_CYCLE_MAX),
});
export type ToViz = z.output<typeof ToVizSchema>;

/** Frame → UI: it draws, or it can't (no WebGL2, a lost context), so the UI falls back. */
export const FromVizSchema = z.strictObject({ type: z.enum(['ready', 'failed']) });
export type FromViz = z.output<typeof FromVizSchema>;

/** `window.nusicVizFrameDebug` in the frame: test hooks, compiled out of release builds. */
export interface VizFrameDebug {
  /** Frames drawn so far. */
  frames(): number;
  /** As `VizDebug.record`, on the frame's own output (the UI can't read a cross-origin frame). */
  record(ms: number): Promise<{ t: number[]; tiles: number[][] }>;
}
