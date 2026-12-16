// Tool tree manifests (ADR-029, security.md §3): every file's relative path, size and SHA-256.
// Verification walks the whole tree: every listed file matches, no unlisted file exists, and
// symlinks or special files fail it. This file is also the worker entry that runs verification
// off the main thread (verify.ts, ADR-083), so it imports only node: built-ins and uses only
// erasable TypeScript.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

export interface ManifestFile {
  /** Relative, with `/` separators. */
  path: string;
  size: number;
  sha256: string;
}

export interface TreeProblem {
  path: string;
  kind: 'missing' | 'extra' | 'size' | 'hash' | 'symlink' | 'special' | 'unreadable';
}

const HASH_CONCURRENCY = 4;

/** SHA-256 of a file, refusing to follow a symlink where the OS allows it. Also returns the bytes read. */
export async function sha256File(path: string): Promise<{ sha256: string; size: number }> {
  const fh = await open(
    path,
    constants.O_RDONLY | ((constants.O_NOFOLLOW as number | undefined) ?? 0),
  );
  try {
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of fh.createReadStream({ autoClose: false, highWaterMark: 1 << 20 })) {
      const buf = chunk as Buffer;
      size += buf.byteLength;
      hash.update(buf);
    }
    return { sha256: hash.digest('hex'), size };
  } finally {
    await fh.close();
  }
}

/** Regular files under root by relative path, plus anything that may not be in a tool tree. */
async function walk(
  root: string,
): Promise<{ files: Map<string, number>; problems: TreeProblem[] }> {
  const files = new Map<string, number>();
  const problems: TreeProblem[] = [];
  const top = await lstat(root).catch(() => null);
  if (!top?.isDirectory()) {
    problems.push({ path: '', kind: top?.isSymbolicLink() ? 'symlink' : 'missing' });
    return { files, problems };
  }
  const visit = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isSymbolicLink()) problems.push({ path: relPath, kind: 'symlink' });
      else if (entry.isDirectory()) await visit(full, relPath);
      else if (entry.isFile()) files.set(relPath, (await lstat(full)).size);
      else problems.push({ path: relPath, kind: 'special' });
    }
  };
  await visit(root, '');
  return { files, problems };
}

async function eachLimited<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
}

/** Builds the manifest of a freshly installed tree. Throws if the tree holds a symlink or special file. */
export async function createManifest(root: string): Promise<ManifestFile[]> {
  const { files, problems } = await walk(root);
  if (problems.length > 0) throw new Error(`tree has ${problems[0]?.kind ?? 'bad'} entries`);
  const out: ManifestFile[] = [];
  await eachLimited([...files.keys()], HASH_CONCURRENCY, async (path) => {
    const { sha256, size } = await sha256File(join(root, ...path.split('/')));
    out.push({ path, size, sha256 });
  });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** Every problem found; an empty list means the tree matches its manifest exactly. */
export async function verifyTree(root: string, manifest: ManifestFile[]): Promise<TreeProblem[]> {
  const { files, problems } = await walk(root);
  if (problems.some((p) => p.path === '')) return problems; // the root itself is wrong
  const listed = new Map(manifest.map((f) => [f.path, f]));
  for (const path of files.keys()) if (!listed.has(path)) problems.push({ path, kind: 'extra' });
  for (const f of manifest) {
    const size = files.get(f.path);
    if (size === undefined) problems.push({ path: f.path, kind: 'missing' });
    else if (size !== f.size) problems.push({ path: f.path, kind: 'size' });
  }
  if (problems.length > 0) return problems; // no need to hash a tree that is already wrong
  await eachLimited(manifest, HASH_CONCURRENCY, async (f) => {
    try {
      const got = await sha256File(join(root, ...f.path.split('/')));
      if (got.size !== f.size) problems.push({ path: f.path, kind: 'size' });
      else if (got.sha256 !== f.sha256) problems.push({ path: f.path, kind: 'hash' });
    } catch {
      problems.push({ path: f.path, kind: 'unreadable' });
    }
  });
  return problems;
}

/** The message verify.ts sends a worker running this file. */
export interface VerifyJob {
  nusicVerifyTree: { root: string; manifest: ManifestFile[] };
}

function isVerifyJob(data: unknown): data is VerifyJob {
  return typeof data === 'object' && data !== null && 'nusicVerifyTree' in data;
}

if (!isMainThread && parentPort && isVerifyJob(workerData)) {
  const port = parentPort;
  const { root, manifest } = workerData.nusicVerifyTree;
  verifyTree(root, manifest).then(
    (problems) => {
      port.postMessage({ problems });
    },
    () => {
      port.postMessage({ problems: [{ path: '', kind: 'unreadable' }] });
    },
  );
}
