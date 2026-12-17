// Desktop palette sync (phase-6 §6.3): a palette file the user picked (pywal's colors.json,
// matugen's JSON, or any JSON or TOML) becomes a theme layer. Main reads and flattens the file;
// the renderers build the layer from the colors the user mapped, through the palette generator,
// so it passes AA whatever the file holds.
import { z } from 'zod';
import { formatOklch, parseColor, parseHex, type Oklch } from './color';
import { generatePalette, type Seeds } from './palette';
import type { Scheme, Tokens } from './theme';

/** A palette file is a few KB; anything this big is not one. */
export const PALETTE_FILE_MAX_BYTES = 256 * 1024;
/** Colors kept from one file, and how deep its objects are walked. */
const COLORS_MAX = 512;
const DEPTH_MAX = 8;

/** A dotted path to a color in the file, as shown on the mapping screen. */
export const PaletteKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_@:-]{1,64}(\.[A-Za-z0-9_@:-]{1,64}){0,7}$/);
/** The colors a file holds: key path → `oklch()` text made here, never the file's own text. */
export const PaletteColorsSchema = z
  .record(PaletteKeySchema, z.string().regex(/^oklch\([0-9. /]+\)$/))
  .refine((c) => Object.keys(c).length <= COLORS_MAX);
export type PaletteColors = z.output<typeof PaletteColorsSchema>;

/**
 * What the renderers know of the synced file: its name (never its path), its colors, and why the
 * last read failed. Colors from the last good read stay while a write is half done.
 */
export const DesktopPaletteSchema = z.object({
  name: z.string().max(255).nullable(),
  colors: PaletteColorsSchema,
  problem: z.enum(['unreadable', 'format', 'size']).nullable(),
});
export type DesktopPalette = z.output<typeof DesktopPaletteSchema>;

/** What the file's colors stand for. */
export const PALETTE_ROLES = ['background', 'text', 'accent'] as const;
export type PaletteRole = (typeof PALETTE_ROLES)[number];
export const PaletteMapSchema = z.strictObject({
  background: PaletteKeySchema.nullable(),
  text: PaletteKeySchema.nullable(),
  accent: PaletteKeySchema.nullable(),
});
export type PaletteMap = z.output<typeof PaletteMapSchema>;
export const EMPTY_PALETTE_MAP: PaletteMap = { background: null, text: null, accent: null };

/**
 * Every color in a parsed file, by dotted key path. Values are hex (`#rrggbb`, `0xrrggbb`) or
 * `oklch()`; anything else, and keys that aren't plain words, are skipped.
 */
export function flattenColors(data: unknown): PaletteColors {
  const out: [string, string][] = [];
  const walk = (v: unknown, path: string[]): void => {
    if (out.length >= COLORS_MAX || path.length > DEPTH_MAX) return;
    if (typeof v === 'string') {
      const key = path.join('.');
      const c = parseHex(v) ?? parseColor(v, () => undefined);
      // A transparent entry is no color to show; it would read as black.
      if (c && c.alpha > 0 && PaletteKeySchema.safeParse(key).success)
        out.push([key, formatOklch({ ...c, alpha: 1 })]);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, x] of Object.entries(v)) if (k !== '__proto__') walk(x, [...path, k]);
    }
  };
  walk(data, []);
  return Object.fromEntries(out);
}

/** The colors of a palette file's text, read as TOML when its name says so, else as JSON. */
export function readPaletteFile(text: string, name: string): PaletteColors | null {
  if (text.length > PALETTE_FILE_MAX_BYTES) return null;
  try {
    const data = /\.toml$/i.test(name) ? parseToml(text) : (JSON.parse(text) as unknown);
    return data === null ? null : flattenColors(data);
  } catch {
    return null;
  }
}

const BARE = /^[A-Za-z0-9_-]+/;
const BASIC = /^"((?:[^"\\]|\\.)*)"/;
const LITERAL = /^'([^']*)'/;

