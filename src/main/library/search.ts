// Library search (phase-1 §1.3, architecture.md §11): free text plus `artist:`, `album:`,
// `year:`, `genre:` and `lyrics:` filters, grouped into tracks, albums, artists and the songs whose
// lyrics hold the words (phase-4 §4.7, ADR-282). Words match by prefix in
// the diacritic-insensitive word index; a query with CJK, or one the word index finds nothing
// for, falls back to substrings in the trigram index (ADR-061).
import {
  SEARCH_GROUP,
  SEARCH_TRACKS,
  type AlbumRow,
  type ArtistRow,
  type LyricsHit,
  type SearchResult,
} from '../../shared/library';
import { ALBUM_COLUMNS, ALBUM_FROM, ALBUM_PRESENT, Browse } from './browse';
import { normalize } from './text';

export interface ParsedQuery {
  /** Free-text terms; a quoted phrase is one term. */
  terms: string[];
  artist: string[];
  album: string[];
  genre: string[];
  lyrics: string[];
  /** Inclusive range. */
  year: [number, number] | null;
}

const TOKEN = /(?:(artist|album|year|genre|lyrics):)?(?:"([^"]*)"?|(\S+))/giu;

export function parseQuery(q: string): ParsedQuery {
  const out: ParsedQuery = { terms: [], artist: [], album: [], genre: [], lyrics: [], year: null };
  for (const m of q.matchAll(TOKEN)) {
    const key = m[1]?.toLowerCase() as 'artist' | 'album' | 'year' | 'genre' | 'lyrics' | undefined;
    const value = (m[2] ?? m[3] ?? '').trim();
    // A filter still being typed (`artist:`) is ignored, not searched for.
    if (value === '' || (!key && /^(artist|album|year|genre|lyrics):$/i.test(value))) continue;
    if (key === 'year') {
      const y = /^(\d{1,4})(?:\s*(?:-|\.\.)\s*(\d{1,4}))?$/.exec(value);
      if (y) {
        const from = Number(y[1]);
        const to = Number(y[2] ?? y[1]);
        out.year = [Math.min(from, to), Math.max(from, to)];
      } else out.terms.push(value);
    } else if (key) out[key].push(value);
    else out.terms.push(value);
  }
  return out;
}

/** Han, kana, hangul and other scripts written without spaces. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const quote = (s: string): string => `"${s.replaceAll('"', '""')}"`;
/** Length in code points, as the trigram tokenizer counts. */
const chars = (s: string): number => Array.from(s).length;
/** Prefix match on every word of every term. */
const prefixes = (terms: readonly string[]): string =>
  terms
    .flatMap((t) => t.split(/\s+/))
    .filter((w) => w !== '')
    .map((w) => `${quote(w)}*`)
    .join(' ');
const likeTerm = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** Above this many matches, results come in index order instead of ranked (ranking is per match). */
const RANK_LIMIT = 5000;
const FTS_MATCH = 'SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH ?';

interface Clause {
  sql: string;
  params: unknown[];
}

export class Search extends Browse {
  /** `tracksOnly` skips the album, artist and lyrics groups (the LAN remote shows songs only). */
  search(query: string, tracksOnly = false): SearchResult {
    const q = parseQuery(query);
    const filters = this.filterClauses(q);
    if (q.terms.length === 0 && filters.length === 0)
      return { tracks: [], trackTotal: 0, albums: [], artists: [], lyrics: [] };

    // Free text: word prefixes first; substrings when the query is CJK, or when it has a term of
    // three or more characters and the prefixes find nothing.
    const hasText = q.terms.length > 0;
    let substring = hasText && CJK.test(q.terms.join(''));
    const textClause = (): Clause[] =>
      !hasText
        ? []
        : substring
          ? [this.substringClause(q.terms)]
          : [{ sql: `t.id IN (${FTS_MATCH})`, params: [prefixes(q.terms)] }];
    let where = [...filters, ...textClause()];
    let trackTotal = this.count(where);
    if (trackTotal === 0 && hasText && !substring && q.terms.some((t) => chars(t) >= 3)) {
      substring = true;
      where = [...filters, ...textClause()];
      trackTotal = this.count(where);
    }
    const tracks = trackTotal === 0 ? [] : this.trackIds(where, q, trackTotal, substring);
    if (tracksOnly) return { tracks, trackTotal, albums: [], artists: [], lyrics: [] };
    return {
      tracks,
      trackTotal,
      albums: this.albumGroup(q, filters, tracks, substring),
      artists: this.artistGroup(q, filters, tracks, substring),
      lyrics: this.lyricsGroup(q, filters),
    };
  }

