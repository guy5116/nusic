// Local-library matching (phase-3 §3.1, matching.md §1 step 1 and §2), including the traps of
// matching.md §7 that apply before any search: words that are variant markers inside a base
// title or an artist's name, versions, a remaster's few seconds, same title by another artist.
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ImportItem } from '../../shared/playlist-import';
import { addToIndex, localPath, matchLocal, newIndex, titleKey, type IndexRow } from './match';

const ROOT = resolve('/music');
let nextId = 1;
const track = (
  title: string,
  artists: string[],
  seconds: number | null,
  more: Partial<IndexRow> = {},
): IndexRow => {
  const id = nextId++;
  return {
    id,
    title,
    durationMs: seconds === null ? null : seconds * 1000,
    isrc: null,
    mbid: null,
    root: ROOT,
    relPath: `a/${String(id)}.mp3`,
    artists: artists.join('\u001f'),
    ...more,
  };
};
const entry = (
  title: string,
  artists: string[],
  seconds: number | null = null,
  more: Partial<ImportItem> = {},
): ImportItem => ({
  title,
  artists,
  album: null,
  durationMs: seconds === null ? null : seconds * 1000,
  isrc: null,
  mbid: null,
  location: null,
  ...more,
});

describe('titleKey', () => {
  it.each([
    ['Song (Official Video)', 'song'],
    ['Song [Official Audio]', 'song'],
    ['Song - Remastered 2011', 'song'],
    ['Song - 2011 Remaster', 'song'],
    ['Song (2009 Remastered Version)', 'song'],
    ['Song (Remastered)', 'song'],
    ['Song (Explicit)', 'song'],
    ['Song (Live)', 'song live'],
    ['Song - Live at the Hall', 'song live at the hall'],
    ['Song - Part 2', 'song part 2'],
    ['Song (Acoustic Version)', 'song acoustic version'],
    ['Dancing with Myself', 'dancing with myself'],
    ['Live and Let Die', 'live and let die'],
    ['Live Forever', 'live forever'],
    ['Don’t Stop', 'dont stop'],
    ["Don't Stop", 'dont stop'],
    ['Café del Mar', 'cafe del mar'],
    ['ＳＯＮＧ', 'song'],
  ])('%s → %s', (title, key) => {
    expect(titleKey(title).key).toBe(key);
  });

  it('pulls featured artists out of brackets and suffixes', () => {
    expect(titleKey('Song (feat. Low Tide & Kite Club)')).toEqual({
      key: 'song',
      featured: ['low tide', 'kite club'],
    });
    expect(titleKey('Song - ft. Marigold')).toEqual({ key: 'song', featured: ['marigold'] });
    expect(titleKey('Song (with North Atlas)')).toEqual({ key: 'song', featured: ['north atlas'] });
  });
});

