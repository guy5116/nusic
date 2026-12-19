// A generated Winamp classic skin (phase-7 §7.4: no bundled skins; tests make their own). Each
// sheet is a 24-bit BMP of boxes the size of its sprites, so the skin's parts show where they are.
import { makeZip } from '../../src/main/tools/zip.fixture';

type Rgb = readonly [number, number, number];

/** A 24-bit BMP, `w` × `h`, each pixel `color(x, y)` with y from the top. */
export function bmp(w: number, h: number, color: (x: number, y: number) => Rgb): Buffer {
  const row = Math.ceil((w * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * h);
  b.write('BM', 0, 'latin1');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [r, g, bl] = color(x, h - 1 - y);
      const o = 54 + y * row + x * 3;
      b[o] = bl;
      b[o + 1] = g;
      b[o + 2] = r;
    }
  return b;
}

/** Boxes of `cw` × `ch`: a `fill`, a 1-pixel `edge`. */
const boxes =
  (cw: number, ch: number, fill: Rgb, edge: Rgb) =>
  (x: number, y: number): Rgb =>
    x % cw === 0 || y % ch === 0 || x % cw === cw - 1 || y % ch === ch - 1 ? edge : fill;

const ink: Rgb = [40, 230, 120];
const dark: Rgb = [16, 20, 40];

/** The main window: a slate face, its display black with a green edge. */
const main = (x: number, y: number): Rgb => {
  if (x >= 9 && x < 120 && y >= 22 && y < 58)
    return x === 9 || x === 119 || y === 22 || y === 57 ? ink : [0, 0, 0];
  return [60 + Math.round((y / 116) * 40), 70, 110];
};

/** Glyphs: a block of ink in each cell, so the song's title scrolls as a row of blocks. */
const glyphs =
  (cw: number, ch: number) =>
  (x: number, y: number): Rgb =>
    x % cw < cw - 1 && y % ch < ch - 1 && (x + y) % 2 === 0 ? ink : [0, 0, 0];

/** A skin with `MAIN.BMP` and the sheets its main window draws; `extra` entries are added. */
export function testSkin(extra: { name: string; data: string | Uint8Array }[] = []): Buffer {
  return makeZip([
    { name: 'Test/MAIN.BMP', data: bmp(275, 116, main) },
    { name: 'Test/CBUTTONS.BMP', data: bmp(136, 36, boxes(23, 18, [150, 160, 190], dark)) },
    { name: 'Test/TITLEBAR.BMP', data: bmp(344, 87, boxes(275, 14, [90, 100, 160], dark)) },
    { name: 'Test/POSBAR.BMP', data: bmp(307, 10, boxes(29, 10, [200, 200, 220], dark)) },
    { name: 'Test/VOLUME.BMP', data: bmp(68, 433, boxes(14, 15, [120, 200, 140], dark)) },
    { name: 'Test/BALANCE.BMP', data: bmp(68, 433, boxes(14, 15, [120, 200, 140], dark)) },
    { name: 'Test/NUMBERS.BMP', data: bmp(99, 13, glyphs(9, 13)) },
    { name: 'Test/TEXT.BMP', data: bmp(155, 18, glyphs(5, 6)) },
    { name: 'Test/PLAYPAUS.BMP', data: bmp(42, 9, boxes(9, 9, ink, dark)) },
    { name: 'Test/MONOSTER.BMP', data: bmp(58, 24, boxes(29, 12, [90, 90, 90], dark)) },
    { name: 'Test/SHUFREP.BMP', data: bmp(92, 85, boxes(46, 15, [150, 160, 190], dark)) },
    ...extra,
  ]);
}
