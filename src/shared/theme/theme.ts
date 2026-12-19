// Themes (phase-6 §6.1, security.md §7): versioned JSON that sets design tokens, nothing else.
// tokens.css holds every token's Nightshift value; a theme overrides some of them.
import { z } from 'zod';
import { contrast, over, parseColor, toSrgb, type Rgb } from './color';
import followSystem from './builtin/follow-system.json';
import nightshift from './builtin/nightshift.json';
import oxide from './builtin/oxide.json';
import paper from './builtin/paper.json';
import terminal from './builtin/terminal.json';
import vapor from './builtin/vapor.json';

/**
 * Every token a theme may set, and whether its value is a color. Layout sizes, row heights and
 * `--density` are left out: they belong to 6.5's layout settings, and virtualized lists read row
 * heights only when they mount (ADR-382).
 */
export const THEME_TOKENS = {
  '--surface-0': 'color',
  '--surface-1': 'color',
  '--surface-2': 'color',
  '--surface-3': 'color',
  '--text-0': 'color',
  '--text-1': 'color',
  '--text-2': 'color',
  '--accent': 'color',
  '--accent-contrast': 'color',
  '--success': 'color',
  '--warning': 'color',
  '--danger': 'color',
  '--focus-ring': 'color',
  '--selection': 'color',
  '--scrollbar-thumb': 'color',
  '--art-placeholder-bg': 'color',
  '--art-placeholder-fg': 'color',
  '--hairline': 'color',
  '--scrim': 'color',
  '--surface-float': 'color',
  '--sheet-edge': 'value',
  '--shadow-1': 'value',
  '--shadow-2': 'value',
  '--shadow-3': 'value',
  '--blur-1': 'value',
  '--blur-2': 'value',
  '--radius-1': 'value',
  '--radius-2': 'value',
  '--radius-3': 'value',
  '--radius-art': 'value',
  '--art-shadow': 'value',
  '--space-unit': 'value',
  '--grain-opacity': 'value',
  '--font-size-2xs': 'value',
  '--font-size-xs': 'value',
  '--font-size-sm': 'value',
  '--font-size-md': 'value',
  '--font-size-lg': 'value',
  '--font-size-xl': 'value',
  '--font-size-2xl': 'value',
  '--font-size-3xl': 'value',
  '--font-size-4xl': 'value',
  '--font-size-5xl': 'value',
  '--font-size-hero': 'value',
  '--font-size-display': 'value',
  '--icon-size-sm': 'value',
  '--icon-size-md': 'value',
  '--font-weight-regular': 'value',
  '--font-weight-medium': 'value',
  '--font-weight-strong': 'value',
  '--tracking': 'value',
  '--line-height': 'value',
  '--numerals': 'value',
  '--font-ui': 'value',
  '--font-display': 'value',
  '--font-mono': 'value',
  '--dur-fast': 'value',
  '--dur-med': 'value',
  '--dur-art': 'value',
  '--ease-out': 'value',
  '--ease-in-out': 'value',
  '--ease-linear': 'value',
  '--dur-pulse': 'value',
  '--dur-beat': 'value',
  '--stage-blur': 'value',
  '--stage-scrim': 'color',
  '--dur-drift': 'value',
  '--dur-lyrics': 'value',
  '--font-size-lyrics': 'value',
  '--viz-low': 'color',
  '--viz-high': 'color',
  '--viz-peak': 'color',
  '--waveform-played': 'color',
  '--waveform-unplayed': 'color',
  '--skin-vinyl': 'color',
  '--skin-shine': 'color',
  '--dur-spin': 'value',
} as const;

export type ThemeToken = keyof typeof THEME_TOKENS;
export type Tokens = Partial<Record<ThemeToken, string>>;
export type Scheme = 'light' | 'dark';

const isToken = (name: string): name is ThemeToken => Object.hasOwn(THEME_TOKENS, name);

/** CSS functions a token value may call. None of them can load anything. */
const FUNCTIONS = new Set([
  'var',
  'calc',
  'clamp',
  'min',
  'max',
  'oklch',
  'color-mix',
  'cubic-bezier',
  'steps',
  'blur',
]);

/**
 * A token value is plain data: no `url()` or other function outside the list, no escapes, no
 * `;`, braces, `!`, `@` or `:` that could end the declaration, and `var()` only names tokens.
 */
