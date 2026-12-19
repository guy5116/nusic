// The palette generator (phase-6 §6.1): full ramps and a theme's color tokens from one to three
// seed colors. Seed 1 is the accent, seed 2 tints the neutrals (surfaces and text), seed 3 is a
// second accent for focus and selection. The 6.2 editor drives it; 6.3's desktop palette sync
// anchors it to a palette file's background and text.
import { contrast, ensureContrast, formatOklch, over, toGamut, toSrgb, type Oklch } from './color';
import type { Scheme, Tokens } from './theme';

export type Seeds = readonly [Oklch] | readonly [Oklch, Oklch] | readonly [Oklch, Oklch, Oklch];

/** Ramp stops, lightest first. Lightness falls in equal OKLab steps from 0.97 to 0.2. */
export const RAMP_STOPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;

export function ramp(seed: Oklch): Oklch[] {
  const n = RAMP_STOPS.length - 1;
  return RAMP_STOPS.map((_, i) =>
    toGamut({ l: 0.97 - (i * (0.97 - 0.2)) / n, c: seed.c, h: seed.h, alpha: 1 }),
  );
}

const norm = (h: number): number => ((h % 360) + 360) % 360;
/** Signed shortest turn from a to b, -180..180. */
const turn = (a: number, b: number): number => ((((b - a) % 360) + 540) % 360) - 180;

/** Hue offsets from the accent that read as related: same, analogous, triadic, split, opposite. */
const HARMONIC = [0, 30, -30, 120, -120, 150, -150, 180] as const;

/** Turns seeds 2 and 3 to the nearest harmonic hue of seed 1; lightness and chroma stay. */
export function harmonize(seeds: Seeds): Seeds {
  const [primary, ...rest] = seeds;
  const snap = (s: Oklch): Oklch => {
    const best = HARMONIC.map((d) => norm(primary.h + d)).reduce((a, b) =>
      Math.abs(turn(s.h, a)) <= Math.abs(turn(s.h, b)) ? a : b,
    );
    return toGamut({ ...s, h: best });
  };
  return [primary, ...rest.map(snap)] as unknown as Seeds;
}

/**
 * Random seeds that stay tasteful: a moderately saturated accent, near-grey neutrals tinted
 * with a related hue, and sometimes a second accent at a harmonic angle.
 */
export function randomSeeds(random: () => number = Math.random): Seeds {
  const pick = (xs: readonly number[]): number => xs[Math.floor(random() * xs.length)] ?? 0;
  const h = random() * 360;
  const primary = toGamut({ l: 0.6 + random() * 0.2, c: 0.1 + random() * 0.08, h, alpha: 1 });
  const neutral = {
    l: 0.5,
    c: 0.005 + random() * 0.025,
    h: norm(h + pick([0, 0, 30, -30, 180])),
    alpha: 1,
  };
  if (random() < 0.5) return [primary, neutral];
  const second = toGamut({
    l: primary.l,
    c: 0.08 + random() * 0.08,
    h: norm(h + pick([120, -120, 150, -150, 180])),
    alpha: 1,
  });
  return [primary, neutral, second];
}

const LEVELS = {
  dark: { surfaces: [0.17, 0.21, 0.26, 0.31], text: [0.96, 0.8, 0.68], state: 0.75 },
  // Light: the raised sheet is the whitest; hover and rails darken from there.
  light: { surfaces: [0.95, 0.99, 0.92, 0.87], text: [0.2, 0.36, 0.48], state: 0.55 },
} as const;

/** State hues lean toward the accent by up to 15° so they sit in the same palette. */
const STATE_HUES = { '--success': 150, '--warning': 85, '--danger': 27 } as const;

/** Margin over the 4.5:1 and 3:1 minimums, for rounding in the written values. */
const TEXT = 4.6;
const UI = 3.2;
const SELECTION = 0.16;
/** How much of surface-0 Stage's scrim is (tokens.css). */
const STAGE_SCRIM = 0.8;

/**
 * Colors a desktop palette pins (6.3): surface-0 and the primary text start from these instead of
 * fixed levels. Surface-0's lightness is held inside SURFACE_RANGE so every text level can pass.
 */
export interface Anchors {
  surface?: Oklch;
  text?: Oklch;
}

/** Where an anchored surface-0 may sit, per scheme: darker or lighter would crush the text levels. */
export const SURFACE_RANGE = { dark: [0, 0.3], light: [0.85, 0.96] } as const;
/** An anchored surface keeps its own chroma up to this; a desktop's tinted background stays tinted. */
const ANCHOR_CHROMA = 0.08;

