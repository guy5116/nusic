import { describe, expect, it } from 'vitest';
import { DEFAULT_ALBUM_TEMPLATE, DEFAULT_SINGLES_TEMPLATE } from './naming';
import {
  changes,
  fixCase,
  fixValues,
  namePattern,
  parse,
  renamed,
  show,
  type TagValues,
} from './tag-edit';

const V: TagValues = {
  title: 'Song',
  artists: ['A', 'B'],
  album: 'Album',
  albumArtists: ['A'],
  track: 3,
  trackTotal: 12,
  disc: 1,
  discTotal: 1,
  year: 2020,
  genres: ['Rock'],
};
const templates = { album: DEFAULT_ALBUM_TEMPLATE, singles: DEFAULT_SINGLES_TEMPLATE };

describe('the case fixer', () => {
  it('title-cases, keeping small words and inner capitals', () => {
    expect(fixCase('the end of the world (live at wembley)', 'title')).toBe(
      'The End of the World (Live at Wembley)',
    );
    expect(fixCase('meet McCartney on an iPhone', 'title')).toBe('Meet McCartney on an IPhone');
    expect(fixCase('ALL CAPS SHOUTING', 'title')).toBe('All Caps Shouting');
    expect(fixCase('song of', 'title')).toBe('Song Of'); // last word
  });
  it('sentence, upper and lower case', () => {
    expect(fixCase('HELLO THERE', 'sentence')).toBe('Hello there');
    expect(fixCase('hello There', 'sentence')).toBe('Hello There');
    expect(fixCase('Ünïcode ß', 'upper')).toBe('ÜNÏCODE SS');
    expect(fixCase('ÜNÏ', 'lower')).toBe('ünï');
  });
  it('fixes the text fields only', () => {
    const v = fixValues({ ...V, title: 'a b', artists: ['x y'], genres: ['hip hop'] }, 'upper');
    expect([v.title, v.artists, v.genres, v.track]).toEqual(['A B', ['X Y'], ['hip hop'], 3]);
  });
});

describe('tags from a file name', () => {
  it('reads fields from the name, and from folders above it', () => {
    expect(namePattern('{track} - {title}')?.('Artist/Album/07 - The Song.flac')).toEqual({
      track: 7,
      title: 'The Song',
    });
    expect(namePattern('{artist}/{album}/{track} {title}')?.('X/Y/Z/01 Intro.mp3')).toEqual({
      artists: ['Y'],
      album: 'Z',
      track: 1,
      title: 'Intro',
    });
    expect(namePattern('{artist} - {title}')?.('A; B - Song.mp3')).toEqual({
      artists: ['A', 'B'],
      title: 'Song',
    });
  });
  it('matches nothing that does not fit, and refuses a broken pattern', () => {
    expect(namePattern('{track} - {title}')?.('Intro.mp3')).toBeNull();
    expect(namePattern('{nope} - {title}')).toBeNull();
    expect(namePattern('just text')).toBeNull();
    // Regex characters in the pattern are literal.
    expect(namePattern('[{track}] {title}')?.('[02] B.ogg')).toEqual({ track: 2, title: 'B' });
  });
});

describe('a file name from tags', () => {
  it('follows the naming templates and keeps the extension', () => {
    expect(renamed('old/name.MP3', V, templates)).toBe('A/Album/03 - Song.MP3');
    expect(renamed('x.flac', { ...V, album: '', track: null }, templates)).toBe(
      'A/Singles/Song.flac',
    );
  });
  it('is null when the file is already there, letter case aside', () => {
    expect(renamed('a/album/03 - song.mp3', V, templates)).toBeNull();
  });
  it('sanitizes hostile values like filing does', () => {
    expect(renamed('x.mp3', { ...V, title: '../../etc/passwd', album: '' }, templates)).toBe(
      'A/Singles/_._.._etc_passwd.mp3', // a leading dot would hide it
    );
  });
});

describe('values and changes', () => {
  it('parses typed text per field', () => {
    expect(parse('artists', ' A ;B;; ')).toEqual(['A', 'B']);
    expect(parse('track', '07')).toBe(7);
    expect(parse('track', '')).toBeNull();
    expect(parse('year', 'soon')).toBeUndefined();
    expect(parse('title', ' a\u0000b ')).toBe('ab');
  });
  it('lists only the fields that differ', () => {
    expect(changes(V, { ...V, title: 'New', genres: ['Rock'] })).toEqual({ title: 'New' });
    expect(show('artists', V)).toBe('A; B');
  });
});