/** A key (`a`, `a.b`, `"a b"`) at the start of `s`: its parts and the rest. */
function readKey(s: string): [string[], string] | null {
  const parts: string[] = [];
  let rest = s.trim();
  for (;;) {
    const m = BARE.exec(rest) ?? BASIC.exec(rest) ?? LITERAL.exec(rest);
    if (!m) return null;
    parts.push(m[1] ?? m[0]);
    rest = rest.slice(m[0].length).trim();
    if (!rest.startsWith('.')) return [parts, rest];
    rest = rest.slice(1).trim();
  }
}

/** A string, or an inline table of strings; other values (numbers, arrays) are skipped. */
function readValue(s: string): unknown {
  const v = s.trim();
  const str = BASIC.exec(v) ?? LITERAL.exec(v);
  if (str) return str[1];
  if (!v.startsWith('{')) return undefined;
  const table: Record<string, unknown> = {};
  let rest = v.slice(1);
  while (!rest.trim().startsWith('}')) {
    const key = readKey(rest);
    if (!key?.[1].startsWith('=')) return undefined;
    const after = key[1].slice(1).trim();
    const m = BASIC.exec(after) ?? LITERAL.exec(after);
    if (!m) return undefined;
    set(table, key[0], m[1]);
    rest = after.slice(m[0].length).trim();
    if (rest.startsWith(',')) rest = rest.slice(1);
    else if (!rest.startsWith('}')) return undefined;
  }
  return table;
}

/** Sets `path` in nested plain objects; own data properties only, so `__proto__` is just a key. */
function set(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const own = (o: object, k: string, v: unknown): void => {
    Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });
  };
  let at = target;
  for (const part of path.slice(0, -1)) {
    const next = Object.hasOwn(at, part) ? at[part] : undefined;
    if (next && typeof next === 'object') at = next as Record<string, unknown>;
    else {
      const fresh: Record<string, unknown> = {};
      own(at, part, fresh);
      at = fresh;
    }
  }
  const last = path.at(-1);
  if (last !== undefined) own(at, last, value);
}

/**
 * The part of TOML palette files use: `[tables]`, `key = "string"` with bare, quoted or dotted
 * keys, literal strings, inline tables of strings, and comments. Lines it can't read are skipped.
 * ponytail: no multi-line strings, arrays or `[[arrays of tables]]`; add them if a palette format
 * needs one.
 */
export function parseToml(text: string): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let table: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s+/, '');
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[[')) {
      table = ['\0']; // skipped: an array of tables
      continue;
    }
    if (line.startsWith('[')) {
      const key = readKey(line.slice(1));
      table = key?.[1].startsWith(']') ? key[0] : ['\0'];
      continue;
    }
    if (table[0] === '\0') continue;
    const key = readKey(line);
    if (!key?.[1].startsWith('=')) continue;
    const value = readValue(key[1].slice(1));
    if (value !== undefined) set(root, [...table, ...key[0]], value);
  }
  return root;
}

/** Where the common formats keep each role, best first: pywal, matugen, Alacritty, base16. */
const GUESSES: Readonly<Record<PaletteRole, readonly string[]>> = {
  background: [
    'special.background',
    'colors.dark.surface',
    'colors.surface.dark',
    'colors.surface.default',
    'colors.background',
    'colors.primary.background',
    'background',
    'base00',
    'palette.base',
    'bg',
  ],
  text: [
    'special.foreground',
    'colors.dark.on_surface',
    'colors.on_surface.dark',
    'colors.on_surface.default',
    'colors.foreground',
    'colors.primary.foreground',
    'foreground',
    'base05',
    'palette.text',
    'fg',
  ],
  accent: [
    'colors.color4',
    'colors.dark.primary',
    'colors.primary.dark',
    'colors.primary.default',
    'colors.normal.blue',
    'accent',
    'primary',
    'base0D',
    'palette.blue',
    'color4',
  ],
};

