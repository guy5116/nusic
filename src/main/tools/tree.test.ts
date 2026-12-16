import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createManifest, sha256File, verifyTree } from './tree';
import { verifyTreeOffThread } from './verify';

const WORKER = fileURLToPath(new URL('./tree.ts', import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tree(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'nusic-tree-'));
  dirs.push(root);
  for (const [rel, data] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), data);
  }
  return root;
}

const sample = { 'yt-dlp_linux': 'exe', '_internal/lib.so': 'lib', '_internal/py/mod.pyc': 'mod' };

describe('tool tree manifest', () => {
  it('lists every file with size and SHA-256, sorted, with / separators', async () => {
    const root = tree(sample);
    const m = await createManifest(root);
    expect(m.map((f) => f.path)).toEqual([
      '_internal/lib.so',
      '_internal/py/mod.pyc',
      'yt-dlp_linux',
    ]);
    const exe = createHash('sha256').update('exe').digest('hex');
    expect(m[2]).toEqual({ path: 'yt-dlp_linux', size: 3, sha256: exe });
    expect(await sha256File(join(root, 'yt-dlp_linux'))).toEqual({ sha256: exe, size: 3 });
    expect(await verifyTree(root, m)).toEqual([]);
  });

  it('refuses to manifest a tree that holds a symlink', async () => {
    const root = tree(sample);
    symlinkSync('/etc/passwd', join(root, '_internal/link'));
    await expect(createManifest(root)).rejects.toThrow();
  });

  it.each([
    [
      'a changed byte',
      (root: string) => {
        writeFileSync(join(root, '_internal/lib.so'), 'LIB');
      },
      'hash',
    ],
    [
      'a grown file',
      (root: string) => {
        appendFileSync(join(root, 'yt-dlp_linux'), 'x');
      },
      'size',
    ],
    [
      'a deleted file',
      (root: string) => {
        rmSync(join(root, '_internal/py/mod.pyc'));
      },
      'missing',
    ],
    [
      'an added file',
      (root: string) => {
        writeFileSync(join(root, '_internal/py/evil.py'), '');
      },
      'extra',
    ],
    [
      'an added folder with a file',
      (root: string) => {
        mkdirSync(join(root, 'x/y'), { recursive: true });
        writeFileSync(join(root, 'x/y/z'), '');
      },
      'extra',
    ],
    [
      'a symlink',
      (root: string) => {
        symlinkSync('lib.so', join(root, '_internal/alias.so'));
      },
      'symlink',
    ],
    [
      'a file swapped for a symlink',
      (root: string) => {
        rmSync(join(root, '_internal/lib.so'));
        symlinkSync('/etc/hostname', join(root, '_internal/lib.so'));
      },
      'symlink',
    ],
  ])('catches %s', async (_name, tamper, kind) => {
    const root = tree(sample);
    const m = await createManifest(root);
    tamper(root);
    const problems = await verifyTree(root, m);
    expect(problems.map((p) => p.kind)).toContain(kind);
  });

  it('fails when the root itself is missing or a symlink', async () => {
    const root = tree(sample);
    const m = await createManifest(root);
    const link = `${root}-link`;
    symlinkSync(root, link);
    dirs.push(link);
    expect(await verifyTree(link, m)).toEqual([{ path: '', kind: 'symlink' }]);
    expect(await verifyTree(`${root}-gone`, m)).toEqual([{ path: '', kind: 'missing' }]);
  });

  it.skipIf(process.platform === 'win32')('catches a special file', async () => {
    const root = tree(sample);
    const m = await createManifest(root);
    spawnSync('mkfifo', [join(root, 'pipe')]);
    expect((await verifyTree(root, m)).map((p) => p.kind)).toEqual(['special']);
  });
});

describe('verification off the main thread', () => {
  it('passes an intact tree and reports what changed in a tampered one', async () => {
    const root = tree(sample);
    const m = await createManifest(root);
    expect(await verifyTreeOffThread(root, m, WORKER)).toEqual({ ok: true, value: undefined });
    writeFileSync(join(root, '_internal/lib.so'), 'LIB');
    writeFileSync(join(root, 'sitecustomize.py'), 'import os');
    const r = await verifyTreeOffThread(root, m, WORKER);
    expect(r.ok ? null : r.error).toEqual({
      code: 'TOOL_TAMPERED',
      messageKey: 'error.tool.tampered',
      detail: 'extra: sitecustomize.py',
    });
  });

  it('fails closed when the worker cannot run or does not answer in time', async () => {
    const root = tree(sample);
    const m = await createManifest(root);
    const broken = await verifyTreeOffThread(root, m, join(root, 'nope.js'));
    expect(broken.ok ? null : broken.error.code).toBe('TOOL_VERIFY_FAILED');
    const slow = await verifyTreeOffThread(root, m, WORKER, 1);
    expect(slow.ok ? null : slow.error.code).toBe('TOOL_VERIFY_FAILED');
  });

  // ADR-083 measurement: NUSIC_PERF=1 npm test -- src/main/tools/tree.test.ts
  // (add NUSIC_PERF_COLD=1 on Linux to drop each file from the page cache first).
  it.skipIf(!process.env.NUSIC_PERF)('verifies a 150-file, 96 MB tree (measurement)', async () => {
    const files: Record<string, Buffer> = {};
    const sizes = [40, 15, 15, ...Array<number>(10).fill(2), ...Array<number>(137).fill(0.05)];
    sizes.forEach((mb, i) => {
      files[`_internal/f${String(i)}.bin`] = randomBytes(Math.round(mb * 1024 * 1024));
    });
    const root = tree(files);
    const total = sizes.reduce((a, b) => a + b, 0);
    let t = performance.now();
    const m = await createManifest(root);
    const manifestMs = performance.now() - t;
    if (process.env.NUSIC_PERF_COLD && process.platform === 'linux') {
      spawnSync('sync');
      for (const f of m) spawnSync('dd', [`if=${join(root, f.path)}`, 'iflag=nocache', 'count=0']);
    }
    t = performance.now();
    const r = await verifyTreeOffThread(root, m, WORKER);
    const verifyMs = performance.now() - t;
    expect(r.ok).toBe(true);
    console.log(
      `tree: ${String(m.length)} files, ${total.toFixed(1)} MB; manifest ${manifestMs.toFixed(0)} ms; verify (worker) ${verifyMs.toFixed(0)} ms`,
    );
  });
});
