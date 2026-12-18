// Test hooks for the visualizers, in non-release builds only (`window.nusicVizDebug`): drive them
// with made-up engine frames, count the frames each place draws, and record what it draws as
// luminance on a 3×3 grid, for the flash test (phase-7 exit criteria, ADR-472).
import {
  VIZ_BINS,
  type VizDebug,
  type VizFrame,
  type VizSignal,
} from '../../shared/engine-protocol';
import { luminance, parseColor, toSrgb, type Rgb } from '../../shared/theme/color';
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

const GRID = 3;
const CELL = 24;

export function installVizDebug(): void {
  const debug: VizDebug = {
    drive(signal, hz = 10) {
      drive(signal === null ? null : (now) => frame(signal, hz, now));
    },
    frames: (place) => drawn[place].frames,
    record(place, ms) {
      const size = GRID * CELL;
      const tiny = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
      if (!tiny) return Promise.reject(new Error('no 2d context'));
      tiny.imageSmoothingQuality = 'high';
      const [r, g, b] = surface().map((v) => Math.round(v * 255));
      const bg = `rgb(${String(r)} ${String(g)} ${String(b)})`;
      const t: number[] = [];
      const tiles: number[][] = Array.from({ length: GRID * GRID }, () => []);
      return new Promise((resolve) => {
        const end = performance.now() + ms;
        drawn[place].hook = (canvas) => {
          tiny.fillStyle = bg;
          tiny.fillRect(0, 0, size, size);
          tiny.drawImage(canvas, 0, 0, size, size);
          const px = tiny.getImageData(0, 0, size, size).data;
          const sums = new Array<number>(GRID * GRID).fill(0);
          for (let y = 0; y < size; y++)
            for (let x = 0; x < size; x++) {
              const i = (y * size + x) * 4;
              const tile = Math.floor(y / CELL) * GRID + Math.floor(x / CELL);
              sums[tile] =
                (sums[tile] ?? 0) +
                luminance([(px[i] ?? 0) / 255, (px[i + 1] ?? 0) / 255, (px[i + 2] ?? 0) / 255]);
            }
          t.push(performance.now());
          sums.forEach((s, k) => tiles[k]?.push(s / (CELL * CELL)));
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
