// Playlist file adapters (phase-3 §3.1): each one `detect`s its format and `resolve`s the text
// into playlists of ImportItems. They run in the parser utility (src/utility/parser.ts); main
// never runs them on a file's bytes (CLAUDE.md: untrusted bytes are never decoded in main).
// Main uses only `detectMapping` and `itemsFromTable`, on cells the utility already returned.
// Every value is tag text: NFC, no controls, bounded. Paths and URLs are kept as text to compare
// with the library's own paths; nothing here opens or fetches them (security.md threat 19).
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import { z } from 'zod';
import {
  CSV_COLUMNS_MAX,
  FIELD_MAX,
  FILE_ITEMS_MAX,
  FILE_MAX_BYTES,
  ISRC,
  ITEMS_MAX,
  LISTS_MAX,
  LOCATION_MAX,
  MBID,
  PASTE_MAX,
  type CsvField,
  type ApiFormat,
  type CsvMapping,
  type Format,
  type ImportItem,
  type Parsed,
  type ParsedList,
  type Table,
} from '../../shared/playlist-import';
import { tagText } from '../../shared/sanitize';
import { child, parseXml, type XmlElement } from './xml';

export const PARSE_ERRORS = [
  'IMPORT_FILE_MALFORMED',
  'IMPORT_FILE_UNSUPPORTED',
  'IMPORT_FILE_EMPTY',
  'IMPORT_FILE_TOO_LARGE',
  'IMPORT_FILE_UNREADABLE',
] as const;
export type ParseError = (typeof PARSE_ERRORS)[number];
export type ParseResult = { ok: true; value: Parsed } | { ok: false; error: ParseError };

/**
 * Bytes to text: a BOM says UTF-8 or UTF-16; otherwise UTF-8 if it is valid, else Windows-1252
 * (the "Latin-1" older exporters and M3U files use).
 */
export function decodeText(b: Uint8Array): string {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf)
    return new TextDecoder().decode(b.subarray(3));
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('windows-1252').decode(b);
  }
}

const text = (s: unknown, max = FIELD_MAX): string =>
  typeof s === 'string' ? tagText(s, max) : '';
const optional = (s: unknown): string | null => text(s) || null;
const firstLine = (s: string): string => s.trimStart().split(/\r|\n/u, 1)[0] ?? '';
const ms = (n: unknown): number | null =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 && n < 86_400_000 ? Math.round(n) : null;
export function isrcOf(s: unknown): string | null {
  const v = typeof s === 'string' ? s.toUpperCase().replace(/[\s-]/gu, '') : '';
  return ISRC.test(v) ? v : null;
}
const MB_RECORDING = /musicbrainz\.org\/recording\/([0-9a-f-]{36})/iu;
const mbidOf = (s: string): string | null => {
  const id = MB_RECORDING.exec(s)?.[1]?.toLowerCase() ?? '';
  return MBID.test(id) ? id : null;
};

function item(fields: Partial<ImportItem> & { title: string }): ImportItem {
  return {
    title: fields.title,
    artists: (fields.artists ?? []).map((a) => text(a)).filter(Boolean),
    album: fields.album ?? null,
    durationMs: fields.durationMs ?? null,
    isrc: fields.isrc ?? null,
    mbid: fields.mbid ?? null,
    location: fields.location ?? null,
  };
}

/** A list capped at ITEMS_MAX; items without a title or a location are left out and counted. */
function list(name: string | null, items: ImportItem[], skipped = 0, liked = false): ParsedList {
  const kept = items.filter((i) => i.title !== '' || i.location !== null);
  return {
    name,
    liked,
    items: kept.slice(0, ITEMS_MAX),
    skipped: skipped + (items.length - kept.length) + Math.max(0, kept.length - ITEMS_MAX),
  };
}

/** "Artist - Title" (also with en and em dashes); a line without a separator is a title. */
export function artistTitle(line: string): { artists: string[]; title: string } {
  const m = /^(.+?)\s+[-–—]\s+(.+)$/u.exec(line);
  return m?.[1] && m[2]
    ? { artists: [m[1].trim()], title: m[2].trim() }
    : { artists: [], title: line };
}

// ---------------------------------------------------------------------------------------------
// Spotify account data export ("Download your data"): Playlist1.json and YourLibrary.json.
// Field names as Spotify documents the export (ADR-153); unknown fields are ignored.

