// The TagWriter interface (ADR-009, architecture.md §12). Downloads (phase-2 §2.4) and later the
// tag editor (phase-4 §4.6) write tags only through it. Its implementation drives taglib-wasm in
// the `tagger` utility process (taglib-tag-writer.ts, ADR-127).
import { extname } from 'node:path';
import type { Result } from '../../shared/result';

/** The formats every TagWriter handles (phase-2 §2.4, ADR-009), by file extension. */
export const TAGGABLE = ['mp3', 'm4a', 'flac', 'ogg', 'opus'] as const;
export type Taggable = (typeof TAGGABLE)[number];

export const taggable = (path: string): Taggable | null => {
  const ext = extname(path).slice(1).toLowerCase();
  return (TAGGABLE as readonly string[]).includes(ext) ? (ext as Taggable) : null;
};

export interface Picture {
  data: Uint8Array;
  mime: 'image/jpeg' | 'image/png';
}

export interface Position {
  no: number;
  total: number | null;
}

/**
 * The values Nusic owns. Writing sets each of them, and removes it from the file when it is
 * empty; every other field in the file is left as it was.
 */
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
  cover: Picture | null;
  /** Custom fields by name, such as NUSIC_SOURCE. */
  custom: Record<string, string>;
}

export interface WriteOptions {
  /**
   * The file's real path must be inside this folder: a library root, or the job's staging. The
   * folder itself must be inside a registered library root or the staging folder.
   */
  within: string;
  /** The ID3v2 version for an MP3 (`tags.id3v2Version`); never ID3v1. */
  id3v2Version: 3 | 4;
  signal: AbortSignal;
  timeoutMs: number;
}

/** Writes tags atomically: the file is replaced whole, or left untouched. */
export interface TagWriter {
  write(path: string, tags: Tags, o: WriteOptions): Promise<Result<void>>;
}
