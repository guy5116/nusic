import { describe, expect, it } from 'vitest';
import { cleanTitle, trackInfo } from './metadata';

describe('trackInfo (phase-2 §2.4 step 2)', () => {
  it('prefers structured fields', () => {
    expect(
      trackInfo({
        id: 'x',
        title: 'Band - Song (Official Video)',
        track: 'Song',
        artists: ['A', 'B'],
        album: 'Record',
        album_artists: ['A'],
        track_number: 4,
        disc_number: 2,
        genres: ['Pop', 'Rock'],
        release_date: '20190302',
      }),
    ).toEqual({
      title: 'Song',
      artists: ['A', 'B'],
      album: 'Record',
      albumArtists: ['A'],
      track: 4,
      trackTotal: null,
      disc: 2,
      discTotal: null,
      year: 2019,
      genres: ['Pop', 'Rock'],
    });
    // The joined `artist` splits like the scanner splits tags.
    expect(trackInfo({ id: 'x', track: 'S', artist: 'A feat. B & C' }).artists).toEqual([
      'A',
      'B',
      'C',
    ]);
  });

  it('parses "Artist - Title" and strips the noise around it', () => {
    const r = trackInfo({
      id: 'x',
      title: 'Daft Band – One More Song [Official Music Video] (feat. Guest & Other) HD',
      channel: 'Some Label',
    });
    expect([r.title, r.artists]).toEqual(['One More Song', ['Daft Band', 'Guest', 'Other']]);
    expect(r.album).toBeNull();
    expect(trackInfo({ id: 'x', title: 'Song (Lyrics)', uploader: 'U' })).toMatchObject({
      title: 'Song',
      artists: ['U'],
    });
  });

  it('takes a "- Topic" channel as the artist and keeps dashes in its titles', () => {
    expect(
      trackInfo({ id: 'x', title: 'Intro - Live', channel: 'Band - Topic', uploader: 'u' }),
    ).toMatchObject({ title: 'Intro - Live', artists: ['Band'] });
  });

  it('keeps brackets that are part of the title, and never leaves it empty', () => {
    expect(cleanTitle('Song (Remix) [Live at Home] (Official Audio)')).toEqual({
      title: 'Song (Remix) [Live at Home]',
      featured: [],
    });
    expect(cleanTitle('(Official Video)').title).toBe('(Official Video)');
    expect(trackInfo({ id: 'id1' })).toMatchObject({ title: 'id1', artists: [] });
  });

  it('cleans every value as tag text, and refuses nonsense numbers', () => {
    const r = trackInfo({
      id: 'x',
      track: 'T\u0000itle\n',
      artists: ['A\u0007', ''],
      track_number: 0,
      release_year: 99999,
    });
    expect(r).toMatchObject({ title: 'Title', artists: ['A'], track: null, year: null });
  });
});
