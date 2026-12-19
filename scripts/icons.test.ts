// The icon files `npm run icons` made (ADR-516): from the current source SVG, the sizes each
// platform wants, an ICO Windows' installer reads, and a symbolic icon in one flat color.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SOURCE_SHA256 } from '../src/main/desktop/tray-mark';
import { APP_SLUG } from '../src/shared/constants';
import { ICO_SIZES, LINUX_SIZES, ico, sha256, symbolicSvg } from './icons';

const repo = join(import.meta.dirname, '..');
const read = (p: string): Buffer => readFileSync(join(repo, p));
const pngSize = (b: Buffer): [number, number] => {
  expect(b.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe('the icon files', () => {
  it('were made from the current source SVG (run `npm run icons` after changing it)', () => {
    expect(SOURCE_SHA256).toBe(sha256(read('resources/brand/nusic.svg')));
  });

  it('cover the Linux sizes and the 1024 px source for macOS', () => {
    for (const s of LINUX_SIZES)
      expect(pngSize(read(`resources/build/icons/${String(s)}x${String(s)}.png`))).toEqual([s, s]);
    expect(pngSize(read('resources/build/icon.png'))).toEqual([1024, 1024]);
  });

  it('hold every Windows size in the ICO: bitmaps to 64 px, PNG at 256', () => {
    const b = read('resources/build/icon.ico');
    expect([b.readUInt16LE(0), b.readUInt16LE(2), b.readUInt16LE(4)]).toEqual([
      0,
      1,
      ICO_SIZES.length,
    ]);
    ICO_SIZES.forEach((size, i) => {
      const e = 6 + 16 * i;
      expect(b[e] === 0 ? 256 : b[e]).toBe(size);
      expect(b.readUInt16LE(e + 6)).toBe(32);
      const body = b.subarray(
        b.readUInt32LE(e + 12),
        b.readUInt32LE(e + 12) + b.readUInt32LE(e + 8),
      );
      if (size >= 256) expect(pngSize(body)).toEqual([256, 256]);
      else
        expect([body.readUInt32LE(0), body.readInt32LE(4), body.readInt32LE(8)]).toEqual([
          40,
          size,
          size * 2,
        ]);
    });
  });

  it('write a bitmap entry bottom-up as BGRA', () => {
    // 1×1 is enough: one red, half-transparent pixel.
    const one = ico([{ size: 1, rgba: new Uint8Array([255, 0, 0, 128]) }]);
    expect([...one.subarray(22 + 40, 22 + 44)]).toEqual([0, 0, 255, 128]);
  });

  it('give the symbolic icon one flat color, no gradient', () => {
    const svg = read(`resources/build/symbolic/${APP_SLUG}-symbolic.svg`).toString('utf8');
    expect(svg).toBe(symbolicSvg(read('resources/brand/nusic.svg').toString('utf8')));
    expect(svg).not.toMatch(/url\(|Gradient|stroke/);
  });
});
