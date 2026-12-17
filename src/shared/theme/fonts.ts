// Fonts, the type scale and density as the user sets them (phase-6 §6.5), laid over the theme's
// tokens (ADR-424). Pairings use the bundled families (ADR-027); an installed family named by the
// user goes in front of the pairing's stack, as one CSS string.
import { z } from 'zod';

/** The theme's own; Instrument Sans with Fraunces for titles; one bundled family; the system's. */
export const FONT_PAIRINGS = ['theme', 'bundled', 'sans', 'serif', 'mono', 'system'] as const;
export type FontPairing = (typeof FONT_PAIRINGS)[number];

/**
 * A family name the user typed or picked: data, never CSS. Letters, marks, digits, spaces and
 * `. _ ' & + -` only, so it can't close a string or a value; '' leaves the pairing's.
 */
export const FONT_NAME_MAX = 100;
export const FontNameSchema = z
  .string()
  .max(FONT_NAME_MAX)
  .regex(/^[\p{L}\p{M}\p{N} ._'&+-]*$/u);

/** The body size the type scale is drawn for (`--font-size-md`). */
export const BASE_FONT_SIZE = 14;
export const FONT_SIZE_MIN = 11;
export const FONT_SIZE_MAX = 20;

/** `s` as one CSS string token: backslashes and quotes escaped, line breaks dropped. */
export function cssString(s: string): string {
  return `"${s.replace(/[\\"]/g, '\\$&').replace(/[\n\r\f]/g, ' ')}"`;
}

const SCRIPTS = "'Noto Sans CJK JP', 'Noto Sans CJK KR', 'Noto Sans CJK SC', 'Noto Sans Arabic'";
const SYSTEM = `system-ui, ${SCRIPTS}, sans-serif`;

export interface Appearance {
  pairing: FontPairing;
  /** Installed families, '' for none. */
  ui: string;
  display: string;
  /** Body text in px; the whole type scale follows. */
  size: number;
  tabular: boolean;
  /** `--density`. */
  density: number;
}

/**
 * The tokens these choices set, over `tokens` (the theme's, every one filled in). `base` holds the
 * bundled stacks (tokens.css), which the pairings use whatever the theme says.
 */
export function appearanceTokens(
  a: Appearance,
  tokens: Readonly<Record<string, string>>,
  base: Readonly<Record<string, string>>,
): Record<string, string> {
  const [ui, display] = {
    theme: [tokens['--font-ui'], tokens['--font-display']],
    bundled: [base['--font-ui'], base['--font-display']],
    sans: [base['--font-ui'], base['--font-ui']],
    serif: [base['--font-display'], base['--font-display']],
    mono: [base['--font-mono'], base['--font-mono']],
    system: [SYSTEM, SYSTEM],
  }[a.pairing];
  const family = (name: string, stack = SYSTEM): string => {
    const own = name.trim();
    return own && FontNameSchema.safeParse(own).success ? `${cssString(own)}, ${stack}` : stack;
  };
  const out: Record<string, string> = {
    '--font-ui': family(a.ui, ui),
    '--font-display': family(a.display, display),
    '--density': String(a.density),
  };
  // On, the theme's --numerals stands (tabular by default); off, proportional figures.
  if (!a.tabular) out['--numerals'] = 'normal';
  const scale = a.size / BASE_FONT_SIZE;
  if (scale !== 1)
    for (const [name, value] of Object.entries(tokens))
      if (name.startsWith('--font-size-')) out[name] = `calc(${value} * ${String(scale)})`;
  return out;
}