export function isSafeValue(value: string): boolean {
  if (value.length === 0 || value.length > 400) return false;
  if (!/^[A-Za-z0-9 .,%()'"+\-*/_]*$/.test(value)) return false;
  let depth = 0;
  for (const ch of value) {
    if (ch === '(') depth++;
    if (ch === ')' && --depth < 0) return false;
  }
  if (depth !== 0) return false;
  if ((value.match(/'/g) ?? []).length % 2 || (value.match(/"/g) ?? []).length % 2) return false;
  const unquoted = value.replace(/'[^']*'|"[^"]*"/g, "''");
  for (const m of unquoted.matchAll(/([A-Za-z-]+)\s*\(/g)) {
    if (!FUNCTIONS.has((m[1] ?? '').toLowerCase())) return false;
  }
  for (const m of unquoted.matchAll(/--[A-Za-z0-9_-]+/g)) if (!isToken(m[0])) return false;
  return true;
}

/** Any color token parses as a color; checking syntax only, so references resolve to grey. */
const isColorValue = (value: string): boolean =>
  parseColor(value, (name) =>
    isToken(name) && THEME_TOKENS[name] === 'color' ? 'oklch(0.5 0 0)' : undefined,
  ) !== null;

const TokensSchema = z
  .record(z.string(), z.string())
  .superRefine((tokens, ctx) => {
    const entries = Object.entries(tokens);
    if (entries.length > 200) ctx.addIssue({ code: 'custom', message: 'too many tokens' });
    for (const [name, value] of entries) {
      if (!isToken(name)) ctx.addIssue({ code: 'custom', path: [name], message: 'unknown token' });
      else if (!isSafeValue(value))
        ctx.addIssue({ code: 'custom', path: [name], message: 'value not allowed' });
      else if (THEME_TOKENS[name] === 'color' && !isColorValue(value))
        ctx.addIssue({ code: 'custom', path: [name], message: 'not an OKLCH color' });
    }
  })
  .transform((t) => t as Tokens);

export const ThemeIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

const VariantSchema = z.strictObject({
  /** Overrides the file's `extends` for this variant. */
  extends: ThemeIdSchema.optional(),
  tokens: TokensSchema.optional(),
});

/** A file inside a theme pack (security.md §7); served only as an image. Applied from 6.2. */
const AssetSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}\.(png|jpg|webp|svg)$/);

/** The theme file, format 1. Unknown keys are refused, so nothing executable can ride along. */
export const ThemeFileSchema = z.strictObject({
  format: z.literal(1),
  name: z.string().trim().min(1).max(64),
  /** Inherit every variant from this theme; tokens here win. */
  extends: ThemeIdSchema.optional(),
  /** Tokens for every variant. */
  tokens: TokensSchema.optional(),
  dark: VariantSchema.optional(),
  light: VariantSchema.optional(),
  assets: z
    .strictObject({ background: AssetSchema.optional(), grain: AssetSchema.optional() })
    .optional(),
  /** The pack's stylesheet, loaded by 6.4 as a constructable stylesheet (ADR-386). */
  css: z.literal('custom.css').optional(),
});
export type ThemeFile = z.output<typeof ThemeFileSchema>;

export const DEFAULT_THEME = 'nightshift';
export const FOLLOW_SYSTEM = 'follow-system';

/** The built-in themes in menu order. Parsed at load, so a broken one fails every test. */
export const BUILTIN_THEMES: ReadonlyMap<string, ThemeFile> = new Map(
  Object.entries({
    nightshift,
    paper,
    terminal,
    vapor,
    oxide,
    [FOLLOW_SYSTEM]: followSystem,
  }).map(([id, file]) => [id, ThemeFileSchema.parse(file)]),
);

const MAX_DEPTH = 8;

/** The variants a theme has: its own, else its parent's; a theme with none is dark like the base. */
export function schemesOf(
  id: string,
  themes: ReadonlyMap<string, ThemeFile> = BUILTIN_THEMES,
  depth = 0,
): Scheme[] {
  const t = themes.get(id);
  if (!t || depth > MAX_DEPTH) return ['dark'];
  const own = (['dark', 'light'] as const).filter((s) => t[s] !== undefined);
  if (own.length > 0) return own;
  return t.extends ? schemesOf(t.extends, themes, depth + 1) : ['dark'];
}

/** The tokens a theme sets for one variant, parents first. Unknown themes and cycles set none. */
export function resolveTokens(
  id: string,
  scheme: Scheme,
  themes: ReadonlyMap<string, ThemeFile> = BUILTIN_THEMES,
  seen: readonly string[] = [],
): Tokens {
  const t = themes.get(id);
  if (!t || seen.includes(id) || seen.length > MAX_DEPTH) return {};
  const variant = t[scheme];
  const parent = variant?.extends ?? t.extends;
  return {
    ...(parent ? resolveTokens(parent, scheme, themes, [...seen, id]) : {}),
    ...t.tokens,
    ...variant?.tokens,
  };
}

/** "HH:MM" to minutes after midnight. */
const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

export interface TimeOfDay {
  on: boolean;
  /** When the light variant starts and ends, local time. */
  light: string;
  dark: string;
}

/**
 * Which variant to show. A theme with one variant shows it. With both, the time-of-day switch
 * decides when it is on, otherwise the system's light or dark preference does.
 */
export function pickScheme(
  schemes: readonly Scheme[],
  systemDark: boolean,
  timeOfDay: TimeOfDay,
  now: Date,
): Scheme {
  if (schemes.length === 1) return schemes[0] ?? 'dark';
  if (!timeOfDay.on) return systemDark ? 'dark' : 'light';
  const t = now.getHours() * 60 + now.getMinutes();
  const from = minutes(timeOfDay.light);
  const to = minutes(timeOfDay.dark);
  const light = from <= to ? t >= from && t < to : t >= from || t < to;
  return light ? 'light' : 'dark';
}

/** The custom properties a stylesheet declares: tokens.css gives every token's Nightshift value. */
export function cssTokens(css: string): Record<string, string> {
  return Object.fromEntries(
    [...css.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [
      m[1] ?? '',
      (m[2] ?? '').replace(/\s+/g, ' ').trim(),
    ]),
  );
}

// ---- Contrast (phase-6 exit criterion: flags body text below 4.5:1) ------------------------

/**
 * What a translucent background lies on: a token, or Stage's worst covers (ADR-443), white and
 * black, which no theme sets.
 */
export type Under = ThemeToken | 'white' | 'black';
const COVERS: Readonly<Record<string, string>> = { white: 'oklch(1 0 0)', black: 'oklch(0 0 0)' };

type Pair = readonly [fg: ThemeToken, bg: ThemeToken, kind: 'text' | 'ui', over?: Under];

const SURFACES = ['--surface-0', '--surface-1', '--surface-2', '--surface-3'] as const;

/**
 * The pairs the UI draws. Body text sits on every surface; muted text and accent-colored text
 * on the base, panels and hover (surface-3 holds only rails and disabled controls); state colors
 * and the focus ring are UI marks (WCAG 1.4.11). Selected rows put the selection over a panel.
 */
export const CONTRAST_PAIRS: readonly Pair[] = [
  ...(['--text-0', '--text-1'] as const).flatMap((fg) =>
    SURFACES.map((bg): Pair => [fg, bg, 'text']),
  ),
  ...(['--text-2', '--accent'] as const).flatMap((fg) =>
    SURFACES.slice(0, 3).map((bg): Pair => [fg, bg, 'text']),
  ),
  ['--accent-contrast', '--accent', 'text'],
  // A selected row keeps its text colors: titles, artist lines, the playing row's accent.
  ...(['--text-0', '--text-1', '--text-2', '--accent'] as const).flatMap((fg) =>
    (['--surface-0', '--surface-1'] as const).map((under): Pair => [
      fg,
      '--selection',
      'text',
      under,
    ]),
  ),
  // Menus float over the base or a panel, and may be translucent.
  ...(['--text-0', '--text-2'] as const).flatMap((fg) =>
    (['--surface-0', '--surface-1'] as const).map((under): Pair => [
      fg,
      '--surface-float',
      'text',
      under,
    ]),
  ),
  ...(['--focus-ring', '--danger', '--warning', '--success', '--waveform-played'] as const).flatMap(
    (fg) => SURFACES.slice(0, 3).map((bg): Pair => [fg, bg, 'ui']),
  ),
  // Stage (7.1): its text and the bar's controls on the scrim, over a white or a black cover: the
  // titles, the bar's lit buttons (accent), the waveform and the focus ring.
  ...(['--text-0', '--text-1', '--accent'] as const).flatMap((fg) =>
    (['white', 'black'] as const).map((under): Pair => [fg, '--stage-scrim', 'text', under]),
  ),
  ...(['--waveform-played', '--focus-ring'] as const).flatMap((fg) =>
    (['white', 'black'] as const).map((under): Pair => [fg, '--stage-scrim', 'ui', under]),
  ),
];

export interface ContrastFailure {
  fg: ThemeToken;
  bg: ThemeToken;
  /** The panel, or the cover, under a translucent background. */
  over?: Under;
  ratio: number;
  min: number;
}

/**
 * Every pair below its minimum: AA is 4.5:1 for text and 3:1 for UI marks; AAA asks 7:1 of
 * both. `tokens` must hold every color token (the base merged with the theme's).
 */
export function checkContrast(
  tokens: Readonly<Record<string, string>>,
  level: 'AA' | 'AAA' = 'AA',
): ContrastFailure[] {
  const lookup = (name: string): string | undefined => tokens[name];
  const color = (name: string) => parseColor(COVERS[name] ?? tokens[name] ?? '', lookup);
  const failures: ContrastFailure[] = [];
  for (const [fg, bg, kind, under] of CONTRAST_PAIRS) {
    const f = color(fg);
    const b = color(bg);
    const u = under ? color(under) : null;
    if (!f || !b || (under && !u)) {
      failures.push({ fg, bg, ...(under && { over: under }), ratio: 0, min: Infinity });
      continue;
    }
    // Translucent backgrounds sit on their panel; translucent text sits on its background.
    const base: Rgb = u ? over(b, toSrgb(u)) : toSrgb(b);
    const ratio = contrast(over(f, base), base);
    const min = level === 'AAA' ? 7 : kind === 'text' ? 4.5 : 3;
    if (ratio < min) failures.push({ fg, bg, ...(under && { over: under }), ratio, min });
  }
  return failures;
}
