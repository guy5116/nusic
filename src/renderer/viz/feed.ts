// The engine's visualizer frames (architecture.md §7): asked for while at least one visualizer
// draws, none otherwise. The last two are kept, so a visualizer can draw between them at the
// display's rate rather than step at the engine's 60 Hz.
import type { VizFrame } from '../../shared/engine-protocol';
import { setVizHandler } from '../stores/player';

interface Arrived {
  at: number;
  frame: VizFrame;
}

let users = 0;
let prev: Arrived | null = null;
let cur: Arrived | null = null;
/** Each drawing visualizer's wake-up, for one that went quiet while nothing played. */
const wakes = new Set<() => void>();
/** Tests drive the visualizers with frames of their own (non-release builds). */
let driven = false;

function arrive(frame: VizFrame): void {
  prev = cur;
  cur = { at: performance.now(), frame };
  for (const wake of wakes) wake();
}

/** Frames flow while anything is subscribed; `wake` runs on each. */
export function subscribe(wake: () => void): () => void {
  wakes.add(wake);
  users += 1;
  if (users === 1)
    setVizHandler((f) => {
      if (!driven) arrive(f);
    });
  return () => {
    wakes.delete(wake);
    users -= 1;
    if (users > 0) return;
    setVizHandler(null);
    prev = cur = null;
  };
}

/** The newest frame and when it arrived, for drawing only what a new frame brings. */
export function latest(): Arrived | null {
  return cur;
}

/**
 * The spectrum at `now`, 0..1 per bin: between the last two frames, one frame behind, so it moves
 * at the display's rate. Silence before the first frame.
 */
export function spectrumAt(now: number, out: Float32Array): Float32Array {
  if (!cur) return out.fill(0);
  const a = prev ?? cur;
  const span = cur.at - a.at;
  const k = span > 0 ? Math.min(1, Math.max(0, (now - cur.at) / span)) : 1;
  for (let i = 0; i < out.length; i++) {
    const x = a.frame.freq[i] ?? 0;
    out[i] = (x + ((cur.frame.freq[i] ?? 0) - x) * k) / 255;
  }
  return out;
}

let driveTimer: ReturnType<typeof setInterval> | undefined;
/**
 * Tests: frames from `make` 60 times a second in place of the engine's (null gives them back).
 * Compiled out of release builds with the rest of `nusicVizDebug`.
 */
export function drive(make: ((now: number) => VizFrame) | null): void {
  driven = make !== null;
  clearInterval(driveTimer);
  if (make)
    driveTimer = setInterval(() => {
      arrive(make(performance.now()));
    }, 1000 / 60);
}
