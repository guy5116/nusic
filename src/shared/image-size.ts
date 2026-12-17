// Image dimensions from headers only, so oversized covers (phase-1 §1.2) and theme-pack images
// (phase-6 §6.2) are refused before anything decodes them. Covers are checked in the sandboxed
// tasks window, packs in main (ADR-391): it reads header fields only and never trusts a length.

export interface Size {
  width: number;
  height: number;
}

export function imageSize(b: Uint8Array): Size | null {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const has = (o: number, n: number): boolean => o >= 0 && o + n <= b.byteLength;
  const ascii = (o: number, s: string): boolean =>
    has(o, s.length) &&
    Array.from({ length: s.length }, (_, i) => i).every((i) => b[o + i] === s.charCodeAt(i));
  const size = (width: number, height: number): Size | null =>
    width > 0 && height > 0 ? { width, height } : null;

  if (b[0] === 0x89 && ascii(1, 'PNG') && ascii(12, 'IHDR') && has(16, 8))
    return size(view.getUint32(16), view.getUint32(20));
  if (ascii(0, 'GIF8') && has(6, 7)) return gifSize(b, view, has, size);
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
    if (ascii(12, 'VP8 ') && has(26, 4) && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a)
      return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
    if (ascii(12, 'VP8L') && has(21, 4) && b[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (ascii(12, 'VP8X') && has(24, 6)) {
      const u24 = (o: number): number => view.getUint16(o, true) + ((b[o + 2] ?? 0) << 16);
      return size(u24(24) + 1, u24(27) + 1);
    }
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) return jpegSize(b, view, has, size);
  return null;
}

/**
 * The larger of the logical screen and the first frame: a decoder grows the canvas to fit a
 * first frame that overflows the screen, so a small screen can hide a huge frame.
 */
function gifSize(
  b: Uint8Array,
  view: DataView,
  has: (o: number, n: number) => boolean,
  size: (w: number, h: number) => Size | null,
): Size | null {
  const flags = b[10] ?? 0;
  let i = 13 + (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  while (has(i, 1)) {
    if (b[i] === 0x2c) {
      if (!has(i, 9)) return null;
      const width = Math.max(
        view.getUint16(6, true),
        view.getUint16(i + 1, true) + view.getUint16(i + 5, true),
      );
      const height = Math.max(
        view.getUint16(8, true),
        view.getUint16(i + 3, true) + view.getUint16(i + 7, true),
      );
      return size(width, height);
    }
    if (b[i] !== 0x21) return null; // trailer or junk before any frame
    i += 2; // introducer and label, then sub-blocks until a zero length
    while (has(i, 1) && b[i] !== 0) i += (b[i] ?? 0) + 1;
    i++;
  }
  return null;
}

/** Walks JPEG segments to the first start-of-frame marker. */
function jpegSize(
  b: Uint8Array,
  view: DataView,
  has: (o: number, n: number) => boolean,
  size: (w: number, h: number) => Size | null,
): Size | null {
  let i = 2;
  while (has(i, 4)) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2; // no length
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null; // end, or scan data before any frame
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return has(i + 5, 4) ? size(view.getUint16(i + 7), view.getUint16(i + 5)) : null;
    const length = view.getUint16(i + 2);
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}
