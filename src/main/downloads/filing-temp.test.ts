// S3-6: filing onto another drive copies beside the target under a temp name first. A crash
// during that copy leaves it in the library, so it must have the shape a scan deletes once it is
// an hour old (TEMP_FILE_RE, ADR-273). The other drive is a `link` from staging that fails
// with EXDEV.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { TEMP_FILE_RE } from '../../shared/constants';
import { walk } from '../../utility/scan-core';
import { fileInto } from './filing';

const copies = vi.hoisted(() => [] as string[]);
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    // Staging is on another drive than the library; the copy beside the target is not.
    link: (src: string, dest: string) =>
      src.endsWith('staged.mp3')
        ? Promise.reject(Object.assign(new Error('EXDEV'), { code: 'EXDEV' }))
        : fs.link(src, dest),
    copyFile: (src: string, dest: string, mode?: number) => {
      copies.push(dest);
      return fs.copyFile(src, dest, mode);
    },
  };
});

it('names its copy on another drive so a scan removes one a crash left', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-filing-')));
  const root = join(dir, 'root');
  mkdirSync(root);
  writeFileSync(join(dir, 'staged.mp3'), 'audio');
  const r = await fileInto(root, ['Artist'], 'Song', 'mp3', join(dir, 'staged.mp3'));
  expect(r.ok).toBe(true);
  const name = basename(copies[0] ?? '');
  expect(name).toMatch(TEMP_FILE_RE);

  // What a crash mid-copy leaves, an hour later: the next scan deletes it.
  const left = join(root, 'Artist', name);
  writeFileSync(left, 'half a song');
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(left, old, old);
  await walk(root);
  expect(readdirSync(join(root, 'Artist'))).toEqual(['Song.mp3']);
});
