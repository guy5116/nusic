// Deterministic fake catalog: no real titles, artists or albums.
export interface Song {
  id: number;
  title: string;
  artist: string;
  album: string;
  duration: number; // seconds
  year: number;
  // Precomputed sort keys, like the `sort_key` columns in data-model.md (NFKD, no diacritics, lowercased).
  k: { title: string; artist: string; album: string };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SYL = [
  'ka',
  'lo',
  'mi',
  'ra',
  'ven',
  'tor',
  'sel',
  'an',
  'dru',
  'ish',
  'mo',
  'ne',
  'qua',
  'zé',
  'bø',
  'ül',
  'fen',
  'gar',
  'hi',
  'jo',
  'pex',
  'wyn',
  'cor',
  'dé',
];
const CJK = ['夜', '空', '海', '風', '光', '花', '雨', '星', '音', '心', '月', '道'];

export function sortKey(s: string): string {
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

export function generate(n: number, seed = 6): Song[] {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
  const word = (): string => {
    let w = '';
    for (let i = 0, len = 1 + Math.floor(rnd() * 3); i < len; i++) w += pick(SYL);
    return w.charAt(0).toUpperCase() + w.slice(1);
  };
  const phrase = (min: number, max: number): string =>
    rnd() < 0.04
      ? Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => pick(CJK)).join('')
      : Array.from({ length: min + Math.floor(rnd() * (max - min + 1)) }, word).join(' ');

  const artists = Array.from({ length: Math.ceil(n / 25) }, () => phrase(1, 2));
  const songs: Song[] = [];
  let id = 1;
  while (songs.length < n) {
    const artist = pick(artists);
    const album = phrase(1, 3);
    const year = 1960 + Math.floor(rnd() * 66);
    for (let t = 0, tracks = 6 + Math.floor(rnd() * 9); t < tracks && songs.length < n; t++) {
      const title = phrase(1, 4);
      songs.push({
        id: id++,
        title,
        artist,
        album,
        duration: 90 + Math.floor(rnd() * 420),
        year,
        k: { title: sortKey(title), artist: sortKey(artist), album: sortKey(album) },
      });
    }
  }
  return songs;
}

export type ColumnId =
  | 'title'
  | 'artist'
  | 'album'
  | 'duration'
  | 'year'
  // Extra columns (cols=10) derived from the id, to measure per-column collection cost.
  | 'genre'
  | 'track'
  | 'plays'
  | 'rating'
  | 'added';
export const BASE_COLUMNS: readonly ColumnId[] = ['title', 'artist', 'album', 'duration', 'year'];
const GENRES = ['Ambient', 'Folk', 'Jazz', 'Electronic', 'Rock', 'Classical', 'Hip-hop', 'Pop'];
export function extraText(s: Song, c: ColumnId): string {
  switch (c) {
    case 'genre':
      return GENRES[s.id % GENRES.length] as string;
    case 'track':
      return String((s.id % 14) + 1);
    case 'plays':
      return String((s.id * 37) % 211);
    case 'rating':
      return '★'.repeat(s.id % 6);
    default:
      return new Date(1.6e12 + s.id * 3.6e6).toISOString().slice(0, 10);
  }
}

export function sortSongs(rows: readonly Song[], column: ColumnId, descending: boolean): Song[] {
  const dir = descending ? -1 : 1;
  const out = rows.slice();
  if (!BASE_COLUMNS.includes(column)) {
    out.sort((a, b) => (a.id - b.id) * dir);
  } else if (column === 'duration' || column === 'year') {
    out.sort((a, b) => (a[column] - b[column] || a.id - b.id) * dir);
  } else {
    out.sort((a, b) => {
      const x = a.k[column as 'title'];
      const y = b.k[column as 'title'];
      return (x < y ? -1 : x > y ? 1 : a.id - b.id) * dir;
    });
  }
  return out;
}

export const fmtDuration = (s: number): string =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