/** A first mapping for a new file: the first key each common format uses that the file has. */
export function guessMap(colors: PaletteColors): PaletteMap {
  const pick = (role: PaletteRole): string | null =>
    GUESSES[role].find((k) => Object.hasOwn(colors, k)) ?? null;
  return { background: pick('background'), text: pick('text'), accent: pick('accent') };
}

/**
 * The layer a desktop palette makes over `base` (every token's value): the palette generator
 * seeded with the mapped accent, anchored to the mapped background and text. A role left unmapped
 * starts from the theme's color (its text only while the scheme stays the theme's). The scheme
 * follows the background. Null when no role is mapped.
 */
export function desktopLayer(
  base: Readonly<Record<string, string>>,
  colors: PaletteColors,
  map: PaletteMap,
): { tokens: Tokens; scheme: Scheme } | null {
  const mapped = (role: PaletteRole): Oklch | null => {
    const key = map[role];
    const v = key !== null && Object.hasOwn(colors, key) ? colors[key] : undefined;
    return v === undefined ? null : parseColor(v, () => undefined);
  };
  const background = mapped('background');
  const text = mapped('text');
  const accent = mapped('accent');
  if (!background && !text && !accent) return null;
  const theme = (name: string): Oklch | null => parseColor(base[name] ?? '', (x) => base[x]);
  const surface = background ?? theme('--surface-0');
  const seed = accent ?? theme('--accent');
  if (!surface || !seed) return null;
  const scheme: Scheme = surface.l < 0.6 ? 'dark' : 'light';
  const themeScheme = (theme('--surface-0')?.l ?? 0) < 0.6 ? 'dark' : 'light';
  const ink = text ?? (scheme === themeScheme ? theme('--text-0') : null);
  const seeds: Seeds = [seed, { ...surface, l: 0.5 }];
  const tokens = generatePalette(seeds, scheme, { surface, ...(ink ? { text: ink } : {}) }).tokens;
  // A palette that flips the theme's scheme also takes that scheme's depth: a light theme's
  // shadows and scrim are its text color, which is now light.
  return { tokens: scheme === themeScheme ? tokens : { ...DEPTH[scheme], ...tokens }, scheme };
}

/** Lines, shadows and scrim for each scheme: tokens.css's (dark) and Paper's (light). */
const DEPTH: Readonly<Record<Scheme, Tokens>> = {
  dark: {
    '--hairline': 'color-mix(in oklch, var(--text-0) 6%, transparent)',
    '--sheet-edge': '0 1px 0 color-mix(in oklch, var(--text-0) 4%, transparent) inset',
    '--shadow-1': '0 8px 24px color-mix(in oklch, var(--surface-0) 70%, transparent)',
    '--shadow-2': '0 16px 40px color-mix(in oklch, var(--surface-0) 75%, transparent)',
    '--shadow-3': '0 24px 64px color-mix(in oklch, var(--surface-0) 80%, transparent)',
    '--scrim': 'color-mix(in oklch, var(--surface-0) 70%, transparent)',
    '--art-shadow': '0 16px 40px color-mix(in oklch, var(--surface-0) 60%, transparent)',
  },
  light: {
    '--hairline': 'color-mix(in oklch, var(--text-0) 10%, transparent)',
    '--sheet-edge': '0 0 0 1px color-mix(in oklch, var(--text-0) 8%, transparent) inset',
    '--shadow-1': '0 8px 24px color-mix(in oklch, var(--text-0) 14%, transparent)',
    '--shadow-2': '0 12px 32px color-mix(in oklch, var(--text-0) 16%, transparent)',
    '--shadow-3': '0 24px 64px color-mix(in oklch, var(--text-0) 22%, transparent)',
    '--scrim': 'color-mix(in oklch, var(--text-0) 28%, transparent)',
    '--art-shadow': '0 16px 40px color-mix(in oklch, var(--text-0) 22%, transparent)',
  },
};
