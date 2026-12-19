// Classic Winamp skins (phase-7 §7.4, ADR-496). A `.wsz` is a zip the user picks: untrusted. Main
// reads it once, bounded, checks the zip's structure without unpacking it, and keeps a copy in
// `userData/skins` named by its SHA-256; it never reads the original again. Only Webamp, in its
// own frame (ADR-495), unpacks it and decodes its bitmaps.
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { err, ok, type Result } from '../shared/result';
import { SkinIdSchema } from '../shared/skin-frame';
import { readCappedBytes } from './themes/watched';
import { listZip, type ZipLimits } from './tools/zip';

/** Real skins are tens to hundreds of KB; the largest few MB. */
export const SKIN_MAX_BYTES = 16 * 1024 ** 2;
const ZIP: ZipLimits = { entries: 500, totalBytes: 64 * 1024 ** 2, fileBytes: 16 * 1024 ** 2 };

/** Why a skin was refused; each has `error.skin.<reason>`. */
export type SkinProblem = 'size' | 'archive' | 'notSkin' | 'write';
const refuse = (reason: SkinProblem): Result<never> =>
  err('SKIN_INVALID', `error.skin.${reason}`, reason);

/** Checks the `.wsz` at `source` and copies it into `dir` as `<sha256>.wsz`. Returns its ID. */
export async function importSkin(source: string, dir: string): Promise<Result<string>> {
  let bytes: Buffer | null;
  try {
    bytes = await readCappedBytes(source, SKIN_MAX_BYTES);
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
    return ok(id);
  } catch {
    return refuse('write');
  } finally {
    await rm(staged, { force: true });
  }
}

/** Removes every file in `dir` but skin `keep`: once the setting names it, the old one goes. */
export async function pruneSkins(dir: string, keep: string): Promise<void> {
  for (const f of await readdir(dir))
    if (f !== `${keep}.wsz`) await rm(join(dir, f), { force: true, recursive: true });
}

/** The copy of skin `id` in `dir`, or null for anything that isn't a skin ID. */
export function skinFile(dir: string, id: string): string | null {
  return SkinIdSchema.safeParse(id).success ? join(dir, `${id}.wsz`) : null;
}

/**
 * Whether the skin the setting names has its copy in `dir`. Backups leave skins out, so a restore
 * (or a copy gone by hand) can name one that isn't there; startup then clears it (ADR-543).
 */
export async function hasSkin(dir: string, id: string): Promise<boolean> {
  const file = skinFile(dir, id);
  return (
    file !== null &&
    (await access(file).then(
      () => true,
      () => false,
    ))
  );
}
