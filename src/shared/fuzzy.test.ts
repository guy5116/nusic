import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { contains, fuzzy } from './fuzzy';

const best = (query: string, texts: string[]): string[] =>
  texts
    .map((text) => ({ text, m: fuzzy(query, text) }))
    .filter((x) => x.m !== null)
    .sort((a, b) => (b.m?.score ?? 0) - (a.m?.score ?? 0))
    .map((x) => x.text);

describe('fuzzy', () => {
  it('matches letters in order, ignoring case and accents', () => {
    expect(fuzzy('crossfade', 'Crossfade')?.positions).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(fuzzy('beyonce', 'Beyoncé')).not.toBeNull();
    expect(fuzzy('BEYONCÉ', 'beyonce')).not.toBeNull();
    expect(fuzzy('plps', 'Play / pause')?.positions).toEqual([0, 1, 7, 10]);
    expect(fuzzy('xyz', 'Play / pause')).toBeNull();
    expect(fuzzy('sp', 'ps')).toBeNull(); // order matters within a word
  });

  it('matches each word on its own, in any order', () => {
    expect(fuzzy('next up', 'Show / hide Up Next')).not.toBeNull();
    expect(fuzzy('up nope', 'Show / hide Up Next')).toBeNull();
    expect(fuzzy('', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('ranks contiguous, word-start and earlier matches first', () => {
    expect(best('next', ['Previous track', 'Next track', 'Play next'])).toEqual([
      'Next track',
      'Play next',
    ]);
    expect(best('queue', ['Clear Up Next', 'Add to queue', 'Show / hide Up Next'])).toEqual([
      'Add to queue',
    ]);
    expect(best('shf', ['Shuffle on / off', 'Show / hide Up Next'])[0]).toBe('Shuffle on / off');
    expect(best('cf', ['Crossfade', 'Clear folder'])).toEqual(['Clear folder', 'Crossfade']);
  });

  it('finds whole words in descriptions', () => {
    expect(contains('overlap', 'Seconds of overlap between tracks.')).toBe(true);
    expect(contains('Ovérlap SECONDS', 'Seconds of overlap between tracks.')).toBe(true);
    expect(contains('cross', 'Which columns the song lists show')).toBe(false);
  });

  it('marks code points, so non-Latin and astral text highlight correctly', () => {
    expect(fuzzy('演歌', '日本の演歌')?.positions).toEqual([3, 4]);
    expect(fuzzy('b', '🎵b')?.positions).toEqual([1]);
  });

  it('always reports in-range, ascending positions for a match', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 6 }), fc.string({ maxLength: 40 }), (q, text) => {
        const m = fuzzy(q, text);
        if (!m) return;
        const n = Array.from(text).length;
        expect(
          m.positions.every(
            (p, i) => p >= 0 && p < n && (i === 0 || p > (m.positions[i - 1] ?? -1)),
          ),
        ).toBe(true);
      }),
    );
  });
});
