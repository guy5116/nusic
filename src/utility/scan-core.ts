// Scanner pass 1 (phase-1 §1.1): walk → filter by extension and magic bytes → tags with
// music-metadata (`skipCovers`) → batches. Pass 2 (phase-1 §1.2) then reads cover bytes from
// tags or `cover.*`/`folder.*`/`front.*` next to the files and sends each new one once, by
// SHA-256. It only reads bytes; images are decoded in the tasks window (ADR-015).
// Runs in the scanner utility process; no Electron APIs.
import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import {
  lstat,
  open,
  opendir,
  readFile as readBytes,
  realpath,
  stat,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { parseFile, selectCover, type IAudioMetadata, type ILyricsTag } from 'music-metadata';
import { decodeText } from '../main/import/formats';
import { isInside } from '../main/util/paths';
import { MAGIC_WINDOW, sniffAudio } from '../shared/audio-magic';
import { TEMP_FILE_PREFIX, TEMP_FILE_RE } from '../shared/constants';
import { COVER_MAX_BYTES, coverFileRank, imageMime, isCoverFileName } from '../shared/covers';
import {
  LRC_MAX_CHARS,
  LYRICS_MAX_LINES,
  parseLrc,
  plainLyrics,
  timedLyrics,
  type Lyrics,
} from '../shared/lyrics';
import {
  COVER_BATCH_BYTES,
  type CoverImage,
  type CoverRecord,
  extensionOf,
  isAudioName,
  lrcSig,
  isSkippedFileName,
  MAX_TAG_LENGTH,
  MTIME_TOLERANCE_MS,
  SCAN_BATCH_SIZE,
  WALK_BEAT_MS,
  type IssueReason,
  type ScanJob,
  type ScanRecord,
  type ScannerMessage,
  type Tags,
  UNSUPPORTED_EXT,
} from '../shared/scanner-protocol';

const PARSE_CONCURRENCY = 8;
/** A temp file this old was left by an interrupted tag write or filing (phase-1 §1.1). */
export const STALE_TEMP_MS = 60 * 60 * 1000;
const PARSE_TIMEOUT_MS = 30_000;
/** An .lrc past this size is not read (four bytes a character is UTF-8's worst case). */
const LRC_MAX_BYTES = LRC_MAX_CHARS * 4;

interface FileRef {
  abs: string;
  size: number;
  mtimeMs: number;
}

export interface WalkEntry {
  rel: string;
  abs: string;
  size: number;
  mtimeMs: number;
  /** A folder the walk couldn't open: listed so nothing under it disappears silently. */
  folder?: true;
  /** The .lrc beside it: the same name with `.lrc` (any case) instead of its extension. */
  lrc?: FileRef;
}

/** A path without its extension: an audio file and its .lrc share it. */
const stemOf = (rel: string): string => rel.replace(/\.[^./]*$/, '');
const isLrcName = (name: string): boolean => extensionOf(name) === '.lrc';

/**
 * Lists audio files under `root`. Symlinks are followed only when their target stays inside the
 * root; every directory is entered once by realpath, which stops loops and duplicate subtrees.
 * Dot-directories (trash, `.nusic`, VCS) and AppleDouble `._` files are skipped. A subfolder
 * that can't be opened becomes a `folder` entry; an unopenable root throws. Folder images
 * (`cover.*`, `folder.*`, `front.*`) go into `covers`, keyed by their folder's relative path.
 * A `.nusic-tmp-*` file older than an hour is deleted: only Nusic makes them (ADR-273).
 * Each file gets the .lrc beside it, if any (ADR-281).
 */
export async function walk(
  root: string,
  onDir?: () => void,
  covers?: Map<string, WalkEntry[]>,
): Promise<WalkEntry[]> {
  const rootReal = await realpath(root);
  const dirsSeen = new Set<string>();
  const byReal = new Map<string, WalkEntry & { linked: boolean }>();
  // Linked folders are entered after every real one, so files keep their real location.
  const linkedDirs: [string, string, string][] = [];
  const closed: WalkEntry[] = [];
  const lrcs = new Map<string, FileRef>();

  const visit = async (dirAbs: string, dirReal: string, relDir: string): Promise<void> => {
    if (dirsSeen.has(dirReal)) return;
    dirsSeen.add(dirReal);
    let entries: Dirent[];
    try {
      entries = [];
      for await (const d of await opendir(dirAbs)) entries.push(d);
    } catch (e) {
      if (relDir === '') throw e;
      // size and mtime 0, so an unchanged rescan sees it as unchanged
      closed.push({ rel: relDir, abs: dirAbs, size: 0, mtimeMs: 0, folder: true });
      return;
    }
    onDir?.();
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
        if (isFile && !linked && d.name.startsWith(TEMP_FILE_PREFIX)) {
          const st = await lstat(abs).catch(() => null);
          // Only a name of exactly the tagger's shape: a file of the user's that merely starts
          // with the prefix is skipped like any temp file, never deleted.
          if (TEMP_FILE_RE.test(d.name) && st?.isFile() && Date.now() - st.mtimeMs > STALE_TEMP_MS)
            await unlink(abs).catch(() => undefined);
          return;
        }
        const cover = covers !== undefined && isCoverFileName(d.name);
        const lrc = isLrcName(d.name);
        if (!isFile || isSkippedFileName(d.name) || !(cover || lrc || isAudioName(d.name))) return;
        let st;
        try {
          st = await stat(abs);
        } catch {
          return; // vanished during the walk
        }
        if (lrc) {
          lrcs.set(stemOf(rel), { abs, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
          return;
        }
        if (cover) {
          const list = covers.get(relDir) ?? [];
          list.push({ rel, abs, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
          covers.set(relDir, list);
          return;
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
    .map(({ linked: _linked, ...e }): WalkEntry => {
      const lrc = lrcs.get(stemOf(e.rel));
      return lrc ? { ...e, lrc } : e;
    })
    .concat(closed)
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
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
    const head = new Uint8Array(MAGIC_WINDOW);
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
    durationMs: f.duration === undefined ? null : whole(f.duration * 1000) || null,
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
    // Each genre is its own value, as music-metadata reads them; ";" is not split (ADR-128).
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
    lyrics: embeddedLyrics(c.lyrics),
  };
}

/** Lyrics entries a tag type and the words of a synced frame may hold, at most. */
const MAX_LYRICS_TAGS = 20;
const MAX_SYNC_ENTRIES = LYRICS_MAX_LINES * 20;

/**
 * The tags' lyrics: the first synced entry in milliseconds, else the first unsynced text. SYLT
 * with MPEG-frame times, and content other than lyrics (chords, events), are left out.
 */
export function embeddedLyrics(tags: readonly ILyricsTag[] | undefined): Lyrics | null {
  let plain: Lyrics | null = null;
  for (const tag of (tags ?? []).slice(0, MAX_LYRICS_TAGS)) {
    if (tag.contentType > 1) continue; // 0 other, 1 lyrics
    if (tag.timeStampFormat === 2 && tag.syncText.length > 0) {
      const synced = timedLyrics(syncedLines(tag.syncText.slice(0, MAX_SYNC_ENTRIES)));
      if (synced) return synced;
    }
    if (tag.text) plain ??= plainLyrics(tag.text);
  }
  return plain;
}

/**
 * Lines of a synced frame. A SYLT frame may time each word: then a line break at the start or
 * end of an entry is what separates lines, and a line starts at its first word.
 */
function syncedLines(
  entries: readonly ILyricsTag['syncText'][number][],
): { ms: number; text: string }[] {
  const byWord = entries.some((e) => /^[\r\n]|[\r\n]$/.test(e.text));
  const lines: { ms: number; text: string }[] = [];
  let open = false;
  for (const e of entries) {
    if (e.timestamp === undefined) continue;
    const text = e.text.replace(/[\r\n]+/g, byWord ? '' : ' ');
    const last = lines.at(-1);
    if (byWord && open && last && !/^[\r\n]/.test(e.text)) last.text += text;
    else lines.push({ ms: e.timestamp, text });
    open = !/[\r\n]$/.test(e.text);
  }
  return lines;
}

/** An .lrc's lyrics: at most LRC_MAX_BYTES read, decoded as playlist files are. Never throws. */
async function readLrc(f: FileRef): Promise<Lyrics | null> {
  if (f.size > LRC_MAX_BYTES) return null;
  try {
    const fh = await open(f.abs, 'r');
    try {
      const buf = new Uint8Array(Math.min(f.size, LRC_MAX_BYTES));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return parseLrc(decodeText(buf.subarray(0, bytesRead)));
    } finally {
      await fh.close();
    }
  } catch {
    return null;
  }
}

/** Pass 1 for one file: never throws; failures become a reason. */
export async function readFile(e: WalkEntry): Promise<ScanRecord> {
  const sig = e.lrc ? lrcSig(e.lrc) : null;
  const base = { rel: e.rel, size: e.size, mtimeMs: e.mtimeMs };
  // A failed file still records its .lrc's signature, so it isn't read again for it.
  const fail = (error: IssueReason): ScanRecord => ({
    ...base,
    tags: null,
    error,
    lrc: sig === null ? null : { sig, lyrics: null },
  });
  if (e.folder) return fail('folder_unreadable');
  if (UNSUPPORTED_EXT.has(extensionOf(e.rel))) return fail('unsupported');
  try {
    if (!(await looksLikeAudio(e.abs))) return fail('not_audio');
  } catch {
    return fail('unreadable');
  }
  try {
    const meta = await parseFile(e.abs, {
      skipCovers: true,
      // Count frames for MP3 without a Xing header and read Ogg/Opus's last page: the element's
      // own estimate can be minutes off, and the library duration wins (ADR-018).
      duration: true,
      id3v23Separator: '', // keep "AC/DC" whole; Nusic splits artists itself
      signal: AbortSignal.timeout(PARSE_TIMEOUT_MS),
    });
    if (meta.format.hasAudio === false) return fail('not_audio');
    const tags = toTags(meta);
    const lrc = e.lrc && sig !== null ? { sig, lyrics: await readLrc(e.lrc) } : null;
    return { ...base, tags, error: null, lrc };
  } catch (x) {
    return fail(x instanceof Error && x.name === 'TimeoutError' ? 'timeout' : 'corrupt');
  }
}

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
/** A cover Nusic may store: an accepted image type within the byte limit. Never decoded here. */
const usable = (b: Uint8Array): boolean => b.byteLength <= COVER_MAX_BYTES && imageMime(b) !== null;
const folderOf = (rel: string): string => rel.slice(0, Math.max(0, rel.lastIndexOf('/')));

/** The file's front cover (or first picture) from its tags, if usable. Never throws. */
export async function embeddedCover(abs: string): Promise<Uint8Array | null> {
  try {
    const meta = await parseFile(abs, { signal: AbortSignal.timeout(PARSE_TIMEOUT_MS) });
    const picture = selectCover(meta.common.picture);
    return picture && usable(picture.data) ? picture.data : null;
  } catch {
    return null;
  }
}

/** A folder's images in order of preference: cover, folder, front, then by name. */
const preferred = (images: readonly WalkEntry[] = []): WalkEntry[] =>
  images.toSorted(
    (a, b) =>
      coverFileRank(a.rel.slice(a.rel.lastIndexOf('/') + 1)) -
        coverFileRank(b.rel.slice(b.rel.lastIndexOf('/') + 1)) || (a.rel < b.rel ? -1 : 1),
  );

/** `art` for covers from a folder: changes whenever one of its images is added, edited or removed. */
export function folderArt(images?: readonly WalkEntry[]): string {
  const list = preferred(images);
  if (list.length === 0) return 'dir:';
  return `dir:${sha256(Buffer.from(list.map((e) => `${e.rel}:${String(e.size)}:${String(e.mtimeMs)}`).join('\n'))).slice(0, 16)}`;
}

/** The first usable folder image. */
async function folderCover(images?: readonly WalkEntry[]): Promise<Uint8Array | null> {
  for (const e of preferred(images)) {
    if (e.size > COVER_MAX_BYTES) continue;
    try {
      const bytes = await readBytes(e.abs);
      if (usable(bytes)) return bytes;
    } catch {
      // unreadable: try the next one
    }
  }
  return null;
}

/** Runs `fn` over files: suspects from an earlier crash one at a time first, then in parallel. */
async function eachFile(
  files: readonly WalkEntry[],
  isolate: ReadonlySet<string>,
  fn: (e: WalkEntry) => Promise<void>,
  flush: () => void,
): Promise<void> {
  for (const e of files.filter((x) => isolate.has(x.rel))) {
    await fn(e);
    flush(); // so main knows this suspect finished
  }
  const rest = files.filter((x) => !isolate.has(x.rel));
  let next = 0;
  await Promise.all(
    Array.from({ length: PARSE_CONCURRENCY }, async () => {
      while (next < rest.length) {
        const e = rest[next++];
        if (e) await fn(e);
      }
    }),
  );
  flush();
}

/** Runs one scan job, posting messages as it goes. */
export async function runJob(job: ScanJob, post: (m: ScannerMessage) => void): Promise<void> {
  const known = new Map(
    job.known.map(([rel, size, mtimeMs, lrc]) => [rel, { size, mtimeMs, lrc }]),
  );
  let entries: WalkEntry[] = [];
  const folderImages = new Map<string, WalkEntry[]>();
  let reachable = true;
  let dirs = 0;
  const beat = setInterval(() => {
    post({ t: 'walking', dirs });
  }, WALK_BEAT_MS);
  try {
    entries = await walk(job.root, () => dirs++, folderImages);
  } catch {
    reachable = false; // unplugged drive or deleted folder: everything known is missing
  } finally {
    clearInterval(beat);
  }
  const present = new Set(entries.map((e) => e.rel));
  const vanished = [...known.keys()].filter((rel) => !present.has(rel));
  const todo = entries.filter((e) => {
    const k = known.get(e.rel);
    return (
      !k ||
      k.size !== e.size ||
      Math.abs(k.mtimeMs - e.mtimeMs) > MTIME_TOLERANCE_MS ||
      // A track's .lrc appeared, changed or went (ADR-281); "Couldn't import" files carry none.
      (k.lrc !== undefined && k.lrc !== (e.lrc ? lrcSig(e.lrc) : null))
    );
  });
  post({ t: 'walked', reachable, vanished, total: entries.length, toParse: todo.length });

  // Pass 1: tags only.
  let batch: ScanRecord[] = [];
  const flush = (): void => {
    if (batch.length === 0) return;
    post({ t: 'batch', records: batch });
    batch = [];
  };
  const parsed = new Set<string>();
  const isolate = new Set(job.isolate);
  await eachFile(
    todo,
    isolate,
    async (e) => {
      post({ t: 'file', rel: e.rel, size: e.size, mtimeMs: e.mtimeMs });
      const record = await readFile(e); // before touching `batch`: flush() may replace it meanwhile
      if (record.tags) parsed.add(e.rel);
      batch.push(record);
      if (batch.length >= SCAN_BATCH_SIZE) flush();
    },
    flush,
  );

  // Pass 2: covers for tracks parsed just now, never looked at, or whose folder images changed.
  const art = new Map(job.art);
  const reparsed = new Set(todo.map((e) => e.rel));
  const needsCover = (e: WalkEntry): boolean => {
    if (reparsed.has(e.rel)) return parsed.has(e.rel);
    const a = art.get(e.rel);
    if (a === undefined) return false; // not a track main keeps covers for
    return (
      a === null || (a.startsWith('dir:') && a !== folderArt(folderImages.get(folderOf(e.rel))))
    );
  };
  const sent = new Set(job.covers);
  let records: CoverRecord[] = [];
  let images: CoverImage[] = [];
  let imageBytes = 0;
  const flushCovers = (): void => {
    if (records.length === 0 && images.length === 0) return;
    post({ t: 'covers', records, images });
    records = [];
    images = [];
    imageBytes = 0;
  };
  const send = (hash: string, bytes: Uint8Array): void => {
    if (sent.has(hash)) return;
    sent.add(hash);
    images.push({ hash, bytes });
    imageBytes += bytes.byteLength;
  };
  // One read per folder; its bytes are sent once and not kept.
  const folders = new Map<string, Promise<{ art: string; hash: string | null }>>();
  const fromFolder = (dir: string): Promise<{ art: string; hash: string | null }> => {
    let p = folders.get(dir);
    if (!p) {
      const list = folderImages.get(dir);
      p = folderCover(list).then((bytes) => {
        const hash = bytes ? sha256(bytes) : null;
        if (bytes && hash) send(hash, bytes);
        return { art: folderArt(list), hash };
      });
      folders.set(dir, p);
    }
    return p;
  };
  await eachFile(
    entries.filter((e) => !e.folder && needsCover(e)),
    isolate,
    async (e) => {
      post({ t: 'file', rel: e.rel, size: e.size, mtimeMs: e.mtimeMs, pass: 2 });
      const embedded = await embeddedCover(e.abs);
      let record: CoverRecord;
      if (embedded) {
        const hash = sha256(embedded);
        send(hash, embedded);
        record = { rel: e.rel, art: 'tag', hash };
      } else record = { rel: e.rel, ...(await fromFolder(folderOf(e.rel))) };
      records.push(record);
      if (
        records.length >= SCAN_BATCH_SIZE ||
        images.length >= SCAN_BATCH_SIZE ||
        imageBytes >= COVER_BATCH_BYTES
      )
        flushCovers();
    },
    flushCovers,
  );
  post({ t: 'done' });
}