  /**
   * Songs whose lyrics hold the words (free text and `lyrics:`), narrowed by the filters, with the
   * first line a word is on. Word prefixes only: lyrics have no substring index. The marks are
   * control characters, which stored lyrics never hold (tagText strips them).
   */
  private lyricsGroup(q: ParsedQuery, filters: readonly Clause[]): LyricsHit[] {
    const words = prefixes([...q.terms, ...q.lyrics]);
    if (words === '') return [];
    const w = this.where(filters);
    const rows = this.st(
      `SELECT t.id, highlight(lyrics_fts, 1, char(2), '') AS marked
       FROM lyrics_fts f JOIN tracks t ON t.id = f.rowid
       WHERE lyrics_fts MATCH ? AND ${w.sql} ORDER BY f.rank, t.id
       LIMIT ${String(SEARCH_GROUP)}`,
    ).all(words, ...w.params) as { id: number; marked: string }[];
    return rows.map(({ id, marked }) => {
      const lines = marked.split('\n');
      const line = lines.find((l) => l.includes('\u0002')) ?? lines[0] ?? '';
      return { id, line: line.replaceAll('\u0002', '') };
    });
  }

  /**
   * `artist:`, `album:`, `genre:` as column filters on the word index; `lyrics:` on the lyrics
   * index; `year:` on the table.
   */
  private filterClauses(q: ParsedQuery): Clause[] {
    const fts = (
      [
        ['artists', q.artist],
        ['album', q.album],
        ['genres', q.genre],
      ] as const
    )
      .filter(([, v]) => v.length > 0)
      .map(([col, v]) => `${col} : (${prefixes(v)})`);
    const out: Clause[] = [];
    if (fts.length > 0) out.push({ sql: `t.id IN (${FTS_MATCH})`, params: [fts.join(' AND ')] });
    if (q.lyrics.length > 0)
      out.push({
        sql: 't.id IN (SELECT rowid FROM lyrics_fts WHERE lyrics_fts MATCH ?)',
        params: [prefixes(q.lyrics)],
      });
    if (q.year) out.push({ sql: 't.year BETWEEN ? AND ?', params: q.year });
    return out;
  }

  /**
   * Trigram MATCH for terms of three or more characters. Shorter ones (CJK) are below trigram
   * length: one scan of the trigram table's text finds them, exactly (case-sensitive). The scan
   * reads FTS5's own copy of the text (`tracks_tri_content`: id = rowid, c0–c2 = title, artists,
   * album), which takes half the time of reading it through the virtual table (9 ms at 50k).
   */
  private substringClause(terms: readonly string[]): Clause {
    const long = terms.filter((t) => chars(t) >= 3);
    const short = terms.filter((t) => chars(t) < 3);
    const parts: Clause[] = [];
    if (long.length > 0)
      parts.push({
        sql: 't.id IN (SELECT rowid FROM tracks_tri WHERE tracks_tri MATCH ?)',
        params: [long.map(quote).join(' ')],
      });
    if (short.length > 0) {
      const ids = this.ids(
        `SELECT id FROM tracks_tri_content WHERE ${short
          .map(() => '(instr(c0, ?) OR instr(c1, ?) OR instr(c2, ?))')
          .join(' AND ')}`,
        ...short.flatMap((x) => [x, x, x]),
      );
      parts.push({
        sql: 't.id IN (SELECT value FROM json_each(?))',
        params: [JSON.stringify(ids)],
      });
    }
    return { sql: parts.map((p) => p.sql).join(' AND '), params: parts.flatMap((p) => p.params) };
  }

  private where(clauses: readonly Clause[]): Clause {
    return {
      sql: ['t.missing_since IS NULL', ...clauses.map((c) => c.sql)].join(' AND '),
      params: clauses.flatMap((c) => c.params),
    };
  }

  private count(clauses: readonly Clause[]): number {
    const w = this.where(clauses);
    return this.st(`SELECT count(*) FROM tracks t WHERE ${w.sql}`)
      .pluck()
      .get(...w.params) as number;
  }

  private trackIds(
    clauses: readonly Clause[],
    q: ParsedQuery,
    total: number,
    substring: boolean,
  ): number[] {
    const w = this.where(clauses);
    const limit = String(SEARCH_TRACKS);
    if (q.terms.length === 0 || total > RANK_LIMIT) {
      // Filters only, or too many matches to rank: library order.
      const order =
        total > RANK_LIMIT
          ? 't.id'
          : 't.artist_sort, t.album_sort, t.album_id, t.disc_no, t.track_no, t.id';
      return this.ids(
        `SELECT t.id FROM tracks t WHERE ${w.sql} ORDER BY ${order} LIMIT ${limit}`,
        ...w.params,
      );
    }
    // Best matches first: bm25 over the index the text was matched in.
    const [table, expr] = substring
      ? [
          'tracks_tri',
          q.terms
            .filter((t) => chars(t) >= 3)
            .map(quote)
            .join(' '),
        ]
      : ['tracks_fts', prefixes(q.terms)];
    if (expr === '')
      return this.ids(
        `SELECT t.id FROM tracks t WHERE ${w.sql} ORDER BY t.sort_key, t.id LIMIT ${limit}`,
        ...w.params,
      );
    return this.ids(
      `SELECT t.id FROM ${table} f JOIN tracks t ON t.id = f.rowid
       WHERE ${table} MATCH ? AND ${w.sql} ORDER BY f.rank, t.id LIMIT ${limit}`,
      expr,
      ...w.params,
    );
  }

