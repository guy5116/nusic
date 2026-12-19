// Test hooks for the visualizers, in non-release builds only (`window.nusicVizDebug`): drive them
// with made-up engine frames, count the frames each place draws, and record what it draws as
// luminance over 25 overlapping areas, for the flash test (phase-7 exit criteria, ADR-472).
import {
  VIZ_BINS,
  type VizDebug,
  type VizFrame,
  type VizSignal,
} from '../../shared/engine-protocol';
import { parseColor, toSrgb, type Rgb } from '../../shared/theme/color';
import { beatDebug } from './BeatGlow';
import { drive } from './feed';
import { drawn } from './Visualizer';

/** Fills `out` with random values from `lo` to `hi`. */
function noise(out: Uint8Array, lo = 0, hi = 255): void {
  for (let i = 0; i < out.length; i++) out[i] = lo + Math.floor(Math.random() * (hi - lo + 1));
}

function frame(signal: VizSignal, hz: number, now: number): VizFrame {
  const freq = new Uint8Array(VIZ_BINS);
  const timeL = new Uint8Array(VIZ_BINS).fill(128);
  const timeR = new Uint8Array(VIZ_BINS).fill(128);
  const first = Math.floor(((now / 1000) * hz * 2) % 2) === 0;
  if (signal === 'gated' && first) {
    noise(freq, 200);
    noise(timeL);
    noise(timeR);
  } else if (signal === 'alternate') {
    // Bins below about 400 Hz, or above about 2 kHz, at 48 kHz.
    if (first) freq.fill(240, 0, 18);
    else freq.fill(240, 85);
    noise(timeL, first ? 0 : 96, first ? 255 : 160);
    noise(timeR, first ? 0 : 96, first ? 255 : 160);
  } else if (signal === 'random') {
    noise(freq);
    noise(timeL);
    noise(timeR);
  } else if (signal === 'tone') {
    freq.fill(220, 2, 6);
    for (let i = 0; i < VIZ_BINS; i++) {
      const v = 128 + 100 * Math.sin((i / VIZ_BINS) * Math.PI * 16);
      timeL[i] = v;
      timeR[i] = v;
    }
  } else if (signal === 'music') {
    // A kick twice a second over a spectrum that falls toward the highs, drifting.
    const s = now / 1000;
    const kick = Math.exp(-((s * 2) % 1) * 5);
    for (let i = 0; i < VIZ_BINS; i++) {
      const x = i / VIZ_BINS;
      const v =
        230 - 260 * Math.sqrt(x) + (i < 10 ? 40 * kick : 0) + 18 * Math.sin(i * 0.35 + s * 3);
      freq[i] = Math.max(0, Math.min(255, v + Math.random() * 16));
      const p = (2 * Math.PI * i) / VIZ_BINS;
      const wave = 70 * Math.sin(p * 3 + s * 7) + 35 * kick * Math.sin(p * 13 + s * 20);
      timeL[i] = 128 + wave + Math.random() * 3;
      timeR[i] = 128 + 0.8 * wave + 20 * Math.sin(p * 5 + s * 4) + Math.random() * 3;
    }
  }
  return { type: 'viz', t: now, rate: 48_000, freq, timeL, timeR };
}

function surface(): Rgb {
  const style = getComputedStyle(document.documentElement);
  const get = (n: string): string | undefined => style.getPropertyValue(n).trim() || undefined;
  const c = parseColor(get('--surface-0') ?? '', get);
  return c ? toSrgb(c) : [0, 0, 0];
}

/**
 * Recording: the canvas sampled on a 192 px square by nearest neighbour (so no averaging happens in
 * gamma-encoded sRGB), each sample's relative luminance in linear light, summed on a 6×6 grid of
 * cells; each window of 2×2 cells (a ninth of the canvas) at every cell offset is one area, 25 in
 * all, so a flashing area on a cell corner is still seen whole.
 */
const CELLS = 6;
const CELL = 32;
const WINDOW = 2;
/** sRGB byte → linear light. */
const LINEAR = Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

export function installVizDebug(): void {
  const debug: VizDebug = {
    drive(signal, hz = 10) {
      drive(signal === null ? null : (now) => frame(signal, hz, now));
    },
    frames: (place) => drawn[place].frames,
    beatUnpaced(on) {
      beatDebug.unpaced = on;
    },
    record(place, ms) {
      const size = CELLS * CELL;
      const tiny = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
      if (!tiny) return Promise.reject(new Error('no 2d context'));
      tiny.imageSmoothingEnabled = false;
      const [r, g, b] = surface().map((v) => Math.round(v * 255));
      const bg = `rgb(${String(r)} ${String(g)} ${String(b)})`;
      const t: number[] = [];
      const span = CELLS - WINDOW + 1;
      const tiles: number[][] = Array.from({ length: span * span }, () => []);
      const cells = new Float64Array(CELLS * CELLS);
      return new Promise((resolve) => {
        const end = performance.now() + ms;
        drawn[place].hook = (canvas) => {
          tiny.fillStyle = bg;
          tiny.fillRect(0, 0, size, size);
          tiny.drawImage(canvas, 0, 0, size, size);
          const px = tiny.getImageData(0, 0, size, size).data;
          cells.fill(0);
          for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++) {
              const i = (y * size + x) * 4;
              const cell = Math.floor(y / CELL) * CELLS + Math.floor(x / CELL);
              cells[cell] =
                (cells[cell] ?? 0) +
                0.2126 * (LINEAR[px[i] ?? 0] ?? 0) +
                0.7152 * (LINEAR[px[i + 1] ?? 0] ?? 0) +
                0.0722 * (LINEAR[px[i + 2] ?? 0] ?? 0);
            }
          t.push(performance.now());
          for (let wy = 0; wy < span; wy++)
            for (let wx = 0; wx < span; wx++) {
              let sum = 0;
              for (let dy = 0; dy < WINDOW; dy++)
                for (let dx = 0; dx < WINDOW; dx++) sum += cells[(wy + dy) * CELLS + wx + dx] ?? 0;
              tiles[wy * span + wx]?.push(sum / (WINDOW * WINDOW * CELL * CELL));
            }
          if (performance.now() >= end) {
            drawn[place].hook = null;
            resolve({ t, tiles });
          }
        };
      });
    },
  };
  window.nusicVizDebug = debug;
}
