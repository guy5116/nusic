// Recording a visualizer's light for the flash test (ADR-472), shared by the UI's test hooks and
// the Milkdrop frame's: the canvas sampled on a 192 px square by nearest neighbour (so no averaging
// happens in gamma-encoded sRGB), each sample's relative luminance in linear light, summed on a 6×6
// grid of cells; each window of 2×2 cells (a ninth of the canvas) at every cell offset is one area,
// 25 in all, so a flashing area on a cell corner is still seen whole.
const CELLS = 6;
const CELL = 32;
const WINDOW = 2;
/** sRGB byte → linear light. */
const LINEAR = Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});

export interface Recording {
  t: number[];
  tiles: number[][];
}

/**
 * `sample` each frame right after it is drawn, painted over `background` (a CSS color), at `t` ms
 * (by default now; the Milkdrop frame's stepping passes its own clock).
 */
export function lumaRecorder(background: string): {
  sample(canvas: HTMLCanvasElement, t?: number): void;
  readonly recording: Recording;
} {
  const size = CELLS * CELL;
  const tiny = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true });
  if (!tiny) throw new Error('no 2d context');
  tiny.imageSmoothingEnabled = false;
  const span = CELLS - WINDOW + 1;
  const recording: Recording = { t: [], tiles: Array.from({ length: span * span }, () => []) };
  const cells = new Float64Array(CELLS * CELLS);
  return {
    recording,
    sample(canvas, t = performance.now()) {
      tiny.fillStyle = background;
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
      recording.t.push(t);
      for (let wy = 0; wy < span; wy++)
        for (let wx = 0; wx < span; wx++) {
          let sum = 0;
          for (let dy = 0; dy < WINDOW; dy++)
            for (let dx = 0; dx < WINDOW; dx++) sum += cells[(wy + dy) * CELLS + wx + dx] ?? 0;
          recording.tiles[wy * span + wx]?.push(sum / (WINDOW * WINDOW * CELL * CELL));
        }
    },
  };
}
