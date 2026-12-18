// The tagger utility's one job (ADR-009, security.md §8): write a file's tags with taglib-wasm,
// atomically, never leaving the folder main confined it to.
//   1. Resolve symlinks; the real file must be inside the real `within` (security.md threat 3).
//   2. Refuse a file the user can't write: a rename would bypass its mode.
//   3. Copy it to `.nusic-tmp-<uuid>-<name>` beside it (a reflink where the filesystem has
//      them; the mode is kept, the extension stays last so TagLib picks the format).
//   4. Edit the copy in place through taglib-wasm's path (WASI) mode. A path outside its WASI
//      preopens (a Windows UNC path, a drive mounted after the tagger started) is edited in
//      memory instead, up to 128 MB: that peaks at about 8× the file size.
//   5. fsync the copy; for the editor, wait while main saves the undo line (ADR-466); rename it
//      over the original, fsync the folder.
// The answer carries what the write replaced (the undo snapshot, ADR-270) and the new size and
// mtime. A file the user already has keeps its ID3v2 version and its ID3v1 tag (ADR-271).
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, open, readFile, realpath, stat, unlink, utimes } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  isFileOperationError,
  isInvalidFormatError,
  isUnsupportedFormatError,
  TagLib,
  type AudioFile,
  type PropertyMap,
} from 'taglib-wasm';
import type {
  TagError,
  TaggerMessage,
  TagJob,
  TagReply,
  TagStaged,
} from '../main/tags/taglib-tag-writer';
import { taggable, type Picture, type Props, type TagSnapshot } from '../main/tags/tag-writer';
import { fsyncFile, fsyncFolder, renameOver } from '../main/util/atomic';
import { isInside } from '../main/util/paths';
import { TEMP_FILE_PREFIX } from '../shared/constants';

const MAX_BUFFER_BYTES = 128 * 2 ** 20;
const ID3V1_BYTES = 128;

let taglib: Promise<TagLib> | undefined;
// WASI only: the Emscripten fallback has no path mode, so it would read every file whole.
const lib = (): Promise<TagLib> =>
  (taglib ??= TagLib.initialize({ forceWasmType: 'wasi' }).catch((e: unknown) => {
    taglib = undefined; // the next write tries again
    throw e;
  }));

/** Number and total travel in one ID3 or MP4 field ("3/12"); TagLib names the halves apart. */
const PAIRS = [
  { num: 'TRACKNUMBER', total: 'TRACKTOTAL', numKey: 'trackNumber', totalKey: 'totalTracks' },
  { num: 'DISCNUMBER', total: 'DISCTOTAL', numKey: 'discNumber', totalKey: 'totalDiscs' },
] as const;

/**
 * A number written alone would drop the total that shares its field (and a total alone the
 * number), so the half the patch leaves out is written back as the file has it.
 */
function paired(props: Props, have: PropertyMap): Props {
  const out = { ...props };
  for (const p of PAIRS) {
    const [no, slashTotal] = (have[p.numKey]?.[0] ?? '').split('/');
    const total = slashTotal ?? have[p.totalKey]?.[0];
    if (p.num in out && !(p.total in out)) out[p.total] = total ? [total] : [];
    else if (p.total in out && !(p.num in out)) out[p.num] = no ? [no] : [];
  }
  return out;
}

const same = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