const nullish = <T extends z.ZodType>(s: T) => s.nullable().optional();
const SpotifyPlaylistsSchema = z.object({
  playlists: z.array(
    z.object({
      name: nullish(z.string()),
      items: nullish(
        z.array(
          z.object({
            track: nullish(
              z.object({
                trackName: nullish(z.string()),
                artistName: nullish(z.string()),
                albumName: nullish(z.string()),
              }),
            ),
            localTrack: nullish(z.object({ uri: nullish(z.string()) })),
          }),
        ),
      ),
    }),
  ),
});
const SpotifyLibrarySchema = z.object({
  tracks: z.array(
    z.object({
      track: nullish(z.string()),
      artist: nullish(z.string()),
      album: nullish(z.string()),
    }),
  ),
});

/** `spotify:local:<artist>:<album>:<title>:<seconds>`, each part form-encoded. */
function spotifyLocal(uri: string): ImportItem | null {
  const parts = uri.split(':');
  if (parts.length !== 6 || parts[0] !== 'spotify' || parts[1] !== 'local') return null;
  const part = (s: string | undefined): string => {
    try {
      return text(decodeURIComponent((s ?? '').replace(/\+/gu, ' ')));
    } catch {
      return '';
    }
  };
  const title = part(parts[4]);
  if (!title) return null;
  const artist = part(parts[2]);
  return item({
    title,
    artists: artist ? [artist] : [],
    album: part(parts[3]) || null,
    durationMs: ms(Number(parts[5]) * 1000),
  });
}

function spotify(json: unknown): ParsedList[] | null {
  const playlists = SpotifyPlaylistsSchema.safeParse(json);
  if (playlists.success) {
    return playlists.data.playlists.slice(0, LISTS_MAX).map((p) => {
      let skipped = 0;
      const items = (p.items ?? []).flatMap((e): ImportItem[] => {
        const t = e.track;
        const local = e.localTrack?.uri ? spotifyLocal(e.localTrack.uri) : null;
        if (t?.trackName)
          return [
            item({
              title: text(t.trackName),
              artists: t.artistName ? [t.artistName] : [],
              album: optional(t.albumName),
            }),
          ];
        if (local) return [local];
        skipped++; // a podcast episode or an audiobook
        return [];
      });
      return list(optional(p.name), items, skipped);
    });
  }
  const library = SpotifyLibrarySchema.safeParse(json);
  if (!library.success) return null;
  const items = library.data.tracks.map((t) =>
    item({ title: text(t.track), artists: t.artist ? [t.artist] : [], album: optional(t.album) }),
  );
  return [list(null, items, 0, true)];
}

// ---------------------------------------------------------------------------------------------
// JSPF (XSPF as JSON; ListenBrainz exports it). `location` and `identifier` may be one string or
// a list.

