import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { hostileTitles } from '../../tests/fixtures/hostile';
import { COMPONENT_MAX_BYTES, fileStem, sanitizeComponent, tagText } from './sanitize';

// eslint-disable-next-line no-control-regex -- controls are what it finds
const FORBIDDEN = /[/\\:*?"<>|\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(\..*)?$/iu;
const bytes = (s: string): number => new TextEncoder().encode(s).byteLength;

const check = (out: string): void => {
  expect(out).not.toMatch(FORBIDDEN);
  expect(out).not.toMatch(RESERVED);
  expect(['', '.', '..']).not.toContain(out);
  expect(out.startsWith('.')).toBe(false);
  expect(out).toBe(out.trim());
  expect(out.endsWith('.')).toBe(false);
  expect(bytes(out)).toBeLessThanOrEqual(COMPONENT_MAX_BYTES);
  expect(out).toBe(out.normalize('NFC'));
  expect(sanitizeComponent(out)).toBe(out);
};

describe('sanitizeComponent (naming.md §2)', () => {
  it('makes every hostile title a safe, stable component', () => {
    for (const title of hostileTitles) check(sanitizeComponent(title));
  });

  it('follows the rules on known inputs', () => {
    expect(sanitizeComponent('../../.bashrc')).toBe('_._.._.bashrc');
    expect(sanitizeComponent('CON')).toBe('CON_');
    expect(sanitizeComponent('con.mp3')).toBe('con_.mp3');
    expect(sanitizeComponent('LPT9 .flac')).toBe('LPT9_ .flac');
    expect(sanitizeComponent('CONSOLE')).toBe('CONSOLE');
    // Windows reads the Latin-1 superscripts as digits, and lists COM0 and LPT0 (ADR-576).
    expect(sanitizeComponent('COM¹')).toBe('COM¹_');
    expect(sanitizeComponent('com².mp3')).toBe('com²_.mp3');
    expect(sanitizeComponent('LPT³ .flac')).toBe('LPT³_ .flac');
    expect(sanitizeComponent('LPT0')).toBe('LPT0_');
    expect(sanitizeComponent('COM⁴')).toBe('COM⁴');
    expect(sanitizeComponent('..')).toBe('Unknown');
    expect(sanitizeComponent('')).toBe('Unknown');
    expect(sanitizeComponent('trailing dot.')).toBe('trailing dot');
    expect(sanitizeComponent('  spaced   out  ')).toBe('spaced out');
    expect(sanitizeComponent('what?*:"<>|')).toBe('what_______');
    expect(sanitizeComponent('‮gnp.exe')).toBe('gnp.exe');
    expect(sanitizeComponent('é')).toBe('é');
    expect(sanitizeComponent('.hack')).toBe('_hack');
  });

  it('truncates at a grapheme boundary', () => {
    const flag = '🇯🇵'; // two code points, one grapheme, 8 bytes
    const out = sanitizeComponent(flag.repeat(100));
    expect(bytes(out)).toBeLessThanOrEqual(COMPONENT_MAX_BYTES);
    expect(out).toBe(flag.repeat(25));
  });

  it('never yields a forbidden, escaping or unstable name (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 400 }), (s) => {
        check(sanitizeComponent(s));
      }),
      { numRuns: 2000 },
    );
    fc.assert(
      fc.property(
        // A grapheme of 120 combining marks is over the budget on its own.
        fc.array(
          fc.constantFrom(
            '.',
            ' ',
            '/',
            'con',
            'e\u0301',
            '\u00e9',
            '\u202e',
            'a',
            '\u65e5',
            `a${'\u0301'.repeat(120)}`,
          ),
          { maxLength: 80 },
        ),
        (parts) => {
          check(sanitizeComponent(parts.join('')));
          check(fileStem(parts.join(''), 'mp3'));
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('leaves room in a file stem for a collision suffix and the extension', () => {
    const stem = fileStem('a'.repeat(300), 'mp3');
    expect(bytes(`${stem} (99).mp3`)).toBeLessThanOrEqual(COMPONENT_MAX_BYTES);
  });
});

describe('tagText', () => {
  it('drops control characters, keeps bidi marks, and caps the length', () => {
    expect(tagText(' a\u0000b\u0085c\tz ')).toBe('abcz');
    expect(tagText('left\u200fright')).toBe('left\u200fright');
    expect(Array.from(tagText('🎵'.repeat(2000)))).toHaveLength(1000);
  });
});
