import { describe, expect, it } from 'vitest';
import { albumIdentity, normalize, sortKey, splitArtists } from './text';

describe('normalize and sortKey', () => {
  it('strips diacritics, case and extra whitespace', () => {
    expect(normalize('  Café   Société ')).toBe('cafe societe');
    expect(normalize('Ｆｕｌｌｗｉｄｔｈ')).toBe('fullwidth');
  });

  it('keeps kana voicing marks distinct', () => {
    expect(normalize('が')).not.toBe(normalize('か'));
  });

  it('drops a leading article unless the tag gives a sort name', () => {
    expect(sortKey('The Beatles')).toBe('beatles');
    expect(sortKey('A Tribe Called Quest')).toBe('tribe called quest');
    expect(sortKey('The')).toBe('the');
    expect(sortKey('The Beatles', 'Beatles, The')).toBe('beatles, the');
  });

  it('sorts non-Latin after Latin by code point', () => {
    const keys = ['東京の夜', 'Zebra', 'Звёздная ночь', 'Apple'].map((s) => sortKey(s)).sort();
    expect(keys).toEqual(['apple', 'zebra', 'звездная ночь', '東京の夜']);
  });
});

describe('splitArtists', () => {
  const names = (s: string): string[] => splitArtists(s).map((c) => `${c.role}:${c.name}`);

  it('splits on &, comma and semicolon; the first artist is primary', () => {
    expect(names('A & B')).toEqual(['primary:A', 'primary:B']);
    expect(names('A, B; C')).toEqual(['primary:A', 'primary:B', 'primary:C']);
  });

  it('marks artists after feat. or ft. as featured', () => {
    expect(names('A feat. B & C')).toEqual(['primary:A', 'featured:B', 'featured:C']);
    expect(names('A (ft. B)')).toEqual(['primary:A', 'featured:B']);
    expect(names('A Featuring B')).toEqual(['primary:A', 'featured:B']);
  });

  it('keeps names from the exceptions list whole', () => {
    expect(names('Simon & Garfunkel')).toEqual(['primary:Simon & Garfunkel']);
    expect(names('Earth, Wind & Fire feat. The Emotions')).toEqual([
      'primary:Earth, Wind & Fire',
      'featured:The Emotions',
    ]);
    expect(names('Tyler, The Creator & Kali Uchis')).toEqual([
      'primary:Tyler, The Creator',
      'primary:Kali Uchis',
    ]);
  });

  it('does not split names that merely contain the letters', () => {
    expect(names('Daft Punk')).toEqual(['primary:Daft Punk']);
    expect(names('AC/DC')).toEqual(['primary:AC/DC']);
  });

  it('drops duplicates and empties', () => {
    expect(names('A & a & ')).toEqual(['primary:A']);
    expect(names('')).toEqual([]);
  });
});

describe('albumIdentity', () => {
  it('normalizes and adds the release group when known', () => {
    expect(albumIdentity('Björk', 'Homogenic')).toBe(albumIdentity('bjork', ' HOMOGENIC '));
    expect(albumIdentity('A', 'B', 'RG')).not.toBe(albumIdentity('A', 'B', null));
  });
});
