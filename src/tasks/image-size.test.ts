import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { imageMime } from '../shared/covers';
import { imageSize } from '../shared/image-size';

const audio = join(import.meta.dirname, '../../tests/fixtures/generated/audio');
const hostile = join(import.meta.dirname, '../../tests/fixtures/generated/hostile');
const read = (dir: string, f: string): Uint8Array => new Uint8Array(readFileSync(join(dir, f)));

describe('imageSize', () => {
  it.each([
    ['cover.png', 'image/png', 600, 600],
    ['cover.jpg', 'image/jpeg', 800, 600],
    ['cover.gif', 'image/gif', 800, 600],
    ['cover.webp', 'image/webp', 800, 600],
  ])('reads %s from its header', (file, mime, width, height) => {
    const bytes = read(audio, file);
    expect(imageMime(bytes)).toBe(mime);
    expect(imageSize(bytes)).toEqual({ width, height });
  });

  it('reports the oversized fixture as it claims, and nothing for corrupt bytes', () => {
    expect(imageSize(read(hostile, 'oversized-cover.png'))).toEqual({ width: 10240, height: 16 });
    expect(imageSize(read(hostile, 'corrupt-cover.jpg'))).toBeNull();
    // The header of the truncated PNG is intact; only the decoder finds the damage.
    expect(imageSize(read(hostile, 'truncated-cover.png'))).toEqual({ width: 600, height: 600 });
  });

  it('reads lossless and extended WebP headers', () => {
    const riff = (chunk: string, body: number[]): Uint8Array =>
      new Uint8Array([
        ...Buffer.from('RIFF\0\0\0\0WEBP', 'latin1'),
        ...Buffer.from(chunk, 'latin1'),
        0,
        0,
        0,
        0,
        ...body,
      ]);
    // VP8L: 14-bit width-1 and height-1 after the 0x2f signature.
    const bits = (300 - 1) | ((200 - 1) << 14);
    const vp8l = riff('VP8L', [0x2f, bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, 0]);
    expect(imageSize(vp8l)).toEqual({ width: 300, height: 200 });
    // VP8X: 24-bit canvas width-1 and height-1 at offsets 24 and 27.
    const vp8x = riff('VP8X', [0, 0, 0, 0, 0x0f, 0x27, 0, 0x0f, 0x27, 0]);
    expect(imageSize(vp8x)).toEqual({ width: 10000, height: 10000 });
  });

  it('sizes a GIF by its first frame when that overflows a small logical screen', () => {
    const u16 = (n: number): number[] => [n & 0xff, n >> 8];
    const gif = new Uint8Array([
      ...Buffer.from('GIF89a', 'latin1'),
      ...u16(16),
      ...u16(16),
      0x80,
      0,
      0, // 16x16 screen with a 2-entry global color table
      0,
      0,
      0,
      255,
      255,
      255,
      0x21,
      0xf9,
      4,
      0,
      0,
      0,
      0,
      0, // graphic control extension
      0x2c,
      ...u16(5),
      ...u16(0),
      ...u16(12000),
      ...u16(10),
      0, // frame at x=5, 12000x10
    ]);
    expect(imageSize(gif)).toEqual({ width: 12005, height: 16 });
    // No frame at all: nothing to decode.
    expect(imageSize(gif.subarray(0, 25))).toBeNull();
  });

  it('never throws and never reports a zero or negative side on random bytes', () => {
    const heads = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8], [0x47, 0x49, 0x46, 0x38], []];
    fc.assert(
      fc.property(fc.constantFrom(...heads), fc.uint8Array({ maxLength: 64 }), (head, rest) => {
        const s = imageSize(new Uint8Array([...head, ...rest]));
        return s === null || (s.width > 0 && s.height > 0);
      }),
    );
  });
});
