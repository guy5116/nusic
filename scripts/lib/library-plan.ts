// What the generated library contains (testing.md §5), without the files: deterministic albums
// and tracks with realistic variety. gen-library.ts writes them as tagged MP3s; tests that need a
// large library in SQLite feed the same plan straight to the repository.
import type { ScanRecord } from '../../src/shared/scanner-protocol';
import type { Id3Tags } from './id3';

const words = [
  'Neon',
  'Velvet',
  'Midnight',
  'Paper',
  'Golden',
  'Static',
  'Ocean',
  'Glass',
  'Ember',
  'Hollow',
  'Signal',
  'Northern',
  'Quiet',
  'Electric',
  'Silver',
  'Wild',
  'Distant',
  'Fading',
  'Lucid',
  'Copper',
];
const nouns = [
  'Hearts',
  'Lights',
  'Rivers',
  'Dreams',
  'Machines',
  'Gardens',
  'Echoes',
  'Skies',
  'Streets',
  'Ghosts',
  'Waves',
  'Mirrors',
  'Fires',
  'Stars',
  'Roads',
];
const intl = [
  '東京の夜',
  '夜明けのうた',
  '사랑의 노래',
  '星空',
  'Звёздная ночь',
  'Белые ночи',
  'ليالي القاهرة',
  'قمر',
  'Café Société',
  'Über den Wolken',
  'Niño del Mar',
];
const genres = [
  'Rock',
  'Electronic',
  'Jazz',
  'Hip-Hop',
  'Ambient',
  'Pop',
  'Classical',
  'Folk',
  'Metal',
  'Soul',
  'J-Pop',
  'K-Pop',
];

export interface PlannedTrack {
  /** File name inside the album folder. */
  file: string;
  /** Tags as written; the cover is the album's (`PlannedAlbum.withCover`). */
  tags: Omit<Id3Tags, 'cover'>;
  /** Which audio body: the track lasts `body + 1` seconds. */
  body: number;
}

export interface PlannedAlbum {
  no: number;
  /** Folder name, `album-00001`. */
  dir: string;
  /** The album's first track carries a cover. */
  withCover: boolean;
  tracks: PlannedTrack[];
}

/** Audio bodies of 1–4 s. */
export const BODY_COUNT = 4;

/** `count` tracks in albums; the same seed always gives the same library. */
export function planLibrary(count: number, seed = 1): PlannedAlbum[] {
  // Deterministic PRNG (mulberry32) so runs are reproducible.
  let s = seed >>> 0;
  const rand = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const phrase = (): string => (rand() < 0.08 ? pick(intl) : `${pick(words)} ${pick(nouns)}`);

  const artistCount = Math.max(5, Math.round(count / 40));
  const artists = Array.from(
    { length: artistCount },
    (_, i) =>
      (i % 17 === 3 ? pick(intl) : `The ${pick(words)} ${pick(nouns)}`) +
      (i % 5 === 0 ? '' : ` ${String(i)}`),
  );

  const albums: PlannedAlbum[] = [];
  let written = 0;
  while (written < count) {
    const no = albums.length + 1;
    const isCompilation = rand() < 0.06;
    const albumArtist = isCompilation ? 'Various Artists' : pick(artists);
    const album = rand() < 0.03 ? '' : `${phrase()}${rand() < 0.1 ? ' (Deluxe Edition)' : ''}`;
    const discs = rand() < 0.08 ? 2 : 1;
    const perDisc = 6 + Math.floor(rand() * 10);
    const year = String(1965 + Math.floor(rand() * 60));
    const genre = pick(genres);
    const withCover = rand() < 0.7;
    const tracks: PlannedTrack[] = [];
    for (let d = 1; d <= discs && written < count; d++) {
      for (let t = 1; t <= perDisc && written < count; t++) {
        const trackArtist = isCompilation ? pick(artists) : albumArtist;
        const feat = rand() < 0.1 ? ` feat. ${pick(artists)}` : '';
        const missingTags = rand() < 0.02;
        const title = rand() < 0.03 ? 'Intro' : phrase(); // duplicate titles across albums
        const tags = missingTags
          ? {}
          : {
              title,
              artist: trackArtist + feat,
              album,
              albumArtist: isCompilation || rand() < 0.5 ? albumArtist : '',
              track: `${String(t)}/${String(perDisc)}`,
              disc: `${String(d)}/${String(discs)}`,
              year,
              genre,
              compilation: isCompilation,
            };
        const body = Math.floor(rand() * BODY_COUNT);
        tracks.push({ file: `${String(d)}-${String(t).padStart(2, '0')}.mp3`, tags, body });
        written++;
      }
    }
    albums.push({ no, dir: `album-${String(no).padStart(5, '0')}`, withCover, tracks });
  }
  return albums;
}

const pair = (s: string | undefined): [number | null, number | null] => {
  const [a, b] = (s ?? '').split('/').map((x) => (x === '' ? null : Number(x)));
  return [a ?? null, b ?? null];
};

/** The plan as scan pass 1 reports it, for tests that need a big library without the files. */
export function planRecords(albums: readonly PlannedAlbum[]): ScanRecord[] {
  let n = 0;
  return albums.flatMap((album) =>
    album.tracks.map(({ file, tags: t, body }): ScanRecord => {
      const [trackNo, trackTotal] = pair(t.track);
      const [discNo, discTotal] = pair(t.disc);
      return {
        rel: `${album.dir}/${file}`,
        size: 10_000 + 4 * n++ + body, // unique, like real files: move detection keys on size
        mtimeMs: 1_700_000_000_000,
        error: null,
        tags: {
          durationMs: (body + 1) * 1000,
          container: 'MPEG',
          codec: 'MPEG 2 Layer 3',
          bitrate: 16_000,
          sampleRate: 22_050,
          channels: 1,
          title: t.title ?? null,
          titleSort: null,
          artist: t.artist ?? null,
          artists: [],
          artistSort: null,
          albumArtist: t.albumArtist || null,
          album: t.album || null,
          trackNo,
          trackTotal,
          discNo,
          discTotal,
          year: t.year ? Number(t.year) : null,
          genres: t.genre ? [t.genre] : [],
          compilation: t.compilation ?? false,
          isrc: null,
          mbRecordingId: null,
          mbReleaseId: null,
          mbReleaseGroupId: null,
          rgTrackGain: null,
          rgTrackPeak: null,
          rgAlbumGain: null,
          rgAlbumPeak: null,
          remixers: [],
          hasLyrics: false,
          hasSyncedLyrics: false,
        },
      };
    }),
  );
}