/** Applies the patch; the properties whose values it changed, as they were (ADR-270). */
function apply(f: AudioFile, job: TagJob): { props: Props; pictures: Picture[] | null } {
  const before = f.properties();
  f.setProperties(paired(job.patch.props, before));
  const after = f.properties();
  const props: Props = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (!same(before[k], after[k])) props[k] = before[k] ?? [];
  let pictures: Picture[] | null = null;
  if (job.patch.pictures) {
    // Copied out: the views point into WebAssembly memory, which dispose() frees.
    pictures = f.getPictures().map((p) => ({
      data: p.data.slice(),
      mime: p.mimeType,
      type: p.type,
      description: p.description ?? '',
    }));
    f.setPictures(
      job.patch.pictures.map((p) => ({
        data: p.data,
        mimeType: p.mime,
        type: p.type as never, // TagLib's own names, as getPictures gave them or 'FrontCover'
        description: p.description,
      })),
    );
  }
  return { props, pictures };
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

/** An MP3's ID3v2 major version (2, 3 or 4) and its ID3v1 block, if it has them. */
async function id3Of(path: string): Promise<{ major: number | null; v1: Uint8Array | null }> {
  const fh = await open(path, 'r');
  try {
    const head = Buffer.alloc(10);
    await fh.read(head, 0, 10, 0);
    const major = head.toString('latin1', 0, 3) === 'ID3' ? head.readUInt8(3) : null;
    const { size } = await fh.stat();
    if (size < ID3V1_BYTES) return { major, v1: null };
    const tail = Buffer.alloc(ID3V1_BYTES);
    await fh.read(tail, 0, ID3V1_BYTES, size - ID3V1_BYTES);
    return { major, v1: tail.toString('latin1', 0, 3) === 'TAG' ? new Uint8Array(tail) : null };
  } finally {
    await fh.close();
  }
}

/** Undo: puts the old ID3v1 block back over the one the save regenerated. */
async function restoreId3v1(path: string, v1: Uint8Array): Promise<void> {
  const fh = await open(path, 'r+');
  try {
    const { size } = await fh.stat();
    const tail = Buffer.alloc(3);
    if (size >= ID3V1_BYTES) await fh.read(tail, 0, 3, size - ID3V1_BYTES);
    await fh.write(
      v1,
      0,
      ID3V1_BYTES,
      tail.toString('latin1') === 'TAG' ? size - ID3V1_BYTES : size,
    );
  } finally {
    await fh.close();
  }
}

/**
 * Writes one file's tags. Never throws. With `commit`, the new file waits beside the old one
 * until main has saved what it replaces (ADR-466); false leaves the old file as it was.
 */
export async function writeTags(
  job: TagJob,
  commit?: (before: TagSnapshot) => Promise<boolean>,
): Promise<TagReply> {
  const fail = (error: TagError): TagReply => ({ id: job.id, ok: false, error });
  const real = await realpath(job.path).catch(() => null);
  const within = await realpath(job.within).catch(() => null);
  if (!real || !within || !isInside(real, within)) return fail('SECURITY_PATH');
  const format = taggable(real);
  if (!format) return fail('TAGS_UNSUPPORTED');
  const writable = await access(real, constants.W_OK).then(
    () => true,
    () => false,
  );
  if (!writable) return fail('TAGS_READONLY');
  const dir = dirname(real);
  const tmp = join(dir, `${TEMP_FILE_PREFIX}${randomUUID()}-${basename(real)}`);
  try {
    const id3 = format === 'mp3' ? await id3Of(real) : { major: null, v1: null };
    // ADR-271: a file the user already has keeps its tag's version and its ID3v1 tag.
    const keep = job.preserve && (id3.major === 3 || id3.major === 4) ? id3.major : null;
    const id3v1 = !job.preserve ? 'remove' : id3.v1 ? 'write' : 'keep';
    await copyFile(real, tmp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    // Windows keeps the source's mtime on a copy; the scanner deletes temp files by age.
    await utimes(tmp, new Date(), new Date());
    const f = await openCopy(await lib(), tmp);
    if (f === 'TAGS_TOO_LARGE') return fail(f);
    let changed;
    try {
      changed = apply(f, job);
      // Path mode saves in place; buffer mode writes the bytes to the copy.
      await f.saveToFile(tmp, { id3v2Version: keep ?? job.id3v2Version, id3v1 });
    } finally {
      f.dispose();
    }
    if (job.id3v1 && format === 'mp3') await restoreId3v1(tmp, job.id3v1);
    await fsyncFile(tmp);
    const before = { ...changed, id3v1: id3.v1 };
    if (commit && !(await commit(before))) return fail('TAGS_FAILED');
    await renameOver(tmp, real);
    await fsyncFolder(dir);
    const st = await stat(real);
    return {
      id: job.id,
      ok: true,
      before,
      size: st.size,
      mtimeMs: Math.floor(st.mtimeMs),
    };
  } catch (e) {
    if (isInvalidFormatError(e) || isUnsupportedFormatError(e)) return fail('TAGS_UNSUPPORTED');
    // The name only: a message can carry the path.
    process.stderr.write(`tagger: ${e instanceof Error ? e.name : 'error'}\n`);
    return fail('TAGS_FAILED');
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/**
 * The tagger's message loop (the utility process, and the tests' in-process one): one write at
 * a time. A `staged` job posts what it will replace and waits for main's `commit` (ADR-466).
 */
export function taggerPort(post: (m: TagReply | TagStaged) => void): (m: TaggerMessage) => void {
  let queue = Promise.resolve();
  const commits = new Map<number, (go: boolean) => void>();
  return (m) => {
    if ('commit' in m) {
      commits.get(m.id)?.(m.commit);
      commits.delete(m.id);
      return;
    }
    const commit =
      m.staged === true
        ? (before: TagSnapshot) =>
            new Promise<boolean>((resolve) => {
              commits.set(m.id, resolve);
              post({ id: m.id, staged: before });
            })
        : undefined;
    queue = queue
      .then(async () => {
        post(await writeTags(m, commit));
      })
      .catch(() => undefined); // never stall the writes behind it; main times this one out
  };
}
