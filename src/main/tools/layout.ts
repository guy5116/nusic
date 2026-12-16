// Managed tool layout (phase-2 §2.1, ADR-081):
//   userData/tools/<install>/<version>/          the installed files, exactly as the pin lists them
//   userData/tools/<install>/<version>.pin.json  the pin: executables and every file's size and SHA-256
//   userData/tools/<install>/current.json        { current, previous }, replaced atomically
// Switching versions rewrites current.json only; the previous version stays for rollback and
// every other version is deleted.
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { err, ok, type Result } from '../../shared/result';
import { TOOL_INSTALLS, type ToolInstall } from '../../shared/tools';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('tools');

/** What Nusic installs. ffprobe ships inside the ffmpeg install. */
export const INSTALLS = TOOL_INSTALLS;
export type InstallName = ToolInstall;

// A directory name that cannot escape the install folder or collide with the layout's own files.
const VersionSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/)
  .refine((v) => !/\.(json|tmp)$/.test(v));

/** A relative path inside an install: `/` separators, no empty, `.` or `..` segments, no drive. */
export const RelPathSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (p) =>
      !p.includes('\\') &&
      !p.includes('\0') &&
      !/^[A-Za-z]:/.test(p) &&
      p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'),
  );

export const PinSchema = z
  .object({
    schemaVersion: z.literal(1),
    /** Binary name (yt-dlp, ffmpeg, ffprobe, deno) → its path inside the install. */
    executables: z.record(z.string(), RelPathSchema),
    files: z.array(
      z.object({
        path: RelPathSchema,
        size: z.number().int().nonnegative(),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    ),
  })
  .refine((p) => new Set(p.files.map((f) => f.path)).size === p.files.length, 'duplicate path')
  .refine(
    (p) => Object.values(p.executables).every((e) => p.files.some((f) => f.path === e)),
    'executable not in files',
  );
export type Pin = z.infer<typeof PinSchema>;

const PointerSchema = z.object({ current: VersionSchema, previous: VersionSchema.optional() });
type Pointer = z.infer<typeof PointerSchema>;

const installDir = (toolsDir: string, install: InstallName): string => join(toolsDir, install);
/** Throws on a version that could escape the install folder or name a layout file. */
export const versionDir = (toolsDir: string, install: InstallName, version: string): string =>
  join(toolsDir, install, VersionSchema.parse(version));
const pinFile = (toolsDir: string, install: InstallName, version: string): string =>
  join(toolsDir, install, `${version}.pin.json`);
const pointerFile = (toolsDir: string, install: InstallName): string =>
  join(toolsDir, install, 'current.json');

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

async function readPointer(toolsDir: string, install: InstallName): Promise<Pointer | null> {
  const parsed = PointerSchema.safeParse(await readJson(pointerFile(toolsDir, install)));
  return parsed.success ? parsed.data : null;
}

async function readPin(
  toolsDir: string,
  install: InstallName,
  version: string,
): Promise<Result<Pin>> {
  const parsed = PinSchema.safeParse(await readJson(pinFile(toolsDir, install, version)));
  return parsed.success ? ok(parsed.data) : err('TOOL_PIN_INVALID', 'error.tool.pinInvalid');
}

/** Records the pin of a version whose files are already in place. */
export async function writePin(
  toolsDir: string,
  install: InstallName,
  version: string,
  pin: Pin,
): Promise<void> {
  VersionSchema.parse(version);
  await writeFileAtomic(
    pinFile(toolsDir, install, version),
    `${JSON.stringify(PinSchema.parse(pin))}\n`,
  );
}

async function installed(
  toolsDir: string,
  install: InstallName,
  version: string,
): Promise<boolean> {
  const dir = await stat(versionDir(toolsDir, install, version)).catch(() => null);
  return dir?.isDirectory() === true && (await readPin(toolsDir, install, version)).ok;
}

export interface ActiveInstall {
  version: string;
  root: string;
  pin: Pin;
  previous?: string;
}

/** The active version of an install, with its pin. */
export async function readInstall(
  toolsDir: string,
  install: InstallName,
): Promise<Result<ActiveInstall>> {
  const pointer = await readPointer(toolsDir, install);
  if (!pointer) return err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled');
  const pin = await readPin(toolsDir, install, pointer.current);
  if (!pin.ok) return pin;
  return ok({
    version: pointer.current,
    root: versionDir(toolsDir, install, pointer.current),
    pin: pin.value,
    ...(pointer.previous ? { previous: pointer.previous } : {}),
  });
}

async function writePointer(toolsDir: string, install: InstallName, p: Pointer): Promise<void> {
  await writeFileAtomic(pointerFile(toolsDir, install), `${JSON.stringify(p)}\n`);
}

/** Deletes every version and pin except the ones kept. Only names this layout creates are touched. */
async function prune(toolsDir: string, install: InstallName, keep: Set<string>): Promise<void> {
  const entries = await readdir(installDir(toolsDir, install)).catch(() => [] as string[]);
  for (const name of entries) {
    const version = name.endsWith('.pin.json') ? name.slice(0, -'.pin.json'.length) : name;
    if (name === 'current.json' || keep.has(version) || !VersionSchema.safeParse(version).success)
      continue;
    await rm(join(installDir(toolsDir, install), name), { recursive: true, force: true });
    log.info('removed old tool version', install, version);
  }
}

/** Makes `version` current, keeps the version it replaces for rollback, and deletes the rest. */
export async function activate(
  toolsDir: string,
  install: InstallName,
  version: string,
): Promise<Result<void>> {
  if (!VersionSchema.safeParse(version).success || !(await installed(toolsDir, install, version)))
    return err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled');
  const old = await readPointer(toolsDir, install);
  const previous = old && old.current !== version ? old.current : old?.previous;
  const next: Pointer =
    previous && previous !== version ? { current: version, previous } : { current: version };
  await writePointer(toolsDir, install, next);
  await prune(
    toolsDir,
    install,
    new Set([next.current, ...(next.previous ? [next.previous] : [])]),
  );
  return ok(undefined);
}

/** Switches back to the previous version; the one it replaces becomes the new previous. */
export async function rollback(toolsDir: string, install: InstallName): Promise<Result<void>> {
  const p = await readPointer(toolsDir, install);
  if (!p?.previous || !(await installed(toolsDir, install, p.previous)))
    return err('TOOL_NO_ROLLBACK', 'error.tool.noRollback');
  await writePointer(toolsDir, install, { current: p.previous, previous: p.current });
  return ok(undefined);
}
