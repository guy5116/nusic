// The tag editor's model (phase-4 §4.6), shared so the editor's preview and main's write agree:
// the fields it edits, the edit it sends, the case fixer, tags from a file name and a file name
// from tags. Every value is text the UI renders as text (security.md threat 1).
import { z } from 'zod';
import { previewPath, templateFor, type TrackInfo } from './naming';
import { tagText } from './sanitize';
import { MAX_TAG_LENGTH, RelPathSchema } from './scanner-protocol';

/** Tracks in one edit: an album or a large selection, previewed row by row (ADR-272). */
export const EDIT_MAX = 2000;
/** Tracks one auto-tag lookup takes: MusicBrainz answers one a second (services.md). */
export const LOOKUP_MAX = 100;
/** Whether AcoustID can fingerprint, or why not (ADR-275). */
export const AcoustidStateSchema = z.enum(['ready', 'no-key', 'no-ffmpeg', 'no-chromaprint']);
export type AcoustidState = z.output<typeof AcoustidStateSchema>;

/** One track's values as the editor shows and writes them. */
export const TagValuesSchema = z.object({
  title: z.string().max(MAX_TAG_LENGTH),
  artists: z.array(z.string().max(MAX_TAG_LENGTH)).max(50),
  album: z.string().max(MAX_TAG_LENGTH),
  albumArtists: z.array(z.string().max(MAX_TAG_LENGTH)).max(50),
  track: z.number().int().min(0).max(9999).nullable(),
  trackTotal: z.number().int().min(0).max(9999).nullable(),
  disc: z.number().int().min(0).max(999).nullable(),
  discTotal: z.number().int().min(0).max(999).nullable(),
  year: z.number().int().min(0).max(9999).nullable(),
  genres: z.array(z.string().max(MAX_TAG_LENGTH)).max(50),
});
export type TagValues = z.output<typeof TagValuesSchema>;
export type EditField = keyof TagValues;
export const EDIT_FIELDS = Object.keys(TagValuesSchema.shape) as EditField[];
const LISTS: ReadonlySet<EditField> = new Set(['artists', 'albumArtists', 'genres']);
const NUMBERS: ReadonlySet<EditField> = new Set([
  'track',
  'trackTotal',
  'disc',
  'discTotal',
  'year',
]);
/** Fields an album's tracks share: "apply to whole album" spreads these (ADR-272). */
export const ALBUM_FIELDS: readonly EditField[] = [
  'album',
  'albumArtists',
  'year',
  'genres',
  'discTotal',
];

/** A track as the editor gets it. `rel` is for display (ADR-032); `mode` is its root's. */
export const EditTrackSchema = z.object({
  id: z.number().int().positive(),
  rootId: z.number().int().positive(),
  mode: z.enum(['managed', 'watched', 'portable']),
  rel: z.string(),
  albumId: z.number().int().positive().nullable(),
  /** TagWriter handles its format (MP3, M4A, FLAC, Ogg, Opus). */
  writable: z.boolean(),
  values: TagValuesSchema,
});
export type EditTrack = z.output<typeof EditTrackSchema>;

/** The fields an edit sets on one track; the others stay as they are. */
export const TagChangesSchema = TagValuesSchema.partial().strict();
export type TagChanges = z.output<typeof TagChangesSchema>;

/** One track's edit as the preview showed it: new values and, if renamed, its new path. */
export const TagEditSchema = z.object({
  trackId: z.number().int().positive(),
  set: TagChangesSchema,
  rename: RelPathSchema.nullable(),
});
export type TagEdit = z.output<typeof TagEditSchema>;

/** A field's values as one line of text: lists joined with "; ", empty numbers as "". */
export function show(field: EditField, v: TagValues): string {
  const x = v[field];
  if (Array.isArray(x)) return x.join('; ');
  return x === null ? '' : String(x);
}

/** Text typed into a field, as that field's value; undefined when it isn't one. */
export function parse(field: EditField, text: string): TagValues[EditField] | undefined {
  if (LISTS.has(field))
    return text
      .split(';')
      .map((s) => tagText(s))
      .filter(Boolean);
  if (NUMBERS.has(field)) {
    const s = text.trim();
    if (s === '') return null;
    if (!/^\d{1,4}$/.test(s)) return undefined;
    const r = TagValuesSchema.shape[field as 'year'].safeParse(Number(s));
    return r.success ? r.data : undefined;
  }
  return tagText(text);
}

/** The fields whose values differ. */
export function changes(before: TagValues, after: TagValues): TagChanges {
  const out: Record<string, unknown> = {};
  for (const f of EDIT_FIELDS) if (show(f, before) !== show(f, after)) out[f] = after[f];
  return out;
}

// The case fixer --------------------------------------------------------------------------------

export const CASE_STYLES = ['title', 'sentence', 'upper', 'lower'] as const;
export type CaseStyle = (typeof CASE_STYLES)[number];
/** Words title case leaves lowercase unless they start or end the text. */
const SMALL = new Set(
  'a an and as at but by feat ft for from in nor of on or the to vs via with'.split(' '),
);
const hasLower = (s: string): boolean => s !== s.toUpperCase();
const capital = (w: string): string => {
  const [first = ''] = w;
  return first.toUpperCase() + w.slice(first.length);
};

