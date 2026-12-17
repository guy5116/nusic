// OKLCH color math for themes (phase-6 §6.1): the CSS color values theme tokens may hold,
// sRGB conversion and gamut, and WCAG contrast. No color library (ADR-381).

export interface Oklch {
  /** Lightness, 0..1. */
  l: number;
  /** Chroma, 0..~0.4. */
  c: number;
  /** Hue in degrees, 0..360. */
  h: number;
  /** Opacity, 0..1. */
  alpha: number;
}

/** Gamma-encoded sRGB, each channel 0..1. */
export type Rgb = readonly [number, number, number];

const RAD = Math.PI / 180;

/** Linear-light sRGB, unclamped: a channel outside 0..1 means the color is out of gamut. */
export function toLinearSrgb({ l, c, h }: Oklch): [number, number, number] {
  const a = c * Math.cos(h * RAD);
  const b = c * Math.sin(h * RAD);
  const lms = [
    (l + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    (l - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    (l - 0.0894841775 * a - 1.291485548 * b) ** 3,
  ] as const;
  return [
    4.0767416621 * lms[0] - 3.3077115913 * lms[1] + 0.2309699292 * lms[2],
    -1.2684380046 * lms[0] + 2.6097574011 * lms[1] - 0.3413193965 * lms[2],
    -0.0041960863 * lms[0] - 0.7034186147 * lms[1] + 1.707614701 * lms[2],
  ];
}

export function inGamut(color: Oklch, eps = 1e-4): boolean {
  return toLinearSrgb(color).every((v) => v >= -eps && v <= 1 + eps);
}

/** The same lightness and hue with chroma lowered until the color fits sRGB. */
export function toGamut(color: Oklch): Oklch {
  if (inGamut(color)) return color;
  let lo = 0;
  let hi = color.c;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (inGamut({ ...color, c: mid })) lo = mid;
    else hi = mid;
  }
  return { ...color, c: lo };
}

const encode = (v: number): number =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
const decode = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** OKLab (L, a, b) of a gamma-encoded sRGB color (Ottosson's matrices, the inverse of the above). */
export function srgbToOklab(rgb: Rgb): [number, number, number] {
  const [r, g, b] = rgb.map(decode) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab to OKLCH, opaque. */
export function fromOklab(l: number, a: number, b: number): Oklch {
  const h = (Math.atan2(b, a) / RAD + 360) % 360;
  return { l: Math.min(1, Math.max(0, l)), c: Math.hypot(a, b), h, alpha: 1 };
}

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` or `0xrrggbb`, as palette files write colors; else null. */
export function parseHex(text: string): Oklch | null {
  const m = /^(?:#|0x)([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text.trim());
  const hex = m?.[1];
  if (!hex) return null;
  const full = hex.length <= 4 ? hex.replace(/./g, '$&$&') : hex;
  const byte = (i: number): number => parseInt(full.slice(i * 2, i * 2 + 2), 16) / 255;
  const [l, a, b] = srgbToOklab([byte(0), byte(1), byte(2)]);
  return { ...fromOklab(l, a, b), alpha: full.length === 8 ? byte(3) : 1 };
}

/** sRGB as Chromium paints it: out-of-gamut channels are clipped. Ignores alpha. */
export function toSrgb(color: Oklch): Rgb {
  const [r, g, b] = toLinearSrgb(color).map((v) => encode(clamp01(v)));
  return [r ?? 0, g ?? 0, b ?? 0];
}

/** A translucent color painted over an opaque one; Chromium blends gamma-encoded sRGB. */
export function over(fg: Oklch, bg: Rgb): Rgb {
  const top = toSrgb(fg);
  return [0, 1, 2].map((i) => (top[i] ?? 0) * fg.alpha + (bg[i] ?? 0) * (1 - fg.alpha)) as [
    number,
    number,
    number,
  ];
}

/** WCAG 2 relative luminance. */
export function luminance(rgb: Rgb): number {
  return 0.2126 * decode(rgb[0]) + 0.7152 * decode(rgb[1]) + 0.0722 * decode(rgb[2]);
}

/** WCAG 2 contrast ratio, 1..21. */
export function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * The closest lightness to `color`'s, moving away from the backgrounds, that reaches `min`
 * against every one of them. Chroma shrinks to stay in gamut. Gives up at black or white.
 */
export function ensureContrast(color: Oklch, backgrounds: readonly Rgb[], min: number): Oklch {
  const passes = (c: Oklch): boolean => backgrounds.every((bg) => contrast(over(c, bg), bg) >= min);
  if (passes(color)) return color;
  const darkBg = backgrounds.reduce((s, bg) => s + luminance(bg), 0) / backgrounds.length < 0.18;
  const step = darkBg ? 0.005 : -0.005;
  for (let l = color.l; l >= 0 && l <= 1; l += step) {
    const c = toGamut({ ...color, l });
    if (passes(c)) return c;
  }
  return toGamut({ ...color, l: darkBg ? 1 : 0 });
}

/** CSS for a color, to three decimals; a color inside sRGB stays inside after rounding. */
export function formatOklch(color: Oklch): string {
  const r3 = (v: number): number => Number(v.toFixed(3));
  const out = { ...color, l: r3(color.l), c: r3(color.c), h: Number(color.h.toFixed(1)) };
  if (inGamut(color)) while (!inGamut(out) && out.c > 0) out.c = r3(Math.max(0, out.c - 0.001));
  const body = `${String(out.l)} ${String(out.c)} ${String(((out.h % 360) + 360) % 360)}`;
  return color.alpha < 1 ? `oklch(${body} / ${String(r3(color.alpha))})` : `oklch(${body})`;
}

// ---- Parsing the color values theme tokens may hold ----------------------------------------

/** Splits at top-level commas, ignoring those inside parentheses. */
export function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(s.slice(start).trim());
  return parts;
}

const NUM = String.raw`(\d*\.?\d+)(%?)`;
const OKLCH = new RegExp(
  String.raw`^oklch\(\s*${NUM}\s+${NUM}\s+(\d*\.?\d+)(?:deg)?\s*(?:\/\s*${NUM}\s*)?\)$`,
);
const VAR = /^var\(\s*(--[a-z0-9-]+)\s*\)$/;
const MIX_STOP = /^(.*?)\s+(\d*\.?\d+)%$/;

/** Achromatic colors have no hue of their own; a mix takes the other color's (CSS Color 4). */
const POWERLESS = 1e-6;

function mix(a: Oklch, pa: number, b: Oklch, pb: number): Oklch {
  const alpha = a.alpha * pa + b.alpha * pb;
  if (alpha === 0) return { l: 0, c: 0, h: 0, alpha: 0 };
  const premul = (x: number, y: number): number => (x * a.alpha * pa + y * b.alpha * pb) / alpha;
  let ha = a.h;
  let hb = b.h;
  if (a.c < POWERLESS || a.alpha === 0) ha = hb;
  if (b.c < POWERLESS || b.alpha === 0) hb = ha;
  let d = hb - ha;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return {
    l: premul(a.l, b.l),
    c: premul(a.c, b.c),
    h: (((ha + d * pb) % 360) + 360) % 360,
    alpha,
  };
}

/**
 * Evaluates a theme color value: `oklch(L C H [/ A])`, `transparent`, `var(--token)` (looked up
 * with `lookup`), or `color-mix(in oklch, X [p%], Y [q%])`. Anything else is null.
 */
export function parseColor(
  value: string,
  lookup: (name: string) => string | undefined,
  depth = 0,
): Oklch | null {
  const v = value.trim();
  if (depth > 16) return null;
  if (v === 'transparent') return { l: 0, c: 0, h: 0, alpha: 0 };
  const o = OKLCH.exec(v);
  if (o) {
    const [, l, lp, c, cp, h, a, ap] = o;
    return {
      l: Number(l) / (lp ? 100 : 1),
      c: (Number(c) * (cp ? 0.4 : 1)) / (cp ? 100 : 1),
      h: Number(h) % 360,
      alpha: a === undefined ? 1 : Math.min(1, Number(a) / (ap ? 100 : 1)),
    };
  }
  const ref = VAR.exec(v);
  if (ref) {
    const target = lookup(ref[1] ?? '');
    return target === undefined ? null : parseColor(target, lookup, depth + 1);
  }
  if (v.startsWith('color-mix(') && v.endsWith(')')) {
    const [space, first, second, ...rest] = splitTopLevel(v.slice('color-mix('.length, -1));
    if (space !== 'in oklch' || first === undefined || second === undefined || rest.length > 0)
      return null;
    const stop = (s: string): [string, number | undefined] => {
      const m = MIX_STOP.exec(s);
      return m ? [m[1] ?? '', Number(m[2]) / 100] : [s, undefined];
    };
    const [x, px] = stop(first);
    const [y, py] = stop(second);
    const a = parseColor(x, lookup, depth + 1);
    const b = parseColor(y, lookup, depth + 1);
    if (!a || !b) return null;
    let pa = px ?? (py === undefined ? 0.5 : 1 - py);
    let pb = py ?? 1 - pa;
    const sum = pa + pb;
    if (sum <= 0) return null;
    pa /= sum;
    pb /= sum;
    const mixed = mix(a, pa, b, pb);
    return { ...mixed, alpha: mixed.alpha * Math.min(1, sum) };
  }
  return null;
}
