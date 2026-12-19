// M3U8 export (phase-1 §1.6): UTF-8, extended M3U, each path relative to the playlist file with
// `/` separators like every path Nusic stores (naming.md), so the file keeps working when the
// folder it sits in moves with the music (ADR-078).
import nodePath from 'node:path';
import { APP_NAME } from '../../shared/constants';
import type { ExportRow } from './playlists';

/** Control characters (newlines included) would start a new line, so a title could add a path. */
const oneLine = (s: string): string => s.replace(/\p{Cc}+/gu, ' ').trim();

export interface M3u {
  text: string;
  /** Items written. */
  written: number;
  /** Items left out: no file (the track is gone) or a path no M3U line can hold. */
  skipped: number;
}

/** Where a row's file is relative to `dir`, `/`-separated; null when no line can hold it. */
function relativeTo(r: ExportRow, dir: string, path: typeof nodePath): string | null {
  if (r.root === null || r.relPath === null || /[\r\n]/.test(r.relPath)) return null;
  const file = path.join(r.root, ...r.relPath.split('/'));
  // A different drive on Windows has no relative path: path.relative returns it absolute.
  return path.relative(dir, file).split(path.sep).join('/');
}

/**
 * The playlist as M3U8 for a file in `dir`. `path` is the platform's path module (injected so
 * tests can check Windows paths anywhere).
 */
export function m3u8(
  name: string,
  rows: readonly ExportRow[],
  dir: string,
  path: typeof nodePath = nodePath,
): M3u {
  const lines = ['#EXTM3U', `#PLAYLIST:${oneLine(name)}`];
  let skipped = 0;
  for (const r of rows) {
    let rel = relativeTo(r, dir, path);
    if (rel === null) {
      skipped++;
      continue;
    }
    // A line starting with '#' is a comment or a directive, never a path.
    if (rel.startsWith('#')) rel = `./${rel}`;
    const seconds = r.durationMs === null ? -1 : Math.round(r.durationMs / 1000);
    const title = oneLine(r.title ?? '');
    const artist = oneLine(r.artist ?? '');
    lines.push(
      `#EXTINF:${String(seconds)},${artist && title ? `${artist} - ${title}` : artist || title}`,
      rel,
    );
  }
  return { text: `${lines.join('\n')}\n`, written: rows.length - skipped, skipped };
}

/**
 * The playlist as JSPF (XSPF as JSON) for a file in `dir`: the JSON form of the backup (ADR-374).
 * Locations are paths relative to the file, as in the M3U8, so Import playlists reads it back
 * against the library; a title, artist, album and length name each song where they can't.
 */
export function jspf(
  name: string,
  rows: readonly ExportRow[],
  dir: string,
  path: typeof nodePath = nodePath,
): M3u {
  const track = [];
  let skipped = 0;
  for (const r of rows) {
    const rel = relativeTo(r, dir, path);
    if (rel === null) {
      skipped++;
      continue;
    }
    track.push({
      location: [rel],
      ...(r.title ? { title: r.title } : {}),
      ...(r.artist ? { creator: r.artist } : {}),
      ...(r.album ? { album: r.album } : {}),
      ...(r.durationMs === null ? {} : { duration: r.durationMs }),
    });
  }
  const text = `${JSON.stringify({ playlist: { title: name, creator: APP_NAME, track } }, null, 2)}\n`;
  return { text, written: track.length, skipped };
}

/** A file name for the save dialog: one path component, nothing a filesystem refuses. */
export function exportFileName(name: string, ext = 'm3u8'): string {
  const base = Array.from(oneLine(name).replace(/[/\\:*?"<>|]/g, '_'))
    .slice(0, 120) // code points, so a surrogate pair is never split
    .join('')
    .replace(/[. ]+$/, '')
    .replace(/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/iu, '$1_');
  return `${base === '' || /^\.+$/.test(base) ? 'playlist' : base}.${ext}`;
}
