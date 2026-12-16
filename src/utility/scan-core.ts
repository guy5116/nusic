// Scanner pass 1 (phase-1 §1.1): walk → filter by extension and magic bytes → tags with
// music-metadata (`skipCovers`) → batches. Runs in the scanner utility process; no Electron APIs.
// Pass 2 (cover bytes, milestone 1.2) hooks in after pass 1 for the tracks main reports back.
import type { Dirent } from 'node:fs';
import { open, opendir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseFile, type IAudioMetadata } from 'music-metadata';
import { isInside } from '../main/util/paths';
import {
  extensionOf,
  isAudioName,
  MAX_TAG_LENGTH,
  MTIME_TOLERANCE_MS,
  SCAN_BATCH_SIZE,
  type IssueReason,
  type ScanJob,
  type ScanRecord,
  type ScannerMessage,
  type Tags,
  UNSUPPORTED_EXT,
} from '../shared/scanner-protocol';

const PARSE_CONCURRENCY = 8;
const PARSE_TIMEOUT_MS = 30_000;

export interface WalkEntry {
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
}

/**
 * Lists audio files under `root`. Symlinks are followed only when their target stays inside the
 * root; every directory is entered once by realpath, which stops loops and duplicate subtrees.
 * Dot-directories (trash, `.nusic`, VCS) and AppleDouble `._` files are skipped.
 */
export async function walk(root: string): Promise<WalkEntry[]> {
  const rootReal = await realpath(root);
  const dirsSeen = new Set<string>();
  const byReal = new Map<string, WalkEntry & { linked: boolean }>();
  // Linked folders are entered after every real one, so files keep their real location.
  const linkedDirs: [string, string, string][] = [];

  const visit = async (dirAbs: string, dirReal: string, relDir: string): Promise<void> => {
    if (dirsSeen.has(dirReal)) return;
    dirsSeen.add(dirReal);
    let entries: Dirent[];
    try {
      entries = [];
      for await (const d of await opendir(dirAbs)) entries.push(d);
    } catch {
      return; // ponytail: unreadable subfolders are skipped; report them with the root status if asked
    }
    const subdirs: [string, string, string][] = [];
    await Promise.all(
      entries.map(async (d) => {
        const abs = join(dirAbs, d.name);
        const rel = relDir ? `${relDir}/${d.name}` : d.name;
        let real = join(dirReal, d.name);
        let isDir = d.isDirectory();
        let isFile = d.isFile();
        const linked = d.isSymbolicLink();
        if (linked) {
          try {
            real = await realpath(abs);
            const st = await stat(real);
            isDir = st.isDirectory();
            isFile = st.isFile();
          } catch {
            return; // dangling link
          }
          if (!isInside(real, rootReal)) return;
        }
        if (isDir) {
          if (!d.name.startsWith('.')) (linked ? linkedDirs : subdirs).push([abs, real, rel]);
          return;
        }
        if (!isFile || d.name.startsWith('._') || !isAudioName(d.name)) return;
        let st;
        try {
          st = await stat(abs);
        } catch {
          return; // vanished during the walk
        }
        const prev = byReal.get(real);
        // The same file reached twice (through a link): keep the real location.
        if (prev && (linked || !prev.linked)) return;
        byReal.set(real, { rel, abs, size: st.size, mtimeMs: Math.floor(st.mtimeMs), linked });
      }),
    );
    for (const [abs, real, rel] of subdirs) await visit(abs, real, rel);
  };

  await visit(root, rootReal, '');
  for (let next = linkedDirs.shift(); next; next = linkedDirs.shift()) await visit(...next);
  return [...byReal.values()]
    .map(({ linked: _linked, ...e }) => e)
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/** True when the bytes (after any ID3v2 tag) start like a format we support. */
export function sniffAudio(head: Uint8Array): boolean {
  const at = (ascii: string, o: number): boolean =>
    Array.from({ length: ascii.length }, (_, i) => i).every(
      (i) => head[o + i] === ascii.charCodeAt(i),
    );
  if (at('fLaC', 0) || at('OggS', 0)) return true;
  if ((at('RIFF', 0) || at('RF64', 0)) && at('WAVE', 8)) return true;
  if (at('ftyp', 4)) return true;
  // MPEG audio or ADTS frame sync within the window (encoders may leave padding first).
  for (let i = 0; i + 1 < head.length; i++) {
    if (head[i] === 0xff && ((head[i + 1] ?? 0) & 0xe0) === 0xe0) return true;
  }
  return false;
}

/** Reads the first bytes past any ID3v2 tag and sniffs them. */
export async function looksLikeAudio(file: string): Promise<boolean> {
  const fh = await open(file, 'r');
  try {
    const header = new Uint8Array(10);
    await fh.read(header, 0, 10, 0);
    let offset = 0;
    if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
      const size =
        ((header[6] ?? 0) << 21) |
        ((header[7] ?? 0) << 14) |
        ((header[8] ?? 0) << 7) |
        (header[9] ?? 0);
      offset = 10 + size + ((header[5] ?? 0) & 0x10 ? 10 : 0);
    }
    const head = new Uint8Array(4096);
    const { bytesRead } = await fh.read(head, 0, head.length, offset);
    return sniffAudio(head.subarray(0, bytesRead));
  } finally {
    await fh.close();
  }
}

