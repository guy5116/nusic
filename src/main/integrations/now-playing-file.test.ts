import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
  lstatSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  NOW_PLAYING_COVER,
  NOW_PLAYING_JSON,
  NowPlayingFileSchema,
} from '../../shared/integrations';
import { nowPlayingWriter, type FolderProblem, type NowPlayingContent } from './now-playing-file';

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const posix = process.platform !== 'win32';
const root = process.getuid?.() === 0;

const song = (title: string, state: NowPlayingContent['state'] = 'playing'): NowPlayingContent => ({
  version: 1,
  state,
  title,
  artist: 'Band',
  album: 'Record',
  duration: 180,
  position: 12,
  updatedAt: 1_700_000_000_000,
});

function setup(
  folder: string | null = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-np-'))),
) {
  const problems: FolderProblem[] = [];
  const jpeg = vi.fn((_hash: string) => Promise.resolve<Uint8Array | null>(JPEG));
  const w = nowPlayingWriter({
    folder: () => folder,
    jpeg,
    problem: (p) => problems.push(p),
    log: { warn: () => undefined },
  });
  return { w, folder: folder ?? '', problems, jpeg };
}

const read = (folder: string): unknown =>
  JSON.parse(readFileSync(join(folder, NOW_PLAYING_JSON), 'utf8'));

describe('the now-playing file', () => {
  it('writes now-playing.json and cover.jpg, valid, without paths or temp files left', async () => {
    const { w, folder } = setup();
    w.write(song('Song'), 'a'.repeat(64));
    await w.flushed();
    const json = read(folder);
    expect(NowPlayingFileSchema.parse(json)).toEqual({ ...song('Song'), cover: true });
    expect(readFileSync(join(folder, NOW_PLAYING_JSON), 'utf8')).not.toContain(folder);
    expect(readFileSync(join(folder, NOW_PLAYING_COVER))).toEqual(Buffer.from(JPEG));
    expect(readdirSync(folder).sort()).toEqual([NOW_PLAYING_COVER, NOW_PLAYING_JSON]);
    if (posix)
      // Readable by an overlay or status bar (umask permitting); writable by the owner only.
      expect(statSync(join(folder, NOW_PLAYING_JSON)).mode & 0o733).toBe(0o600);
  });

  it('writes the latest of several, and the cover only when it changes', async () => {
    const { w, folder, jpeg } = setup();
    w.write(song('One'), 'a'.repeat(64));
    w.write(song('Two'), 'a'.repeat(64));
    w.write(song('Three'), 'a'.repeat(64));
    await w.flushed();
    expect(read(folder)).toMatchObject({ title: 'Three', cover: true });
    w.write(song('Three', 'paused'), 'a'.repeat(64));
    await w.flushed();
    expect(jpeg).toHaveBeenCalledTimes(1);
    // A song without a cover: cover.jpg goes, and the file says so.
    w.write(song('Bare'), null);
    await w.flushed();
    expect(read(folder)).toMatchObject({ title: 'Bare', cover: false });
    expect(readdirSync(folder)).toEqual([NOW_PLAYING_JSON]);
    // A cover the tasks window couldn't read is the same as none.
    jpeg.mockResolvedValueOnce(null);
    w.write(song('Broken'), 'b'.repeat(64));
    await w.flushed();
    expect(read(folder)).toMatchObject({ title: 'Broken', cover: false });
  });

  it('writes nothing with no folder chosen', async () => {
    const { w, jpeg } = setup(null);
    w.write(song('Song'), 'a'.repeat(64));
    await w.flushed();
    expect(jpeg).not.toHaveBeenCalled();
  });

  it('writes nothing off its schema (a NaN position would read as null)', async () => {
    const { w, folder } = setup();
    w.write({ ...song('Song'), position: Number.NaN }, null);
    await w.flushed();
    expect(readdirSync(folder)).toEqual([]);
  });

  it.skipIf(!posix)(
    'replaces links planted under its names, never writing through them',
    async () => {
      const { w, folder } = setup();
      const outside = mkdtempSync(join(tmpdir(), 'nusic-np-outside-'));
      const victims = [join(outside, 'bashrc'), join(outside, 'picture.jpg')];
      for (const v of victims) writeFileSync(v, 'precious');
      symlinkSync(victims[0] ?? '', join(folder, NOW_PLAYING_JSON));
      symlinkSync(victims[1] ?? '', join(folder, NOW_PLAYING_COVER));
      w.write(song('Song'), 'a'.repeat(64));
      await w.flushed();
      for (const v of victims) expect(readFileSync(v, 'utf8')).toBe('precious');
      for (const name of [NOW_PLAYING_JSON, NOW_PLAYING_COVER])
        expect(lstatSync(join(folder, name)).isFile()).toBe(true);
      // A song without a cover removes the link itself, never what it points at.
      symlinkSync(victims[1] ?? '', join(folder, 'x'));
      renameSync(join(folder, 'x'), join(folder, NOW_PLAYING_COVER));
      w.write(song('Bare'), null);
      await w.flushed();
      expect(readFileSync(victims[1] ?? '', 'utf8')).toBe('precious');
      expect(readdirSync(folder)).toEqual([NOW_PLAYING_JSON]);
    },
  );

  it.skipIf(!posix)('refuses a folder swapped for a link to somewhere else', async () => {
    const { w, folder, problems } = setup();
    w.write(song('Song'), 'a'.repeat(64));
    await w.flushed();
    const elsewhere = mkdtempSync(join(tmpdir(), 'nusic-np-elsewhere-'));
    renameSync(folder, `${folder}-moved`);
    symlinkSync(elsewhere, folder);
    w.write(song('Next'), 'b'.repeat(64));
    w.write(song('Later'), 'b'.repeat(64));
    await w.flushed();
    w.write(song('Again'), 'b'.repeat(64));
    await w.flushed();
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(problems).toEqual(['moved']);
  });

  it.skipIf(!posix || root)(
    'reports a read-only folder once and leaves no temp files',
    async () => {
      const { w, folder, problems } = setup();
      chmodSync(folder, 0o555);
      try {
        w.write(song('Song'), 'a'.repeat(64));
        await w.flushed();
        w.write(song('Next'), 'b'.repeat(64));
        await w.flushed();
        expect(problems).toEqual(['unwritable']);
        expect(readdirSync(folder)).toEqual([]);
      } finally {
        chmodSync(folder, 0o755);
      }
      // Writable again: it writes, and a later failure is reported again.
      w.write(song('Back'), null);
      await w.flushed();
      expect(read(folder)).toMatchObject({ title: 'Back' });
    },
  );

  it('says nothing plays at quit, synchronously', async () => {
    const { w, folder } = setup();
    w.stoppedSync(1); // nothing written yet: nothing to say
    expect(readdirSync(folder)).toEqual([]);
    w.write(song('Song'), null);
    await w.flushed();
    w.stoppedSync(1_700_000_001_000);
    expect(read(folder)).toEqual({
      version: 1,
      state: 'stopped',
      title: null,
      artist: null,
      album: null,
      duration: 0,
      position: 0,
      updatedAt: 1_700_000_001_000,
      cover: false,
    });
    expect(readdirSync(folder)).toEqual([NOW_PLAYING_JSON]);
  });
});
