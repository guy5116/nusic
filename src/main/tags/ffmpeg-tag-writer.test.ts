// The TagWriter round trip (phase-2 exit criterion, ADR-009) on the ffmpeg writer (ADR-120):
// every written value and the cover read back through music-metadata, a field Nusic doesn't
// write survives, and the audio packets are unchanged. Tests named "pending taglib-wasm" state
// what ADR-009's writer must do and ffmpeg cannot; they are skipped until that approval.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile, type IAudioMetadata } from 'music-metadata';
import { describe, expect, it } from 'vitest';
import { ok } from '../../shared/result';
import { ffmpegSync, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { createFfmpegTagWriter, JOIN } from './ffmpeg-tag-writer';
import type { Tags, TagWriter, WriteOptions } from './tag-writer';

const ffmpegDir = testFfmpegDir();
const exe = (name: string): string =>
  join(ffmpegDir ?? '', process.platform === 'win32' ? `${name}.exe` : name);
const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');
const JPEG = readFileSync(join(fixtures, 'audio', 'cover.jpg'));

const TAGS: Tags = {
  title: 'Hostile <script>"/../x" = ; # \\ ✓ Ünïcode',
  artists: ['Alpha', 'Beta'],
  album: 'The Album',
  albumArtists: ['Alpha', 'Gamma'],
  track: { no: 3, total: 12 },
  disc: { no: 1, total: 2 },
  year: 2021,
  genres: ['Rock', 'Pop'],
  cover: { data: JPEG, mime: 'image/jpeg', width: 800, height: 600 },
  custom: { NUSIC_SOURCE: 'https://example.com/watch?v=1&x=#;' },
};

const FORMATS = [
  { ext: 'mp3', fixture: 'sine-vbr-xing.mp3', vorbis: false },
  { ext: 'm4a', fixture: 'sine.m4a', vorbis: false },
  { ext: 'flac', fixture: 'sine.flac', vorbis: true },
  { ext: 'ogg', fixture: 'sine.ogg', vorbis: true },
  { ext: 'opus', fixture: 'sine.opus', vorbis: true },
] as const;

const md5 = (file: string, decode: boolean): string =>
  ffmpegSync([
    '-v',
    'error',
    '-i',
    file,
    '-map',
    '0:a',
    ...(decode ? [] : ['-c', 'copy']),
    '-f',
    'md5',
    '-',
  ]).trim();

function setup(): { dir: string; opts: WriteOptions; write: TagWriter['write'] } {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-tags-'));
  const opts: WriteOptions = {
    within: dir,
    id3v2Version: 4,
    signal: new AbortController().signal,
    timeoutMs: 30_000,
  };
  return { dir, opts, write: writer(dir) };
}

const writer = (dir: string): TagWriter['write'] => {
  const w = createFfmpegTagWriter({
    tools: {
      resolve: (b) => Promise.resolve(ok(exe(b === 'ffprobe' ? 'ffprobe' : 'ffmpeg'))),
    },
    userData: dir,
  });
  return (path, tags, o) => w.write(path, tags, o);
};

/** A copy of the fixture with a field Nusic never writes, as another tagger would leave it. */
function planted(dir: string, fixture: string, ext: string): string {
  const out = join(dir, `in.${ext}`);
  ffmpegSync([
    '-v',
    'error',
    '-i',
    join(fixtures, 'audio', fixture),
    '-map',
    '0',
    '-c',
    'copy',
    '-metadata',
    'KEEP_ME=kept',
    '-metadata:s:a:0',
    'KEEP_ME=kept',
    // A key shaped like an ffmetadata section header (the writer escapes it).
    '-metadata',
    '[STREAM]ODD=odd',
    '-metadata:s:a:0',
    '[STREAM]ODD=odd',
    out,
  ]);
  return out;
}

const native = (m: IAudioMetadata, id: string): unknown[] =>
  Object.values(m.native)
    .flat()
    .filter((t) => t.id === id)
    .map((t) => t.value);

describe.skipIf(!ffmpegDir)('ffmpeg TagWriter', () => {
  describe.each(FORMATS)('$ext', ({ ext, fixture, vorbis }) => {
    it('writes every value and the cover, keeps other fields, and leaves the audio as it was', async () => {
      const { dir, opts, write } = setup();
      const file = planted(dir, fixture, ext);
      const packets = md5(file, false);
      expect(await write(file, TAGS, opts)).toEqual(ok(undefined));

      const m = await parseFile(file);
      const c = m.common;
      expect(c.title).toBe(TAGS.title);
      expect(c.album).toBe('The Album');
      expect([c.trackNumber, c.trackTotal, c.discNumber, c.discTotal]).toEqual([3, 12, 1, 2]);
      expect(c.year).toBe(2021);
      // Until values can be stored apart, they share one field (ADR-120).
      expect(c.artist).toBe(TAGS.artists.join(JOIN));
      expect(c.albumArtist).toBe(TAGS.albumArtists.join(JOIN));
      expect(c.genres).toEqual([TAGS.genres.join(JOIN)]);
      const [cover, ...more] = c.picture ?? [];
      expect(more).toEqual([]);
      expect(Buffer.from(cover?.data ?? []).equals(JPEG)).toBe(true);
      expect(cover?.format).toBe('image/jpeg');
      if (ext !== 'm4a') {
        expect(native(m, vorbis ? 'NUSIC_SOURCE' : 'TXXX:NUSIC_SOURCE')).toEqual([
          TAGS.custom.NUSIC_SOURCE,
        ]);
        expect(native(m, vorbis ? 'KEEP_ME' : 'TXXX:KEEP_ME')).toEqual(['kept']);
        expect(native(m, vorbis ? '[STREAM]ODD' : 'TXXX:[STREAM]ODD')).toEqual(['odd']);
      }
      expect(md5(file, false)).toBe(packets);
      expect(readdirSync(dir).filter((f) => f.startsWith('.nusic-tmp-'))).toEqual([]);
    });

    it.skipIf(ext === 'ogg')('decodes to the same samples', async () => {
      const { dir, opts, write } = setup();
      const file = planted(dir, fixture, ext);
      const pcm = md5(file, true);
      expect((await write(file, TAGS, opts)).ok).toBe(true);
      expect(md5(file, true)).toBe(pcm);
    });

    it('drops the old values of the fields it owns, and keeps the pictures when given none', async () => {
      const { dir, opts, write } = setup();
      const file = planted(dir, fixture, ext);
      const bare: Tags = {
        ...TAGS,
        album: null,
        albumArtists: [],
        track: null,
        disc: null,
        year: null,
        genres: [],
        cover: null,
        custom: {},
      };
      expect((await write(file, bare, opts)).ok).toBe(true);
      const c = (await parseFile(file)).common;
      expect([c.album, c.albumArtist, c.trackNumber, c.year, c.genres]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      // The fixtures carry a 600 px PNG; Ogg can't keep one through ffmpeg (ADR-120).
      if (ext === 'mp3' || ext === 'flac' || ext === 'm4a') expect(c.picture).toHaveLength(1);
    });

    // Pending taglib-wasm (ADR-009, ADR-120): what a remux can't do.
    it.skip('pending taglib-wasm: stores each artist and genre as its own value', async () => {
      const { dir, opts, write } = setup();
      const file = planted(dir, fixture, ext);
      expect((await write(file, TAGS, opts)).ok).toBe(true);
      const c = (await parseFile(file)).common;
      expect([c.artists, c.genres]).toEqual([TAGS.artists, TAGS.genres]);
    });
  });

  it.skip('pending taglib-wasm: M4A keeps NUSIC_SOURCE and a freeform atom it did not write', () => {
    // ffmpeg's MP4 muxer writes no `----:com.apple.iTunes:` atoms (ADR-120).
  });
  it.skip('pending taglib-wasm: an unknown ID3 frame and a FLAC APPLICATION block survive', () => {
    // A remux keeps only what ffmpeg maps to metadata (ADR-009, ADR-120).
  });
  it.skip('pending taglib-wasm: Ogg Vorbis decodes to the same samples', () => {
    // ffmpeg's Ogg muxer drops the end trim from the last granule position (ADR-120).
  });

  it('writes ID3v2.3 with TYER when asked', async () => {
    const { dir, opts, write } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    expect((await write(file, TAGS, { ...opts, id3v2Version: 3 })).ok).toBe(true);
    const m = await parseFile(file);
    expect(m.format.tagTypes).toEqual(['ID3v2.3']);
    expect(native(m, 'TYER')).toEqual(['2021']);
  });

  it('removes an ID3v1 tag the MP3 came with', async () => {
    const { dir, opts, write } = setup();
    const file = join(dir, 'v1.mp3');
    const src = join(fixtures, 'audio', 'sine-vbr-xing.mp3');
    ffmpegSync(['-v', 'error', '-i', src, '-c', 'copy', '-write_id3v1', '1', file]);
    const v1 = (f: string): string => readFileSync(f).subarray(-128, -125).toString('latin1');
    expect(v1(file)).toBe('TAG');
    expect((await write(file, TAGS, opts)).ok).toBe(true);
    expect(v1(file)).not.toBe('TAG');
    expect((await parseFile(file)).format.tagTypes).toEqual(['ID3v2.4']);
  });

  it('keeps the MP3 Xing/LAME header, so gapless playback still works', async () => {
    const { dir, opts, write } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    const before = await parseFile(file, { duration: true });
    expect((await write(file, TAGS, opts)).ok).toBe(true);
    const after = await parseFile(file, { duration: true });
    expect(readFileSync(file).includes(Buffer.from('Xing'))).toBe(true);
    expect(after.format.duration).toBeCloseTo(before.format.duration ?? 0, 3);
  });

  it('refuses a file outside its folder, through a symlink too, without running anything', async () => {
    const { dir, opts, write } = setup();
    const outside = mkdtempSync(join(tmpdir(), 'nusic-tags-out-'));
    const file = join(outside, 'x.mp3');
    copyFileSync(join(fixtures, 'audio', 'sine-cbr.mp3'), file);
    expect(await write(file, TAGS, opts)).toMatchObject({ error: { code: 'SECURITY_PATH' } });
    if (process.platform !== 'win32') {
      symlinkSync(file, join(dir, 'link.mp3'));
      expect(await write(join(dir, 'link.mp3'), TAGS, opts)).toMatchObject({
        error: { code: 'SECURITY_PATH' },
      });
    }
  });

  it('refuses a playlist posing as audio, and a file with no known extension', async () => {
    const { dir, opts, write } = setup();
    const file = join(dir, 'x.mp3');
    copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), file);
    const before = readFileSync(file);
    expect(await write(file, TAGS, opts)).toMatchObject({ error: { code: 'TAGS_UNSUPPORTED' } });
    expect(readFileSync(file).equals(before)).toBe(true);
    const wav = join(dir, 'x.wav');
    copyFileSync(join(fixtures, 'audio', 'sine.wav'), wav);
    expect(await write(wav, TAGS, opts)).toMatchObject({ error: { code: 'TAGS_UNSUPPORTED' } });
  });

  it('leaves the file untouched and no temp file behind when canceled', async () => {
    const { dir, opts, write } = setup();
    mkdirSync(join(dir, 'sub'));
    const file = join(dir, 'sub', 'x.flac');
    copyFileSync(join(fixtures, 'audio', 'sine.flac'), file);
    const before = readFileSync(file);
    const ac = new AbortController();
    ac.abort();
    const r = await write(file, TAGS, { ...opts, signal: ac.signal });
    expect(r).toMatchObject({ error: { code: 'CANCELED' } });
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(join(dir, 'sub'))).toEqual(['x.flac']);
    expect(existsSync(file)).toBe(true);
  });
});
