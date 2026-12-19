// tokens.css (Nightshift) against the theme registry, and the contrast of every built-in theme
// (phase-6 exit criterion: the checker flags body text below 4.5:1; Oxide passes AAA).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasKey } from '../../shared/i18n';
import { contrast, inGamut, parseColor, toSrgb } from '../../shared/theme/color';
import {
  BUILTIN_THEMES,
  checkContrast,
  type ContrastFailure,
  cssTokens,
  FOLLOW_SYSTEM,
  resolveTokens,
  schemesOf,
  THEME_TOKENS,
  type Scheme,
} from '../../shared/theme/theme';

const css = readFileSync(join(import.meta.dirname, 'tokens.css'), 'utf8');

/** Nightshift: every custom property tokens.css declares on :root. */
const base = cssTokens(css);
const full = (id: string, scheme: Scheme): Record<string, string> => ({
  ...base,
  ...resolveTokens(id, scheme),
});

/** Layout tokens themes may not set (ADR-382): 6.5's layout settings own them. */
const LAYOUT = [
  '--density',
  '--titlebar-height',
  '--sidebar-width',
  '--panel-width',
  '--bar-height',
  '--bar-art-size',
  '--waveform-height',
  '--row-height',
  '--queue-row-height',
  '--tree-row-height',
  '--sidebar-row-height',
  '--palette-row-height',
  '--group-height',
];

const variants = [...BUILTIN_THEMES.keys()].flatMap((id) =>
  schemesOf(id).map((scheme) => [id, scheme] as const),
);

describe('tokens', () => {
  it('every themeable token has a Nightshift value in tokens.css, and every other is layout', () => {
    expect(Object.keys(THEME_TOKENS).filter((t) => !(t in base))).toEqual([]);
    expect(Object.keys(base).filter((t) => !(t in THEME_TOKENS) && !LAYOUT.includes(t))).toEqual(
      [],
    );
  });

  it('every Nightshift color token is an OKLCH value the checker can read', () => {
    const colors = Object.entries(THEME_TOKENS).filter(([, kind]) => kind === 'color');
    for (const [name] of colors)
      expect(
        parseColor(base[name] ?? '', (n) => base[n]),
        name,
      ).not.toBeNull();
  });
});

describe('built-in themes', () => {
  it('are Nightshift, Paper, Terminal, Vapor, Oxide and Follow System, each with a name', () => {
    expect([...BUILTIN_THEMES.keys()]).toEqual([
      'nightshift',
      'paper',
      'terminal',
      'vapor',
      'oxide',
      'follow-system',
    ]);
    for (const id of BUILTIN_THEMES.keys()) expect(hasKey(`theme.${id}`), id).toBe(true);
  });

  it('Nightshift sets nothing: tokens.css is Nightshift, so it stays pixel-identical', () => {
    expect(resolveTokens('nightshift', 'dark')).toEqual({});
  });

  it('Follow System is Paper when light and Nightshift when dark', () => {
    expect(schemesOf(FOLLOW_SYSTEM)).toEqual(['dark', 'light']);
    expect(resolveTokens(FOLLOW_SYSTEM, 'light')).toEqual(resolveTokens('paper', 'light'));
    expect(resolveTokens(FOLLOW_SYSTEM, 'dark')).toEqual({});
  });

  it('only extend themes that exist', () => {
    for (const t of BUILTIN_THEMES.values()) {
      for (const parent of [t.extends, t.dark?.extends, t.light?.extends]) {
        if (parent !== undefined) expect(BUILTIN_THEMES.has(parent), parent).toBe(true);
      }
    }
  });

  it('keep every color inside sRGB, so the contrast measured is the contrast painted', () => {
    for (const [id, scheme] of variants) {
      const t = full(id, scheme);
      for (const [name, kind] of Object.entries(THEME_TOKENS)) {
        if (kind !== 'color') continue;
        const color = parseColor(t[name] ?? '', (n) => t[n]);
        expect(color && inGamut(color), `${id} ${scheme} ${name}`).toBe(true);
      }
    }
  });

  const name = (f: ContrastFailure): string =>
    `${f.fg} on ${f.bg}${f.over ? ` over ${f.over}` : ''}`;

  it.each(variants)('%s (%s) meets WCAG AA for text and accent', (id, scheme) => {
    expect(checkContrast(full(id, scheme)).map(name)).toEqual([]);
  });

  it('Oxide passes AAA (7:1) on every pair, and every text token on every surface', () => {
    const t = full('oxide', 'dark');
    expect(checkContrast(t, 'AAA')).toEqual([]);
    const rgb = (name: string) =>
      toSrgb(parseColor(t[name] ?? '', (n) => t[n]) ?? { l: 0, c: 0, h: 0, alpha: 1 });
    for (const fg of ['--text-0', '--text-1', '--text-2', '--accent', '--focus-ring', '--danger']) {
      for (const bg of ['--surface-0', '--surface-1', '--surface-2', '--surface-3']) {
        expect(contrast(rgb(fg), rgb(bg)), `${fg} on ${bg}`).toBeGreaterThanOrEqual(7);
      }
    }
  });
});

