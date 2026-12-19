// Test hooks for the visualizers, in non-release builds only (`window.nusicVizDebug`): drive them
// with made-up engine frames, count the frames each place draws, and record what it draws as
// luminance over 25 overlapping areas, for the flash test (phase-7 exit criteria, ADR-472).
import type { VizDebug } from '../../shared/engine-protocol';
import { parseColor, toSrgb, type Rgb } from '../../shared/theme/color';
import { beatDebug } from './BeatGlow';
import { drive } from './feed';
import { lumaRecorder } from './luma';
import { signalFrame } from './signal';
import { drawn } from './Visualizer';

function surface(): Rgb {
  const style = getComputedStyle(document.documentElement);
  const get = (n: string): string | undefined => style.getPropertyValue(n).trim() || undefined;
  const c = parseColor(get('--surface-0') ?? '', get);
  return c ? toSrgb(c) : [0, 0, 0];
}

export function installVizDebug(): void {
  const debug: VizDebug = {
    drive(signal, hz = 10) {
      drive(signal === null ? null : (now) => signalFrame(signal, hz, now));
    },
    frames: (place) => drawn[place].frames,
    beatUnpaced(on) {
      beatDebug.unpaced = on;
    },
    record(place, ms) {
      const [r, g, b] = surface().map((v) => Math.round(v * 255));
      // A throw in here (no 2D context) rejects.
      return new Promise((resolve) => {
        const rec = lumaRecorder(`rgb(${String(r)} ${String(g)} ${String(b)})`);
        const end = performance.now() + ms;
        drawn[place].hook = (canvas) => {
          rec.sample(canvas);
          if (performance.now() >= end) {
            drawn[place].hook = null;
            resolve(rec.recording);
          }
        };
      });
    },
  };
  window.nusicVizDebug = debug;
}
