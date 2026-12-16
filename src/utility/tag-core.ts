// The tagger utility's one job (ADR-009, security.md §8): write a file's tags with taglib-wasm,
// atomically, never leaving the folder main confined it to.
//   1. Resolve symlinks; the real file must be inside the real `within` (security.md threat 3).
//   2. Refuse a file the user can't write: a rename would bypass its mode.
//   3. Copy it to `.nusic-tmp-<uuid>-<name>` beside it (a reflink where the filesystem has
//      them; the mode is kept, the extension stays last so TagLib picks the format).
//   4. Edit the copy in place through taglib-wasm's path (WASI) mode. A path outside its WASI
//      preopens (a Windows UNC path, a drive mounted after the tagger started) is edited in
//      memory instead, up to 128 MB: that peaks at about 8× the file size.
//   5. fsync the copy, rename it over the original, fsync the folder.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, open, readFile, realpath, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  isFileOperationError,
  isInvalidFormatError,
  isUnsupportedFormatError,
  TagLib,
  type AudioFile,
} from 'taglib-wasm';
import type { TagError, TagJob } from '../main/tags/taglib-tag-writer';
import { taggable, type Tags } from '../main/tags/tag-writer';
import { isInside } from '../main/util/paths';

const MAX_BUFFER_BYTES = 128 * 2 ** 20;

let taglib: Promise<TagLib> | undefined;
// WASI only: the Emscripten fallback has no path mode, so it would read every file whole.
const lib = (): Promise<TagLib> => (taglib ??= TagLib.initialize({ forceWasmType: 'wasi' }));

const one = (v: string | number | null | undefined): string[] => (v ? [String(v)] : []);

/** Sets the fields Nusic owns (an empty list removes one); the rest of the tag stays. */
function apply(f: AudioFile, t: Tags): void {
  f.setProperties({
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
  });
  if (t.cover)
    f.setPictures([
      { mimeType: t.cover.mime, data: t.cover.data, type: 'FrontCover', description: '' },
    ]);
}

/** Opens the copy by path, or in memory when WASI can't reach it. */
async function openCopy(t: TagLib, tmp: string): Promise<AudioFile | 'TAGS_TOO_LARGE'> {
  try {
    return await t.open(tmp);
  } catch (e) {
    if (!isFileOperationError(e)) throw e;
    if ((await stat(tmp)).size > MAX_BUFFER_BYTES) return 'TAGS_TOO_LARGE';
    return t.open(await readFile(tmp), { partial: false });
  }
}

/** Flushes a file or folder. Folders can't be opened on Windows; that is skipped. */
async function fsync(path: string): Promise<void> {
  const fh = await open(path, 'r').catch(() => null);
  if (!fh) return;
  try {
    await fh.sync();
  } catch {
    // some filesystems refuse fsync on folders
  } finally {
    await fh.close();
  }
}

/** Windows refuses a rename over a file another program holds; that is retried for 2 s. */
async function replace(from: string, to: string): Promise<void> {
  for (let waited = 0; ; waited += 100) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || waited >= 2000)
        throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

/** Writes one file's tags. Never throws: null means the file was replaced. */
export async function writeTags(job: TagJob): Promise<TagError | null> {
  const real = await realpath(job.path).catch(() => null);
  const within = await realpath(job.within).catch(() => null);
  if (!real || !within || !isInside(real, within)) return 'SECURITY_PATH';
  if (!taggable(real)) return 'TAGS_UNSUPPORTED';
  const writable = await access(real, constants.W_OK).then(
    () => true,
    () => false,
  );
  if (!writable) return 'TAGS_READONLY';
  const dir = dirname(real);
  const tmp = join(dir, `.nusic-tmp-${randomUUID()}-${basename(real)}`);
  try {
    await copyFile(real, tmp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    const f = await openCopy(await lib(), tmp);
    if (f === 'TAGS_TOO_LARGE') return f;
    try {
      apply(f, job.tags);
      // Path mode saves in place; buffer mode writes the bytes to the copy.
      await f.saveToFile(tmp, { id3v2Version: job.id3v2Version, id3v1: 'remove' });
    } finally {
      f.dispose();
    }
    await fsync(tmp);
    await replace(tmp, real);
    await fsync(dir);
    return null;
  } catch (e) {
    if (isInvalidFormatError(e) || isUnsupportedFormatError(e)) return 'TAGS_UNSUPPORTED';
    // The name only: a message can carry the path.
    process.stderr.write(`tagger: ${e instanceof Error ? e.name : 'error'}\n`);
    return 'TAGS_FAILED';
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}