/**
 * Title, sentence, upper or lower case. Title and sentence case start from lower case only when
 * the text is all capitals; otherwise a word with capitals inside (McCartney, iPhone) stays.
 * ponytail: English rules; a locale-aware fixer waits for someone who needs one.
 */
export function fixCase(text: string, style: CaseStyle): string {
  if (style === 'upper') return text.toUpperCase();
  if (style === 'lower') return text.toLowerCase();
  const base = hasLower(text) ? text : text.toLowerCase();
  const words = base.split(/(\s+)/u);
  const last = words.length - 1;
  return words
    .map((w, i) => {
      if (/^\s*$/u.test(w)) return w;
      if (style === 'sentence') return i === 0 ? capital(w) : w;
      const bare = w.toLowerCase().replace(/[^\p{L}]/gu, '');
      if (i !== 0 && i !== last && SMALL.has(bare) && w === w.toLowerCase()) return w;
      // After an opening bracket or quote too: "(live)" → "(Live)".
      return w.replace(
        /^([^\p{L}\p{N}]*)(\p{L})/u,
        (_m, lead: string, c: string) => lead + c.toUpperCase(),
      );
    })
    .join('');
}

/** The text fields the case fixer changes. */
export const CASE_FIELDS: readonly EditField[] = ['title', 'artists', 'album', 'albumArtists'];

export function fixValues(v: TagValues, style: CaseStyle): TagValues {
  const fix = (s: string): string => fixCase(s, style);
  return {
    ...v,
    title: fix(v.title),
    artists: v.artists.map(fix),
    album: fix(v.album),
    albumArtists: v.albumArtists.map(fix),
  };
}

// Tags from a file name -------------------------------------------------------------------------

/** Fields a file-name pattern can fill, as `{name}`. */
const PATTERN_FIELDS: Readonly<Record<string, EditField>> = {
  artist: 'artists',
  albumartist: 'albumArtists',
  album: 'album',
  title: 'title',
  track: 'track',
  disc: 'disc',
  year: 'year',
  genre: 'genres',
};
export const DEFAULT_NAME_PATTERN = '{track} - {title}';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A matcher for a pattern such as `{artist} - {title}` or `{artist}/{album}/{track} {title}`:
 * each `/` reaches one folder up from the file. Null when the pattern names an unknown field or
 * none at all.
 */
export function namePattern(pattern: string): ((rel: string) => TagChanges | null) | null {
  const fields: EditField[] = [];
  let source = '';
  let rest = pattern.trim();
  while (rest !== '') {
    const m = /^\{([a-z]+)\}/.exec(rest);
    if (m) {
      const field = PATTERN_FIELDS[m[1] ?? ''];
      if (!field) return null;
      fields.push(field);
      source += NUMBERS.has(field) ? '(\\d{1,4})' : '([^/]+?)';
      rest = rest.slice(m[0].length);
    } else {
      source += escape(rest.charAt(0));
      rest = rest.slice(1);
    }
  }
  if (fields.length === 0) return null;
  const re = new RegExp(`^${source}$`, 'u');
  const depth = pattern.split('/').length;
  return (rel) => {
    const parts = rel.split('/');
    const name = parts.pop() ?? '';
    const stem = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
    const m = re.exec([...parts.slice(parts.length - depth + 1), stem].join('/'));
    if (!m) return null;
    const out: Record<string, unknown> = {};
    fields.forEach((f, i) => {
      const v = parse(f, m[i + 1] ?? '');
      if (v !== undefined) out[f] = v;
    });
    return out;
  };
}

// A file name from tags -------------------------------------------------------------------------

const extOf = (rel: string): string => rel.slice(rel.lastIndexOf('.') + 1);

/**
 * The path filing gives these values under the naming templates (naming.md §1), with the file's
 * own extension; null when it is where the file already is (letter case aside).
 */
export function renamed(
  rel: string,
  v: TagValues,
  templates: { album: string; singles: string },
): string | null {
  const info: TrackInfo = {
    title: v.title,
    artists: v.artists,
    album: v.album || null,
    albumArtists: v.albumArtists,
    track: v.track,
    trackTotal: v.trackTotal,
    disc: v.disc,
    discTotal: v.discTotal,
    year: v.year,
    genres: v.genres,
  };
  const to = previewPath(info, templateFor(info, templates.album, templates.singles), extOf(rel));
  return to.normalize('NFC').toLowerCase() === rel.normalize('NFC').toLowerCase() ? null : to;
}

/** `v` with the fields `set` sets. */
export function withChanges(v: TagValues, set: TagChanges | undefined | null): TagValues {
  const out: Record<string, unknown> = { ...v };
  for (const f of EDIT_FIELDS) if (set?.[f] !== undefined) out[f] = set[f];
  return out as TagValues;
}