describe('the contrast checker', () => {
  it('flags body text below 4.5:1', () => {
    const dim = { ...base, '--text-1': 'oklch(0.55 0.01 80)' };
    const failures = checkContrast(dim);
    expect(failures.map((f) => `${f.fg} ${f.bg}`)).toContain('--text-1 --surface-3');
    expect(failures.every((f) => f.ratio < f.min)).toBe(true);
    // Just above the line passes: Nightshift's text-1 is 7.06:1 on its lightest surface.
    expect(checkContrast(base).some((f) => f.fg === '--text-1')).toBe(false);
  });

  it('holds body text to 4.5:1 exactly: about 3.9:1 fails, about 4.6:1 passes', () => {
    const onRail = (l: number, level: 'AA' | 'AAA' = 'AA') =>
      checkContrast({ ...base, '--text-1': `oklch(${String(l)} 0.01 80)` }, level).find(
        (f) => f.fg === '--text-1' && f.bg === '--surface-3',
      );
    const low = onRail(0.638);
    expect(low?.min).toBe(4.5);
    expect(low?.ratio).toBeCloseTo(3.9, 1);
    expect(onRail(0.682)).toBeUndefined();
    // AAA reports the same pair, with its ratio.
    expect(onRail(0.682, 'AAA')?.ratio).toBeCloseTo(4.6, 1);
  });

  it('checks Stage text, the lit buttons, the waveform and focus over the worst covers', () => {
    // A thin scrim: light colors hold over a black cover, not over a white one.
    const t = {
      ...base,
      '--stage-scrim': 'color-mix(in oklch, var(--surface-0) 40%, transparent)',
    };
    expect(
      checkContrast(t)
        .filter((f) => f.bg === '--stage-scrim')
        .map((f) => `${f.fg} over ${f.over ?? ''}`),
    ).toEqual([
      '--text-0 over white',
      '--text-1 over white',
      '--accent over white',
      '--waveform-played over white',
      '--focus-ring over white',
    ]);
  });

  it('flags text on the accent, selection over a panel, and a missing color', () => {
    const t = { ...base, '--accent-contrast': 'oklch(0.75 0.1 70)' };
    expect(checkContrast(t).map((f) => f.fg)).toContain('--accent-contrast');
    const loud = { ...base, '--selection': 'color-mix(in oklch, var(--text-0) 90%, transparent)' };
    expect(checkContrast(loud).map((f) => f.bg)).toContain('--selection');
    const broken = { ...base, '--danger': 'var(--nowhere)' };
    expect(checkContrast(broken).find((f) => f.fg === '--danger')?.ratio).toBe(0);
  });
});
