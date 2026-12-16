// M3U8 export (phase-1 §1.6): UTF-8, extended M3U, each path relative to the playlist file with
// `/` separators like every path Nusic stores (naming.md), so the file keeps working when the
// folder it sits in moves with the music (ADR-078).
import nodePath from 'node:path';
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
    if (r.root === null || r.relPath === null || /[\r\n]/.test(r.relPath)) {
      skipped++;
      continue;
    }
    const file = path.join(r.root, ...r.relPath.split('/'));
    // A different drive on Windows has no relative path: path.relative returns it absolute.
    let rel = path.relative(dir, file).split(path.sep).join('/');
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

/** A file name for the save dialog: one path component, nothing a filesystem refuses. */
export function exportFileName(name: string): string {
  const base = Array.from(oneLine(name).replace(/[/\\:*?"<>|]/g, '_'))
    .slice(0, 120) // code points, so a surrogate pair is never split
    .join('')
    .replace(/[. ]+$/, '')
    .replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i, '$1_');
  return `${base === '' || /^\.+$/.test(base) ? 'playlist' : base}.m3u8`;
}
