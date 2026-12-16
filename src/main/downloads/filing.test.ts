import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostileTitles } from '../../../tests/fixtures/hostile';
import { fileInto } from './filing';

const setup = (): { root: string; staged: (body?: string) => string } => {
  // Real paths: Windows temp folders can carry 8.3 short names that realpath expands.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-filing-')));
  const root = join(dir, 'root');
  const staging = join(dir, 'staging');
  mkdirSync(root);
  mkdirSync(staging);
  let n = 0;
  return {
    root,
    staged: (body = 'audio') => {
      const f = join(staging, `${String(++n)}.mp3`);
      writeFileSync(f, body);
      return f;
    },
  };
};

describe('fileInto (naming.md §2–3)', () => {
  it('files under sanitized folders and moves the staged file', async () => {
    const { root, staged } = setup();
    const src = staged('one');
    const r = await fileInto(root, ['AC/DC', 'Singles'], 'T.N.T.', 'mp3', src);
    expect(r).toEqual({
      ok: true,
      value: { rel: 'AC_DC/Singles/T.N.T.mp3', path: join(root, 'AC_DC/Singles/T.N.T.mp3') },
    });
    expect(readFileSync(join(root, 'AC_DC/Singles/T.N.T.mp3'), 'utf8')).toBe('one');
    expect(() => readFileSync(src)).toThrow();
  });

  it('never replaces a file: collisions are case-insensitive and get a suffix', async () => {
    const { root, staged } = setup();
    mkdirSync(join(root, 'artist/Singles'), { recursive: true });
    writeFileSync(join(root, 'artist/Singles/Song.mp3'), 'old');
    const a = await fileInto(root, ['Artist', 'Singles'], 'song', 'mp3', staged('new'));
    const b = await fileInto(root, ['ARTIST', 'singles'], 'SONG', 'mp3', staged('newer'));
    expect(a.ok && a.value.rel).toBe('artist/Singles/song (2).mp3');
    expect(b.ok && b.value.rel).toBe('artist/Singles/SONG (3).mp3');
    expect(readFileSync(join(root, 'artist/Singles/Song.mp3'), 'utf8')).toBe('old');
    expect(readdirSync(root)).toEqual(['artist']);
  });

  it('files hostile titles inside the root, as ID-free safe names', async () => {
    const { root, staged } = setup();
    for (const title of hostileTitles) {
      const r = await fileInto(root, [title, 'Singles'], title, 'mp3', staged());
      expect(r.ok).toBe(true);
      if (r.ok)
        expect(r.value.path.startsWith(`${root}/`) || r.value.path.startsWith(`${root}\\`)).toBe(
          true,
        );
    }
    // Everything landed in folders directly under the root; nothing escaped it.
    expect(readdirSync(join(root, '..')).sort()).toEqual(['root', 'staging']);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a folder that is a symlink out of the root',
    async () => {
      const { root, staged } = setup();
      const outside = mkdtempSync(join(tmpdir(), 'nusic-outside-'));
      symlinkSync(outside, join(root, 'Evil'));
      const r = await fileInto(root, ['Evil', 'Singles'], 'x', 'mp3', staged());
      expect(r.ok ? null : r.error.code).toBe('SECURITY_PATH');
      expect(readdirSync(outside)).toEqual([]);
    },
  );
});
