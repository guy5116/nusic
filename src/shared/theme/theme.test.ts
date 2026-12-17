import { describe, expect, it } from 'vitest';
import { commandById } from '../commands';
import {
  BUILTIN_THEMES,
  isSafeValue,
  pickScheme,
  resolveTokens,
  schemesOf,
  ThemeFileSchema,
  type ThemeFile,
} from './theme';
describe('the theme file', () => {
  const ok = (file: unknown): boolean => ThemeFileSchema.safeParse(file).success;
  const withToken = (name: string, value: string): unknown => ({
    format: 1,
    name: 'T',
    dark: { tokens: { [name]: value } },
  });

  it('accepts every built-in theme and a full example', () => {
    for (const t of BUILTIN_THEMES.values()) expect(ok(t)).toBe(true);
    expect(
      ok({
        format: 1,
        name: 'Example',
        extends: 'nightshift',
        tokens: { '--radius-1': '4px', '--font-ui': "'Inter', system-ui, sans-serif" },
        dark: { tokens: { '--accent': 'oklch(0.7 0.1 200)' } },
        light: { extends: 'paper', tokens: { '--shadow-1': 'none' } },
        assets: { background: 'bg.webp', grain: 'grain.png' },
        css: 'custom.css',
      }),
    ).toBe(true);
  });

  it('refuses a newer format, unknown keys and anything that could run', () => {
    expect(ok({ format: 2, name: 'T', dark: {} })).toBe(false);
    expect(ok({ format: 1, name: 'T', dark: {}, script: 'main.js' })).toBe(false);
    expect(ok({ format: 1, name: 'T', dark: { onload: 'x' } })).toBe(false);
    expect(ok({ format: 1, name: 'T', css: 'theme.js' })).toBe(false);
    expect(ok({ format: 1, name: 'T', assets: { background: 'bg.js' } })).toBe(false);
    expect(ok({ format: 1, name: 'T', assets: { background: '../bg.png' } })).toBe(false);
    expect(ok({ format: 1, name: 'T', assets: { grain: '/etc/grain.png' } })).toBe(false);
    expect(ok({ format: 1, name: '' })).toBe(false);
    expect(ok({ format: 1, name: 'x'.repeat(65) })).toBe(false);
    expect(ok({ format: 1, name: 'T', extends: '../paper' })).toBe(false);
  });

  it('refuses unknown tokens, including layout ones', () => {
    expect(ok(withToken('--made-up', '1px'))).toBe(false);
    expect(ok(withToken('--row-height', '10px'))).toBe(false);
    expect(ok(withToken('color', 'red'))).toBe(false);
  });

  it('refuses colors that are not OKLCH', () => {
    for (const v of ['#000', 'black', 'rgb(0 0 0)', 'hsl(0 0% 0%)', 'var(--radius-1)']) {
      expect(ok(withToken('--surface-0', v)), v).toBe(false);
    }
    expect(ok(withToken('--surface-0', 'var(--text-0)'))).toBe(true);
  });

  it('refuses values that load something or end their declaration', () => {
    const hostile = [
      'url(https://evil.example/x.png)',
      'URL(x)',
      'image-set("x.png" 1x)',
      'oklch(0.5 0 0); } [data-ui] { display: none',
      '0 } body { display: none',
      '1px !important',
      '\\75 rl(x)',
      'attr(data-x)',
      'env(safe-area-inset-top)',
      'expression(alert(1))',
      '@import "x.css"',
      'var(--not-a-token)',
      "'unclosed",
      'calc(1px',
      '',
      'a'.repeat(401),
    ];
    for (const v of hostile) {
      expect(isSafeValue(v), v).toBe(false);
      expect(ok(withToken('--radius-1', v)), v).toBe(false);
    }
    expect(isSafeValue("'Fraunces Variable', Georgia, serif")).toBe(true);
    expect(isSafeValue('clamp(32px, 4.5vw, 56px)')).toBe(true);
    // A quoted string can't hide a function call: the font name is just a name.
    expect(isSafeValue("'url(x)', serif")).toBe(true);
  });
});

