// Desktop palette sync (phase-6 §6.3): palette files read as data, a first mapping guessed for
// the common formats, and a layer that passes AA whatever colors the file holds (ADR-404).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatOklch, inGamut, parseColor, parseHex } from './color';
import {
  desktopLayer,
  EMPTY_PALETTE_MAP,
  flattenColors,
  guessMap,
  PaletteColorsSchema,
  parseToml,
  readPaletteFile,
  type PaletteColors,
} from './desktop';
import { generatePalette, SURFACE_RANGE } from './palette';
import { BUILTIN_THEMES, checkContrast, cssTokens, resolveTokens, schemesOf } from './theme';

const base = cssTokens(
  readFileSync(join(import.meta.dirname, '../../renderer/theme/tokens.css'), 'utf8'),
);

const PYWAL = JSON.stringify({
  wallpaper: '/home/me/walls/dunes.jpg',
  alpha: '100',
  special: { background: '#1d1f21', foreground: '#c5c8c6', cursor: '#c5c8c6' },
  colors: Object.fromEntries(
    ['#1d1f21', '#cc6666', '#b5bd68', '#f0c674', '#81a2be', '#b294bb', '#8abeb7', '#c5c8c6'].map(
      (c, i) => [`color${String(i)}`, c],
    ),
  ),
});

const MATUGEN = JSON.stringify({
  colors: {
    dark: { primary: '#a8c7fa', surface: '#111318', on_surface: '#e2e2e9' },
    light: { primary: '#405f90', surface: '#f9f9ff', on_surface: '#191c20' },
  },
});

const ALACRITTY = `
# Catppuccin Mocha
[colors.primary]
background = "#1e1e2e" # base
foreground = '#cdd6f4'

[colors.normal]
blue = "0x89b4fa"
"bright red" = "#f38ba8"
cursor = { text = "#1e1e2e", cursor = "#f5e0dc" }
size = 12
[[themes]]
ignored = "#ffffff"
`;

const hex = (h: string): string => formatOklch(parseHex(h) ?? { l: 0, c: 0, h: 0, alpha: 1 });

describe('palette files', () => {
  it("read pywal's colors.json, and guess its background, text and accent", () => {
    const colors = readPaletteFile(PYWAL, 'colors.json');
    expect(colors?.['special.background']).toBe(hex('#1d1f21'));
    expect(colors?.['colors.color4']).toBe(hex('#81a2be'));
    expect(colors && 'wallpaper' in colors).toBe(false); // a path, not a color
    expect(colors && 'alpha' in colors).toBe(false);
    expect(guessMap(colors ?? {})).toEqual({
      background: 'special.background',
      text: 'special.foreground',
      accent: 'colors.color4',
    });
  });

  it("read matugen's JSON, dark variant first", () => {
    const colors = readPaletteFile(MATUGEN, 'matugen.json') ?? {};
    expect(guessMap(colors)).toEqual({
      background: 'colors.dark.surface',
      text: 'colors.dark.on_surface',
      accent: 'colors.dark.primary',
    });
  });

  it('read TOML: tables, quoted keys, literal strings, inline tables, 0x colors', () => {
    expect(parseToml(ALACRITTY)).toEqual({
      colors: {
        primary: { background: '#1e1e2e', foreground: '#cdd6f4' },
        normal: {
          blue: '0x89b4fa',
          'bright red': '#f38ba8',
          cursor: { text: '#1e1e2e', cursor: '#f5e0dc' },
        },
      },
    });
    const colors = readPaletteFile(ALACRITTY, 'mocha.toml') ?? {};
    expect(Object.keys(colors).sort()).toEqual([
      'colors.normal.blue',
      'colors.normal.cursor.cursor',
      'colors.normal.cursor.text',
      'colors.primary.background',
      'colors.primary.foreground',
    ]); // "bright red" isn't a plain key, so it isn't offered
    expect(guessMap(colors)).toEqual({
      background: 'colors.primary.background',
      text: 'colors.primary.foreground',
      accent: 'colors.normal.blue',
    });
  });

  it('refuse what is not a palette, and keep hostile keys as data', () => {
    expect(readPaletteFile('{ "colors": ', 'colors.json')).toBeNull();
    expect(readPaletteFile(`"${'a'.repeat(300 * 1024)}"`, 'big.json')).toBeNull();
    expect(readPaletteFile('[1, 2]', 'x.json')).toEqual({});
    // __proto__ never reaches a prototype, from JSON or TOML.
    const json = readPaletteFile('{"__proto__": {"x": "#ffffff"}, "a": "#000000"}', 'p.json');
    expect(json).toEqual({ a: hex('#000000') });
    const toml = parseToml('[__proto__]\npolluted = "#ffffff"\n');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(toml)).toBe(Object.prototype);
    // Deep nesting and huge files are cut off, not followed.
    let deep: unknown = '#ff0000';
    for (let i = 0; i < 50; i++) deep = { k: deep };
    expect(flattenColors(deep)).toEqual({});
    const many = Object.fromEntries(
      Array.from({ length: 2000 }, (_, i) => [`c${String(i)}`, '#123456']),
    );
    expect(Object.keys(flattenColors(many))).toHaveLength(512);
    expect(PaletteColorsSchema.safeParse(flattenColors(many)).success).toBe(true);
  });
});