describe('matchLocal', () => {
  const index = newIndex();
  const rows = {
    dancing: track('Dancing with Myself', ['The Static'], 200),
    liveAndLetDie: track('Live and Let Die', ['Kite Club'], 180),
    song: track('Paper Orbit', ['Little Mix'], 200),
    songLive: track('Paper Orbit (Live)', ['Little Mix'], 260),
    otherArtist: track('Paper Orbit', ['Dune Sisters'], 150),
    remaster: track('Golden River - 2011 Remaster', ['Low Tide'], 203),
    feat: track('Hollow Engine (feat. Marigold)', ['North Atlas'], 190),
    noLength: track('Neon Garden', ['Kite Club'], null),
    isrc: track('Something Else', ['Nobody'], 100, { isrc: 'ZZNUS2600001' }),
    mbid: track('Another', ['Nobody'], 100, { mbid: '0f0b9a5a-9b8e-4c1e-8d8f-1c2b3a4d5e6f' }),
    intro: track('Intro', ['Low Tide'], 60),
  };
  for (const r of Object.values(rows)) addToIndex(index, r);

  it('needs the same title and a shared artist', () => {
    expect(matchLocal(index, entry('Dancing with Myself', ['The Static'], 201))).toBe(
      rows.dancing.id,
    );
    expect(matchLocal(index, entry('Dancing With Myself', ['the static']))).toBe(rows.dancing.id);
    expect(matchLocal(index, entry('Dancing with Myself', ['Kite Club'], 200))).toBeNull();
    expect(matchLocal(index, entry('Live and Let Die', ['Kite Club'], 180))).toBe(
      rows.liveAndLetDie.id,
    );
  });

  it('tells the same title by two artists apart', () => {
    expect(matchLocal(index, entry('Paper Orbit', ['Dune Sisters']))).toBe(rows.otherArtist.id);
    expect(matchLocal(index, entry('Paper Orbit', ['Little Mix']))).toBe(rows.song.id);
  });

  it('never takes a live version for the studio track, or the other way round', () => {
    expect(matchLocal(index, entry('Paper Orbit - Live', ['Little Mix'], 260))).toBe(
      rows.songLive.id,
    );
    expect(matchLocal(index, entry('Paper Orbit (Acoustic)', ['Little Mix']))).toBeNull();
    expect(matchLocal(index, entry('Live and Let Die (Live)', ['Kite Club']))).toBeNull();
  });

  it('allows a remaster 3 s longer, not 4 s', () => {
    expect(matchLocal(index, entry('Golden River', ['Low Tide'], 200))).toBe(rows.remaster.id);
    expect(matchLocal(index, entry('Golden River (Remastered 2011)', ['Low Tide'], 206))).toBe(
      rows.remaster.id,
    );
    expect(matchLocal(index, entry('Golden River', ['Low Tide'], 199))).toBeNull();
  });

  it('checks lengths only when both are known', () => {
    expect(matchLocal(index, entry('Neon Garden', ['Kite Club'], 999))).toBe(rows.noLength.id);
    expect(matchLocal(index, entry('Paper Orbit', ['Little Mix'], null))).toBe(rows.song.id);
  });

  it('finds featured artists in the title or the artist field', () => {
    expect(matchLocal(index, entry('Hollow Engine', ['North Atlas feat. Marigold']))).toBe(
      rows.feat.id,
    );
    expect(matchLocal(index, entry('Hollow Engine (feat. North Atlas)', ['Marigold']))).toBe(
      rows.feat.id,
    );
    expect(matchLocal(index, entry('Hollow Engine', ['Marigold & Kite Club']))).toBe(rows.feat.id);
  });

  it('never matches a title alone', () => {
    expect(matchLocal(index, entry('Intro', []))).toBeNull();
  });

  it('a romanized title does not match a native-script one', () => {
    const own = newIndex();
    addToIndex(own, track('アイドル', ['YOASOBI'], 213));
    expect(matchLocal(own, entry('Idol', ['YOASOBI'], 213))).toBeNull();
    expect(matchLocal(own, entry('アイドル', ['YOASOBI'], 213))).not.toBeNull();
  });

  it('matches by ISRC, MusicBrainz recording or library path first', () => {
    expect(matchLocal(index, entry('x', [], null, { isrc: 'ZZNUS2600001' }))).toBe(rows.isrc.id);
    expect(matchLocal(index, entry('x', [], null, { mbid: rows.mbid.mbid }))).toBe(rows.mbid.id);
    const file = join(ROOT, rows.intro.relPath);
    expect(matchLocal(index, entry('', [], null, { location: file }))).toBe(rows.intro.id);
    expect(matchLocal(index, entry('', [], null, { location: pathToFileURL(file).href }))).toBe(
      rows.intro.id,
    );
    expect(
      matchLocal(index, entry('', [], null, { location: 'https://example.com/a/11.mp3' })),
    ).toBeNull();
  });
});

describe('localPath', () => {
  it('resolves relative paths against the playlist folder, as text', () => {
    const folder = resolve('/lists/mine');
    expect(localPath('../Music/a.mp3', folder)).toBe(resolve('/lists/Music/a.mp3'));
    expect(localPath('../../../../etc/passwd', folder)).toBe(resolve('/etc/passwd'));
    expect(localPath('a.mp3', null)).toBeNull();
    expect(localPath('https://example.com/a.mp3', folder)).toBeNull();
    expect(localPath('file://%zz', folder)).toBeNull();
  });
});
