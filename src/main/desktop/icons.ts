// Tray and taskbar glyphs, drawn as raw pixels (ADR-315). Main never decodes an image (ADR-015):
// each button glyph is a few shapes in a unit square, rasterized with 4×4 supersampling into a
// premultiplied BGRA bitmap for nativeImage. The tray's mark is the app icon's glyph, generated
// from the brand SVG as alpha masks by `npm run icons` (tray-mark.ts, ADR-516) and inked here.
import { TRAY_MARK } from './tray-mark';

type Point = readonly [number, number];
/** A convex polygon, or an ellipse: centre, radii and rotation in radians. */
type Shape =
  | { readonly poly: readonly Point[] }
  | { readonly ellipse: readonly [number, number, number, number, number] };

export const GLYPHS = {
  play: [
    {
      poly: [
        [0.27, 0.16],
        [0.84, 0.5],
        [0.27, 0.84],
      ],
    },
  ],
  pause: [
    {
      poly: [
        [0.24, 0.17],
        [0.42, 0.17],
        [0.42, 0.83],
        [0.24, 0.83],
      ],
    },
    {
      poly: [
        [0.58, 0.17],
        [0.76, 0.17],
        [0.76, 0.83],
        [0.58, 0.83],
      ],
    },
  ],
  next: [
    {
      poly: [
        [0.18, 0.2],
        [0.66, 0.5],
        [0.18, 0.8],
      ],
    },
    {
      poly: [
        [0.68, 0.2],
        [0.8, 0.2],
        [0.8, 0.8],
        [0.68, 0.8],
      ],
    },
  ],
  previous: [
    {
      poly: [
        [0.82, 0.2],
        [0.82, 0.8],
        [0.34, 0.5],
      ],
    },
    {
      poly: [
        [0.2, 0.2],
        [0.32, 0.2],
        [0.32, 0.8],
        [0.2, 0.8],
      ],
    },
  ],
} as const satisfies Record<string, readonly Shape[]>;
/** A button glyph, or the tray's mark. */
export type Glyph = keyof typeof GLYPHS | 'mark';

function inside(s: Shape, x: number, y: number): boolean {
  if ('ellipse' in s) {
    const [cx, cy, rx, ry, a] = s.ellipse;
    const dx = x - cx;
    const dy = y - cy;
    const u = dx * Math.cos(a) + dy * Math.sin(a);
    const v = -dx * Math.sin(a) + dy * Math.cos(a);
    return (u / rx) ** 2 + (v / ry) ** 2 <= 1;
  }
  // Inside a convex polygon: on the same side of every edge, whichever the winding.
  let sign = 0;
  for (let i = 0; i < s.poly.length; i++) {
    const [ax, ay] = s.poly[i] ?? [0, 0];
    const [bx, by] = s.poly[(i + 1) % s.poly.length] ?? [0, 0];
    const cross = Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    if (cross === 0) continue;
    if (sign === 0) sign = cross;
    else if (cross !== sign) return false;
  }
  return true;
}

const SUB = 4;

/** `size`×`size` premultiplied BGRA (Skia's N32 on every platform Nusic runs on). */
export function rasterize(
  glyph: Glyph,
  size: number,
  rgb: readonly [number, number, number],
): Buffer {
  const alpha = new Uint8Array(size * size);
  if (glyph === 'mark') {
    const mask = Buffer.from(TRAY_MARK[size] ?? '', 'base64');
    if (mask.length !== alpha.length) throw new Error(`no ${String(size)} px tray mark`);
    alpha.set(mask);
  } else {
    const shapes: readonly Shape[] = GLYPHS[glyph];
    for (let py = 0; py < size; py++)
      for (let px = 0; px < size; px++) {
        let hits = 0;
        for (let sy = 0; sy < SUB; sy++)
          for (let sx = 0; sx < SUB; sx++) {
            const x = (px + (sx + 0.5) / SUB) / size;
            const y = (py + (sy + 0.5) / SUB) / size;
            if (shapes.some((s) => inside(s, x, y))) hits++;
          }
        alpha[py * size + px] = Math.round((255 * hits) / (SUB * SUB));
      }
  }
  const out = Buffer.alloc(size * size * 4);
  alpha.forEach((a, i) => {
    out[i * 4] = Math.round((rgb[2] * a) / 255);
    out[i * 4 + 1] = Math.round((rgb[1] * a) / 255);
    out[i * 4 + 2] = Math.round((rgb[0] * a) / 255);
    out[i * 4 + 3] = a;
  });
  return out;
}
