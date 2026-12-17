import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  activeLine,
  LRC_MAX_CHARS,
  LYRICS_MAX_LINES,
  LyricsSchema,
  parseLrc,
  pickLyrics,
  plainLyrics,
  toLrc,
  type Lyrics,
  type LyricsSource,
} from './lyrics';

describe('parseLrc', () => {
  it('reads time tags, repeats, offsets and enhanced word times, and drops ID tags', () => {
    const lrc = [
      '\uFEFF[ar:Someone]',
      '[ti:Song]',
      '[offset:+500]',
      '[00:12.50]First line',
      '[00:20.00][01:05.1]Chorus <00:21.00>with <00:21.50>words',
      'a line with no time',
      '[00:30]',
      '[1:02.345]Late',
    ].join('\r\n');
    expect(parseLrc(lrc)).toEqual({
      synced: true,
      lines: [
        { ms: 12_000, text: 'First line' },
        { ms: 19_500, text: 'Chorus with words' },
        { ms: 29_500, text: '' },
        { ms: 61_845, text: 'Late' },
        { ms: 64_600, text: 'Chorus with words' },
      ],
    });
  });

  it('reads an .lrc without times as unsynced lyrics, stanzas kept', () => {
    expect(parseLrc('[ar:X]\n\nOne\n  Two  \n\n\n\nThree\n\n')).toEqual({
      synced: false,
      lines: [
        { ms: null, text: 'One' },
        { ms: null, text: 'Two' },
        { ms: null, text: '' },
        { ms: null, text: 'Three' },
      ],
    });
  });

  it('finds nothing in empty, tag-only or wordless text', () => {
    expect(parseLrc('')).toBeNull();
    expect(parseLrc('[ar:X]\n[ti:Y]')).toBeNull();
    expect(parseLrc('[00:01.00]\n[00:02.00]  ')).toBeNull();
  });

  it('keeps hostile text as text and strips controls', () => {
    const r = parseLrc('[00:01.00]<img src=x onerror=alert(1)>\u0000\u001b[31m');
    expect(r?.lines[0]?.text).toBe('<img src=x onerror=alert(1)>[31m');
  });

  it('never throws, and always returns lyrics the schema accepts, within the limits', () => {
    const piece = fc.constantFrom(
      '[00:01.00]',
      '[99:99.999]',
      '[999:59]',
      '[offset:-99999]',
      '[offset:+1]',
      '<00:01.00>',
      '[ar:x]',
      '\n',
      '\r',
      ' ',
      'word',
      '\u0000',
      '[',
      ']',
    );
    fc.assert(
      fc.property(fc.array(fc.oneof(piece, fc.string()), { maxLength: 200 }), (parts) => {
        const r = parseLrc(parts.join(''));
        if (r) expect(LyricsSchema.safeParse(r).success).toBe(true);
      }),
    );
  });

  it('stops at the line and size limits', () => {
    const many = Array.from({ length: 5000 }, (_, i) => `[00:${String(i % 60).padStart(2, '0')}]x`);
    expect(parseLrc(many.join('\n'))?.lines).toHaveLength(LYRICS_MAX_LINES);
    const huge = `[00:01]${'a'.repeat(LRC_MAX_CHARS * 2)}`;
    const line = parseLrc(huge)?.lines[0]?.text ?? '';
    expect(line.length).toBe(500);
  });
});

describe('plainLyrics and toLrc', () => {
  it('round-trips synced and unsynced lyrics through LRC', () => {
    const synced: Lyrics = {
      synced: true,
      lines: [
        { ms: 0, text: 'Zero' },
        { ms: 61_230, text: '' },
        { ms: 6_000_000, text: 'Past an hour' },
      ],
    };
    expect(toLrc(synced)).toBe('[00:00.00]Zero\n[01:01.23]\n[100:00.00]Past an hour\n');
    expect(parseLrc(toLrc(synced))).toEqual(synced);
    const plain = plainLyrics('One\n\nTwo');
    expect(plain && parseLrc(toLrc(plain))).toEqual(plain);
  });
});

describe('pickLyrics', () => {
  const of = (source: LyricsSource, synced: boolean) => ({
    source,
    lyrics: {
      synced,
      lines: [{ ms: synced ? 0 : null, text: source }],
    },
  });

  it('takes the user’s own, then synced before unsynced, then tags, .lrc, LRCLIB', () => {
    const pick = (...xs: ReturnType<typeof of>[]) => pickLyrics(xs)?.source;
    expect(pick(of('tag', true), of('user', true))).toBe('user');
    expect(pick(of('tag', false), of('lrc', true))).toBe('lrc');
    expect(pick(of('tag', false), of('lrclib', true))).toBe('lrclib');
    expect(pick(of('lrclib', true), of('lrc', true), of('tag', true))).toBe('tag');
    expect(pick(of('lrclib', false), of('lrc', false))).toBe('lrc');
    expect(pickLyrics([])).toBeNull();
  });
});

describe('activeLine', () => {
  const lines = [0, 1000, 1000, 5000].map((ms) => ({ ms, text: '' }));
  it('is the last line started by then', () => {
    expect(activeLine(lines, -1)).toBe(-1);
    expect(activeLine(lines, 0)).toBe(0);
    expect(activeLine(lines, 999)).toBe(0);
    expect(activeLine(lines, 1000)).toBe(2);
    expect(activeLine(lines, 9e9)).toBe(3);
    expect(activeLine([], 10)).toBe(-1);
  });
});
