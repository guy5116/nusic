import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  activeLine,
  LRC_MAX_CHARS,
  LYRICS_MAX_LINES,
  lyricsAt,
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
        {
          ms: 19_500,
          text: 'Chorus with words',
          words: [
            { ms: 19_500, text: 'Chorus ' },
            { ms: 20_500, text: 'with ' },
            { ms: 21_000, text: 'words' },
          ],
        },
        { ms: 29_500, text: '' },
        { ms: 61_845, text: 'Late' },
        // The repeat keeps its words' timing from its own start.
        {
          ms: 64_600,
          text: 'Chorus with words',
          words: [
            { ms: 64_600, text: 'Chorus ' },
            { ms: 65_600, text: 'with ' },
            { ms: 66_100, text: 'words' },
          ],
        },
      ],
    });
  });

  it('reads enhanced LRC word by word, with or without spaces around the times', () => {
    const r = parseLrc('[00:01.00] <00:01.00> Amazing <00:01.80> grace<00:02.40>\n[00:03]x');
    expect(r?.lines[0]).toEqual({
      ms: 1000,
      text: 'Amazing  grace',
      words: [
        { ms: 1000, text: ' Amazing ' },
        { ms: 1800, text: ' grace' },
      ],
    });
    expect(r && LyricsSchema.safeParse(r).success).toBe(true);
    // Controls go; a line whose words are longer than a line may be keeps only its text.
    expect(parseLrc('[00:01]<00:01>a\u0007b')?.lines[0]?.words).toEqual([{ ms: 1000, text: 'ab' }]);
    const long = `[00:01]${'<00:01>abcdef'.repeat(100)}`;
    expect(parseLrc(long)?.lines[0]?.words).toBeUndefined();
    // End-of-word times: a timed space stays with the word before it, so the words keep the text.
    const ends = parseLrc('[00:01.00]<00:01.00>Hello<00:01.40> <00:01.50>world<00:02.00>');
    expect(ends?.lines[0]?.words).toEqual([
      { ms: 1000, text: 'Hello ' },
      { ms: 1500, text: 'world' },
    ]);
    expect(ends && parseLrc(toLrc(ends))?.lines[0]?.text).toBe('Hello world');
    // Times out of order, or before the line, never light a later word before an earlier one.
    expect(parseLrc('[00:02]<00:01>a <00:04>b <00:03>c')?.lines[0]?.words).toEqual([
      { ms: 2000, text: 'a ' },
      { ms: 4000, text: 'b ' },
      { ms: 4000, text: 'c' },
    ]);
  });

  it('applies [offset:] to every line, wherever the tag is', () => {
    const r = parseLrc('[00:05.00]a\n[offset:+1000]\n[00:06.00]<00:06.50>b');
    expect(r?.lines).toEqual([
      { ms: 4000, text: 'a' },
      { ms: 5000, text: 'b', words: [{ ms: 5500, text: 'b' }] },
    ]);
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
    const words: Lyrics = {
      synced: true,
      lines: [
        {
          ms: 1000,
          text: 'Hello world',
          words: [
            { ms: 1000, text: 'Hello ' },
            { ms: 1500, text: 'world' },
          ],
        },
      ],
    };
    expect(toLrc(words)).toBe('[00:01.00]<00:01.00>Hello <00:01.50>world\n');
    expect(parseLrc(toLrc(words))).toEqual(words);
  });

  it('refuses words in unsynced lyrics', () => {
    const lines = [{ ms: null, text: 'a', words: [{ ms: 0, text: 'a' }] }];
    expect(LyricsSchema.safeParse({ synced: false, lines }).success).toBe(false);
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

describe('lyricsAt', () => {
  const lines = [
    { ms: 1000, text: 'a b' },
    {
      ms: 3000,
      text: 'c d',
      words: [
        { ms: 3000, text: 'c ' },
        { ms: 3600, text: 'd' },
      ],
    },
    { ms: 5000, text: 'e' },
  ];
  it('gives the line, its words sung and when either changes next', () => {
    expect(lyricsAt(lines, 0)).toEqual({ line: -1, sung: 0, next: 1000 });
    expect(lyricsAt(lines, 1000)).toEqual({ line: 0, sung: 0, next: 3000 });
    expect(lyricsAt(lines, 3000)).toEqual({ line: 1, sung: 1, next: 3600 });
    expect(lyricsAt(lines, 3700)).toEqual({ line: 1, sung: 2, next: 5000 });
    expect(lyricsAt(lines, 6000)).toEqual({ line: 2, sung: 0, next: null });
  });
});