const hexColor = fc
  .tuple(
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
    fc.integer({ min: 0, max: 255 }),
  )
  .map((rgb) => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`);
const variants = [...BUILTIN_THEMES.keys()].flatMap((id) =>
  schemesOf(id).map((scheme) => ({ ...base, ...resolveTokens(id, scheme) })),
);

describe('desktopLayer', () => {
  it('is nothing until a role is mapped', () => {
    expect(desktopLayer(base, flattenColors(JSON.parse(PYWAL)), EMPTY_PALETTE_MAP)).toBeNull();
  });

  it("keeps pywal's background, its accent's hue, and follows its scheme", () => {
    const colors = flattenColors(JSON.parse(PYWAL));
    const layer = desktopLayer(base, colors, guessMap(colors));
    expect(layer?.scheme).toBe('dark');
    expect(layer?.tokens['--surface-0']).toBe(hex('#1d1f21'));
    // #81a2be is lightened a little to read on a selected row; its hue stays.
    const accent = parseColor(layer?.tokens['--accent'] ?? '', () => undefined);
    const want = parseHex('#81a2be');
    expect(accent?.h).toBeCloseTo(want?.h ?? 0, 0);
    expect(accent?.l).toBeGreaterThanOrEqual(want?.l ?? 1);
    const light = flattenColors(JSON.parse(MATUGEN));
    const day = desktopLayer(base, light, {
      background: 'colors.light.surface',
      text: 'colors.light.on_surface',
      accent: 'colors.light.primary',
    });
    expect(day?.scheme).toBe('light');
    // Over Nightshift, the light palette brings light shadows; a dark one over Paper, dark ones.
    expect(day?.tokens['--shadow-1']).toContain('var(--text-0)');
    const paper = { ...base, ...resolveTokens('paper', 'light') };
    const night = desktopLayer(paper, colors, guessMap(colors));
    expect(night?.tokens['--scrim']).toContain('var(--surface-0)');
    expect(desktopLayer(base, colors, guessMap(colors))?.tokens['--scrim']).toBeUndefined();
  });

  it("keeps the theme's background and text for the roles left unmapped", () => {
    const colors = flattenColors(JSON.parse(PYWAL));
    const onlyAccent = { background: null, text: null, accent: 'colors.color4' };
    for (const id of ['terminal', 'paper']) {
      const theme: Record<string, string> = {
        ...base,
        ...resolveTokens(id, schemesOf(id)[0] ?? 'dark'),
      };
      const merged: Record<string, string> = {
        ...theme,
        ...desktopLayer(theme, colors, onlyAccent)?.tokens,
      };
      for (const t of ['--surface-0', '--text-0']) {
        const was = parseColor(theme[t] ?? '', (x) => theme[x]);
        const is = parseColor(merged[t] ?? '', (x) => merged[x]);
        expect(is?.l, `${id} ${t}`).toBeCloseTo(was?.l ?? -1, 2);
      }
    }
    // A transparent entry is no color.
    expect(flattenColors({ a: 'transparent', b: '#00000000', c: '#000' })).toEqual({
      c: hex('#000000'),
    });
  });

  it('passes AA over every built-in theme for any mapped colors', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...variants),
        fc.record({ bg: hexColor, fg: hexColor, accent: hexColor }),
        fc.record({ background: fc.boolean(), text: fc.boolean(), accent: fc.boolean() }),
        (tokens, file, on) => {
          const colors: PaletteColors = flattenColors(file);
          const map = {
            background: on.background ? 'bg' : null,
            text: on.text ? 'fg' : null,
            accent: on.accent ? 'accent' : null,
          };
          const layer = desktopLayer(tokens, colors, map);
          if (!on.background && !on.text && !on.accent) {
            expect(layer).toBeNull();
            return;
          }
          expect(checkContrast({ ...tokens, ...layer?.tokens })).toEqual([]);
          for (const v of Object.values(layer?.tokens ?? {})) {
            const c = parseColor(v, (n) => layer?.tokens[n as keyof typeof layer.tokens]);
            if (c && v.startsWith('oklch')) expect(inGamut(c), v).toBe(true);
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('generatePalette with anchors', () => {
  it('starts surface-0 and the text at the anchors, held where every text level can pass', () => {
    fc.assert(
      fc.property(
        hexColor,
        hexColor,
        fc.constantFrom('dark' as const, 'light' as const),
        (s, t, scheme) => {
          const surface = parseHex(s) ?? { l: 0, c: 0, h: 0, alpha: 1 };
          const text = parseHex(t) ?? { l: 1, c: 0, h: 0, alpha: 1 };
          const { tokens } = generatePalette([{ l: 0.7, c: 0.15, h: 30, alpha: 1 }], scheme, {
            surface,
            text,
          });
          expect(checkContrast(tokens)).toEqual([]);
          const s0 = parseColor(tokens['--surface-0'] ?? '', () => undefined);
          const [lo, hi] = SURFACE_RANGE[scheme];
          expect(s0?.l).toBeCloseTo(Math.min(hi, Math.max(lo, surface.l)), 2);
        },
      ),
      { numRuns: 300 },
    );
  });
});
