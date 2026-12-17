// A font name is data (phase-6 §6.5, ADR-424): whatever the user types, the token it lands in is
// one quoted family before the pairing's stack, or the stack alone.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { appearanceTokens, cssString, FontNameSchema, type Appearance } from './fonts';

const base = {
  '--font-ui': "'Instrument Sans Variable', sans-serif",
  '--font-display': "'Fraunces Variable', serif",
  '--font-mono': "'JetBrains Mono Variable', monospace",
  '--font-size-md': '14px',
  '--font-size-hero': 'clamp(32px, 4.5vw, 56px)',
  '--numerals': 'tabular-nums',
};
const look: Appearance = {
  pairing: 'theme',
  ui: '',
  display: '',
  size: 14,
  tabular: true,
  density: 1,
};
const tokens = (a: Partial<Appearance>, theme = base): Record<string, string> =>
  appearanceTokens({ ...look, ...a }, theme, base);

describe('appearance tokens', () => {
  it('puts an installed family first, quoted, before the pairing', () => {
    expect(tokens({ ui: 'Inter' })['--font-ui']).toBe(`"Inter", ${base['--font-ui']}`);
    expect(tokens({ display: "Hoefler & Co's Text", pairing: 'mono' })['--font-display']).toBe(
      `"Hoefler & Co's Text", ${base['--font-mono']}`,
    );
    expect(tokens({ pairing: 'serif' })['--font-ui']).toBe(base['--font-display']);
    expect(tokens({ pairing: 'system' })['--font-ui']).toMatch(/^system-ui, /);
  });

  it('keeps the theme’s families for the theme pairing, and the bundled ones otherwise', () => {
    const theme = { ...base, '--font-ui': 'var(--font-mono)' };
    expect(tokens({}, theme)['--font-ui']).toBe('var(--font-mono)');
    expect(tokens({ pairing: 'bundled' }, theme)['--font-ui']).toBe(base['--font-ui']);
  });

  it('never lets a name end the string or the value', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 120, unit: 'binary' }), (name) => {
        const value = tokens({ ui: name })['--font-ui'] ?? '';
        const own = name.trim();
        if (value === base['--font-ui']) return;
        expect(FontNameSchema.safeParse(own).success).toBe(true);
        expect(value).toBe(`"${own}", ${base['--font-ui']}`);
        expect(own).not.toMatch(/["\\;{}()/:<>\n\r]/);
      }),
    );
    for (const bad of ['a"; color: red', 'x\\', 'url(x)', 'a}b', 'a/*b*/', 'line\nbreak'])
      expect(tokens({ ui: bad })['--font-ui']).toBe(base['--font-ui']);
  });

  it('escapes what it quotes', () => {
    expect(cssString('a"b\\c\nd')).toBe('"a\\"b\\\\c d"');
  });

  it('scales the type, sets numerals and density', () => {
    expect(tokens({})['--font-size-md']).toBeUndefined();
    expect(tokens({})['--numerals']).toBeUndefined();
    const big = tokens({ size: 18, tabular: false, density: 0.8 });
    expect(big['--font-size-md']).toBe(`calc(14px * ${String(18 / 14)})`);
    expect(big['--font-size-hero']).toBe(`calc(clamp(32px, 4.5vw, 56px) * ${String(18 / 14)})`);
    expect(big['--numerals']).toBe('normal');
    expect(big['--density']).toBe('0.8');
  });
});
