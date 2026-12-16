// The tag round trip (phase-2 exit criterion, ADR-009) on the tagger's taglib-wasm writer, run
// in-process: every written value and the cover read back through music-metadata, artists and
// genres as separate values, fields Nusic doesn't write survive (planted by ffmpeg and byte
// splices, never by TagLib), and the audio packets and decoded samples are unchanged. Also the
// atomic write's refusals: a symlink escape, a read-only file, a file that isn't audio.
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile, type IAudioMetadata } from 'music-metadata';
import { FileOperationError, TagLib } from 'taglib-wasm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ffmpegSync, testFfmpegDir } from '../../tests/fixtures/fake-tools/install';
import type { TagJob } from '../main/tags/taglib-tag-writer';
import type { Tags } from '../main/tags/tag-writer';
import { writeTags } from './tag-core';

const fixtures = join(import.meta.dirname, '../../tests/fixtures/generated');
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
  cover: { data: JPEG, mime: 'image/jpeg' },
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

const tmpFiles = (dir: string): string[] =>
  readdirSync(dir).filter((f) => f.startsWith('.nusic-tmp-'));

function setup(): {
  dir: string;
  write: (file: string, tags?: Tags, v?: 3 | 4) => ReturnType<typeof writeTags>;
} {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-tags-'));
  let id = 0;
  const write = (file: string, tags = TAGS, v: 3 | 4 = 4): ReturnType<typeof writeTags> => {
    const job: TagJob = { id: id++, path: file, within: dir, tags, id3v2Version: v };
    return writeTags(structuredClone(job));
  };
  return { dir, write };
}

/** ID3v2.4 sizes are syncsafe: 7 bits a byte. */
const syncsafe = (n: number): Buffer =>
  Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

/** Adds `XNUS`, a frame no tool knows (ffmpeg drops it), to the ID3v2.4 tag ffmpeg wrote. */
function spliceId3Frame(file: string): void {
  const b = readFileSync(file);
  expect([b.toString('latin1', 0, 3), b.readUInt8(3), b.readUInt8(5)]).toEqual(['ID3', 4, 0]);
  const body = Buffer.from('nusic-unknown-frame');
  const frame = Buffer.concat([Buffer.from('XNUS'), syncsafe(body.length), Buffer.alloc(2), body]);
  const size =
    (b.readUInt8(6) << 21) | (b.readUInt8(7) << 14) | (b.readUInt8(8) << 7) | b.readUInt8(9);
  const header = Buffer.from(b.subarray(0, 10));
  syncsafe(size + frame.length).copy(header, 6);
  writeFileSync(file, Buffer.concat([header, frame, b.subarray(10)]));
}

/** Adds an APPLICATION block (id `NUSI`) right after STREAMINFO, which is never the last. */
function spliceFlacApplication(file: string): void {
  const b = readFileSync(file);
  expect([b.toString('latin1', 0, 4), b.readUInt8(4)]).toEqual(['fLaC', 0]);
  const data = Buffer.from('NUSInusic-app-block');
  const block = Buffer.concat([Buffer.from([2, 0, 0, data.length]), data]);
  const at = 4 + 4 + 34; // the marker, STREAMINFO's header and its 34 bytes
  writeFileSync(file, Buffer.concat([b.subarray(0, at), block, b.subarray(at)]));
}

/** A copy of the fixture with fields Nusic never writes, as another tagger would leave them. */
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
    // A key shaped like an ffmetadata section header.
    '-metadata',
    '[STREAM]ODD=odd',
    '-metadata:s:a:0',
    '[STREAM]ODD=odd',
    ...(ext === 'mp3' ? ['-metadata', 'id3v2_priv.nusic.test=private'] : []),
    out,
  ]);
  if (ext === 'mp3') spliceId3Frame(out);
  if (ext === 'flac') spliceFlacApplication(out);
  return out;
}