const clip = (s: string | undefined): string | null =>
  s === undefined || s.trim() === '' ? null : s.slice(0, MAX_TAG_LENGTH);
const clipList = (xs: readonly string[] | undefined): string[] =>
  (xs ?? [])
    .map(clip)
    .filter((s): s is string => s !== null)
    .slice(0, 50);
const whole = (n: number | undefined): number | null =>
  n === undefined || !Number.isFinite(n) || n < 0 ? null : Math.round(n);
const finite = (n: number | undefined): number | null =>
  n === undefined || !Number.isFinite(n) ? null : n;
const idOf = (s: string | undefined): string | null => (s ? s.slice(0, 100) : null);

export function toTags(m: IAudioMetadata): Tags {
  const { format: f, common: c } = m;
  return {
    durationMs: f.duration === undefined ? null : whole(f.duration * 1000),
    container: clip(f.container),
    codec: clip(f.codec),
    bitrate: whole(f.bitrate),
    sampleRate: whole(f.sampleRate),
    channels: whole(f.numberOfChannels),
    title: clip(c.title),
    titleSort: clip(c.titleSort),
    artist: clip(c.artist),
    artists: clipList(c.artists),
    artistSort: clip(c.artistSort),
    albumArtist: clip(c.albumArtist),
    album: clip(c.album),
    trackNo: whole(c.trackNumber),
    trackTotal: whole(c.trackTotal),
    discNo: whole(c.discNumber),
    discTotal: whole(c.discTotal),
    year: whole(c.year),
    genres: clipList(c.genres),
    compilation: c.compilation === true,
    isrc: idOf(c.isrcs?.[0]),
    mbRecordingId: idOf(c.mbRecordingId),
    mbReleaseId: idOf(c.mbReleaseId),
    mbReleaseGroupId: idOf(c.mbReleaseGroupId),
    rgTrackGain: finite(c.replayGainTrackGain?.dB),
    rgTrackPeak: finite(c.replayGainTrackPeak?.ratio),
    rgAlbumGain: finite(c.replayGainAlbumGain?.dB),
    rgAlbumPeak: finite(c.replayGainAlbumPeak?.ratio),
    remixers: clipList(c.remixers),
    hasLyrics: (c.lyrics?.length ?? 0) > 0,
    hasSyncedLyrics: (c.lyrics ?? []).some((l) => l.syncText.length > 0),
  };
}

/** Pass 1 for one file: never throws; failures become a reason. */
export async function readFile(e: WalkEntry): Promise<ScanRecord> {
  const base = { rel: e.rel, size: e.size, mtimeMs: e.mtimeMs };
  const fail = (error: IssueReason): ScanRecord => ({ ...base, tags: null, error });
  if (UNSUPPORTED_EXT.has(extensionOf(e.rel))) return fail('unsupported');
  try {
    if (!(await looksLikeAudio(e.abs))) return fail('not_audio');
  } catch {
    return fail('unreadable');
  }
  try {
    const meta = await parseFile(e.abs, {
      skipCovers: true,
      id3v23Separator: '', // keep "AC/DC" whole; Nusic splits artists itself
      signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
    });
    if (meta.format.hasAudio === false) return fail('not_audio');
    return { ...base, tags: toTags(meta), error: null };
  } catch (x) {
    return fail(x instanceof Error && x.name === 'TimeoutError' ? 'timeout' : 'corrupt');
  }
}

/** Runs one scan job, posting messages as it goes. */
export async function runJob(job: ScanJob, post: (m: ScannerMessage) => void): Promise<void> {
  const known = new Map(job.known.map(([rel, size, mtimeMs]) => [rel, { size, mtimeMs }]));
  let entries: WalkEntry[] = [];
  let reachable = true;
  try {
    entries = await walk(job.root);
  } catch {
    reachable = false; // unplugged drive or deleted folder: everything known is missing
  }
  const present = new Set(entries.map((e) => e.rel));
  const vanished = [...known.keys()].filter((rel) => !present.has(rel));
  const todo = entries.filter((e) => {
    const k = known.get(e.rel);
    return !k || k.size !== e.size || Math.abs(k.mtimeMs - e.mtimeMs) > MTIME_TOLERANCE_MS;
  });
  post({ t: 'walked', reachable, vanished, total: entries.length, toParse: todo.length });

  let batch: ScanRecord[] = [];
  const flush = (): void => {
    if (batch.length === 0) return;
    post({ t: 'batch', records: batch });
    batch = [];
  };
  const one = async (e: WalkEntry): Promise<void> => {
    post({ t: 'file', rel: e.rel, size: e.size, mtimeMs: e.mtimeMs });
    const record = await readFile(e); // before touching `batch`: flush() may replace it meanwhile
    batch.push(record);
    if (batch.length >= SCAN_BATCH_SIZE) flush();
  };

  const isolate = new Set(job.isolate);
  for (const e of todo.filter((x) => isolate.has(x.rel))) {
    await one(e);
    flush(); // so main knows this suspect finished
  }
  const rest = todo.filter((x) => !isolate.has(x.rel));
  let next = 0;
  await Promise.all(
    Array.from({ length: PARSE_CONCURRENCY }, async () => {
      while (next < rest.length) {
        const e = rest[next++];
        if (e) await one(e);
      }
    }),
  );
  flush();
  post({ t: 'done' });
}
