// Naming templates (naming.md §1): `{field}`, `{a|b}` falls back to b, `[ … ]` is dropped when a
// field inside it is empty, `{track:02}` zero-pads, `{discprefix}` is `<disc>-` on a multi-disc
// album. The template is split on `/` before any value goes in, so a value can never add a
// folder; main sanitizes each rendered component (naming.md §2). Shared so 2.5's live preview
// renders exactly what filing does.
import { fileStem, sanitizeComponent } from './sanitize';

export const NAMING_FIELDS = [
  'artist',
  'artists',
  'albumartist',
  'album',
  'title',
  'track',
  'disc',
  'year',
  'genre',
  'ext',
  'discprefix',
] as const;
type Field = (typeof NAMING_FIELDS)[number];

export const DEFAULT_ALBUM_TEMPLATE =
  '{albumartist|artist}/{album}/{discprefix}[{track:02} - ]{title}.{ext}';
export const DEFAULT_SINGLES_TEMPLATE = '{artist}/Singles/{title}.{ext}';

export interface NamingValues {
  artist?: string | null;
  artists?: string | null;
  albumartist?: string | null;
  album?: string | null;
  title?: string | null;
  track?: number | null;
  disc?: number | null;
  /** Discs in the album, when known: `{discprefix}` renders when it is over 1. */
  discTotal?: number | null;
  year?: number | null;
  genre?: string | null;
}

type Token =
  | { kind: 'text'; text: string }
  | { kind: 'field'; names: Field[]; pad: number }
  | { kind: 'optional'; tokens: Token[] };

const FIELD = /^\{([a-z]+(?:\|[a-z]+)*)(?::(\d{1,2}))?\}/u;
const isField = (s: string): s is Field => (NAMING_FIELDS as readonly string[]).includes(s);

/** One path component's tokens, or null if it doesn't parse. `[` does not nest. */
function parseComponent(s: string, nested = false): { tokens: Token[]; end: number } | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i] ?? '';
    if (c === '{') {
      const m = FIELD.exec(s.slice(i));
      const names = m?.[1]?.split('|') ?? [];
      if (!m || !names.every(isField)) return null;
      tokens.push({ kind: 'field', names: names, pad: Number(m[2] ?? 0) });
      i += m[0].length;
    } else if (c === '[') {
      if (nested) return null;
      const inner = parseComponent(s.slice(i + 1), true);
      if (!inner) return null;
      tokens.push({ kind: 'optional', tokens: inner.tokens });
      i += inner.end + 2;
    } else if (c === ']') {
      return nested ? { tokens, end: i } : null;
    } else if (c === '}') {
      return null;
    } else {
      const last = tokens.at(-1);
      if (last?.kind === 'text') last.text += c;
      else tokens.push({ kind: 'text', text: c });
      i++;
    }
  }
  return nested ? null : { tokens, end: i };
}

export interface Template {
  dirs: Token[][];
  stem: Token[];
}

/**
 * A template's folders and file stem, or null when it is not valid: unknown fields, unbalanced
 * braces or brackets, an empty folder, or a last component that doesn't end in `.{ext}`.
 */
export function parseTemplate(template: string): Template | null {
  const parts = template.split('/');
  const last = parts.pop() ?? '';
  if (!last.endsWith('.{ext}') || last.length === '.{ext}'.length) return null;
  const dirs: Token[][] = [];
  for (const p of parts) {
    const parsed = p.trim() === '' ? null : parseComponent(p);
    if (!parsed) return null;
    dirs.push(parsed.tokens);
  }
  const stem = parseComponent(last.slice(0, -'.{ext}'.length));
  if (!stem || [...dirs.flat(), ...stem.tokens].some((t) => uses(t, 'ext'))) return null;
  return { dirs, stem: stem.tokens };
}

const uses = (t: Token, f: Field): boolean =>
  t.kind === 'field'
    ? t.names.includes(f)
    : t.kind === 'optional' && t.tokens.some((x) => uses(x, f));

function value(name: Field, v: NamingValues): string {
  if (name === 'discprefix')
    return v.disc && ((v.discTotal ?? 0) > 1 || v.disc > 1) ? `${String(v.disc)}-` : '';
  if (name === 'ext') return '';
  const x = v[name];
  return x === null || x === undefined ? '' : String(x).trim();
}

/** Renders tokens; null when an optional segment's field is empty (the segment is dropped). */
function render(tokens: Token[], v: NamingValues, optional: boolean): string | null {
  let out = '';
  for (const t of tokens) {
    if (t.kind === 'text') out += t.text;
    else if (t.kind === 'optional') out += render(t.tokens, v, true) ?? '';
    else {
      const found = t.names.map((n) => value(n, v)).find((s) => s !== '') ?? '';
      if (found === '' && optional && !t.names.includes('discprefix')) return null;
      out += t.pad > 0 && found !== '' ? found.padStart(t.pad, '0') : found;
    }
  }
  return out;
}

/** The raw folder names and file stem for these values; each still needs sanitizing. */
export function renderTemplate(t: Template, v: NamingValues): { dirs: string[]; stem: string } {
  return {
    dirs: t.dirs.map((d) => render(d, v, false) ?? ''),
    stem: render(t.stem, v, false) ?? '',
  };
}

/** A track's tags as filing sees them (phase-2 §2.4), from yt-dlp's fields or MusicBrainz. */
export interface TrackInfo {
  title: string;
  /** Primary first, then featured; never empty strings. */
  artists: string[];
  album: string | null;
  albumArtists: string[];
  track: number | null;
  /** Tracks on the disc and discs in the release, when known (a playlist, chapters, MusicBrainz). */
  trackTotal: number | null;
  disc: number | null;
  discTotal: number | null;
  year: number | null;
  genres: string[];
}

/** The template a track is filed by: the album one when it has an album (naming.md §1). */
export const templateFor = (info: TrackInfo, album: string, singles: string): string =>
  info.album ? album : singles;

/** Folders and a file stem for `info` under `template` (the default album one if it breaks). */
export function pathFor(info: TrackInfo, template: string): { dirs: string[]; stem: string } {
  const t = parseTemplate(template) ?? parseTemplate(DEFAULT_ALBUM_TEMPLATE);
  if (!t) throw new Error('the default naming template does not parse');
  return renderTemplate(t, {
    artist: info.artists[0] ?? null,
    artists: info.artists.join(', '),
    albumartist: info.albumArtists.join(', '),
    album: info.album,
    title: info.title,
    track: info.track,
    disc: info.disc,
    discTotal: info.discTotal,
    year: info.year,
    genre: info.genres[0] ?? null,
  });
}

/** The path filing gives `info`, sanitized, before any " (2)" for a name already taken. */
export function previewPath(info: TrackInfo, template: string, ext: string): string {
  const { dirs, stem } = pathFor(info, template);
  return [...dirs.map((d) => sanitizeComponent(d)), `${fileStem(stem, ext)}.${ext}`].join('/');
}
