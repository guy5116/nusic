// The TagWriter interface (ADR-009, architecture.md §12). Downloads (phase-2 §2.4) and the tag
// editor (phase-4 §4.6) write tags only through it. Its implementation drives taglib-wasm in the
// `tagger` utility process (taglib-tag-writer.ts, ADR-127). A write is a patch of TagLib
// properties; it answers with what those properties (and pictures) were before, which is the
// undo snapshot (data-model.md §Undo, ADR-270).
import { extname } from 'node:path';
import type { Result } from '../../shared/result';

/** The formats every TagWriter handles (phase-2 §2.4, ADR-009), by file extension. */
export const TAGGABLE = ['mp3', 'm4a', 'flac', 'ogg', 'opus'] as const;
export type Taggable = (typeof TAGGABLE)[number];

export const taggable = (path: string): Taggable | null => {
  const ext = extname(path).slice(1).toLowerCase();
  return (TAGGABLE as readonly string[]).includes(ext) ? (ext as Taggable) : null;
};

/** An embedded picture as TagLib reports it; `type` is TagLib's name ("FrontCover", "Artist"…). */
export interface Picture {
  data: Uint8Array;
  mime: string;
  type: string;
  description: string;
}

/** TagLib property keys (TITLE, ARTIST, TRACKNUMBER…) and their values; [] removes the field. */
export type Props = Record<string, string[]>;

/** What a write changes: these properties, and all pictures unless `pictures` is null. */
export interface TagPatch {
  props: Props;
  pictures: Picture[] | null;
}

/**
 * The values a write replaced: every property whose values it changed (as TagLib named them),
 * the pictures if it replaced them, and an MP3's 128-byte ID3v1 block if it had one. Writing it
 * back as a patch, with `id3v1`, undoes the write (ADR-270).
 */
export interface TagSnapshot {
  props: Props;
  pictures: Picture[] | null;
  id3v1: Uint8Array | null;
}

export interface Written {
  before: TagSnapshot;
  /** The replaced file's size and mtime (ms, floored), as the scanner reads them. */
  size: number;
  mtimeMs: number;
}

export interface Position {
  no: number;
  total: number | null;
}

/** The values a download sets (phase-2 §2.4 step 6); every other field stays as it was. */
export interface Tags {
  title: string;
  /** Primary first. Each is its own value, in the format's native way (ADR-009). */
  artists: string[];
  album: string | null;
  albumArtists: string[];
  track: Position | null;
  disc: Position | null;
  year: number | null;
  genres: string[];
  /** The front cover; it replaces the file's pictures. Null leaves them as they are. */
  cover: { data: Uint8Array; mime: 'image/jpeg' | 'image/png' } | null;
  /** Custom fields by name, such as NUSIC_SOURCE. */
  custom: Record<string, string>;
}

const one = (v: string | number | null | undefined): string[] => (v ? [String(v)] : []);

/** A download's tags as a patch: every field Nusic owns is set, an empty one removed. */
export function patchOf(t: Tags): TagPatch {
  return {
    props: {
      TITLE: one(t.title),
      ARTIST: t.artists,
      ALBUM: one(t.album),
      ALBUMARTIST: t.albumArtists,
      TRACKNUMBER: one(t.track?.no),
      TRACKTOTAL: one(t.track?.total),
      DISCNUMBER: one(t.disc?.no),
      DISCTOTAL: one(t.disc?.total),
      DATE: one(t.year),
      GENRE: t.genres,
      ...Object.fromEntries(Object.entries(t.custom).map(([k, v]) => [k, one(v)])),
    },
    pictures: t.cover
      ? [{ data: t.cover.data, mime: t.cover.mime, type: 'FrontCover', description: '' }]
      : null,
  };
}

export interface WriteOptions {
  /**
   * The file's real path must be inside this folder: a library root, or the job's staging. The
   * folder itself must be inside a registered library root or the staging folder.
   */
  within: string;
  /** The ID3v2 version for an MP3 (`tags.id3v2Version`). */
  id3v2Version: 3 | 4;
  /**
   * A file the user already has (the editor, ADR-271): an existing ID3v2.3 or 2.4 tag keeps its
   * version and an existing ID3v1 tag is kept up to date. Otherwise (a download) the MP3 gets
   * `id3v2Version` and no ID3v1 (phase-2 §2.4).
   */
  preserve: boolean;
  /** Undo: this ID3v1 block replaces the one the write leaves, byte for byte. */
  id3v1?: Uint8Array | null;
  /**
   * Told what the write will replace once the new file is on disk, before it replaces the old
   * one: the editor saves its undo line here. False leaves the old file as it was (ADR-466).
   */
  commit?: (before: TagSnapshot) => Promise<boolean>;
  signal: AbortSignal;
  timeoutMs: number;
}

/** Writes tags atomically: the file is replaced whole, or left untouched. */
export interface TagWriter {
  write(path: string, patch: TagPatch, o: WriteOptions): Promise<Result<Written>>;
}