describe('resolving and picking a variant', () => {
  const themes = new Map<string, ThemeFile>([
    [
      'base',
      { format: 1, name: 'Base', tokens: { '--radius-1': '1px', '--radius-2': '2px' }, dark: {} },
    ],
    [
      'child',
      {
        format: 1,
        name: 'Child',
        extends: 'base',
        tokens: { '--radius-2': '20px' },
        dark: { tokens: { '--radius-3': '30px' } },
        light: { extends: 'other', tokens: {} },
      },
    ],
    ['other', { format: 1, name: 'Other', light: { tokens: { '--radius-1': '9px' } } }],
    ['loop-a', { format: 1, name: 'A', extends: 'loop-b', tokens: { '--radius-1': 'a' } }],
    ['loop-b', { format: 1, name: 'B', extends: 'loop-a', tokens: { '--radius-1': 'b' } }],
    ['bare', { format: 1, name: 'Bare', extends: 'other' }],
  ]);

  it('applies parents first, then the file, then the variant; a variant may change parent', () => {
    expect(resolveTokens('child', 'dark', themes)).toEqual({
      '--radius-1': '1px',
      '--radius-2': '20px',
      '--radius-3': '30px',
    });
    expect(resolveTokens('child', 'light', themes)).toEqual({
      '--radius-1': '9px',
      '--radius-2': '20px',
    });
  });

  it('survives loops and unknown themes', () => {
    expect(resolveTokens('loop-a', 'dark', themes)).toEqual({ '--radius-1': 'a' });
    expect(resolveTokens('nope', 'dark', themes)).toEqual({});
    expect(schemesOf('nope', themes)).toEqual(['dark']);
  });

  it('takes its variants from its parent when it declares none', () => {
    expect(schemesOf('bare', themes)).toEqual(['light']);
    expect(schemesOf('child', themes)).toEqual(['dark', 'light']);
    expect(schemesOf('loop-a', themes)).toEqual(['dark']);
  });

  const off = { on: false, light: '07:00', dark: '19:00' };
  const at = (h: number, m = 0): Date => new Date(2026, 5, 1, h, m);

  it('shows a one-variant theme as it is, whatever the system says', () => {
    expect(pickScheme(['light'], true, off, at(12))).toBe('light');
    expect(pickScheme(['dark'], false, { ...off, on: true }, at(12))).toBe('dark');
  });

  it('follows the system for a two-variant theme', () => {
    expect(pickScheme(['dark', 'light'], true, off, at(12))).toBe('dark');
    expect(pickScheme(['dark', 'light'], false, off, at(12))).toBe('light');
  });

  it('follows the clock when time of day is on, including windows across midnight', () => {
    const day = { on: true, light: '07:00', dark: '19:00' };
    expect(pickScheme(['dark', 'light'], true, day, at(6, 59))).toBe('dark');
    expect(pickScheme(['dark', 'light'], true, day, at(7))).toBe('light');
    expect(pickScheme(['dark', 'light'], true, day, at(18, 59))).toBe('light');
    expect(pickScheme(['dark', 'light'], false, day, at(19))).toBe('dark');
    const night = { on: true, light: '22:00', dark: '06:00' };
    expect(pickScheme(['dark', 'light'], true, night, at(23))).toBe('light');
    expect(pickScheme(['dark', 'light'], true, night, at(5, 59))).toBe('light');
    expect(pickScheme(['dark', 'light'], false, night, at(12))).toBe('dark');
  });
});

describe('view.setTheme', () => {
  // Main refuses an ID that names no theme (user themes are only known there).
  it('takes a theme ID', () => {
    const args = commandById.get('view.setTheme')?.args;
    expect(args?.safeParse({ id: 'paper' }).success).toBe(true);
    expect(args?.safeParse({ id: 'my-theme-2' }).success).toBe(true);
    expect(args?.safeParse({ id: '../paper' }).success).toBe(false);
  });
});