const native = (m: IAudioMetadata, id: string): unknown[] =>
  Object.values(m.native)
    .flat()
    .filter((t) => t.id === id)
    .map((t) => t.value);

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(!testFfmpegDir())('tagger (taglib-wasm)', () => {
  describe.each(FORMATS)('$ext', ({ ext, fixture, vorbis }) => {
    it('writes every value and the cover, keeps other fields, and leaves the audio as it was', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      const packets = md5(file, false);
      expect(await write(file)).toBeNull();

      const m = await parseFile(file);
      const c = m.common;
      expect(c.title).toBe(TAGS.title);
      expect(c.album).toBe('The Album');
      expect([c.trackNumber, c.trackTotal, c.discNumber, c.discTotal]).toEqual([3, 12, 1, 2]);
      expect(c.year).toBe(2021);
      const [cover, ...more] = c.picture ?? [];
      expect(more).toEqual([]);
      expect(Buffer.from(cover?.data ?? []).equals(JPEG)).toBe(true);
      expect(cover?.format).toBe('image/jpeg');
      const source = { m4a: '----:com.apple.iTunes:NUSIC_SOURCE', mp3: 'TXXX:NUSIC_SOURCE' };
      expect(native(m, vorbis ? 'NUSIC_SOURCE' : source[ext])).toEqual([TAGS.custom.NUSIC_SOURCE]);
      if (ext !== 'm4a') {
        expect(native(m, vorbis ? 'KEEP_ME' : 'TXXX:KEEP_ME')).toEqual(['kept']);
        expect(native(m, vorbis ? '[STREAM]ODD' : 'TXXX:[STREAM]ODD')).toEqual(['odd']);
      } else {
        // ffmpeg's MP4 muxer keeps no custom keys; its own encoder atom is the one it planted.
        expect(native(m, '©too')).toEqual([expect.stringMatching(/^Lavf/u)]);
      }
      expect(md5(file, false)).toBe(packets);
      expect(tmpFiles(dir)).toEqual([]);
    });

    it('decodes to the same samples', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      const pcm = md5(file, true);
      expect(await write(file)).toBeNull();
      expect(md5(file, true)).toBe(pcm);
    });

    it('stores each artist and genre as its own value', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      expect(await write(file)).toBeNull();
      const c = (await parseFile(file)).common;
      expect([c.artists, c.albumArtists, c.genres]).toEqual([
        TAGS.artists,
        TAGS.albumArtists,
        TAGS.genres,
      ]);
    });

    it('drops the old values of the fields it owns, and keeps the pictures when given none', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      const before = (await parseFile(file)).common.picture;
      const bare: Tags = {
        ...TAGS,
        album: null,
        albumArtists: [],
        track: { no: 3, total: null },
        disc: null,
        year: null,
        genres: [],
        cover: null,
        custom: {},
      };
      expect(await write(file, bare)).toBeNull();
      const c = (await parseFile(file)).common;
      expect([c.album, c.albumArtist, c.trackTotal, c.discNumber, c.year, c.genres]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(c.trackNumber).toBe(3);
      expect(c.picture?.map((p) => p.data.byteLength)).toEqual(
        before?.map((p) => p.data.byteLength),
      );
    });
  });

  it('M4A keeps NUSIC_SOURCE and a freeform atom it did not write', async () => {
    const { dir, write } = setup();
    const file = planted(dir, 'sine.m4a', 'm4a');
    // Another tool's freeform atom (TagLib writes it here: ffmpeg's MP4 muxer can't).
    expect(await write(file, { ...TAGS, custom: { OTHER_TOOL: 'kept' } })).toBeNull();
    expect(await write(file)).toBeNull();
    const m = await parseFile(file);
    expect(native(m, '----:com.apple.iTunes:OTHER_TOOL')).toEqual(['kept']);
    expect(native(m, '----:com.apple.iTunes:NUSIC_SOURCE')).toEqual([TAGS.custom.NUSIC_SOURCE]);
  });

  it('an unknown ID3 frame and a FLAC APPLICATION block survive', async () => {
    const { dir, write } = setup();
    const mp3 = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    const flac = planted(dir, 'sine.flac', 'flac');
    expect(await write(mp3)).toBeNull();
    expect(await write(flac)).toBeNull();
    // music-metadata skips frames and blocks it doesn't know, so the bytes are searched.
    expect(readFileSync(mp3).includes('XNUS')).toBe(true);
    expect(readFileSync(mp3).includes('nusic-unknown-frame')).toBe(true);
    expect(native(await parseFile(mp3), 'PRIV')).toHaveLength(1);
    expect(readFileSync(flac).includes('NUSInusic-app-block')).toBe(true);
  });

  it('writes ID3v2.3 with TYER when asked, still one value per artist', async () => {
    const { dir, write } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    expect(await write(file, TAGS, 3)).toBeNull();
    const m = await parseFile(file);
    expect(m.format.tagTypes).toEqual(['ID3v2.3']);
    expect(native(m, 'TYER')).toEqual(['2021']);
    expect(m.common.artists).toEqual(TAGS.artists);
  });

  it('removes an ID3v1 tag the MP3 came with', async () => {
    const { dir, write } = setup();
    const file = join(dir, 'v1.mp3');
    const src = join(fixtures, 'audio', 'sine-vbr-xing.mp3');
    ffmpegSync(['-v', 'error', '-i', src, '-c', 'copy', '-write_id3v1', '1', file]);
    const v1 = (f: string): string => readFileSync(f).subarray(-128, -125).toString('latin1');
    expect(v1(file)).toBe('TAG');
    expect(await write(file)).toBeNull();
    expect(v1(file)).not.toBe('TAG');
    expect((await parseFile(file)).format.tagTypes).toEqual(['ID3v2.4']);
  });

  it('keeps the MP3 Xing/LAME header, so gapless playback still works', async () => {
    const { dir, write } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    const before = await parseFile(file, { duration: true });
    expect(await write(file)).toBeNull();
    const after = await parseFile(file, { duration: true });
    expect(readFileSync(file).includes(Buffer.from('Xing'))).toBe(true);
    expect(after.format.duration).toBeCloseTo(before.format.duration ?? 0, 3);
  });

  it('refuses a file outside its folder, through a symlink too, and touches neither', async () => {
    const { dir, write } = setup();
    const outside = mkdtempSync(join(tmpdir(), 'nusic-tags-out-'));
    const file = join(outside, 'x.mp3');
    copyFileSync(join(fixtures, 'audio', 'sine-cbr.mp3'), file);
    const before = readFileSync(file);
    expect(await write(file)).toBe('SECURITY_PATH');
    expect(await write(join(dir, '..', 'x.mp3'))).toBe('SECURITY_PATH');
    if (process.platform !== 'win32') {
      symlinkSync(file, join(dir, 'link.mp3'));
      expect(await write(join(dir, 'link.mp3'))).toBe('SECURITY_PATH');
      // A folder linked out of the root is no way out either.
      symlinkSync(outside, join(dir, 'linked'));
      expect(await write(join(dir, 'linked', 'x.mp3'))).toBe('SECURITY_PATH');
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(outside)).toEqual(['x.mp3']);
  });

  it.skipIf(process.getuid?.() === 0)('refuses a file the user cannot write', async () => {
    const { dir, write } = setup();
    const file = join(dir, 'x.flac');
    copyFileSync(join(fixtures, 'audio', 'sine.flac'), file);
    chmodSync(file, 0o444);
    expect(await write(file)).toBe('TAGS_READONLY');
    expect(readdirSync(dir)).toEqual(['x.flac']);
  });

  it('refuses a playlist posing as audio, and a file with no known extension', async () => {
    const { dir, write } = setup();
    const file = join(dir, 'x.mp3');
    copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), file);
    const before = readFileSync(file);
    expect(await write(file)).toBe('TAGS_UNSUPPORTED');
    expect(readFileSync(file).equals(before)).toBe(true);
    const wav = join(dir, 'x.wav');
    copyFileSync(join(fixtures, 'audio', 'sine.wav'), wav);
    expect(await write(wav)).toBe('TAGS_UNSUPPORTED');
    expect(tmpFiles(dir)).toEqual([]);
  });

  it('edits in memory where WASI cannot reach the file, up to 128 MB', async () => {
    // A path outside the WASI preopens (a UNC path, a drive mounted later) only exists on
    // Windows; here every path open is refused the way taglib-wasm refuses those.
    const open = TagLib.prototype.open; // eslint-disable-line @typescript-eslint/unbound-method
    vi.spyOn(TagLib.prototype, 'open').mockImplementation(function (this: TagLib, input, o) {
      return typeof input === 'string'
        ? Promise.reject(new FileOperationError('read', 'outside the WASI preopens', input))
        : open.call(this, input, o);
    });
    const { dir, write } = setup();
    const file = planted(dir, 'sine.flac', 'flac');
    const packets = md5(file, false);
    expect(await write(file)).toBeNull();
    const c = (await parseFile(file)).common;
    expect([c.title, c.artists]).toEqual([TAGS.title, TAGS.artists]);
    expect(md5(file, false)).toBe(packets);

    const big = join(dir, 'big.flac');
    copyFileSync(join(fixtures, 'audio', 'sine.flac'), big);
    truncateSync(big, 128 * 2 ** 20 + 1);
    expect(await write(big)).toBe('TAGS_TOO_LARGE');
    expect(tmpFiles(dir)).toEqual([]);
  });
});
