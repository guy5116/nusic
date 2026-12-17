// Dynamic color (phase-6 §6.3): a palette from album art, and the accent and surface tint it gives
// the theme showing. The tasks window runs `extractPalette` on a cover's thumbnail; the renderers
// run `artLayer` over the theme's tokens. Whatever the art, the layer adds no contrast failure.
import { z } from 'zod';
import {
  contrast,
  ensureContrast,
  formatOklch,
  fromOklab,
  luminance,
  parseColor,
  srgbToOklab,
  toGamut,
  toSrgb,
  type Oklch,
} from './color';
import { checkContrast, type ContrastFailure, type ThemeToken, type Tokens } from './theme';

/** Per theme: no layer, the accent only, or the accent and surfaces tinted with the art's hue. */
export const ART_STRENGTHS = ['off', 'accent', 'surfaces'] as const;
export type ArtStrength = (typeof ART_STRENGTHS)[number];

/** Clusters the k-means looks for; also the most a palette holds. */
export const SWATCHES_MAX = 8;

/** One cluster of a cover's pixels: its mean color and its share of the pixels. */
export const SwatchSchema = z.strictObject({
  l: z.number().min(0).max(1),
  c: z.number().min(0).max(0.5),
  h: z.number().min(0).max(360),
  weight: z.number().min(0).max(1),
});
export type Swatch = z.output<typeof SwatchSchema>;
export const SwatchesSchema = z.array(SwatchSchema).max(SWATCHES_MAX);

/**
 * k-means in OKLab over the opaque pixels of an RGBA image (a cover's 64 px thumbnail), largest
 * cluster first. It starts from the mean and then, one by one, the pixel farthest from every
 * center so far, so a small vivid patch gets a center of its own and the result is repeatable.
 */
export function extractPalette(rgba: ArrayLike<number>, k = SWATCHES_MAX, rounds = 10): Swatch[] {
  const pts: number[] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if ((rgba[i + 3] ?? 0) < 128) continue;
    const ch = (o: number): number => (rgba[i + o] ?? 0) / 255;
    pts.push(...srgbToOklab([ch(0), ch(1), ch(2)]));
  }
  const n = pts.length / 3;
  if (n === 0) return [];
  const dist = (p: number, c: readonly number[]): number =>
    ((pts[p * 3] ?? 0) - (c[0] ?? 0)) ** 2 +
    ((pts[p * 3 + 1] ?? 0) - (c[1] ?? 0)) ** 2 +
    ((pts[p * 3 + 2] ?? 0) - (c[2] ?? 0)) ** 2;
  const mean = [0, 1, 2].map((d) => {
    let sum = 0;
    for (let p = 0; p < n; p++) sum += pts[p * 3 + d] ?? 0;
    return sum / n;
  });
  const centers: number[][] = [mean];
  const nearest = new Float64Array(n).fill(Infinity);
  while (centers.length < Math.min(k, n)) {
    const last = centers.at(-1) ?? mean;
    let far = -1;
    let farD = 0;
    for (let p = 0; p < n; p++) {
      nearest[p] = Math.min(nearest[p] ?? Infinity, dist(p, last));
      if ((nearest[p] ?? 0) > farD) [far, farD] = [p, nearest[p] ?? 0];
    }
    if (far < 0) break; // every pixel already sits on a center
    centers.push([pts[far * 3] ?? 0, pts[far * 3 + 1] ?? 0, pts[far * 3 + 2] ?? 0]);
  }
  const owner = new Int32Array(n);
  for (let round = 0; round < rounds; round++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let p = 0; p < n; p++) {
      let best = 0;
      for (let c = 1; c < centers.length; c++)
        if (dist(p, centers[c] ?? mean) < dist(p, centers[best] ?? mean)) best = c;
      owner[p] = best;
      const s = sums[best] ?? [0, 0, 0, 0];
      for (let d = 0; d < 3; d++) s[d] = (s[d] ?? 0) + (pts[p * 3 + d] ?? 0);
      s[3] = (s[3] ?? 0) + 1;
    }
    sums.forEach((s, c) => {
      if (s[3]) centers[c] = s.slice(0, 3).map((v) => v / (s[3] ?? 1));
    });
  }
  const counts = centers.map(() => 0);
  for (let p = 0; p < n; p++) counts[owner[p] ?? 0] = (counts[owner[p] ?? 0] ?? 0) + 1;
  return centers
    .map((c, i) => {
      const { l, c: chroma, h } = fromOklab(c[0] ?? 0, c[1] ?? 0, c[2] ?? 0);
      return { l, c: Math.min(chroma, 0.5), h, weight: (counts[i] ?? 0) / n };
    })
    .filter((s) => s.weight > 0)
    .sort((a, b) => b.weight - a.weight);
}

/** Clusters smaller than this share of the cover are specks, not colors of the art. */
const MIN_SHARE = 0.04;
/** Greyer than this, a cluster is no accent: grey art keeps the theme's accent. */
const MIN_CHROMA = 0.04;
/**
 * Tint chroma for the surfaces, tried in turn until no pair fails. Pale surfaces show a tint far
 * more than dark ones, so light themes get about half.
 */
const TINTS = { dark: [0.035, 0.018], light: [0.018, 0.009] } as const;
const SURFACES = ['--surface-0', '--surface-1', '--surface-2', '--surface-3'] as const;

const failureKey = (f: ContrastFailure): string => `${f.fg} ${f.bg} ${f.over ?? ''}`;