const strings = z
  .union([z.string(), z.array(z.unknown())])
  .transform((v) => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string'));
const JspfSchema = z.object({
  playlist: z.object({
    title: nullish(z.string()),
    track: nullish(
      z.array(
        z.object({
          title: nullish(z.string()),
          creator: nullish(z.string()),
          album: nullish(z.string()),
          duration: nullish(z.number()),
          location: nullish(strings),
          identifier: nullish(strings),
        }),
      ),
    ),
  }),
});

interface XspfTrack {
  title: string;
  creator: string;
  album: string;
  duration: number | null;
  locations: string[];
  identifiers: string[];
}

function xspfItem(t: XspfTrack): ImportItem {
  const ids = t.identifiers.map((s) => text(s, LOCATION_MAX));
  const location = t.locations.map((s) => text(s, LOCATION_MAX)).find(Boolean) ?? null;
  const title = text(t.title) || (location ? titleOfLocation(location) : '');
  return item({
    title,
    artists: t.creator ? [t.creator] : [],
    album: optional(t.album),
    durationMs: ms(t.duration),
    mbid: ids.map(mbidOf).find((x) => x !== null) ?? null,
    isrc: ids.map((s) => (/^isrc:/iu.test(s) ? isrcOf(s.slice(5)) : null)).find(Boolean) ?? null,
    location,
  });
}

/** A JSPF document's playlist (also ListenBrainz's API answers, 3.5); null when it isn't one. */
export const jspfList = (json: unknown): ParsedList | null => jspf(json)?.[0] ?? null;

function jspf(json: unknown): ParsedList[] | null {
  const p = JspfSchema.safeParse(json);
  if (!p.success) return null;
  const items = (p.data.playlist.track ?? []).map((t) =>
    xspfItem({
      title: t.title ?? '',
      creator: t.creator ?? '',
      album: t.album ?? '',
      duration: t.duration ?? null,
      locations: t.location ?? [],
      identifiers: t.identifier ?? [],
    }),
  );
  return [list(optional(p.data.playlist.title), items)];
}

function xspf(root: XmlElement): ParsedList[] | null {
  if (root.name !== 'playlist') return null;
  const all = (el: XmlElement, name: string): string[] =>
    el.children.filter((c) => c.name === name).map((c) => c.text.trim());
  const tracks = child(root, 'trackList')?.children.filter((c) => c.name === 'track') ?? [];
  const items = tracks.map((t) =>
    xspfItem({
      title: child(t, 'title')?.text ?? '',
      creator: child(t, 'creator')?.text ?? '',
      album: child(t, 'album')?.text ?? '',
      duration: Number(child(t, 'duration')?.text.trim() || NaN),
      locations: all(t, 'location'),
      identifiers: all(t, 'identifier'),
    }),
  );
  return [list(optional(child(root, 'title')?.text), items)];
}

// ---------------------------------------------------------------------------------------------
// Apple Music and iTunes (phase-3 §3.5, ADR-195): the library (File > Library > Export
// Library…) or one playlist (Export Playlist… as XML), both a property list. Tracks are keyed by
// their ID and each playlist lists track IDs. Apple's own plist DOCTYPE is let through, and only because nothing reads it: any
// other DOCTYPE or ENTITY still refuses the file (xml.ts).

const PLIST_DOCTYPE =
  /<!DOCTYPE plist PUBLIC "-\/\/Apple(?: Computer)?\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd">/u;

/** A plist element as plain data; null for what isn't one (`data`, a key without a value). */
function plist(el: XmlElement): unknown {
  switch (el.name) {
    case 'dict': {
      const out: Record<string, unknown> = {};
      for (let i = 0; i < el.children.length; i += 2) {
        const k = el.children[i];
        const v = el.children[i + 1];
        if (k?.name !== 'key' || !v) return null;
        if (k.text !== '__proto__') out[k.text] = plist(v);
      }
      return out;
    }
    case 'array':
      return el.children.map(plist);
    case 'string':
      return el.text;
    case 'integer':
    case 'real':
      return Number(el.text.trim());
    case 'true':
      return true;
    case 'false':
      return false;
    default:
      return null;
  }
}

const flag = z.boolean().optional();
const ItunesTrackSchema = z.object({
  Name: z.string().optional(),
  Artist: z.string().optional(),
  Album: z.string().optional(),
  'Total Time': z.number().optional(),
  Location: z.string().optional(),
  Podcast: flag,
  Movie: flag,
  'TV Show': flag,
  'Has Video': flag,
});
const ItunesSchema = z.object({
  Tracks: z.record(z.string(), ItunesTrackSchema.nullable().catch(null)),
  Playlists: z
    .array(
      z
        .object({
          Name: z.string().optional(),
          Master: flag,
          Folder: flag,
          'Distinguished Kind': z.number().optional(),
          'Playlist Items': z
            .array(z.object({ 'Track ID': z.number() }).nullable().catch(null))
            .optional(),
        })
        .nullable()
        .catch(null),
    )
    .optional(),
});

function itunes(root: XmlElement): ParsedList[] | null {
  const top = root.name === 'plist' ? root.children[0] : undefined;
  const lib = ItunesSchema.safeParse(top ? plist(top) : null);
  if (!lib.success) return null;
  const { Tracks: tracks, Playlists: playlists = [] } = lib.data;
  // Videos, podcasts and missing tracks are left out and counted.
  const listOf = (name: string | null, ids: number[]): ParsedList => {
    let skipped = 0;
    const items = ids.flatMap((id): ImportItem[] => {
      const t = tracks[String(id)];
      if (!t || t.Podcast || t.Movie || t['TV Show'] || t['Has Video']) {
        skipped++;
        return [];
      }
      // Windows' exports say file://localhost/C:/…, which would read as a network share.
      const location = t.Location
        ? text(t.Location.replace(/^file:\/\/localhost\//iu, 'file:///'), LOCATION_MAX)
        : null;
      return [
        item({
          title: text(t.Name) || (location ? titleOfLocation(location) : ''),
          artists: t.Artist ? [t.Artist] : [],
          album: optional(t.Album),
          durationMs: ms(t['Total Time']),
          location,
        }),
      ];
    });
    return list(name, items, skipped);
  };
  const all = playlists.filter((p) => p !== null);
  // The user's playlists; the built-in ones (Music, Podcasts…) and folders are not. A library
  // with none of its own gives its whole Library, and a file without playlists its tracks.
  const own = all.filter((p) => !p.Master && p['Distinguished Kind'] === undefined && !p.Folder);
  const chosen = own.length > 0 ? own : all.filter((p) => p.Master);
  if (chosen.length === 0) return [listOf(null, Object.keys(tracks).map(Number))];
  return chosen.slice(0, LISTS_MAX).map((p) =>
    listOf(
      optional(p.Name),
      (p['Playlist Items'] ?? []).map((e) => e?.['Track ID'] ?? -1),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// M3U and M3U8: `#EXTINF:<seconds>,<artist - title>` before each path or URL.

/** A display title for a path or URL: its file name without the extension. */
export function titleOfLocation(location: string): string {
  let name = location.split(/[/\\]/u).filter(Boolean).at(-1) ?? '';
  try {
    if (/^[a-z][a-z0-9+.-]*:/iu.test(location))
      name = decodeURIComponent(name.split(/[?#]/u)[0] ?? '');
  } catch {
    // a malformed escape: keep the name as written
  }
  return text(name.replace(/\.[A-Za-z0-9]{1,5}$/u, ''));
}

function m3u(src: string): ParsedList[] {
  let name: string | null = null;
  let info: { title: string; artists: string[]; durationMs: number | null } | null = null;
  const items: ImportItem[] = [];
  for (const raw of src.split(/\r\n|\r|\n/u)) {
    const line = raw.trim();
    if (line === '') continue;
    if (line.startsWith('#')) {
      const playlist = /^#PLAYLIST:(.*)$/iu.exec(line)?.[1];
      if (playlist !== undefined) name = optional(playlist);
      const extinf = /^#EXTINF:\s*(-?\d+(?:\.\d+)?)[^,]*,(.*)$/iu.exec(line);
      if (extinf) {
        const { artists, title } = artistTitle(text(extinf[2]));
        info = { title, artists, durationMs: ms(Number(extinf[1]) * 1000) };
      }
      continue;
    }
    const location = text(line, LOCATION_MAX);
    items.push(
      item({
        title: info?.title || titleOfLocation(location),
        artists: info?.artists ?? [],
        durationMs: info?.durationMs ?? null,
        location,
      }),
    );
    info = null;
  }
  return [list(name, items)];
}

// ---------------------------------------------------------------------------------------------
// Plain text: one "Artist - Title" per line; a leading "1." or "1)" is dropped.

function plain(src: string): ParsedList[] {
  const items = src
    .split(/\r\n|\r|\n/u)
    .map((l) => text(l.replace(/^\s*\d{1,4}[.)]\s+/u, '')))
    .filter(Boolean)
    .map((l) => item(artistTitle(l)));
  return [list(null, items)];
}

// ---------------------------------------------------------------------------------------------
// CSV (and TSV): RFC 4180 quoting; the delimiter is the commonest of , ; tab | in the header.

const DELIMITERS = [',', ';', '\t', '|'] as const;

function sniff(src: string): string {
  let best: string = ',';
  let most = 0;
  const head = firstLine(src).replace(/"[^"]*"/gu, '');
  for (const d of DELIMITERS) {
    const n = head.split(d).length - 1;
    if (n > most) [best, most] = [d, n];
  }
  return best;
}

/** Header and rows; values are tag text, at most CSV_COLUMNS_MAX columns, ITEMS_MAX rows. */
export function parseCsv(src: string): Table {
  const d = sniff(src);
  const rows: string[][] = [];
  let skipped = 0;
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = (): void => {
    if (row.length < CSV_COLUMNS_MAX) row.push(text(cell));
    cell = '';
  };
  const endRow = (): void => {
    endCell();
    if (row.some((c) => c !== '')) {
      if (rows.length <= ITEMS_MAX) rows.push(row);
      else skipped++;
    }
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src.charAt(i);
    if (quoted) {
      if (c !== '"') {
        if (cell.length <= FIELD_MAX) cell += c;
      } else if (src[i + 1] === '"') {
        if (cell.length <= FIELD_MAX) cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === d) endCell();
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      endRow();
    } else if (cell.length <= FIELD_MAX) cell += c;
  }
  if (cell !== '' || row.length > 0) endRow();
  const [header = [], ...body] = rows;
  return { header, rows: body, skipped };
}

/** Header names each field goes by in exporters' CSVs, lowercased with only letters and digits. */
const ALIASES: Record<CsvField, string[]> = {
  title: ['trackname', 'title', 'name', 'song', 'songname', 'track', 'tracktitle', 'songtitle'],
  artist: ['artistnames', 'artistname', 'artist', 'artists', 'artistss', 'performer', 'creator'],
  album: ['albumname', 'album', 'albumtitle', 'release'],
  duration: ['trackdurationms', 'durationms', 'duration', 'length', 'time', 'tracklength'],
  isrc: ['isrc'],
};
const key = (h: string): string => h.toLowerCase().replace(/[^a-z0-9]/gu, '');

/** Columns guessed from the header; null when no title column is found. */
export function detectMapping(header: readonly string[]): CsvMapping | null {
  const keys = header.map(key);
  const find = (f: CsvField): number | null => {
    for (const alias of ALIASES[f]) {
      const i = keys.indexOf(alias);
      if (i >= 0) return i;
    }
    return null;
  };
  const title = find('title');
  if (title === null) return null;
  return {
    title,
    artist: find('artist'),
    album: find('album'),
    duration: find('duration'),
    isrc: find('isrc'),
  };
}

/** "3:45", "1:02:03", or a number: milliseconds when the header says so or it is large. */
export function durationOf(value: string, header: string): number | null {
  const v = value.trim();
  const clock = /^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:\.\d+)?$/u.exec(v);
  if (clock)
    return ms((Number(clock[1] ?? 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3])) * 1000);
  if (!/^\d+(?:\.\d+)?$/u.test(v)) return null;
  const n = Number(v);
  const h = key(header);
  return ms(h.endsWith('ms') || h.includes('millis') || n > 36_000 ? n : n * 1000);
}

/** A CSV's rows as items, through the columns the user confirmed; rows without a title are left out. */
export function itemsFromTable(table: Table, m: CsvMapping): ImportItem[] {
  const at = (row: readonly string[], col: number | null): string =>
    col === null ? '' : (row[col] ?? '');
  return table.rows
    .map((row) =>
      item({
        title: at(row, m.title),
        artists: at(row, m.artist) ? [at(row, m.artist)] : [],
        album: at(row, m.album) || null,
        durationMs:
          m.duration === null
            ? null
            : durationOf(at(row, m.duration), table.header[m.duration] ?? ''),
        isrc: isrcOf(at(row, m.isrc)),
      }),
    )
    .filter((i) => i.title !== '');
}

// ---------------------------------------------------------------------------------------------

/** The input an adapter sees: the decoded text and the file's name ('' for a pasted list). */
export interface Input {
  text: string;
  name: string;
}

/** `detect(input) → resolve()` (phase-3 §3.1); the first adapter that detects the input wins. */
interface Adapter {
  format: Format;
  detect(input: Input): boolean;
  resolve(input: Input): Parsed | null;
}

const ext = (name: string): string => /\.([a-z0-9]{1,5})$/iu.exec(name)?.[1]?.toLowerCase() ?? '';
const json = (input: Input): unknown => {
  try {
    return JSON.parse(input.text) as unknown;
  } catch {
    return undefined;
  }
};
const lists =
  (format: Exclude<Format, 'csv' | ApiFormat>, read: (input: Input) => ParsedList[] | null) =>
  (input: Input): Parsed | null => {
    const l = read(input);
    if (!l || l.length === 0) return null;
    // A file over the total cap keeps its first playlists whole.
    let room = FILE_ITEMS_MAX;
    return { format, lists: l.filter((x) => (room -= x.items.length) >= 0) };
  };

const structured = (i: Input): boolean => /^\s*[{[<]/u.test(i.text);
const jsonObject = (i: Input, k: RegExp): boolean => /^\s*\{/u.test(i.text) && k.test(i.text);

const adapters: readonly Adapter[] = [
  {
    format: 'spotify',
    detect: (i) => jsonObject(i, /"(?:playlists|tracks)"\s*:/u),
    resolve: lists('spotify', (i) => spotify(json(i))),
  },
  {
    format: 'jspf',
    detect: (i) => jsonObject(i, /"playlist"\s*:/u),
    resolve: lists('jspf', (i) => jspf(json(i))),
  },
  {
    format: 'itunes',
    detect: (i) => /^\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE plist[^>]*>\s*)?<plist[\s>]/u.test(i.text),
    resolve: lists('itunes', (i) => {
      const root = parseXml(i.text.replace(PLIST_DOCTYPE, ''));
      return root ? itunes(root) : null;
    }),
  },
  {
    format: 'xspf',
    detect: (i) => i.text.trimStart().startsWith('<'),
    resolve: lists('xspf', (i) => {
      const root = parseXml(i.text);
      return root ? xspf(root) : null;
    }),
  },
  {
    format: 'm3u',
    detect: (i) =>
      !structured(i) &&
      (/^#EXTM3U/iu.test(firstLine(i.text)) || ['m3u', 'm3u8'].includes(ext(i.name))),
    resolve: lists('m3u', (i) => m3u(i.text)),
  },
  {
    format: 'csv',
    // By extension, or a pasted or .txt table whose header names a title column.
    detect: (i) =>
      !structured(i) &&
      (['csv', 'tsv'].includes(ext(i.name)) ||
        (/[,;\t|]/u.test(firstLine(i.text)) &&
          detectMapping(parseCsv(firstLine(i.text)).header) !== null)),
    resolve: (i) => ({ format: 'csv', table: parseCsv(i.text) }),
  },
  { format: 'text', detect: (i) => !structured(i), resolve: lists('text', (i) => plain(i.text)) },
];

/**
 * Detects the format and reads the playlists: the first adapter that detects the input and
 * resolves it wins. An error says why nothing could be read.
 */
export function parsePlaylist(input: Input): ParseResult {
  if (input.text.trim() === '') return { ok: false, error: 'IMPORT_FILE_EMPTY' };
  const detected = adapters.filter((a) => a.detect(input));
  for (const a of detected) {
    const parsed = a.resolve(input);
    if (!parsed) continue;
    const empty =
      parsed.format === 'csv'
        ? parsed.table.rows.length === 0
        : parsed.lists.every((l) => l.items.length === 0);
    return empty ? { ok: false, error: 'IMPORT_FILE_EMPTY' } : { ok: true, value: parsed };
  }
  return {
    ok: false,
    error: detected.length > 0 ? 'IMPORT_FILE_MALFORMED' : 'IMPORT_FILE_UNSUPPORTED',
  };
}

/** What the parser utility is asked: a file the user chose, or a pasted list. */
export type ParseJob = { path: string } | { text: string };

const CHUNK = 1 << 20;

/** A regular file's text, read to the end or one chunk past FILE_MAX_BYTES, then decoded. */
export async function readText(path: string): Promise<{ text: string } | { error: ParseError }> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    const f = await open(path, 'r');
    try {
      if (!(await f.stat()).isFile()) return { error: 'IMPORT_FILE_UNREADABLE' };
      // Read to the end, or one chunk past the cap: a file may grow after main checked it.
      for (;;) {
        const { bytesRead, buffer } = await f.read(Buffer.alloc(CHUNK), 0, CHUNK, null);
        if (bytesRead === 0) break;
        chunks.push(buffer.subarray(0, bytesRead));
        size += bytesRead;
        if (size > FILE_MAX_BYTES) return { error: 'IMPORT_FILE_TOO_LARGE' };
      }
    } finally {
      await f.close();
    }
  } catch {
    return { error: 'IMPORT_FILE_UNREADABLE' };
  }
  return { text: decodeText(Buffer.concat(chunks)) };
}

/** The parser utility's work: read the file (at most FILE_MAX_BYTES), decode it, parse it. */
export async function runParseJob(job: ParseJob): Promise<ParseResult> {
  if ('text' in job) return parsePlaylist({ text: job.text.slice(0, PASTE_MAX), name: '' });
  const r = await readText(job.path);
  return 'error' in r
    ? { ok: false, error: r.error }
    : parsePlaylist({ text: r.text, name: basename(job.path) });
}
