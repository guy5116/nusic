// Classic Winamp skins (phase-7 §7.4, ADR-496). A `.wsz` is a zip the user picks: untrusted. Main
// reads it once, bounded, checks the zip's structure without unpacking it, and keeps a copy in
// `userData/skins` named by its SHA-256; it never reads the original again. Only Webamp, in its
// own frame (ADR-495), unpacks it and decodes its bitmaps.
import { createHash } from 'node:crypto';
import { mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, type Result } from '../shared/result';
import { SkinIdSchema } from '../shared/skin-frame';
import { listZip, type ZipLimits } from './tools/zip';

/** Real skins are tens to hundreds of KB; the largest few MB. */
export const SKIN_MAX_BYTES = 16 * 1024 ** 2;
const ZIP: ZipLimits = { entries: 500, totalBytes: 64 * 1024 ** 2, fileBytes: 16 * 1024 ** 2 };

/** Why a skin was refused; each has `error.skin.<reason>`. */
export type SkinProblem = 'size' | 'archive' | 'notSkin' | 'write';
const refuse = (reason: SkinProblem): Result<never> =>
  err('SKIN_INVALID', `error.skin.${reason}`, reason);

/** A regular file's bytes through one handle, never past `max` (it may grow while read). */
async function readBounded(path: string, max: number): Promise<Buffer | null> {
  const fh = await open(path, 'r');
  try {
    const info = await fh.stat();
    if (!info.isFile()) throw new Error('not a file');
    if (info.size > max) return null;
    const buf = Buffer.alloc(max + 1);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return bytesRead > max ? null : buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

/**
 * Checks the `.wsz` at `source` and copies it into `dir` as `<sha256>.wsz`, removing the skin it
 * replaces. Returns the new skin's ID.
 */
export async function importSkin(source: string, dir: string): Promise<Result<string>> {
  let bytes: Buffer | null;
  try {
    bytes = await readBounded(source, SKIN_MAX_BYTES);
  } catch {
    return refuse('archive');
  }
  if (!bytes) return refuse('size');
  const id = createHash('sha256').update(bytes).digest('hex');
  const name = `${id}.wsz`;
  const staged = join(dir, `.${name}.part`);
  try {
    await mkdir(dir, { recursive: true });
    // The copy is what gets checked, so the file can't change between the check and the copy.
    await writeFile(staged, bytes);
    const listed = await listZip(staged, ZIP).catch(() => null);
    if (!listed) return refuse('archive');
    if (!listed.ok) {
      const d = listed.error.detail;
      return refuse(d === 'too many entries' || d === 'too large' ? 'size' : 'archive');
    }
    if (!listed.value.some((n) => /(^|\/)main\.bmp$/i.test(n))) return refuse('notSkin');
    await rename(staged, join(dir, name));
    for (const f of await readdir(dir))
      if (f !== name) await rm(join(dir, f), { force: true, recursive: true });
    return ok(id);
  } catch {
    return refuse('write');
  } finally {
    await rm(staged, { force: true });
  }
}

/** The copy of skin `id` in `dir`, or null for anything that isn't a skin ID. */
export function skinFile(dir: string, id: string): string | null {
  return SkinIdSchema.safeParse(id).success ? join(dir, `${id}.wsz`) : null;
}