/**
 * The tokens dynamic color sets over `base` (every token's value: tokens.css merged with the
 * theme's) for a cover's `swatches`:
 * - **accent:** the most vibrant cluster, its lightness moved away from the surfaces until it reads
 *   as text everywhere the accent is drawn, with dark or light ink on it;
 * - **surfaces:** also surfaces 0–3 tinted with the largest colorful cluster's hue, at the same
 *   WCAG luminance, so text on them keeps its contrast.
 *
 * A theme that passes AAA (Oxide) is held to AAA, any other to AA. The result never adds a
 * failing pair to the theme's own: whatever can't pass is left to the theme (empty, at worst).
 */
export function artLayer(
  base: Readonly<Record<string, string>>,
  swatches: readonly Swatch[],
  strength: ArtStrength,
): Tokens {
  if (strength === 'off' || swatches.length === 0) return {};
  const level = checkContrast(base, 'AAA').length === 0 ? 'AAA' : 'AA';
  const color = (name: ThemeToken, tokens: Readonly<Record<string, string>> = base) =>
    parseColor(tokens[name] ?? '', (x) => tokens[x]);
  const shown = (name: ThemeToken | undefined, tokens: Readonly<Record<string, string>>) => {
    if (name === undefined) return '';
    const c = color(name, tokens);
    return c ? formatOklch(c) : (tokens[name] ?? '');
  };
  // A pair the theme already fails is excused only while the layer leaves both its colors alone.
  const known = new Set(checkContrast(base, level).map(failureKey));
  const passes = (layer: Tokens): boolean => {
    const merged = { ...base, ...layer };
    return checkContrast(merged, level).every(
      (f) =>
        known.has(failureKey(f)) &&
        [f.fg, f.bg, f.over].every((n) => shown(n, merged) === shown(n, base)),
    );
  };

  let layer: Tokens = {};
  const ambient = [...swatches]
    .filter((s) => s.weight >= MIN_SHARE && s.c >= MIN_CHROMA / 2)
    .sort((a, b) => b.weight - a.weight)[0];
  const page = color('--surface-0');
  if (strength === 'surfaces' && ambient && page) {
    for (const c of TINTS[luminance(toSrgb(page)) < 0.18 ? 'dark' : 'light']) {
      const tinted = tint(base, ambient.h, c);
      if (tinted && passes(tinted)) {
        layer = tinted;
        break;
      }
    }
  }

  const under = { ...base, ...layer };
  const backdrops = SURFACES.slice(0, 3)
    .map((name) => color(name, under))
    .filter((c): c is Oklch => c !== null)
    .map(toSrgb);
  if (backdrops.length === 0) return layer;
  const darkBg = backdrops.reduce((s, b) => s + luminance(b), 0) / backdrops.length < 0.18;
  const textMin = level === 'AAA' ? 7.1 : 4.6;
  // Many themes mix the accent into the selected-row color, and muted text on a selected row can
  // sit near 4.5:1, so a lighter accent may push it under. Then the selection mixes in less of
  // the accent, or keeps the theme's own color.
  const own = color('--selection', under);
  const selections = (accent: Oklch): (string | undefined)[] => [
    undefined,
    ...[12, 8].map((p) => `color-mix(in oklch, ${formatOklch(accent)} ${String(p)}%, transparent)`),
    ...(own ? [formatOklch(own)] : []),
  ];
  const withAccent = (accent: Oklch, selection: string | undefined): Tokens => {
    const bg = toSrgb(accent);
    const inks = [
      toGamut({ l: 0.2, c: 0.02, h: accent.h, alpha: 1 }),
      toGamut({ l: 0.99, c: 0.01, h: accent.h, alpha: 1 }),
    ].sort((a, b) => contrast(toSrgb(b), bg) - contrast(toSrgb(a), bg));
    const ink = ensureContrast(inks[0] ?? accent, [bg], textMin);
    return {
      ...layer,
      '--accent': formatOklch(accent),
      '--accent-contrast': formatOklch(ink),
      ...(selection === undefined ? {} : { '--selection': selection }),
    };
  };
  /** The color moved just far enough from the surfaces that every pair passes; null if none. */
  const fit = (s: Swatch): Tokens | null => {
    const start = ensureContrast(toGamut({ ...s, alpha: 1 }), backdrops, textMin);
    for (let l = start.l; l >= 0 && l <= 1; l += darkBg ? 0.02 : -0.02) {
      const accent = toGamut({ ...start, l });
      for (const selection of selections(accent)) {
        const tokens = withAccent(accent, selection);
        if (passes(tokens)) return tokens;
      }
    }
    return null;
  };
  // The most vibrant once it passes: a vivid color that must lighten a lot can lose chroma.
  let best: { tokens: Tokens; chroma: number } | null = null;
  for (const s of swatches.filter((x) => x.weight >= MIN_SHARE && x.c >= MIN_CHROMA)) {
    if (best && s.c <= best.chroma) continue;
    const tokens = fit(s);
    const chroma = tokens ? (parseColor(tokens['--accent'] ?? '', () => undefined)?.c ?? 0) : 0;
    if (tokens && (!best || chroma > best.chroma)) best = { tokens, chroma };
  }
  return best?.tokens ?? layer;
}

/**
 * Surfaces 0–3 at `hue` and chroma `c`, each at the lightness that keeps its WCAG luminance, so
 * opaque text on it keeps its ratio. Translucent surfaces are left alone. Null if none can be read.
 */
function tint(base: Readonly<Record<string, string>>, hue: number, c: number): Tokens | null {
  const out: Tokens = {};
  for (const name of SURFACES) {
    const s = parseColor(base[name] ?? '', (x) => base[x]);
    if (!s) return null;
    if (s.alpha < 1) continue;
    const target = luminance(toSrgb(s));
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (luminance(toSrgb(toGamut({ l: mid, c, h: hue, alpha: 1 }))) < target) lo = mid;
      else hi = mid;
    }
    out[name] = formatOklch(toGamut({ l: (lo + hi) / 2, c, h: hue, alpha: 1 }));
  }
  return out;
}
