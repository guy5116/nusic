// Matching imported entries against the library (phase-3 §3.1, matching.md §1 step 1) and the
// title rules every matcher shares (matching.md §2). 3.2's matcher (matcher.ts) searches for what
// is not owned; Find music (candidates.ts) reads the same variant markers. An entry is owned when
// a present library track has its path, its ISRC or its MusicBrainz recording ID, or the same
// normalized title and at least one shared artist, with lengths within 3 s when both are known.
// Nothing here opens a path or a URL (security.md threat 19): they are only compared with the
// paths of tracks the library knows.
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import type { ImportItem } from '../../shared/playlist-import';
import { normalize, splitArtists } from '../library/text';

/** matching.md §1: lengths may differ this much and still be the same recording. */
export const DURATION_TOLERANCE_MS = 3000;

/** NFKC with one kind of dash and quote (matching.md §2 step 1). */
const unify = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[‐-―−]/gu, '-')
    .replace(/[‘’‚‛′`´]/gu, "'")
    .replace(/[“”„‟″]/gu, '"');

/** Lowercase words without diacritics or punctuation; quotes vanish ("don’t" = "dont"). */
export const words = (s: string): string =>
  normalize(unify(s))
    .replace(/['"]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Whether `phrase` appears in `text` as whole words. */
export const hasWords = (text: string, phrase: string): boolean => {
  const p = words(phrase);
  return p !== '' && ` ${words(text)} `.includes(` ${p} `);
};

/** Words that say nothing about the recording (matching.md §2 step 3). */
const NOISE = new Set([
  'official',
  'music',
  'video',
  'audio',
  'lyric',
  'lyrics',
  'visualizer',
  'visualiser',
  'hd',
  'hq',
  '4k',
  'mv',
  'explicit',
  'clean',
  'remaster',
  'remastered',
  'digital',
  'digitally',
  'version',
  'edition',
]);
/** A segment made only of noise words: "Official Video HD", "2011 Remaster", "Explicit". */
function isNoise(segment: string): boolean {
  const ws = words(segment).split(' ').filter(Boolean);
  const remaster = ws.some((w) => w.startsWith('remaster'));
  return ws.length > 0 && ws.every((w) => NOISE.has(w) || (remaster && /^\d{4}$/u.test(w)));
}

/** Versions that are another recording (cover…slowed) or another cut (matching.md §2 step 3). */
export const HARD_MARKERS = ['cover', 'karaoke', 'nightcore', '8d', 'sped up', 'slowed'];
/** "radio edit" is found as "edit". */
export const SOFT_MARKERS = [
  'live',
  'acoustic',
  'remix',
  'mix',
  'edit',
  'version',
  'instrumental',
  'reverb',
  'demo',
  'unplugged',
  'extended',
];
const MARKERS = [...HARD_MARKERS, ...SOFT_MARKERS];

const FEAT = /^(?:feat\.?|ft\.?|featuring|with)\s+(.+)$/iu;
/** An unbracketed "ft." at the end of a title; "with" there is part of the title. */
const TRAILING_FEAT = /\s(?:feat\.?|ft\.|featuring)\s+(.+)$/iu;
const SEP = /\s+-\s+/u;
/** A bracketed segment, innermost first; a title cut short may leave the last one open. */
const BRACKET = /\(([^()]*)(?:\)|$)|\[([^[\]]*)(?:\]|$)|【([^【】]*)(?:】|$)/gu;

/** Featured names as words: "A & B", "A, B", "A and B". */
const featuredNames = (text: string): string[] =>
  splitArtists(text)
    .flatMap((c) => c.name.split(/\s+and\s+/iu))
    .map(words)
    .filter(Boolean);

/** Whether `text` is, or credits, one of `artists` ("A & B - Song" names B). */
const names = (text = '', artists: readonly string[]): boolean => {
  const of = (x: string): string[] => [words(x), ...featuredNames(x)];
  const known = new Set(artists.flatMap(of));
  return of(text).some((n) => n !== '' && known.has(n));
};

/** A title taken apart (matching.md §2). */
export interface TitleParts {
  /** The base title as words: brackets and dash suffixes taken out, never read for markers. */
  base: string;
  /** Segments that are neither noise nor featured artists, as words, in order. */
  kept: string[];
  /** Variant markers the segments carry, in the order of MARKERS. */
  variants: string[];
  /** Featured artists, as words. */
  featured: string[];
}

/**
 * Takes a title apart (matching.md §2 steps 1–4): only bracketed segments and dash suffixes are
 * read for noise, featured artists and variant markers, so "Dancing with Myself", "Live and Let
 * Die" and an artist named "Little Mix" are never misread. A video's "Artist - Title" prefix
 * (§2 step 4) is dropped first: with `prefix` 'any' always, with a list of names when it names
 * one of them; 'none' keeps it (a source title, an art track).
 */
export function parseTitle(
  title: string,
  prefix: 'none' | 'any' | readonly string[] = 'none',
): TitleParts {
  const segments: string[] = [];
  let rest = unify(title);
  for (let prev = ''; prev !== rest;) {
    prev = rest;
    rest = rest.replace(BRACKET, (_m, a?: string, b?: string, c?: string) => {
      segments.push(a ?? b ?? c ?? '');
      return ' ';
    });
  }
  let parts = rest.split(SEP);
  if (parts.length > 1 && (prefix === 'any' || (prefix !== 'none' && names(parts[0], prefix))))
    parts = parts.slice(1);
  let base = parts[0] ?? '';
  segments.push(...parts.slice(1));
  const featured: string[] = [];
  const trailing = TRAILING_FEAT.exec(base);
  if (trailing?.[1]) {
    featured.push(...featuredNames(trailing[1]));
    base = base.slice(0, trailing.index);
  }
  const kept: string[] = [];
  const found = new Set<string>();
  for (const s of segments.flatMap((x) => x.split(SEP))) {
    const feat = FEAT.exec(s.trim());
    if (feat?.[1]) featured.push(...featuredNames(feat[1]));
    else if (!isNoise(s) && words(s) !== '') {
      kept.push(words(s));
      for (const m of MARKERS) if (hasWords(s, m)) found.add(m);
    }
  }
  return {
    // A title all in brackets ("(Intro)") is its own segments; all noise, its own words.
    base: words(base) || kept.join(' ') || words(title),
    kept,
    variants: MARKERS.filter((m) => found.has(m)),
    featured,
  };
}

/**
 * The title as the library check compares it: noise and featured artists dropped, every other
 * segment kept, so "Song (Live)" and "Song - Part 2" stay different songs from "Song".
 */
export function titleKey(title: string): { key: string; featured: string[] } {
  const p = parseTitle(title);
  return {
    key: [p.base, ...p.kept].filter(Boolean).join(' ') || words(title),
    featured: p.featured,
  };
}

/** Every artist an entry names, split ("A & B", "A feat. B") and normalized. */
export function artistKeys(names: readonly string[]): string[] {
  return names.flatMap((n) => splitArtists(n).map((c) => words(c.name))).filter(Boolean);
}

/** A path as compared: absolute, and case-folded where the file system ignores case. */
const pathKey = (p: string): string =>
  process.platform === 'win32' || process.platform === 'darwin'
    ? resolve(p).toLowerCase()
    : resolve(p);

/**
 * A playlist entry's location as an absolute path, if it is one: a `file:` URL, an absolute
 * path, or one relative to the playlist file's folder. Other URLs are not paths. Text only.
 */
export function localPath(location: string | null, folder: string | null): string | null {
  if (!location) return null;
  if (/^file:/iu.test(location)) {
    try {
      return fileURLToPath(location);
    } catch {
      return null;
    }
  }
  if (/^[a-z][a-z0-9+.-]+:\/\//iu.test(location)) return null;
  if (isAbsolute(location)) return resolve(location);
  return folder ? resolve(folder, location) : null;
}

interface Entry {
  id: number;
  artists: ReadonlySet<string>;
  durationMs: number | null;
}

/** What owned-ness is decided on, read once per run. */
export interface LibraryIndex {
  byTitle: Map<string, Entry[]>;
  byIsrc: Map<string, number>;
  byMbid: Map<string, number>;
  byPath: Map<string, number>;
}

/** A library track as the index takes it. */
export interface IndexRow {
  id: number;
  title: string;
  durationMs: number | null;
  isrc: string | null;
  mbid: string | null;
  root: string;
  relPath: string;
  /** Credited names joined by U+001F. */
  artists: string | null;
}

export const newIndex = (): LibraryIndex => ({
  byTitle: new Map(),
  byIsrc: new Map(),
  byMbid: new Map(),
  byPath: new Map(),
});

export function addToIndex(index: LibraryIndex, r: IndexRow): void {
  const { key, featured } = titleKey(r.title);
  const names = (r.artists ?? '').split('\u001f').map(words);
  const entry = { id: r.id, artists: new Set([...names, ...featured]), durationMs: r.durationMs };
  const same = index.byTitle.get(key);
  if (same) same.push(entry);
  else index.byTitle.set(key, [entry]);
  if (r.isrc) index.byIsrc.set(r.isrc.toUpperCase().replace(/-/gu, ''), r.id);
  if (r.mbid) index.byMbid.set(r.mbid.toLowerCase(), r.id);
  index.byPath.set(pathKey(join(r.root, r.relPath)), r.id);
}

/** Rows per query, so no single query on main gets near 16 ms (architecture.md §1). */
const CHUNK = 1000;

/**
 * Reads every present track (with an ID over `after`) in chunks, yielding between them so main
 * stays responsive.
 */
export async function loadIndex(
  db: Database.Database,
  pause: () => Promise<void> = () => new Promise((r) => setImmediate(r)),
  after = 0,
): Promise<LibraryIndex> {
  const index = newIndex();
  const page = db.prepare(
    `SELECT t.id, t.title, t.duration_ms AS durationMs, t.isrc, t.mb_recording_id AS mbid,
       r.path AS root, t.rel_path AS relPath,
       (SELECT group_concat(a.name, char(31)) FROM track_artists ta
          JOIN artists a ON a.id = ta.artist_id
        WHERE ta.track_id = t.id AND ta.role != 'remixer') AS artists
     FROM tracks t JOIN library_roots r ON r.id = t.root_id
     WHERE t.missing_since IS NULL AND t.id > ? ORDER BY t.id LIMIT ${String(CHUNK)}`,
  );
  for (let last = after; ;) {
    const rows = page.all(last) as IndexRow[];
    for (const r of rows) addToIndex(index, r);
    const end = rows.at(-1);
    if (!end || rows.length < CHUNK) break;
    last = end.id;
    await pause();
  }
  return index;
}

/** The library track an entry is, or null. `location` is already an absolute path or a URL. */
export function matchLocal(index: LibraryIndex, item: ImportItem): number | null {
  const path = localPath(item.location, null);
  const byPath = path === null ? undefined : index.byPath.get(pathKey(path));
  if (byPath !== undefined) return byPath;
  const byId =
    (item.isrc ? index.byIsrc.get(item.isrc) : undefined) ??
    (item.mbid ? index.byMbid.get(item.mbid) : undefined);
  if (byId !== undefined) return byId;
  const { key, featured } = titleKey(item.title);
  const artists = new Set([...artistKeys(item.artists), ...featured]);
  if (artists.size === 0) return null; // a title alone ("Intro") is not enough
  const known = item.durationMs;
  const fits = (index.byTitle.get(key) ?? []).filter(
    (e) =>
      [...artists].some((a) => e.artists.has(a)) &&
      (known === null ||
        e.durationMs === null ||
        Math.abs(e.durationMs - known) <= DURATION_TOLERANCE_MS),
  );
  const gap = (e: Entry): number =>
    known === null || e.durationMs === null ? 0 : Math.abs(e.durationMs - known);
  return fits.sort((a, b) => gap(a) - gap(b) || a.id - b.id)[0]?.id ?? null;
}
