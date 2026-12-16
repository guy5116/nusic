import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { extractZip, safeRelPath, ZIP_LIMITS } from './zip';
import { makeZip, type ZipSpec } from './zip.fixture';

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'nusic-zip-'));
});

async function extract(
  specs: ZipSpec[],
  map = (p: string): string | null => p,
  limits = ZIP_LIMITS,
) {
  const archive = join(base, 'a.zip');
  writeFileSync(archive, makeZip(specs));
  const dest = join(base, 'out');
  return { r: await extractZip(archive, dest, map, limits), dest };
}

const code = (r: { ok: boolean; error?: { detail?: string } }): string | undefined =>
  r.ok ? undefined : r.error?.detail;

describe('zip extraction', () => {
  it('extracts stored and deflated files, keeps the executable bit, skips what map drops', async () => {
    const big = 'yt-dlp '.repeat(10_000);
    const { r, dest } = await extract(
      [
        { name: '_internal/', mode: 0o040755 },
        { name: '_internal/lib.so', data: big, mode: 0o100755 },
        { name: 'tool', data: '#!/bin/sh\n', mode: 0o100755, store: true },
        { name: 'README.txt', data: 'docs' },
        { name: 'empty', data: '' },
      ],
      (p) => (p === 'README.txt' ? null : p),
    );
    expect(r).toEqual({ ok: true, value: 3 });
    expect(readFileSync(join(dest, '_internal/lib.so'), 'utf8')).toBe(big);
    expect(readFileSync(join(dest, 'tool'), 'utf8')).toBe('#!/bin/sh\n');
    expect(readdirSync(dest).sort()).toEqual(['_internal', 'empty', 'tool']);
    if (process.platform !== 'win32') {
      expect(statSync(join(dest, 'tool')).mode & 0o111).not.toBe(0);
      expect(statSync(join(dest, 'empty')).mode & 0o111).toBe(0);
    }
  });

  it('maps archive paths to install paths', async () => {
    const { r, dest } = await extract(
      [{ name: 'ffmpeg-N-1-win64/bin/ffmpeg.exe', data: 'MZ' }],
      (p) => p.replace(/^[^/]+\//, ''),
    );
    expect(r.ok).toBe(true);
    expect(readFileSync(join(dest, 'bin/ffmpeg.exe'), 'utf8')).toBe('MZ');
  });

  it.each<[string, ZipSpec[], string]>([
    ['a parent-directory entry', [{ name: '../evil', data: 'x' }], 'unsafe path'],
    ['a nested traversal', [{ name: 'a/../../evil', data: 'x' }], 'unsafe path'],
    ['an absolute path', [{ name: '/etc/evil', data: 'x' }], 'unsafe path'],
    ['a backslash path', [{ name: '..\\evil', data: 'x' }], 'unsafe path'],
    ['a drive letter', [{ name: 'C:/evil', data: 'x' }], 'unsafe path'],
    ['an NTFS stream', [{ name: 'a.exe:evil', data: 'x' }], 'unsafe path'],
    ['a reserved device name', [{ name: 'bin/CON.txt', data: 'x' }], 'unsafe path'],
    ['a non-ASCII name', [{ name: 'caf\xe9', data: 'x' }], 'entry name'],
    ['a symlink', [{ name: 'link', data: '/etc/passwd', mode: 0o120777 }], 'symlink'],
    ['a device file', [{ name: 'dev', mode: 0o020644 }], 'special file'],
    ['an encrypted entry', [{ name: 'a', data: 'x', flags: 1 }], 'encrypted'],
    [
      'a duplicate name',
      [
        { name: 'A', data: '1' },
        { name: 'a', data: '2' },
      ],
      'duplicate entry',
    ],
    ['a wrong CRC', [{ name: 'a', data: 'hello', crc: 1 }], 'checksum'],
    ['a body larger than declared', [{ name: 'a', data: 'x'.repeat(5000), usize: 10 }], 'data'],
    [
      'disagreeing local and central names',
      [{ name: 'a', data: 'x', localName: 'b' }],
      'local header',
    ],
  ])('refuses %s', async (_label, specs, detail) => {
    const { r } = await extract(specs);
    expect(r.ok ? null : r.error.code).toBe('TOOL_ARCHIVE_INVALID');
    expect(code(r)).toBe(detail);
  });

  it('refuses archives over the entry or size limits before writing anything', async () => {
    const files = Array.from({ length: 5 }, (_, i) => ({ name: `f${String(i)}`, data: 'abc' }));
    const many = await extract(files, undefined, { ...ZIP_LIMITS, entries: 4 });
    expect(code(many.r)).toBe('too many entries');
    const big = await extract(files, undefined, { ...ZIP_LIMITS, totalBytes: 14 });
    expect(code(big.r)).toBe('too large');
    const one = await extract(files, undefined, { ...ZIP_LIMITS, fileBytes: 2 });
    expect(code(one.r)).toBe('too large');
    expect(() => readdirSync(many.dest)).toThrow();
  });

  it('refuses a mapped target that escapes or collides', async () => {
    const escape = await extract([{ name: 'a', data: 'x' }], () => '../a');
    expect(code(escape.r)).toBe('unsafe target');
    const collide = await extract(
      [
        { name: 'a', data: 'x' },
        { name: 'b', data: 'y' },
      ],
      () => 'c',
    );
    expect(code(collide.r)).toBe('unsafe target');
  });

  it('refuses garbage and truncated archives', async () => {
    const archive = join(base, 'junk.zip');
    writeFileSync(archive, 'not a zip at all');
    expect(code(await extractZip(archive, join(base, 'o'), (p) => p))).toBe('no central directory');
    const zip = makeZip([{ name: 'a', data: 'hello world' }]);
    writeFileSync(archive, zip.subarray(10));
    expect((await extractZip(archive, join(base, 'o2'), (p) => p)).ok).toBe(false);
  });

  it('accepts only portable relative paths', () => {
    for (const p of ['yt-dlp_linux', '_internal/Cryptodome/Cipher/_ARC4.abi3.so', 'bin/ffmpeg.exe'])
      expect(safeRelPath(p)).toBe(true);
    for (const p of ['', '.', 'a/./b', 'a//b', 'a ', 'a.', 'nul', 'lpt1.txt', 'a|b', 'a\0b'])
      expect(safeRelPath(p)).toBe(false);
  });
});
