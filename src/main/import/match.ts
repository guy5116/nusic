// Matching imported entries against the library only (phase-3 §3.1, matching.md §1 step 1). This
// is the seam 3.2's matcher replaces: it adds ISRC-led search, candidates and scoring for what is
// not owned (ADR-152). An entry is owned when a present library track has its path, its ISRC or
// its MusicBrainz recording ID, or the same normalized title (matching.md §2) and at least one
// shared artist, with lengths within 3 s when both are known. Nothing here opens a path or a URL
// (security.md threat 19): they are only compared with the paths of tracks the library knows.
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import type { ImportItem } from '../../shared/playlist-import';
import { normalize, splitArtists } from '../library/text';

/** matching.md §1: lengths may differ this much and still be the same recording. */
export const DURATION_TOLERANCE_MS = 3000;

/** Lowercase words without diacritics or punctuation; quotes vanish ("don’t" = "dont"). */
export const words = (s: string): string =>
  normalize(s.normalize('NFKC'))
    .replace(/['‘’‚‛′`´"“”„‟″]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Bracket and dash-suffix contents that say nothing about the recording (matching.md §2 step 3). */
const NOISE =
  /^(?:official(?: music)?(?: video| audio)?|(?:official )?(?:lyric|lyrics)(?: video)?|audio|video|music video|visuali[sz]er|hd|hq|4k|mv|explicit|clean|(?:\d{4} )?(?:digital(?:ly)? )?remaster(?:ed)?(?: \d{4})?(?: version| edition)?)$/u;
const FEAT = /^\s*(?:feat\.?|ft\.?|featuring|with)\s+(.+)$/iu;
const BRACKETS = /\(([^()]*)\)|\[([^[\]]*)\]/gu;
const SUFFIX = /^(.*\S)\s+[-–—]\s+(.+)$/u;

/**
 * The title as compared: noise brackets and suffixes dropped, featured artists pulled out, every
 * other segment kept, so "Song (Live)" and "Song - Part 2" stay different songs from "Song".
 */
export function titleKey(title: string): { key: string; featured: string[] } {
  const featured: string[] = [];
  /** A segment's text, or '' when it is noise or names featured artists. */
  const keep = (segment: string): string => {
    const feat = FEAT.exec(segment);
    if (feat?.[1]) {
      featured.push(...artistKeys([feat[1]]));
      return '';
    }
    return NOISE.test(words(segment)) ? '' : ` ${segment} `;
  };
  let base = title.replace(BRACKETS, (_, round?: string, square?: string) =>
    keep(round ?? square ?? ''),
  );
  const suffix = SUFFIX.exec(base);
  if (suffix?.[1] && suffix[2]) base = `${suffix[1]}${keep(suffix[2])}`;
  return { key: words(base) || words(title), featured: featured.filter(Boolean) };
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

/** Reads every present track in chunks, yielding between them so main stays responsive. */
export async function loadIndex(
  db: Database.Database,
  pause: () => Promise<void> = () => new Promise((r) => setImmediate(r)),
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
  for (let last = 0; ;) {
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
