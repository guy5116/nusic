// Tags for a download from what yt-dlp reports (phase-2 §2.4 step 2). Structured fields come
// first: YouTube Music songs, Bandcamp and others give `track`, `artists`, `album` and numbers.
// Otherwise the title is parsed: "Artist - Title", bracketed noise such as "(Official Video)"
// dropped, featured artists pulled from brackets, and a "<name> - Topic" channel taken as the
// artist. Every value is tag text: NFC, no controls, bounded (src/shared/sanitize.ts).
import { splitArtists } from '../library/text';
import { tagText } from '../../shared/sanitize';
import type { Done } from './ytdlp';

export interface TrackInfo {
  title: string;
  /** Primary first, then featured; never empty strings. */
  artists: string[];
  album: string | null;
  albumArtists: string[];
  track: number | null;
  disc: number | null;
  year: number | null;
  genres: string[];
}

/** Bracket contents that are noise, once "official" and spare spaces are gone. */
const NOISE = new Set([
  '',
  'video',
  'music video',
  'audio',
  'audio only',
  'full audio',
  'lyrics',
  'lyric',
  'lyric video',
  'lyrics video',
  'with lyrics',
  'visualizer',
  'visualiser',
  'hd',
  'hq',
  '4k',
  'mv',
  'm/v',
  'video clip',
  'clip',
]);
const BRACKETS = /\s*(?:\(([^()]*)\)|\[([^[\]]*)\])/gu;
const FEAT = /^(?:feat\.?|ft\.?|featuring)\s+(.+)$/iu;
/** Bare quality marks at the end of a title. Upper case only: "Mv" may be a word. */
const TRAILING = /\s+(?:HD|HQ|4K|MV)$/u;
const SEPARATOR = /\s+[-–—]{1,2}\s+/u;
const TOPIC = /^(.+) - Topic$/u;

const names = (s: string): string[] => splitArtists(s).map((c) => c.name);

function addUnique(into: string[], more: string[]): string[] {
  const seen = new Set(into.map((n) => n.toLowerCase()));
  for (const n of more)
    if (n !== '' && !seen.has(n.toLowerCase())) {
      seen.add(n.toLowerCase());
      into.push(n);
    }
  return into;
}

/** A title without its noise, and the featured artists its brackets named. */
export function cleanTitle(raw: string): { title: string; featured: string[] } {
  const featured: string[] = [];
  let title = raw.replace(BRACKETS, (whole, round?: string, square?: string) => {
    const inner = (round ?? square ?? '').trim();
    const feat = FEAT.exec(inner);
    if (feat?.[1]) {
      featured.push(...names(feat[1]));
      return '';
    }
    const key = inner
      .toLowerCase()
      .replace(/\bofficial\b/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
    return NOISE.has(key) ? '' : whole;
  });
  title = title.replace(TRAILING, '').replace(/\s+/gu, ' ').trim();
  return { title: title || raw.trim(), featured };
}

const list = (xs: readonly string[] | null | undefined): string[] =>
  (xs ?? []).map((x) => tagText(x, 500)).filter((x) => x !== '');
const count = (n: number | null | undefined): number | null =>
  n != null && Number.isInteger(n) && n > 0 && n < 10_000 ? n : null;

function yearOf(d: Partial<Done>): number | null {
  const y = d.release_year ?? Number(/^(\d{4})/u.exec(d.release_date ?? '')?.[1] ?? NaN);
  return Number.isInteger(y) && y >= 1000 && y <= 9999 ? y : null;
}

/** Takes NUSIC_DONE's fields, or resolve's (fewer) for the guards before download. */
export function trackInfo(d: Pick<Done, 'id'> & Partial<Done>): TrackInfo {
  const topic = TOPIC.exec(d.channel ?? '')?.[1];
  const given = list(d.artists).length > 0 ? list(d.artists) : d.artist ? names(d.artist) : [];
  const fallback = topic ?? d.channel ?? d.uploader ?? '';
  let title: string;
  let artists: string[];
  if (d.track) {
    title = d.track;
    artists = given.length > 0 ? given : [fallback];
  } else {
    const cleaned = cleanTitle(d.title ?? d.id);
    // A Topic channel's titles are song titles; a dash in them is part of the name.
    const split = topic ? null : SEPARATOR.exec(cleaned.title);
    const left = split ? cleaned.title.slice(0, split.index).trim() : '';
    const right = split ? cleaned.title.slice(split.index + split[0].length).trim() : '';
    if (left && right) {
      title = right;
      artists = given.length > 0 ? given : names(left);
    } else {
      title = cleaned.title;
      artists = given.length > 0 ? given : [fallback];
    }
    addUnique(artists, cleaned.featured);
  }
  return {
    title: tagText(title) || tagText(d.id),
    artists: addUnique(
      [],
      artists.map((a) => tagText(a, 500)),
    ),
    album: d.album ? tagText(d.album) || null : null,
    albumArtists: list(d.album_artists).length
      ? list(d.album_artists)
      : d.album_artist
        ? [tagText(d.album_artist, 500)].filter(Boolean)
        : [],
    track: count(d.track_number),
    disc: count(d.disc_number),
    year: yearOf(d),
    genres: list(d.genres).length ? list(d.genres) : d.genre ? [tagText(d.genre, 500)] : [],
  };
}