  /**
   * Albums whose title matches the text (or `album:`), narrowed by the other filters; with
   * neither, the albums of the matching tracks.
   */
  private albumGroup(
    q: ParsedQuery,
    filters: readonly Clause[],
    tracks: readonly number[],
    substring: boolean,
  ): AlbumRow[] {
    const names = [...q.terms, ...q.album];
    if (names.length === 0) return this.albumsOf(tracks);
    const narrow = this.narrow(filters, 'a.id IN (SELECT t.album_id FROM tracks t WHERE');
    return this.named<AlbumRow>(
      `SELECT ${ALBUM_COLUMNS} FROM ${ALBUM_FROM}`,
      'album',
      'a',
      'title_norm',
      names,
      substring,
      [ALBUM_PRESENT, ...(narrow ? [narrow.sql] : [])],
      narrow?.params ?? [],
    );
  }

  private artistGroup(
    q: ParsedQuery,
    filters: readonly Clause[],
    tracks: readonly number[],
    substring: boolean,
  ): ArtistRow[] {
    const names = [...q.terms, ...q.artist];
    if (names.length === 0) return this.artistsOf(tracks);
    const narrow = this.narrow(
      filters,
      `r.id IN (SELECT ta.artist_id FROM track_artists ta JOIN tracks t ON t.id = ta.track_id
        WHERE ta.role != 'remixer' AND`,
    );
    const present = `EXISTS (SELECT 1 FROM track_artists ta JOIN tracks t ON t.id = ta.track_id
      WHERE ta.artist_id = r.id AND ta.role != 'remixer' AND t.missing_since IS NULL)`;
    return this.named<ArtistRow>(
      'SELECT r.id, r.name FROM artists r',
      'artist',
      'r',
      'name_norm',
      names,
      substring,
      [present, ...(narrow ? [narrow.sql] : [])],
      narrow?.params ?? [],
    );
  }

  /** Restricts a group to items with a track matching the filters (other than its own name). */
  private narrow(filters: readonly Clause[], open: string): Clause | null {
    if (filters.length === 0) return null;
    const w = this.where(filters);
    return { sql: `${open} ${w.sql})`, params: w.params };
  }

  /** Names by word prefix in `names_fts`, or by substring of the normalized name. */
  private named<T>(
    select: string,
    kind: 'album' | 'artist',
    alias: string,
    normColumn: string,
    names: readonly string[],
    substring: boolean,
    conditions: readonly string[],
    params: readonly unknown[],
  ): T[] {
    const limit = String(SEARCH_GROUP);
    if (substring) {
      const likes = names.map((n) => likeTerm(normalize(n)));
      const match = likes.map(() => `${alias}.${normColumn} LIKE ? ESCAPE '\\'`);
      return this.st(
        `${select} WHERE ${[...match, ...conditions].join(' AND ')}
         ORDER BY ${alias}.sort_key, ${alias}.id LIMIT ${limit}`,
      ).all(...likes, ...params) as T[];
    }
    return this.st(
      `${select} JOIN names_fts n ON n.ref_id = ${alias}.id AND n.kind = '${kind}'
       WHERE names_fts MATCH ? AND ${conditions.join(' AND ')} ORDER BY n.rank, ${alias}.id
       LIMIT ${limit}`,
    ).all(prefixes(names), ...params) as T[];
  }

  private albumsOf(tracks: readonly number[]): AlbumRow[] {
    if (tracks.length === 0) return [];
    return this.st(
      `SELECT ${ALBUM_COLUMNS} FROM ${ALBUM_FROM}
       WHERE a.id IN (SELECT album_id FROM tracks WHERE id IN (SELECT value FROM json_each(?)))
       ORDER BY a.sort_key, a.id LIMIT ${String(SEARCH_GROUP)}`,
    ).all(JSON.stringify(tracks)) as AlbumRow[];
  }

  private artistsOf(tracks: readonly number[]): ArtistRow[] {
    if (tracks.length === 0) return [];
    return this.st(
      `SELECT r.id, r.name FROM artists r WHERE r.id IN (SELECT artist_id FROM track_artists
         WHERE role != 'remixer' AND track_id IN (SELECT value FROM json_each(?)))
       ORDER BY r.sort_key, r.id LIMIT ${String(SEARCH_GROUP)}`,
    ).all(JSON.stringify(tracks)) as ArtistRow[];
  }
}