export interface Palette {
  /** One ramp per seed, lightest first (RAMP_STOPS). */
  ramps: Oklch[][];
  /** Every color token a theme variant needs; each pair in CONTRAST_PAIRS passes AA. */
  tokens: Tokens;
}

export function generatePalette(seeds: Seeds, scheme: Scheme, anchors: Anchors = {}): Palette {
  const primary = seeds[0];
  const neutral = seeds[1] ?? {
    l: 0.5,
    c: Math.min(primary.c * 0.12, 0.02),
    h: primary.h,
    alpha: 1,
  };
  const second = seeds[2] ?? primary;
  const lv = LEVELS[scheme];
  const nc = Math.min(neutral.c, 0.04);
  const anchor = anchors.surface;
  const [lo, hi] = SURFACE_RANGE[scheme];
  const shift = anchor ? Math.min(hi, Math.max(lo, anchor.l)) - lv.surfaces[0] : 0;
  const surfaces = lv.surfaces.map((l) =>
    toGamut({
      l: l + shift,
      c: anchor ? Math.min(anchor.c, ANCHOR_CHROMA) : nc,
      h: anchor?.h ?? neutral.h,
      alpha: 1,
    }),
  );
  const bg = surfaces.map(toSrgb);
  const under = bg.slice(0, 3);
  // Stage's scrim over its worst covers, white and black (ADR-443, ADR-554).
  const stage = (
    [
      [1, 1, 1],
      [0, 0, 0],
    ] as const
  ).map((b) => over({ ...(surfaces[0] ?? primary), alpha: STAGE_SCRIM }, [...b]));
  const focus = ensureContrast(toGamut({ ...second, alpha: 1 }), [...under, ...stage], UI);
  // A selected row keeps its text colors, over the base or a panel.
  const selected = bg.slice(0, 2).map((b) => over({ ...focus, alpha: SELECTION }, b));
  const text = lv.text.map((l, i) =>
    ensureContrast(
      toGamut(
        i === 0 && anchors.text
          ? { ...anchors.text, alpha: 1 }
          : { l, c: Math.min(nc, 0.015), h: neutral.h, alpha: 1 },
      ),
      [...(i < 2 ? [...bg, ...stage] : under), ...selected],
      TEXT,
    ),
  );
  const accent = ensureContrast(
    toGamut({ ...primary, alpha: 1 }),
    [...under, ...selected, ...stage],
    TEXT,
  );
  // Dark or light ink on the accent, whichever reads better.
  const accentBg = toSrgb(accent);
  const inks = [
    toGamut({ l: 0.2, c: 0.02, h: primary.h, alpha: 1 }),
    toGamut({ l: 0.99, c: 0.01, h: primary.h, alpha: 1 }),
  ].sort((a, b) => contrast(toSrgb(b), accentBg) - contrast(toSrgb(a), accentBg));
  const accentContrast = ensureContrast(inks[0] ?? primary, [accentBg], TEXT);
  const state = Object.fromEntries(
    Object.entries(STATE_HUES).map(([name, h]) => {
      const lean = Math.max(-15, Math.min(15, turn(h, primary.h) * 0.5));
      const c = toGamut({ l: lv.state, c: 0.14, h: norm(h + lean), alpha: 1 });
      return [name, formatOklch(ensureContrast(c, under, TEXT))];
    }),
  );
  const f = formatOklch;
  const tokens: Tokens = {
    '--surface-0': f(surfaces[0] ?? primary),
    '--surface-1': f(surfaces[1] ?? primary),
    '--surface-2': f(surfaces[2] ?? primary),
    '--surface-3': f(surfaces[3] ?? primary),
    '--surface-float': 'var(--surface-2)',
    '--text-0': f(text[0] ?? primary),
    '--text-1': f(text[1] ?? primary),
    '--text-2': f(text[2] ?? primary),
    '--accent': f(accent),
    '--accent-contrast': f(accentContrast),
    ...state,
    '--focus-ring': f(focus),
    '--selection': `color-mix(in oklch, ${f(focus)} ${String(SELECTION * 100)}%, transparent)`,
    // tokens.css's, spelled out: the contrast check needs every color it checks.
    '--stage-scrim': `color-mix(in oklch, var(--surface-0) ${String(STAGE_SCRIM * 100)}%, transparent)`,
    '--waveform-played': 'var(--text-1)',
  };
  if (scheme === 'light') {
    // Shadows and scrims from the ink, not the paper: a light surface casts no visible shadow.
    Object.assign(tokens, {
      '--hairline': 'color-mix(in oklch, var(--text-0) 10%, transparent)',
      '--scrim': 'color-mix(in oklch, var(--text-0) 30%, transparent)',
    });
  }
  return { ramps: seeds.map(ramp), tokens };
}
